"""Workspace virtual file-system engine (APFS/Finder semantics over Documents + Blobs).

Persists directory hierarchy, Unicode/virtual path overrides, APFS-style zero-copy
blob clones, and macOS Finder color tags in a reserved system ContextSlot
(``_system/finder_fs``) so zero schema migrations are required while providing
persistent, cross-session, atomic file-system operations:
  - mkdir / rmdir / recursive folder move & rename
  - document & binary blob move, rename, copy (CoW clone for blobs)
  - recursive folder trash & restore
  - macOS 7-color Finder tags on folders, documents, and blobs
  - streaming .zip archive export for any selection or folder subtree
"""

from __future__ import annotations

import asyncio
import copy
import io
import re
import uuid
import zipfile
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.addresses import doc_key_violation
from app.auth import Principal, require_permission
from app.errors import ApiError, NotFound
from app.models import Blob, ContextSlot, SharedDocument
from app.schemas import (
    DocumentArchiveRequest,
    DocumentPurgeRequest,
    DocumentRenameRequest,
    DocumentUpsertRequest,
)
from app.services import blobs as blob_service
from app.services import documents as doc_service
from app.services.common import append_event

FS_SLOT_KEY = "_system/finder_fs"
FS_NAMESPACE = "system"

VALID_FINDER_TAGS = frozenset(
    {"red", "orange", "yellow", "green", "blue", "purple", "gray"}
)

_SAFE_ASCII_SEG = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")


def _utcnow_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def clean_fs_path(raw: str) -> str:
    """Normalize a virtual file-system path; reject traversal segments."""
    if not raw:
        return ""
    cleaned = raw.replace("\\", "/").strip().strip("/")
    if not cleaned:
        return ""
    parts: list[str] = []
    for seg in cleaned.split("/"):
        s = seg.strip()
        if not s or s == ".":
            continue
        if s == "..":
            raise ApiError(400, "invalid_fs_path", "parent traversal '..' is not allowed")
        if len(s) > 128:
            raise ApiError(400, "invalid_fs_path", "path segment exceeds 128 characters")
        parts.append(s)
    joined = "/".join(parts)
    if len(joined) > 512:
        raise ApiError(400, "invalid_fs_path", "path exceeds 512 characters")
    return joined


def _default_state() -> dict[str, Any]:
    return {
        "folders": {},  # path -> {"created_at": str, "created_by": str}
        "trashed_folders": {},  # path -> {"trashed_at": str, "trashed_by": str}
        "doc_paths": {},  # doc_id -> full virtual path
        "blob_clones": {},  # clone_id -> {"blob_id", "path", "created_at", "uploader", "trashed"}
        "tags": {},  # item_uid -> [color, ...]
    }


def _normalize_state(raw: dict[str, Any] | None) -> dict[str, Any]:
    base = _default_state()
    if not isinstance(raw, dict):
        return base
    for key in base:
        val = raw.get(key)
        if isinstance(val, dict):
            base[key] = copy.deepcopy(val)
    return base


async def _load_fs_slot(
    session: AsyncSession,
    workspace_id: uuid.UUID,
    *,
    create_if_missing: bool = False,
    actor: str = "system",
    for_update: bool = False,
) -> tuple[ContextSlot | None, dict[str, Any]]:
    query = select(ContextSlot).where(
        ContextSlot.workspace_id == workspace_id,
        ContextSlot.slot_key == FS_SLOT_KEY,
    )
    if for_update:
        query = query.with_for_update()
    slot = (await session.execute(query)).scalar_one_or_none()
    if slot is None:
        state = _default_state()
        if not create_if_missing:
            return None, state
        slot = ContextSlot(
            workspace_id=workspace_id,
            slot_key=FS_SLOT_KEY,
            goal="Workspace virtual filesystem directory & Finder metadata",
            current_state=state,
            namespace=FS_NAMESPACE,
            updated_by=actor,
        )
        session.add(slot)
        await session.flush()
        return slot, state
    return slot, _normalize_state(slot.current_state)


async def _save_fs_slot(
    session: AsyncSession,
    slot: ContextSlot,
    state: dict[str, Any],
    actor: str,
) -> None:
    slot.current_state = state
    slot.version = (slot.version or 1) + 1
    slot.updated_by = actor
    slot.updated_at = datetime.now(timezone.utc)
    await session.flush()


