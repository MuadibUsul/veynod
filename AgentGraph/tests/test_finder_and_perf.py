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
