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