def doc_logical_path(doc: SharedDocument, doc_paths: dict[str, str]) -> str:
    override = doc_paths.get(str(doc.id))
    if override:
        return clean_fs_path(override)
    ns = (doc.namespace or "default").strip() or "default"
    parts = [p for p in doc.doc_key.split("/") if p]
    if not parts:
        return f"{ns}/{doc.id}"
    if parts[0] == ns and len(parts) > 1:
        return "/".join(parts)
    return "/".join([ns, *parts])


def blob_logical_path(blob: Blob) -> str:
    cleaned = clean_fs_path(blob.file_name)
    if not cleaned:
        return f"uploads/{blob.id}"
    if "/" in cleaned:
        return cleaned
    return f"uploads/{cleaned}"


def _ascii_slug_for_doc_path(dest_path: str, fallback_id: str | None = None) -> str:
    """Convert any Finder path into a canonical ASCII doc_key for SharedDocument."""
    segs = [s for s in clean_fs_path(dest_path).split("/") if s]
    if len(segs) > 1 and segs[0] == "default":
        segs = segs[1:]
    slug_segs: list[str] = []
    for seg in segs[:8]:
        s = re.sub(r"\.(md|markdown)$", "", seg, flags=re.IGNORECASE).lower()
        s = re.sub(r"[^a-z0-9._-]+", "-", s).strip("._-")
        if not s or not s[0].isalnum():
            short = (fallback_id or uuid.uuid4().hex)[:8].lower()
            s = f"d{short}" if not s else f"d-{s}"
        slug_segs.append(s[:63])
    candidate = "/".join(slug_segs) or f"doc-{(fallback_id or uuid.uuid4().hex)[:8]}"
    return candidate[:256]


def _is_canonical_doc_path(dest_path: str) -> tuple[bool, str]:
    """Return (is_canonical_ascii, target_doc_key) for a Finder destination path."""
    segs = [s for s in clean_fs_path(dest_path).split("/") if s]
    if not segs:
        return False, ""
    # Strip .md suffix on leaf if user typed it during inline rename
    segs[-1] = re.sub(r"\.(md|markdown)$", "", segs[-1], flags=re.IGNORECASE) or segs[-1]
    key_segs = segs[1:] if (len(segs) > 1 and segs[0] == "default") else segs
    candidate = "/".join(key_segs)
    if doc_key_violation(candidate) is None and all(_SAFE_ASCII_SEG.match(p) for p in key_segs):
        return True, candidate
    return False, candidate


async def get_fs_state(session: AsyncSession, principal: Principal) -> dict[str, Any]:
    require_permission(principal, "doc:read")
    _, state = await _load_fs_slot(session, principal.workspace.id)
    return {
        "folders": state["folders"],
        "trashed_folders": state["trashed_folders"],
        "doc_paths": state["doc_paths"],
        "blob_clones": state["blob_clones"],
        "tags": state["tags"],
    }


async def mkdir(
    session: AsyncSession,
    principal: Principal,
    path: str,
) -> dict[str, Any]:
    require_permission(principal, "doc:write")
    clean = clean_fs_path(path)
    if not clean:
        raise ApiError(400, "invalid_fs_path", "folder path cannot be empty")
    actor = principal.agent_signature
    slot, state = await _load_fs_slot(
        session, principal.workspace.id, create_if_missing=True, actor=actor, for_update=True
    )
    assert slot is not None
    now = _utcnow_iso()
    segs = clean.split("/")
    for i in range(1, len(segs) + 1):
        prefix = "/".join(segs[:i])
        state["trashed_folders"].pop(prefix, None)
        if prefix not in state["folders"]:
            state["folders"][prefix] = {"created_at": now, "created_by": actor}
    await _save_fs_slot(session, slot, state, actor)
    await append_event(
        session,
        workspace_id=principal.workspace.id,
        agent=actor,
        event_type="FS_MKDIR",
        payload={"path": clean},
    )
    await session.commit()
    return {"path": clean, "state": await get_fs_state(session, principal)}


