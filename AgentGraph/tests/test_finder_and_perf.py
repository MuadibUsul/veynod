"""Regression tests for Finder file-system routes, export index predicates, and nerve WS auth."""

from __future__ import annotations

import pytest

from app.api.admin_routes import router as admin_router
from app.api.ws_nerve_routes import ws_nerve
from app.services import exports


def test_export_workspace_predicate_uses_uuid_array_index() -> None:
    """Exports must compare UUID columns against uuid[] so Postgres uses B-tree indexes."""
    source = " ".join(str(c) for c in exports._table_rows.__code__.co_consts)
    assert "ANY(CAST(:workspaces AS uuid[]))" in source
    assert "CAST(t.workspace_id AS text)" not in source


def test_admin_finder_routes_are_mounted() -> None:
    routes = {
        (method, getattr(route, "path_format", getattr(route, "path", "")))
        for route in admin_router.routes
        for method in getattr(route, "methods", set())
    }
    expected = [
        ("POST", "/v1/admin/workspaces/{workspace_id}/documents/{doc_key}/archive"),
        ("POST", "/v1/admin/workspaces/{workspace_id}/documents/{doc_key}/restore"),
        ("POST", "/v1/admin/workspaces/{workspace_id}/documents/{doc_key}/rename"),
        ("POST", "/v1/admin/workspaces/{workspace_id}/documents/{doc_key}/purge"),
        ("GET", "/v1/admin/workspaces/{workspace_id}/blobs"),
        ("POST", "/v1/admin/workspaces/{workspace_id}/blobs"),
        ("GET", "/v1/admin/workspaces/{workspace_id}/blobs/{blob_id}"),
        ("DELETE", "/v1/admin/workspaces/{workspace_id}/blobs/{blob_id}"),
        ("POST", "/v1/admin/workspaces/{workspace_id}/blobs/{blob_id}/restore"),
        ("POST", "/v1/admin/workspaces/{workspace_id}/namespaces"),
    ]
    for item in expected:
        assert item in routes, f"missing Finder admin route: {item}"


@pytest.mark.asyncio
async def test_ws_nerve_unauthenticated_accepts_then_closes_with_4401() -> None:
    events: list[tuple[str, int | None]] = []

    class DummyWS:
        headers: dict[str, str] = {}

        async def accept(self) -> None:
            events.append(("accept", None))

        async def close(self, code: int = 1000, reason: str = "") -> None:
            events.append(("close", code))

    await ws_nerve(DummyWS())  # type: ignore[arg-type]
    assert events == [("accept", None), ("close", 4001)]


@pytest.mark.asyncio
async def test_mcp_list_tools_caches_full_catalog() -> None:
    """tools/list must return the full tool catalog and reuse the cached list."""
    from app.mcp_server.server import mcp

    first = await mcp.list_tools()
    second = await mcp.list_tools()
    assert len(first) >= 114
    assert first is second


def test_export_row_hashing_offloaded_to_thread() -> None:
    """Per-table row hashing must run via asyncio.to_thread, not block the event loop."""
    import inspect

    src = inspect.getsource(exports._run_export)
    assert "asyncio.to_thread(\n                _hash_table_rows" in src
    assert "asyncio.to_thread(_pack_archive)" in src


def test_uvicorn_keepalive_exceeds_caddy_keepalive() -> None:
    """Uvicorn keep-alive must exceed Caddy's upstream keepalive to avoid 502 RSTs."""
    import re
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    dockerfile = (root / "deploy" / "Dockerfile.api").read_text("utf-8")
    caddyfile = (root / "deploy" / "proxy" / "Caddyfile").read_text("utf-8")
    uv_match = re.search(r'"--timeout-keep-alive",\s*"(\d+)"', dockerfile)
    caddy_match = re.search(r"keepalive\s+(\d+)s", caddyfile)
    assert uv_match is not None, "Dockerfile.api must set --timeout-keep-alive"
    assert caddy_match is not None, "Caddyfile must set upstream keepalive"
    assert int(uv_match.group(1)) > int(caddy_match.group(1))


