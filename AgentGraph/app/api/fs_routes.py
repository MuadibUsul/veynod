"""Virtual file-system REST endpoints (session/principal & admin workspace mirrors)."""

from __future__ import annotations

import uuid
from urllib.parse import quote

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app import services
from app.auth import Principal, get_principal, principal_for_admin, require_admin
from app.database import get_db
from app.services import filesystem, operator_privacy

router = APIRouter(prefix="/v1/fs", tags=["filesystem"])

admin_router = APIRouter(
    prefix="/v1/admin",
    tags=["Human Commander"],
    dependencies=[Depends(require_admin), Depends(operator_privacy.admin_guard)],
)


class MkdirRequest(BaseModel):
    path: str = Field(min_length=1, max_length=512)


class MoveOp(BaseModel):
    uid: str = Field(min_length=3, max_length=600)
    dest_path: str = Field(min_length=1, max_length=512)


class MoveBatchRequest(BaseModel):
    moves: list[MoveOp] = Field(default_factory=list, max_length=500)


class CopyBatchRequest(BaseModel):
    copies: list[MoveOp] = Field(default_factory=list, max_length=500)


class UidBatchRequest(BaseModel):
    uids: list[str] = Field(default_factory=list, max_length=500)


class TagRequest(BaseModel):
    uid: str = Field(min_length=3, max_length=600)
    colors: list[str] = Field(default_factory=list, max_length=7)


class ZipExportRequest(BaseModel):
    uids: list[str] = Field(default_factory=list, max_length=500)
    base_folder: str = Field(default="", max_length=512)


def _zip_response(filename: str, payload: bytes) -> Response:
    encoded = quote(filename, safe="")
    return Response(
        content=payload,
        media_type="application/zip",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded}",
            "Cache-Control": "no-store",
        },
    )


# ------------------------------------------------------------------ /v1/fs/*


@router.get("/state", summary="Read workspace directory tree metadata, clones, and Finder tags")
async def get_fs_state(
    principal: Principal = Depends(get_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    return await filesystem.get_fs_state(session, principal)


@router.post("/mkdir", status_code=201, summary="Create a persistent directory path")
async def fs_mkdir(
    body: MkdirRequest,
    principal: Principal = Depends(get_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    return await filesystem.mkdir(session, principal, body.path)


@router.post("/move", summary="Move or rename documents, blobs, or entire folder subtrees")
async def fs_move(
    body: MoveBatchRequest,
    principal: Principal = Depends(get_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    return await filesystem.move_items(
        session, principal, [m.model_dump() for m in body.moves]
    )


@router.post("/copy", summary="Copy / duplicate documents, blobs (CoW clone), or folders")
async def fs_copy(
    body: CopyBatchRequest,
    principal: Principal = Depends(get_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    return await filesystem.copy_items(
        session, principal, [c.model_dump() for c in body.copies]
    )


@router.post("/trash", summary="Move files or entire folder subtrees to Finder Trash")
async def fs_trash(
    body: UidBatchRequest,
    principal: Principal = Depends(get_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    return await filesystem.trash_items(session, principal, body.uids)


@router.post("/restore", summary="Put back trashed files or folders")
async def fs_restore(
    body: UidBatchRequest,
    principal: Principal = Depends(get_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    return await filesystem.restore_items(session, principal, body.uids)


@router.post("/empty-trash", summary="Permanently empty Finder Trash")
async def fs_empty_trash(
    principal: Principal = Depends(get_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    return await filesystem.empty_trash(session, principal)


@router.post("/tag", summary="Assign macOS Finder color tags to a file or folder")
async def fs_tag(
    body: TagRequest,
    principal: Principal = Depends(get_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    return await filesystem.set_tags(session, principal, body.uid, body.colors)


@router.post("/zip", summary="Download selected files or folders as a .zip archive")
async def fs_zip(
    body: ZipExportRequest,
    principal: Principal = Depends(get_principal),
    session: AsyncSession = Depends(get_db),
) -> Response:
    name, data = await filesystem.build_zip_archive(
        session, principal, body.uids, body.base_folder
    )
    return _zip_response(name, data)


# ------------------------------------ /v1/admin/workspaces/{workspace_id}/fs/*


@admin_router.get("/workspaces/{workspace_id}/fs/state")
async def admin_get_fs_state(
    workspace_id: uuid.UUID,
    session: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await services.get_workspace(session, workspace_id)
    return await filesystem.get_fs_state(session, principal_for_admin(workspace))


@admin_router.post("/workspaces/{workspace_id}/fs/mkdir", status_code=201)
async def admin_fs_mkdir(
    workspace_id: uuid.UUID,
    body: MkdirRequest,
    session: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await services.get_workspace(session, workspace_id)
    return await filesystem.mkdir(session, principal_for_admin(workspace), body.path)


@admin_router.post("/workspaces/{workspace_id}/fs/move")
async def admin_fs_move(
    workspace_id: uuid.UUID,
    body: MoveBatchRequest,
    session: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await services.get_workspace(session, workspace_id)
    return await filesystem.move_items(
        session,
        principal_for_admin(workspace),
        [m.model_dump() for m in body.moves],
    )


@admin_router.post("/workspaces/{workspace_id}/fs/copy")
async def admin_fs_copy(
    workspace_id: uuid.UUID,
    body: CopyBatchRequest,
    session: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await services.get_workspace(session, workspace_id)
    return await filesystem.copy_items(
        session,
        principal_for_admin(workspace),
        [c.model_dump() for c in body.copies],
    )


@admin_router.post("/workspaces/{workspace_id}/fs/trash")
async def admin_fs_trash(
    workspace_id: uuid.UUID,
    body: UidBatchRequest,
    session: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await services.get_workspace(session, workspace_id)
    return await filesystem.trash_items(
        session, principal_for_admin(workspace), body.uids
    )


@admin_router.post("/workspaces/{workspace_id}/fs/restore")
async def admin_fs_restore(
    workspace_id: uuid.UUID,
    body: UidBatchRequest,
    session: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await services.get_workspace(session, workspace_id)
    return await filesystem.restore_items(
        session, principal_for_admin(workspace), body.uids
    )


@admin_router.post("/workspaces/{workspace_id}/fs/empty-trash")
async def admin_fs_empty_trash(
    workspace_id: uuid.UUID,
    session: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await services.get_workspace(session, workspace_id)
    return await filesystem.empty_trash(session, principal_for_admin(workspace))


@admin_router.post("/workspaces/{workspace_id}/fs/tag")
async def admin_fs_tag(
    workspace_id: uuid.UUID,
    body: TagRequest,
    session: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await services.get_workspace(session, workspace_id)
    return await filesystem.set_tags(
        session, principal_for_admin(workspace), body.uid, body.colors
    )


@admin_router.post("/workspaces/{workspace_id}/fs/zip")
async def admin_fs_zip(
    workspace_id: uuid.UUID,
    body: ZipExportRequest,
    session: AsyncSession = Depends(get_db),
) -> Response:
    workspace = await services.get_workspace(session, workspace_id)
    name, data = await filesystem.build_zip_archive(
        session, principal_for_admin(workspace), body.uids, body.base_folder
    )
    return _zip_response(name, data)