async def set_tags(
    session: AsyncSession,
    principal: Principal,
    uid: str,
    colors: list[str],
) -> dict[str, Any]:
    require_permission(principal, "doc:write")
    cleaned_colors = [c.lower() for c in colors if c.lower() in VALID_FINDER_TAGS]
    # Deduplicate preserving order
    deduped = list(dict.fromkeys(cleaned_colors))
    actor = principal.agent_signature
    slot, state = await _load_fs_slot(
        session, principal.workspace.id, create_if_missing=True, actor=actor, for_update=True
    )
    assert slot is not None
    if deduped:
        state["tags"][uid] = deduped
    else:
        state["tags"].pop(uid, None)
    await _save_fs_slot(session, slot, state, actor)
    await session.commit()
    return {"uid": uid, "tags": deduped, "state": await get_fs_state(session, principal)}


async def _move_single_doc(
    session: AsyncSession,
    principal: Principal,
    doc: SharedDocument,
    dest_path: str,
    state: dict[str, Any],
) -> None:
    dest_clean = clean_fs_path(dest_path)
    dest_clean = re.sub(r"\.(md|markdown)$", "", dest_clean, flags=re.IGNORECASE) or dest_clean
    is_canon, target_key = _is_canonical_doc_path(dest_clean)
    doc_id_str = str(doc.id)

    if is_canon and target_key:
        if target_key != doc.doc_key and not doc.locked_by_human:
            await doc_service.rename_document(
                session,
                principal,
                doc.doc_key,
                DocumentRenameRequest(new_alias=target_key, expected_version=doc.version),
            )
            state["doc_paths"].pop(doc_id_str, None)
        elif target_key == doc.doc_key:
            state["doc_paths"].pop(doc_id_str, None)
        else:
            # Human-locked doc can still move its virtual Finder placement cleanly
            state["doc_paths"][doc_id_str] = dest_clean
    else:
        # Unicode / mixed-case / spaces path: store exact Finder path in doc_paths
        # and keep title synchronized with leaf name if user renamed the leaf.
        old_leaf = doc_logical_path(doc, state["doc_paths"]).split("/")[-1]
        new_leaf = dest_clean.split("/")[-1]
        if new_leaf and new_leaf != old_leaf and (not doc.title or doc.title == old_leaf):
            doc.title = new_leaf
        state["doc_paths"][doc_id_str] = dest_clean