def test_filesystem_routes_and_zip_archive_semantics() -> None:
    """Server-backed virtual filesystem routes, path sanitizer, Unicode support, and zip packing."""
    import io
    import zipfile

    from app.api.fs_routes import admin_router as fs_admin_router
    from app.api.fs_routes import router as fs_router
    from app.errors import ApiError
    from app.main import _CSP
    from app.services import filesystem

    assert "frame-src 'self' blob:" in _CSP
    assert "media-src 'self' data: blob:" in _CSP

    fs_paths = {
        (m, getattr(r, "path_format", getattr(r, "path", "")))
        for r in fs_router.routes
        for m in getattr(r, "methods", set())
    }
    for method, route_path in [
        ("GET", "/v1/fs/state"),
        ("POST", "/v1/fs/mkdir"),
        ("POST", "/v1/fs/move"),
        ("POST", "/v1/fs/copy"),
        ("POST", "/v1/fs/trash"),
        ("POST", "/v1/fs/restore"),
        ("POST", "/v1/fs/empty-trash"),
        ("POST", "/v1/fs/tag"),
        ("POST", "/v1/fs/zip"),
    ]:
        assert (method, route_path) in fs_paths

    admin_fs_paths = {
        (m, getattr(r, "path_format", getattr(r, "path", "")))
        for r in fs_admin_router.routes
        for m in getattr(r, "methods", set())
    }
    assert ("POST", "/v1/admin/workspaces/{workspace_id}/fs/move") in admin_fs_paths
    assert ("POST", "/v1/admin/workspaces/{workspace_id}/fs/zip") in admin_fs_paths

    assert filesystem.clean_fs_path("/default/产品设计/原型 v2/") == "default/产品设计/原型 v2"
    with pytest.raises(ApiError):
        filesystem.clean_fs_path("default/../secret")

    canon_ok, key = filesystem._is_canonical_doc_path("default/specs/v2/auth.md")
    assert canon_ok is True and key == "specs/v2/auth"
    canon_zh, _ = filesystem._is_canonical_doc_path("default/产品设计/需求文档.md")
    assert canon_zh is False

    raw_zip = filesystem._pack_zip_bytes(
        [("specs/auth.md", b"# Auth\n"), ("specs/auth.md", b"# Auth Copy\n")]
    )
    with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zf:
        assert sorted(zf.namelist()) == ["specs/auth (2).md", "specs/auth.md"]


@pytest.mark.asyncio
async def test_ws_nerve_catches_revoked_token_api_error_and_sends_4001(monkeypatch) -> None:
    """Revoked tokens raise ApiError in resolve_principal; ws_nerve must still close with 4001."""
    from app.api import ws_nerve_routes
    from app.errors import ApiError

    async def fake_resolve(*_args, **_kwargs):
        raise ApiError(401, "token_revoked", "this token was revoked")

    monkeypatch.setattr(ws_nerve_routes, "resolve_principal", fake_resolve)
    events: list[tuple[str, int | None]] = []

    class RevokedWS:
        headers = {"authorization": "Bearer agt_revoked_test_token"}

        async def accept(self) -> None:
            events.append(("accept", None))

        async def close(self, code: int = 1000, reason: str = "") -> None:
            events.append(("close", code))

    await ws_nerve_routes.ws_nerve(RevokedWS())  # type: ignore[arg-type]
    assert events == [("accept", None), ("close", 4001)]


def test_list_blobs_and_documents_defer_heavy_columns() -> None:
    """Listing blobs and documents must defer LargeBinary/Text/Vector columns."""
    import inspect

    from app.services import blobs, documents

    blob_src = inspect.getsource(blobs.list_blobs)
    assert "defer(Blob.content)" in blob_src

    doc_src = inspect.getsource(documents.list_documents)
    census_src = inspect.getsource(documents._census_page)
    assert "defer(SharedDocument.content)" in doc_src
    assert "defer(SharedDocument.embedding)" in doc_src
    assert "defer(SharedDocument.content)" in census_src
    assert "defer(SharedDocument.embedding)" in census_src