async def move_items(
    session: AsyncSession,
    principal: Principal,
    moves: list[dict[str, str]],
) -> dict[str, Any]:
    """Atomically move or rename documents, blobs, clones, or entire folder subtrees.

    Each item in ``moves`` has:
      - ``uid``: ``folder:<path>`` | ``doc:<uuid>`` | ``blob:<uuid>`` | ``clone:<id>``
      - ``dest_path``: full target virtual path (including target item leaf name)
    """
    require_permission(principal, "doc:write")
    actor = principal.agent_signature
    slot, state = await _load_fs_slot(
        session, principal.workspace.id, create_if_missing=True, actor=actor, for_update=True
    )
    assert slot is not None

    docs_rows = (
        await session.execute(
            select(SharedDocument).where(
                SharedDocument.workspace_id == principal.workspace.id,
                SharedDocument.archived_at.is_(None),
            )
        )
    ).scalars().all()
    docs_by_id = {str(d.id): d for d in docs_rows}

    blobs_rows = (
        await session.execute(
            select(Blob)
            .options(defer(Blob.content))
            .where(
                Blob.workspace_id == principal.workspace.id,
                Blob.deleted_at.is_(None),
            )
        )
    ).scalars().all()
    blobs_by_id = {str(b.id): b for b in blobs_rows}

    moved_count = 0
    now = _utcnow_iso()

    for op in moves:
        uid = (op.get("uid") or "").strip()
        dest_path = clean_fs_path(op.get("dest_path") or "")
        if not uid or not dest_path:
            continue

        # Ensure parent folders exist in state["folders"] when non-root
        parent_segs = dest_path.split("/")[:-1]
        for i in range(1, len(parent_segs) + 1):
            p = "/".join(parent_segs[:i])
            if p not in state["folders"]:
                state["folders"][p] = {"created_at": now, "created_by": actor}

        if uid.startswith("doc:"):
            doc_id = uid.removeprefix("doc:")
            doc = docs_by_id.get(doc_id)
            if doc is None:
                raise NotFound("document", f"document '{doc_id}' not found")
            await _move_single_doc(session, principal, doc, dest_path, state)
            moved_count += 1

        elif uid.startswith("blob:"):
            blob_id = uid.removeprefix("blob:")
            blob = blobs_by_id.get(blob_id)
            if blob is None:
                raise NotFound("blob", f"blob '{blob_id}' not found")
            blob.file_name = dest_path[:512]
            moved_count += 1

        elif uid.startswith("clone:"):
            clone_id = uid.removeprefix("clone:")
            clone = state["blob_clones"].get(clone_id)
            if clone is None:
                raise NotFound("blob", f"clone '{clone_id}' not found")
            clone["path"] = dest_path[:512]
            moved_count += 1

        elif uid.startswith("folder:"):
            src_folder = clean_fs_path(uid.removeprefix("folder:"))
            if not src_folder or src_folder == dest_path:
                continue
            if dest_path.startswith(f"{src_folder}/"):
                raise ApiError(
                    400,
                    "invalid_folder_move",
                    "cannot move a folder into one of its own subfolders",
                )
            prefix = f"{src_folder}/"

            # 1. Move persisted folders
            updated_folders: dict[str, Any] = {}
            for f_path, meta in list(state["folders"].items()):
                if f_path == src_folder:
                    updated_folders[dest_path] = meta
                elif f_path.startswith(prefix):
                    rel = f_path[len(prefix):]
                    updated_folders[f"{dest_path}/{rel}"] = meta
                else:
                    updated_folders[f_path] = meta
            if dest_path not in updated_folders:
                updated_folders[dest_path] = {"created_at": now, "created_by": actor}
            state["folders"] = updated_folders

            # 2. Move folder color tags
            updated_tags: dict[str, Any] = {}
            for t_uid, cols in list(state["tags"].items()):
                if t_uid == f"folder:{src_folder}":
                    updated_tags[f"folder:{dest_path}"] = cols
                elif t_uid.startswith(f"folder:{prefix}"):
                    rel = t_uid[len(f"folder:{prefix}"):]
                    updated_tags[f"folder:{dest_path}/{rel}"] = cols
                else:
                    updated_tags[t_uid] = cols
            state["tags"] = updated_tags

            # 3. Move all live documents inside src_folder
            for doc in docs_rows:
                cur = doc_logical_path(doc, state["doc_paths"])
                if cur.startswith(prefix):
                    rel = cur[len(prefix):]
                    await _move_single_doc(session, principal, doc, f"{dest_path}/{rel}", state)

            # 4. Move all live blobs & clones inside src_folder
            for blob in blobs_rows:
                cur = blob_logical_path(blob)
                if cur.startswith(prefix):
                    rel = cur[len(prefix):]
                    blob.file_name = f"{dest_path}/{rel}"[:512]
            for clone in state["blob_clones"].values():
                c_path = clean_fs_path(clone.get("path") or "")
                if c_path.startswith(prefix):
                    rel = c_path[len(prefix):]
                    clone["path"] = f"{dest_path}/{rel}"[:512]

            moved_count += 1

    await _save_fs_slot(session, slot, state, actor)
    await append_event(
        session,
        workspace_id=principal.workspace.id,
        agent=actor,
        event_type="FS_MOVE",
        payload={"count": moved_count},
    )
    await session.commit()
    return {"moved": moved_count, "state": await get_fs_state(session, principal)}


async def copy_items(
    session: AsyncSession,
    principal: Principal,
    copies: list[dict[str, str]],
) -> dict[str, Any]:
    """Copy / duplicate documents, blobs (APFS zero-copy clone), or entire folders."""
    require_permission(principal, "doc:write")
    actor = principal.agent_signature
    slot, state = await _load_fs_slot(
        session, principal.workspace.id, create_if_missing=True, actor=actor, for_update=True
    )
    assert slot is not None

    docs_rows = (
        await session.execute(
            select(SharedDocument).where(
                SharedDocument.workspace_id == principal.workspace.id,
                SharedDocument.archived_at.is_(None),
            )
        )
    ).scalars().all()
    docs_by_id = {str(d.id): d for d in docs_rows}

    blobs_rows = (
        await session.execute(
            select(Blob)
            .options(defer(Blob.content))
            .where(
                Blob.workspace_id == principal.workspace.id,
                Blob.deleted_at.is_(None),
            )
        )
    ).scalars().all()
    blobs_by_id = {str(b.id): b for b in blobs_rows}

    now = _utcnow_iso()
    copied_count = 0

    async def _clone_doc(src_doc: SharedDocument, target_path: str) -> None:
        nonlocal copied_count
        is_canon, target_key = _is_canonical_doc_path(target_path)
        doc_key = target_key if (is_canon and target_key) else _ascii_slug_for_doc_path(target_path)
        # Ensure unique doc_key if taken
        existing = await session.scalar(
            select(SharedDocument.id).where(
                SharedDocument.workspace_id == principal.workspace.id,
                SharedDocument.doc_key == doc_key,
            )
        )
        if existing is not None:
            doc_key = f"{doc_key}-{uuid.uuid4().hex[:6]}"[:256]
        leaf = target_path.split("/")[-1]
        res = await doc_service.upsert_document(
            session,
            principal,
            doc_key,
            DocumentUpsertRequest(
                title=leaf or f"{src_doc.title} (Copy)",
                content=src_doc.content,
                frontmatter=copy.deepcopy(src_doc.frontmatter or {}),
                expected_version=0,
            ),
            commit=False,
        )
        if not is_canon or doc_key != target_key:
            state["doc_paths"][str(res.document.id)] = target_path
        copied_count += 1

    def _clone_blob_ref(blob_id: str, target_path: str) -> None:
        nonlocal copied_count
        clone_id = uuid.uuid4().hex[:16]
        state["blob_clones"][clone_id] = {
            "blob_id": blob_id,
            "path": target_path[:512],
            "created_at": now,
            "uploader": actor,
            "trashed": False,
        }
        copied_count += 1

    for op in copies:
        uid = (op.get("uid") or "").strip()
        dest_path = clean_fs_path(op.get("dest_path") or "")
        if not uid or not dest_path:
            continue

        if uid.startswith("doc:"):
            src = docs_by_id.get(uid.removeprefix("doc:"))
            if src is not None:
                await _clone_doc(src, dest_path)

        elif uid.startswith("blob:"):
            b_id = uid.removeprefix("blob:")
            if b_id in blobs_by_id:
                _clone_blob_ref(b_id, dest_path)

        elif uid.startswith("clone:"):
            c_info = state["blob_clones"].get(uid.removeprefix("clone:"))
            if c_info and c_info.get("blob_id") in blobs_by_id:
                _clone_blob_ref(c_info["blob_id"], dest_path)

        elif uid.startswith("folder:"):
            src_folder = clean_fs_path(uid.removeprefix("folder:"))
            if not src_folder:
                continue
            prefix = f"{src_folder}/"
            state["folders"][dest_path] = {"created_at": now, "created_by": actor}
            for f_path in list(state["folders"].keys()):
                if f_path.startswith(prefix):
                    rel = f_path[len(prefix):]
                    state["folders"][f"{dest_path}/{rel}"] = {
                        "created_at": now,
                        "created_by": actor,
                    }
            for doc in docs_rows:
                cur = doc_logical_path(doc, state["doc_paths"])
                if cur.startswith(prefix):
                    await _clone_doc(doc, f"{dest_path}/{cur[len(prefix):]}")
            for blob in blobs_rows:
                cur = blob_logical_path(blob)
                if cur.startswith(prefix):
                    _clone_blob_ref(str(blob.id), f"{dest_path}/{cur[len(prefix):]}")

    await _save_fs_slot(session, slot, state, actor)
    await session.commit()
    return {"copied": copied_count, "state": await get_fs_state(session, principal)}


async def trash_items(
    session: AsyncSession,
    principal: Principal,
    uids: list[str],
) -> dict[str, Any]:
    """Move documents, blobs, clones, or entire folder subtrees to Trash."""
    require_permission(principal, "doc:write")
    actor = principal.agent_signature
    slot, state = await _load_fs_slot(
        session, principal.workspace.id, create_if_missing=True, actor=actor, for_update=True
    )
    assert slot is not None

    docs_rows = (
        await session.execute(
            select(SharedDocument).where(
                SharedDocument.workspace_id == principal.workspace.id,
                SharedDocument.archived_at.is_(None),
            )
        )
    ).scalars().all()
    docs_by_id = {str(d.id): d for d in docs_rows}

    blobs_rows = (
        await session.execute(
            select(Blob)
            .options(defer(Blob.content))
            .where(
                Blob.workspace_id == principal.workspace.id,
                Blob.deleted_at.is_(None),
            )
        )
    ).scalars().all()
    blobs_by_id = {str(b.id): b for b in blobs_rows}

    now = _utcnow_iso()
    trashed = 0

    for uid in uids:
        if uid.startswith("doc:"):
            doc = docs_by_id.get(uid.removeprefix("doc:"))
            if doc is not None:
                await doc_service.archive_document(
                    session,
                    principal,
                    doc.doc_key,
                    DocumentArchiveRequest(reason="Moved to Finder Trash"),
                )
                trashed += 1

        elif uid.startswith("blob:"):
            b_id = uid.removeprefix("blob:")
            if b_id in blobs_by_id:
                await blob_service.delete_blob(
                    session, principal, b_id, force=True, reason="Moved to Finder Trash"
                )
                trashed += 1

        elif uid.startswith("clone:"):
            c_id = uid.removeprefix("clone:")
            if c_id in state["blob_clones"]:
                state["blob_clones"][c_id]["trashed"] = True
                trashed += 1

        elif uid.startswith("folder:"):
            folder = clean_fs_path(uid.removeprefix("folder:"))
            if not folder:
                continue
            prefix = f"{folder}/"
            for f_path in list(state["folders"].keys()):
                if f_path == folder or f_path.startswith(prefix):
                    state["folders"].pop(f_path, None)
                    state["trashed_folders"][f_path] = {"trashed_at": now, "trashed_by": actor}
            if folder not in state["trashed_folders"]:
                state["trashed_folders"][folder] = {"trashed_at": now, "trashed_by": actor}

            for doc in docs_rows:
                cur = doc_logical_path(doc, state["doc_paths"])
                if cur.startswith(prefix):
                    await doc_service.archive_document(
                        session,
                        principal,
                        doc.doc_key,
                        DocumentArchiveRequest(reason=f"Folder '{folder}' moved to Trash"),
                    )
            for blob in blobs_rows:
                cur = blob_logical_path(blob)
                if cur.startswith(prefix):
                    await blob_service.delete_blob(
                        session,
                        principal,
                        str(blob.id),
                        force=True,
                        reason=f"Folder '{folder}' moved to Trash",
                    )
            for clone in state["blob_clones"].values():
                c_path = clean_fs_path(clone.get("path") or "")
                if c_path.startswith(prefix):
                    clone["trashed"] = True
            trashed += 1

    # Reload slot for_update after sub-service commits to persist state cleanly
    slot_after, merged_state = await _load_fs_slot(
        session, principal.workspace.id, create_if_missing=True, actor=actor, for_update=True
    )
    assert slot_after is not None
    merged_state["folders"] = state["folders"]
    merged_state["trashed_folders"] = state["trashed_folders"]
    merged_state["blob_clones"] = state["blob_clones"]
    await _save_fs_slot(session, slot_after, merged_state, actor)
    await session.commit()
    return {"trashed": trashed, "state": await get_fs_state(session, principal)}


async def restore_items(
    session: AsyncSession,
    principal: Principal,
    uids: list[str],
) -> dict[str, Any]:
    """Put Back trashed documents, blobs, clones, or folders."""
    require_permission(principal, "doc:write")
    actor = principal.agent_signature
    _, state = await _load_fs_slot(
        session, principal.workspace.id, create_if_missing=True, actor=actor
    )

    arch_docs = (
        await session.execute(
            select(SharedDocument).where(
                SharedDocument.workspace_id == principal.workspace.id,
                SharedDocument.archived_at.is_not(None),
            )
        )
    ).scalars().all()
    docs_by_id = {str(d.id): d for d in arch_docs}

    now = _utcnow_iso()
    restored = 0

    for uid in uids:
        if uid.startswith("trash-doc:") or uid.startswith("doc:"):
            doc_id = uid.split(":", 1)[1]
            doc = docs_by_id.get(doc_id)
            if doc is not None:
                await doc_service.restore_document(
                    session,
                    principal,
                    doc.doc_key,
                    DocumentArchiveRequest(reason="Put back from Finder Trash"),
                )
                restored += 1

        elif uid.startswith("trash-blob:") or uid.startswith("blob:"):
            b_id = uid.split(":", 1)[1]
            await blob_service.restore_blob(session, principal, b_id)
            restored += 1

        elif uid.startswith("trash-clone:") or uid.startswith("clone:"):
            c_id = uid.split(":", 1)[1]
            if c_id in state["blob_clones"]:
                state["blob_clones"][c_id]["trashed"] = False
                restored += 1

        elif uid.startswith("trash-folder:") or uid.startswith("folder:"):
            folder = clean_fs_path(uid.split(":", 1)[1])
            prefix = f"{folder}/"
            for f_path in list(state["trashed_folders"].keys()):
                if f_path == folder or f_path.startswith(prefix):
                    state["trashed_folders"].pop(f_path, None)
                    state["folders"][f_path] = {"created_at": now, "created_by": actor}
            for doc in arch_docs:
                cur = doc_logical_path(doc, state["doc_paths"])
                if cur.startswith(prefix):
                    await doc_service.restore_document(
                        session,
                        principal,
                        doc.doc_key,
                        DocumentArchiveRequest(reason=f"Restored folder '{folder}'"),
                    )
            restored += 1

    slot_after, merged = await _load_fs_slot(
        session, principal.workspace.id, create_if_missing=True, actor=actor, for_update=True
    )
    assert slot_after is not None
    merged["folders"] = state["folders"]
    merged["trashed_folders"] = state["trashed_folders"]
    merged["blob_clones"] = state["blob_clones"]
    await _save_fs_slot(session, slot_after, merged, actor)
    await session.commit()
    return {"restored": restored, "state": await get_fs_state(session, principal)}


async def empty_trash(
    session: AsyncSession,
    principal: Principal,
) -> dict[str, Any]:
    """Empty Finder Trash: purge archived docs (when allowed) and clear trashed folders/clones."""
    require_permission(principal, "doc:write")
    actor = principal.agent_signature
    arch_docs = (
        await session.execute(
            select(SharedDocument).where(
                SharedDocument.workspace_id == principal.workspace.id,
                SharedDocument.archived_at.is_not(None),
            )
        )
    ).scalars().all()

    purged = 0
    for doc in arch_docs:
        try:
            await doc_service.purge_document(
                session,
                principal,
                doc.doc_key,
                DocumentPurgeRequest(reason="Empty Finder Trash", confirm=doc.doc_key),
            )
            purged += 1
        except Exception:
            # Skip locked/protected system docs without failing the rest of Empty Trash.
            continue

    slot, state = await _load_fs_slot(
        session, principal.workspace.id, create_if_missing=True, actor=actor, for_update=True
    )
    assert slot is not None
    state["trashed_folders"] = {}
    state["blob_clones"] = {
        k: v for k, v in state["blob_clones"].items() if not v.get("trashed")
    }
    await _save_fs_slot(session, slot, state, actor)
    await session.commit()
    return {"purged": purged, "state": await get_fs_state(session, principal)}


def _pack_zip_bytes(entries: list[tuple[str, bytes]]) -> bytes:
    buf = io.BytesIO()
    seen: set[str] = set()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for arcname, payload in entries:
            clean_arc = arcname.strip("/") or "item"
            final_arc = clean_arc
            counter = 2
            while final_arc in seen:
                if "." in clean_arc.split("/")[-1]:
                    stem, ext = clean_arc.rsplit(".", 1)
                    final_arc = f"{stem} ({counter}).{ext}"
                else:
                    final_arc = f"{clean_arc} ({counter})"
                counter += 1
            seen.add(final_arc)
            zf.writestr(final_arc, payload)
    return buf.getvalue()


async def build_zip_archive(
    session: AsyncSession,
    principal: Principal,
    uids: list[str],
    base_folder: str = "",
) -> tuple[str, bytes]:
    """Build a .zip archive of selected documents, blobs, clones, or folders."""
    require_permission(principal, "doc:read")
    _, state = await _load_fs_slot(session, principal.workspace.id)

    docs_rows = (
        await session.execute(
            select(SharedDocument)
            .options(defer(SharedDocument.embedding))
            .where(
                SharedDocument.workspace_id == principal.workspace.id,
                SharedDocument.archived_at.is_(None),
            )
        )
    ).scalars().all()
    docs_by_id = {str(d.id): d for d in docs_rows}

    blobs_rows = (
        await session.execute(
            select(Blob).where(
                Blob.workspace_id == principal.workspace.id,
                Blob.deleted_at.is_(None),
            )
        )
    ).scalars().all()
    blobs_by_id = {str(b.id): b for b in blobs_rows}

    base_clean = clean_fs_path(base_folder)
    base_prefix = f"{base_clean}/" if base_clean else ""

    def _rel(full_path: str) -> str:
        if base_prefix and full_path.startswith(base_prefix):
            return full_path[len(base_prefix):]
        return full_path

    raw_entries: list[tuple[str, bytes]] = []

    for uid in uids:
        if uid.startswith("doc:"):
            doc = docs_by_id.get(uid.removeprefix("doc:"))
            if doc is not None:
                p = _rel(doc_logical_path(doc, state["doc_paths"]))
                arc = p if p.lower().endswith(".md") else f"{p}.md"
                raw_entries.append((arc, (doc.content or "").encode("utf-8")))

        elif uid.startswith("blob:"):
            blob = blobs_by_id.get(uid.removeprefix("blob:"))
            if blob is not None and blob.content is not None:
                raw_entries.append((_rel(blob_logical_path(blob)), bytes(blob.content)))

        elif uid.startswith("clone:"):
            c_info = state["blob_clones"].get(uid.removeprefix("clone:"))
            if c_info and not c_info.get("trashed"):
                blob = blobs_by_id.get(c_info.get("blob_id") or "")
                if blob is not None and blob.content is not None:
                    raw_entries.append((_rel(clean_fs_path(c_info["path"])), bytes(blob.content)))

        elif uid.startswith("folder:"):
            folder = clean_fs_path(uid.removeprefix("folder:"))
            prefix = f"{folder}/"
            folder_leaf = folder.split("/")[-1] if folder else "workspace"
            for doc in docs_rows:
                cur = doc_logical_path(doc, state["doc_paths"])
                if not folder or cur.startswith(prefix):
                    rel_in = cur[len(prefix):] if folder else cur
                    arc = f"{folder_leaf}/{rel_in}"
                    if not arc.lower().endswith(".md"):
                        arc = f"{arc}.md"
                    raw_entries.append((arc, (doc.content or "").encode("utf-8")))
            for blob in blobs_rows:
                cur = blob_logical_path(blob)
                if blob.content is not None and (not folder or cur.startswith(prefix)):
                    rel_in = cur[len(prefix):] if folder else cur
                    raw_entries.append((f"{folder_leaf}/{rel_in}", bytes(blob.content)))
            for c_info in state["blob_clones"].values():
                if c_info.get("trashed"):
                    continue
                cur = clean_fs_path(c_info.get("path") or "")
                blob = blobs_by_id.get(c_info.get("blob_id") or "")
                in_scope = not folder or cur.startswith(prefix)
                if blob is not None and blob.content is not None and in_scope:
                    rel_in = cur[len(prefix):] if folder else cur
                    raw_entries.append((f"{folder_leaf}/{rel_in}", bytes(blob.content)))

    archive_name = "veynod-files.zip"
    if len(uids) == 1 and uids[0].startswith("folder:"):
        leaf = clean_fs_path(uids[0].removeprefix("folder:")).split("/")[-1] or "workspace"
        archive_name = f"{leaf}.zip"

    zip_bytes = await asyncio.to_thread(_pack_zip_bytes, raw_entries)
    return archive_name, zip_bytes
