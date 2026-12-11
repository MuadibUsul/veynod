"""Veynod FastAPI gateway: REST, admin API, MCP mount, health."""

from __future__ import annotations

import asyncio
import gzip
import hashlib
import hmac
import logging
import mimetypes
import re
import time
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    PlainTextResponse,
    RedirectResponse,
    Response,
)
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.exc import TimeoutError as SQLAlchemyTimeoutError
from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import capabilities
from app.api.admin_routes import router as admin_router
from app.api.agent_run_page import router as agent_run_page_router
from app.api.agent_run_routes import router as agent_run_router
from app.api.auth_routes import router as auth_router
from app.api.billing_routes import human_billing_router, webhook_router
from app.api.blob_routes import router as blob_router
from app.api.code_page import router as code_page_router
from app.api.code_routes import router as code_router
from app.api.deploy_routes import router as deploy_router
from app.api.event_admin_routes import router as event_admin_router
from app.api.federation_arena_routes import admin_router as federation_arena_admin_router
from app.api.federation_arena_routes import router as federation_arena_router
from app.api.federation_routes import admin_router as federation_admin_router
from app.api.federation_routes import router as federation_router
from app.api.fs_routes import admin_router as fs_admin_router
from app.api.fs_routes import router as fs_router
from app.api.human_routes import router as human_router
from app.api.inbox_stream import router as inbox_stream_router
from app.api.oauth_routes import router as oauth_router
from app.api.org_routes import router as org_router
from app.api.project_page import router as project_page_router
from app.api.project_routes import router as project_router
from app.api.public_docs import router as public_docs_router
from app.api.public_docs import zh_router as public_docs_zh_router
from app.api.share_routes import public_router as share_public_router
from app.api.share_routes import router as share_router
from app.api.stream_routes import admin_router as admin_stream_router
from app.api.stream_routes import router as stream_router
from app.api.v1_routes import router as v1_router
from app.api.wellknown_routes import router as wellknown_router
from app.api.ws_nerve_routes import router as nerve_router
from app.collaboration_page import render_collaboration_page
from app.concurrency import ConcurrencyLimitMiddleware, DatabaseAdmissionMiddleware
from app.config import get_settings
from app.database import apply_schema, check_database, engine
from app.engine.embeddings import close_embedding_provider, configured_embedding_model
from app.errors import ApiError, error_body
from app.events import event_bus
from app.integration_pages import (
    INTEGRATIONS,
    render_integration_page,
    render_integrations_hub,
)
from app.legal_pages import render_legal_page
from app.mcp_server.server import create_http_app, mcp
from app.middleware import RequestContextMiddleware
from app.pricing_page import render_pricing_page
from app.protocol_middleware import ProtocolMiddleware
from app.root_page import ROOT_PRIMITIVES, render_root_page
from app.seo_geo import llms_full, llms_index, mcp_reference
from app.services.external_actions import external_action_loop
from app.services.indexer import index_worker_loop
from app.services.reaper import lease_reaper_loop
from app.services.situation import MetricsMiddleware
from app.services.webhooks import webhook_delivery_loop
from app.versioning import BASELINE_VERSION, LATEST_VERSION
from app.vs_pages import COMPARISONS, render_vs_hub, render_vs_page

settings = get_settings()
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)

# Public origin used in search metadata. Deliberately fixed: a misconfigured
# deployment must not publish a localhost or staging canonical URL.
SEO_SITE_URL = "https://veynod.com"
OG_IMAGE_PATH = Path(__file__).resolve().parent / "static" / "og.png"
FAVICON_PATH = Path(__file__).resolve().parent / "static" / "favicon.svg"
FAVICON_ICO_PATH = Path(__file__).resolve().parent / "static" / "favicon.ico"
APPLE_TOUCH_ICON_PATH = Path(__file__).resolve().parent / "static" / "apple-touch-icon.png"

_PUBLIC_DASHBOARD_ASSETS = (
    "/dashboard/favicon.ico",
    "/dashboard/icon.png",
    "/dashboard/icon.svg",
    "/dashboard/apple-icon.png",
)


def _is_public_dashboard_asset(path: str) -> bool:
    return path.startswith("/dashboard/_next/static/") or path in _PUBLIC_DASHBOARD_ASSETS


def _is_private_path(path: str) -> bool:
    """Customer, operator and protocol surfaces that must never be indexed."""
    if _is_public_dashboard_asset(path):
        return False
    return (
        path == "/dashboard"
        or path.startswith("/dashboard/")
        or path == "/v1"
        or (path.startswith("/v1/") and path != "/v1/agent-docs")
        or path == "/mcp"
        or path.startswith("/mcp/")
        or path == "/s"
        or path.startswith("/s/")
        or path in {"/api-reference", "/openapi.json", "/healthz", "/readyz", "/redoc"}
    )

logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("agentgraph")

mcp_http_app = create_http_app() if settings.mcp_enabled else None


@asynccontextmanager
async def lifespan(app: FastAPI):
    if settings.is_production:
        token = settings.admin_token or ""
        weak = token in {
            "change-me-in-production",
            "dev-admin-token-change-me",
            "agentgraph-dev-admin",
        }
        if len(token) < 32 or weak:
            raise RuntimeError(
                "production ADMIN_TOKEN must be at least 32 random characters"
            )
    if settings.auto_init_db:
        await apply_schema()
        # One-time, idempotent: constitution + namespace readme stubs (AG-OB-02).
        from app.database import async_session_factory
        from app.services.onboarding import backfill_all_workspaces

        async with async_session_factory() as session:
            scaffolded = await backfill_all_workspaces(session)
        if scaffolded:
            logger.info("scaffolded conventions for %s workspace(s)", scaffolded)
    # Release discipline: record this build once and announce it everywhere.
    from app.services.releases import record_release

    try:
        await record_release(list(ROOT_PRIMITIVES))
    except Exception:  # noqa: BLE001 - announcing must not stop the service
        logger.exception("could not record the release")
    # Every active agent token is in the directory (memory seed spec, R-03).
    from app.services.directory import backfill_auto

    try:
        filled = await backfill_auto()
        if filled:
            logger.info("added %s token(s) to the agent directory (source=auto)", filled)
    except Exception:  # noqa: BLE001 - the directory backfill must not stop the service
        logger.exception("could not backfill the agent directory")
    await event_bus.start()
    # Every loop runs in this process because the computers' nerve sockets
    # live here: the scheduler and the dispatcher deliver placements on them,
    # and the reaper closes the ones that stopped answering.
    from app.services.nerve_hub import nerve_reaper_loop
    from app.services.scheduler import nerve_dispatch_loop

    reaper_task = asyncio.create_task(
        lease_reaper_loop(), name="agentgraph-lease-reaper"
    )
    nerve_task = asyncio.create_task(nerve_reaper_loop(), name="agentgraph-nerve-reaper")
    dispatch_task = asyncio.create_task(nerve_dispatch_loop(), name="agentgraph-nerve-dispatch")
    webhook_task = asyncio.create_task(
        webhook_delivery_loop(), name="agentgraph-webhook-dispatcher"
    )
    action_task = asyncio.create_task(
        external_action_loop(), name="agentgraph-external-action-dispatcher"
    )
    index_task = asyncio.create_task(index_worker_loop(), name="agentgraph-index-worker")
    from app.services.access_log import flush as flush_access_log
    from app.services.access_log import flush_loop as access_log_loop
    from app.services.backups import backup_scheduler_loop
    from app.services.blobs import blob_gc_loop
    from app.services.deploys import deploy_loop
    from app.services.incidents import incident_check_loop
    from app.services.mailer import mail_worker_loop
    from app.services.presence import presence_loop
    from app.services.scheduler import kick_loop, scheduler_loop
    from app.services.situation import evaluation_loop as situation_evaluation_loop
    from app.services.situation import flush as flush_metrics
    from app.services.situation import situation_loop
    from app.services.token_budget import flush as flush_token_usage
    from app.services.token_budget import flush_loop as token_usage_loop

    background = [
        asyncio.create_task(access_log_loop(), name="agentgraph-access-log"),
        asyncio.create_task(token_usage_loop(), name="agentgraph-token-usage"),
        asyncio.create_task(situation_loop(), name="agentgraph-metrics"),
        asyncio.create_task(situation_evaluation_loop(), name="agentgraph-situation"),
        asyncio.create_task(mail_worker_loop(), name="agentgraph-mailer"),
        asyncio.create_task(incident_check_loop(), name="agentgraph-incident-sla"),
        asyncio.create_task(blob_gc_loop(), name="agentgraph-blob-gc"),
        asyncio.create_task(presence_loop(), name="agentgraph-presence"),
        asyncio.create_task(scheduler_loop(), name="agentgraph-scheduler"),
        asyncio.create_task(kick_loop(), name="agentgraph-scheduler-kicked"),
        asyncio.create_task(deploy_loop(), name="agentgraph-deploys"),
    ]
    if settings.federation_enabled:
        from app.services.federation.delegations import delivery_loop as federation_delivery

        background.append(asyncio.create_task(
            federation_delivery(), name="agentgraph-federation-delivery"))
    if settings.diagram_reconcile_enabled:
        from app.services.diagram_reconcile import reconcile_loop

        background.append(asyncio.create_task(
            reconcile_loop(settings.diagram_reconcile_interval_seconds),
            name="agentgraph-diagram-reconcile"))
    if settings.code_projection_enabled:
        from app.services.code_engine import code_projection_loop

        background.append(
            asyncio.create_task(
                code_projection_loop(), name="agentgraph-code-projection"
            )
        )
    if settings.event_dispatch_enabled:
        from app.services.event_dispatch import event_dispatch_loop

        background.append(
            asyncio.create_task(
                event_dispatch_loop(), name="agentgraph-event-dispatch"
            )
        )
    elif settings.code_projection_event_enabled:
        from app.services.code_engine import code_projection_event_loop

        background.append(
            asyncio.create_task(
                code_projection_event_loop(), name="agentgraph-code-events"
            )
        )
    if settings.agent_runtime_projection_enabled:
        from app.services.agent_runtime import agent_run_projection_loop

        background.append(
            asyncio.create_task(
                agent_run_projection_loop(), name="agentgraph-runtime-projection"
            )
        )
    if settings.backup_dir and settings.backup_scheduler_enabled:
        background.append(
            asyncio.create_task(backup_scheduler_loop(), name="agentgraph-backups")
        )
    if settings.environment != "test":
        async def _warm_blob_caches() -> None:
            await asyncio.sleep(2.0)
            with suppress(Exception):
                key = f"llms_full:{settings.app_version}"
                if _get_blob(key, 3600.0) is None:
                    async with _llms_full_lock:
                        if _get_blob(key, 3600.0) is None:
                            tools = await mcp.list_tools()
                            await asyncio.to_thread(
                                lambda: _store_blob(
                                    key,
                                    llms_full(settings.app_version) + "\n" + mcp_reference(tools),
                                )
                            )

        background.append(
            asyncio.create_task(_warm_blob_caches(), name="agentgraph-warm-blobs")
        )
    try:
        if settings.mcp_enabled:
            async with mcp.session_manager.run():
                logger.info(
                    "Veynod %s ready (embedding=%s, mcp=/mcp)",
                    settings.app_version,
                    settings.embedding_provider,
                )
                yield
        else:
            yield
    finally:
        tasks = (reaper_task, nerve_task, dispatch_task, webhook_task, action_task, index_task,
                 *background)
        for task in tasks:
            task.cancel()
        for task in tasks:
            with suppress(asyncio.CancelledError):
                await task
        with suppress(Exception):
            await flush_access_log()
        with suppress(Exception):
            await flush_token_usage()
        with suppress(Exception):
            await flush_metrics()
        await event_bus.stop()
        await close_embedding_provider()
        await engine.dispose()


app = FastAPI(
    title="Veynod — Shared Blackboard & MCP Control Plane for AI Agent Teams",
    version=settings.app_version,
    description=(
        "A multi-agent shared workspace with TTL task leases, progressive "
        "L0/L1/L2 handoffs, human sovereignty locks, session-batch undo, and "
        "PostgreSQL LISTEN/NOTIFY realtime updates. REST and MCP share one "
        "capability-scoped service layer."
    ),
    lifespan=lifespan,
    # /docs is the public documentation site; Swagger UI lives at /api-reference.
    docs_url=(
        "/api-reference"
        if settings.docs_enabled and not settings.docs_require_auth
        else None
    ),
    redoc_url=(
        "/redoc"
        if settings.docs_enabled and not settings.docs_require_auth
        else None
    ),
    openapi_url=(
        "/openapi.json"
        if settings.docs_enabled and not settings.docs_require_auth
        else None
    ),
)

_CSP = (
    "default-src 'self'; base-uri 'self'; object-src 'none'; "
    "frame-ancestors 'none'; form-action 'self'; "
    "script-src 'self' 'unsafe-inline' https://accounts.google.com "
    "https://www.gstatic.com https://cdn.jsdelivr.net "
    "https://cdn.paddle.com https://sandbox-cdn.paddle.com "
    "https://public.profitwell.com; "
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net "
    "https://fonts.googleapis.com https://accounts.google.com "
    "https://cdn.paddle.com https://sandbox-cdn.paddle.com; "
    "font-src 'self' https://fonts.gstatic.com data:; "
    "img-src 'self' data: blob: https:; "
    "media-src 'self' data: blob:; "
    "connect-src 'self' https://accounts.google.com "
    "https://oauth2.googleapis.com https://*.paddle.com https://*.profitwell.com; "
    "frame-src 'self' blob: https://accounts.google.com https://*.paddle.com "
    "https://*.profitwell.com"
)


class SecurityHeadersMiddleware:
    """Pure-ASGI replacement for BaseHTTPMiddleware security/cache headers."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        req_headers = Headers(scope=scope)
        host = (req_headers.get("host") or "").split(":", 1)[0].lower()
        path = scope.get("path", "")
        raw_qs = scope.get("query_string", b"").decode("latin-1")

        if host == "www.veynod.com":
            target = f"{SEO_SITE_URL}{path}" + (f"?{raw_qs}" if raw_qs else "")
            resp = RedirectResponse(target, status_code=301)
            await resp(scope, receive, send)
            return

        if path.startswith("/docs") and ("lang=zh" in raw_qs):
            from urllib.parse import parse_qs

            if parse_qs(raw_qs).get("lang") == ["zh"]:
                rest = path.removeprefix("/docs").strip("/")
                resp = RedirectResponse(
                    f"/zh/docs/{rest + '/' if rest else ''}", status_code=301
                )
                await resp(scope, receive, send)
                return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                status = int(message["status"])
                hdrs = MutableHeaders(scope=message)
                hdrs.setdefault("Content-Security-Policy", _CSP)
                hdrs.setdefault("X-Frame-Options", "DENY")
                hdrs.setdefault("X-Content-Type-Options", "nosniff")
                hdrs.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
                hdrs.setdefault(
                    "Permissions-Policy", "geolocation=(), microphone=(), camera=()"
                )
                if settings.is_production:
                    hdrs.setdefault(
                        "Strict-Transport-Security",
                        "max-age=31536000; includeSubDomains",
                    )
                ctype = hdrs.get("content-type", "")
                if _is_private_path(path):
                    hdrs.setdefault("X-Robots-Tag", "noindex, nofollow")
                elif (
                    (path.startswith("/docs") or path.startswith("/zh/docs"))
                    and status == 200
                    and ctype.startswith("text/html")
                ):
                    prefix = "/zh/docs/" if path.startswith("/zh/") else "/docs/"
                    slug = path.removeprefix("/zh").removeprefix("/docs").strip("/")
                    canonical = f"{SEO_SITE_URL}{prefix}{slug + '/' if slug else ''}"
                    hdrs.setdefault("Link", f'<{canonical}>; rel="canonical"')

                if path.startswith("/dashboard/_next/static/"):
                    hdrs.setdefault(
                        "Cache-Control", "public, max-age=31536000, immutable"
                    )
                elif path in _PUBLIC_DASHBOARD_ASSETS:
                    hdrs.setdefault("Cache-Control", "public, max-age=0, must-revalidate")
                elif path.startswith("/dashboard/") or path == "/dashboard":
                    hdrs.setdefault(
                        "Cache-Control", "no-cache, max-age=0, must-revalidate"
                    )
                elif (
                    path in {"/", "/zh", "/zh/", "/docs"}
                    or path.startswith("/docs/")
                    or path.startswith("/zh/docs")
                ):
                    if ctype.startswith("application/json"):
                        hdrs.setdefault("Cache-Control", "no-store")
                    else:
                        hdrs.setdefault(
                            "Cache-Control", "public, max-age=0, must-revalidate"
                        )
                elif path.startswith("/v1/") or path.startswith("/mcp"):
                    hdrs.setdefault("Cache-Control", "no-store")
            await send(message)

        await self.app(scope, receive, send_with_headers)


# Innermost: only writes every other layer accepted wait for a database slot.
app.add_middleware(DatabaseAdmissionMiddleware)
# Next: count in-flight requests per token only for authenticated calls.
app.add_middleware(ConcurrencyLimitMiddleware)
app.add_middleware(MetricsMiddleware)
app.add_middleware(RequestContextMiddleware)
# Inside CORS so protocol errors (unsupported_api_version) still carry CORS headers.
app.add_middleware(ProtocolMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Request-ID", "Veynod-Version", "Veynod-Build",
                    "AgentGraph-Version", "AgentGraph-Build",
                    "Idempotent-Replayed", "Retry-After"],
)
app.add_middleware(SecurityHeadersMiddleware)

app.include_router(blob_router)
app.include_router(fs_router)
app.include_router(share_router)
app.include_router(v1_router)
app.include_router(code_router)
app.include_router(agent_run_router)
app.include_router(project_router)
app.include_router(deploy_router)
app.include_router(federation_router)
app.include_router(federation_admin_router)
app.include_router(federation_arena_router)
app.include_router(federation_arena_admin_router)
app.include_router(auth_router)
app.include_router(webhook_router)
app.include_router(human_billing_router)
app.include_router(human_router)
app.include_router(org_router)
app.include_router(stream_router)
app.include_router(inbox_stream_router)
app.include_router(nerve_router)
app.include_router(admin_router)
app.include_router(fs_admin_router)
app.include_router(event_admin_router)
app.include_router(admin_stream_router)
app.include_router(wellknown_router)
app.include_router(oauth_router)
if mcp_http_app is not None:
    # Trailing slash is the canonical endpoint: /mcp/
    app.mount("/mcp", mcp_http_app, name="mcp")

app.include_router(code_page_router)
app.include_router(agent_run_page_router)
app.include_router(project_page_router)

_COMPRESSIBLE_PREFIXES = (
    "text/",
    "application/javascript",
    "application/json",
    "application/xml",
    "image/svg+xml",
)


class MemoryStaticFiles:
    """In-memory pre-gzipped static file server for dashboard/docs exports (~4.2 MB)."""

    def __init__(self, directory: Path, *, html: bool = True) -> None:
        self.root = directory.resolve()
        self.html = html
        self._cache: dict[str, tuple[int, int, bytes, bytes | None, str, str]] = {}

    def _load(self, target: Path) -> tuple[bytes, bytes | None, str, str]:
        key = str(target)
        st = target.stat()
        cached = self._cache.get(key)
        if cached is not None and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
            return cached[2], cached[3], cached[4], cached[5]
        raw = target.read_bytes()
        ctype, _ = mimetypes.guess_type(target.name)
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype = f"{ctype}; charset=utf-8"
        etag = f'"{hashlib.sha256(raw).hexdigest()[:24]}"'
        gz: bytes | None = None
        if len(raw) >= 512 and ctype.startswith(_COMPRESSIBLE_PREFIXES):
            compressed = gzip.compress(raw, compresslevel=6)
            if len(compressed) < len(raw):
                gz = compressed
        self._cache[key] = (st.st_mtime_ns, st.st_size, raw, gz, ctype, etag)
        return raw, gz, ctype, etag

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return
        method = scope.get("method", "GET").upper()
        if method not in ("GET", "HEAD"):
            resp = PlainTextResponse("Method Not Allowed", status_code=405)
            await resp(scope, receive, send)
            return
        root_path = scope.get("root_path", "")
        full_path = scope.get("path", "")
        rel = (
            full_path[len(root_path):].lstrip("/")
            if full_path.startswith(root_path)
            else full_path.lstrip("/")
        )
        try:
            candidate = (self.root / rel).resolve()
            candidate.relative_to(self.root)
        except Exception:
            raise StarletteHTTPException(status_code=404) from None

        status_code = 200
        if candidate.is_dir():
            if self.html:
                index_file = candidate / "index.html"
                if index_file.is_file():
                    if not full_path.endswith("/"):
                        qs = scope.get("query_string", b"").decode("latin-1")
                        loc = full_path + "/" + (f"?{qs}" if qs else "")
                        await RedirectResponse(url=loc, status_code=307)(scope, receive, send)
                        return
                    candidate = index_file
                else:
                    raise StarletteHTTPException(status_code=404)
            else:
                raise StarletteHTTPException(status_code=404)
        elif not candidate.is_file():
            not_found = self.root / "404.html"
            if self.html and not_found.is_file():
                candidate = not_found
                status_code = 404
            else:
                raise StarletteHTTPException(status_code=404)

        raw, gz, ctype, etag = self._load(candidate)
        req_headers = Headers(scope=scope)
        headers: dict[str, str] = {"ETag": etag, "Vary": "Accept-Encoding"}
        if status_code == 200 and etag in req_headers.get("if-none-match", ""):
            await Response(status_code=304, headers=headers)(scope, receive, send)
            return
        use_gz = gz is not None and "gzip" in req_headers.get("accept-encoding", "").lower()
        payload = gz if use_gz else raw
        assert payload is not None
        if use_gz:
            headers["Content-Encoding"] = "gzip"
        headers["Content-Length"] = str(len(payload))
        body = b"" if method == "HEAD" else payload
        await Response(content=body, status_code=status_code, media_type=ctype, headers=headers)(
            scope, receive, send
        )


dashboard_dir = Path(__file__).resolve().parent.parent / "dashboard" / "out"
if dashboard_dir.is_dir():
    app.mount(
        "/dashboard",
        MemoryStaticFiles(dashboard_dir, html=True),
        name="dashboard",
    )
# Public documentation site (no login). The Next.js export renders it at
# /docs; without a console build the API serves the same content as plain HTML.
docs_site_dir = dashboard_dir / "docs"
if docs_site_dir.is_dir():
    @app.api_route("/docs", methods=["GET", "HEAD"], include_in_schema=False)
    async def docs_redirect() -> RedirectResponse:
        return RedirectResponse(url="/docs/", status_code=308)

    app.mount("/docs", MemoryStaticFiles(docs_site_dir, html=True), name="docs")
else:
    app.include_router(public_docs_router)

# Chinese docs: the same Next.js pages exported under /zh/docs, served with the
# document language set, so crawlers index them as Chinese pages.
zh_docs_dir = dashboard_dir / "zh" / "docs"
_ZH_DOCS_SLUG = re.compile(r"[a-z0-9-]+")
_zh_docs_cache: dict[str, tuple[int, int, str]] = {}


def _zh_docs_html(target: Path) -> str:
    key = str(target)
    st = target.stat()
    cached = _zh_docs_cache.get(key)
    if cached is None or cached[0] != st.st_mtime_ns or cached[1] != st.st_size:
        html = target.read_text(encoding="utf-8")
        rendered = html.replace(
            '<html lang="en"', '<html lang="zh-CN" data-fixed-lang="zh"', 1)
        _zh_docs_cache[key] = (st.st_mtime_ns, st.st_size, rendered)
        return rendered
    return cached[2]


if docs_site_dir.is_dir() and zh_docs_dir.is_dir():
    @app.api_route("/zh/docs", methods=["GET", "HEAD"], include_in_schema=False)
    async def zh_docs_redirect() -> RedirectResponse:
        return RedirectResponse(url="/zh/docs/", status_code=308)

    @app.api_route("/zh/docs/{slug:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def zh_docs_page(slug: str) -> Response:
        clean = slug.strip("/")
        if clean and not _ZH_DOCS_SLUG.fullmatch(clean):
            raise StarletteHTTPException(status_code=404)
        target = zh_docs_dir / clean / "index.html" if clean else zh_docs_dir / "index.html"
        if not target.is_file():
            raise StarletteHTTPException(status_code=404)
        if clean and not slug.endswith("/"):
            return RedirectResponse(url=f"/zh/docs/{clean}/", status_code=308)
        return HTMLResponse(_zh_docs_html(target))
else:
    app.include_router(public_docs_zh_router)
app.include_router(share_public_router)


def _sitemap_lastmod() -> str:
    """Last content change we can prove: the generated docs build stamp."""
    candidates = (
        docs_site_dir / "index.html",
        Path(__file__).resolve().parent / "templates" / "root.html",
    )
    for candidate in candidates:
        try:
            stamp = candidate.stat().st_mtime
        except OSError:
            continue
        return datetime.fromtimestamp(stamp, tz=timezone.utc).date().isoformat()
    return datetime.now(tz=timezone.utc).date().isoformat()


@app.api_route("/robots.txt", methods=["GET", "HEAD"], include_in_schema=False)
async def robots_txt() -> PlainTextResponse:
    rules = (
        "Allow: /\n"
        "Allow: /zh/\n"
        "Allow: /docs/\n"
        "Allow: /demo/\n"
        "Allow: /v1/agent-docs\n"
        "Allow: /llms.txt\n"
        "Allow: /llms-full.txt\n"
        "Allow: /dashboard/_next/static/\n"
        "Allow: /dashboard/favicon.ico\n"
        "Allow: /dashboard/icon.png\n"
        "Allow: /dashboard/icon.svg\n"
        "Allow: /dashboard/apple-icon.png\n"
        "Disallow: /dashboard/\n"
        "Disallow: /s/\n"
        "Disallow: /v1/\n"
        "Disallow: /mcp/\n"
        "Disallow: /api-reference\n"
        "Disallow: /openapi.json\n"
        "Disallow: /healthz\n"
        "Disallow: /readyz\n"
    )
    body = (
        "User-agent: *\n"
        + rules + "\n"
        + "".join(
            f"User-agent: {agent}\n{rules}\n"
            for agent in ("Googlebot", "Google-Extended", "GPTBot", "OAI-SearchBot",
                          "ClaudeBot", "PerplexityBot")
        )
        + f"Sitemap: {SEO_SITE_URL}/sitemap.xml\n"
    )
    return PlainTextResponse(body, headers={"Cache-Control": "public, max-age=3600"})


_blob_cache: dict[str, tuple[float, bytes, bytes, str]] = {}
_llms_full_lock = asyncio.Lock()


def _serve_cached_blob(
    request: Request,
    blob: tuple[bytes, bytes, str],
    media_type: str,
    cache_control: str,
) -> Response:
    raw, gz, etag = blob
    headers = {
        "ETag": etag,
        "Cache-Control": cache_control,
        "Vary": "Accept-Encoding",
    }
    if etag in request.headers.get("if-none-match", ""):
        return Response(status_code=304, headers=headers)
    use_gz = "gzip" in request.headers.get("accept-encoding", "").lower() and len(gz) < len(raw)
    payload = gz if use_gz else raw
    if use_gz:
        headers["Content-Encoding"] = "gzip"
    headers["Content-Length"] = str(len(payload))
    body = b"" if request.method.upper() == "HEAD" else payload
    return Response(content=body, media_type=media_type, headers=headers)


def _store_blob(key: str, text_body: str) -> tuple[bytes, bytes, str]:
    raw = text_body.encode("utf-8")
    gz = gzip.compress(raw, compresslevel=6)
    etag = '"' + hashlib.sha256(raw).hexdigest()[:24] + '"'
    _blob_cache[key] = (time.monotonic(), raw, gz, etag)
    return raw, gz, etag


def _get_blob(key: str, ttl: float) -> tuple[bytes, bytes, str] | None:
    hit = _blob_cache.get(key)
    if hit and time.monotonic() - hit[0] < ttl:
        return hit[1], hit[2], hit[3]
    return None


@app.api_route("/sitemap.xml", methods=["GET", "HEAD"], include_in_schema=False)
async def sitemap_xml(request: Request) -> Response:
    use_cache = settings.environment != "test"
    if use_cache:
        cached = _get_blob("sitemap", 300.0)
        if cached is not None:
            return _serve_cached_blob(request, cached, "application/xml", "public, max-age=300")
    from app.docs_site import NAV

    lastmod = _sitemap_lastmod()
    # Every page that exists in both languages lists both, each with the pair.
    pairs: list[tuple[str, str]] = [
        ("/", "/zh/"),
        ("/docs/", "/zh/docs/"),
        ("/vs/", "/zh/vs/"),
        ("/agent-collaboration/", "/zh/agent-collaboration/"),
        ("/integrations/", "/zh/integrations/"),
        ("/terms/", "/zh/terms/"),
        ("/privacy/", "/zh/privacy/"),
        ("/refunds/", "/zh/refunds/"),
        ("/pricing/", "/zh/pricing/"),
    ]
    for item in COMPARISONS:
        pairs.append((f"/vs/{item.slug}/", f"/zh/vs/{item.slug}/"))
    for item in INTEGRATIONS:
        pairs.append((f"/integrations/{item.slug}/", f"/zh/integrations/{item.slug}/"))
    for _group_id, _group_title, pages in NAV:
        for slug, _page_title in pages:
            # The docs home renders the introduction; /docs/introduction/ 404s.
            if slug != "introduction":
                pairs.append((f"/docs/{slug}/", f"/zh/docs/{slug}/"))
    singles = ["/demo/", "/v1/agent-docs", "/llms.txt", "/llms-full.txt"]

    def alternates(en: str, zh: str) -> str:
        return (
            f'<xhtml:link rel="alternate" hreflang="en" href="{SEO_SITE_URL}{en}"/>'
            f'<xhtml:link rel="alternate" hreflang="zh" href="{SEO_SITE_URL}{zh}"/>'
            f'<xhtml:link rel="alternate" hreflang="zh-Hans" href="{SEO_SITE_URL}{zh}"/>'
            f'<xhtml:link rel="alternate" hreflang="x-default" href="{SEO_SITE_URL}{en}"/>'
        )

    entries: list[str] = []
    for en, zh in pairs:
        links = alternates(en, zh)
        for page_path in (en, zh):
            entries.append(f"<url><loc>{SEO_SITE_URL}{page_path}</loc>"
                           f"<lastmod>{lastmod}</lastmod>{links}</url>")
    entries += [f"<url><loc>{SEO_SITE_URL}{page_path}</loc><lastmod>{lastmod}</lastmod></url>"
                for page_path in singles]
    body = "\n".join(
        [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" '
            'xmlns:xhtml="http://www.w3.org/1999/xhtml">',
            *entries,
            "</urlset>",
            "",
        ]
    )
    if use_cache:
        blob = _store_blob("sitemap", body)
        return _serve_cached_blob(request, blob, "application/xml", "public, max-age=300")
    return Response(
        content=body,
        media_type="application/xml",
        headers={"Cache-Control": "public, max-age=300"},
    )


@app.api_route("/llms.txt", methods=["GET", "HEAD"], include_in_schema=False)
async def llms_txt(request: Request) -> Response:
    key = f"llms:{settings.app_version}"
    blob = _get_blob(key, 3600.0) or _store_blob(key, llms_index(settings.app_version))
    return _serve_cached_blob(request, blob, "text/plain; charset=utf-8", "public, max-age=3600")


@app.api_route("/llms-full.txt", methods=["GET", "HEAD"], include_in_schema=False)
async def llms_full_txt(request: Request) -> Response:
    key = f"llms_full:{settings.app_version}"
    blob = _get_blob(key, 3600.0)
    if blob is None:
        async with _llms_full_lock:
            blob = _get_blob(key, 3600.0)
            if blob is None:
                tools = await mcp.list_tools()

                def _build_full() -> tuple[bytes, bytes, str]:
                    full_text = llms_full(settings.app_version) + "\n" + mcp_reference(tools)
                    return _store_blob(key, full_text)

                blob = await asyncio.to_thread(_build_full)
    return _serve_cached_blob(request, blob, "text/plain; charset=utf-8", "public, max-age=3600")


@app.api_route("/og.png", methods=["GET", "HEAD"], include_in_schema=False)
async def og_image() -> FileResponse:
    return FileResponse(
        OG_IMAGE_PATH,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=0, must-revalidate"},
    )


@app.api_route("/favicon.ico", methods=["GET", "HEAD"], include_in_schema=False)
async def favicon_ico() -> FileResponse:
    return FileResponse(
        FAVICON_ICO_PATH,
        media_type="image/x-icon",
        headers={"Cache-Control": "public, max-age=0, must-revalidate"},
    )


@app.api_route("/favicon.svg", methods=["GET", "HEAD"], include_in_schema=False)
async def favicon() -> FileResponse:
    return FileResponse(
        FAVICON_PATH,
        media_type="image/svg+xml",
        headers={"Cache-Control": "public, max-age=0, must-revalidate"},
    )


@app.api_route("/favicon.png", methods=["GET", "HEAD"], include_in_schema=False)
async def favicon_png() -> FileResponse:
    return FileResponse(
        APPLE_TOUCH_ICON_PATH,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=0, must-revalidate"},
    )


@app.api_route("/apple-touch-icon.png", methods=["GET", "HEAD"], include_in_schema=False)
async def apple_touch_icon() -> FileResponse:
    return FileResponse(
        APPLE_TOUCH_ICON_PATH,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=0, must-revalidate"},
    )


@app.api_route("/.well-known/security.txt", methods=["GET", "HEAD"], include_in_schema=False)
async def security_txt() -> PlainTextResponse:
    return PlainTextResponse(
        "Contact: https://github.com/veynod/veynod/security/advisories/new\n"
        "Expires: 2027-11-28T00:00:00.000Z\n"
        "Preferred-Languages: en, zh\n"
        f"Canonical: {SEO_SITE_URL}/.well-known/security.txt\n",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.api_route("/site.webmanifest", methods=["GET", "HEAD"], include_in_schema=False)
async def web_manifest() -> JSONResponse:
    return JSONResponse(
        {
            "name": "Veynod",
            "short_name": "Veynod",
            "description": "Shared blackboard and MCP control plane for AI agent teams.",
            "start_url": "/",
            "display": "standalone",
            "background_color": "#fafafa",
            "theme_color": "#7856ff",
            "icons": [
                {"src": "/apple-touch-icon.png", "sizes": "180x180", "type": "image/png"},
                {"src": "/dashboard/icon.png", "sizes": "512x512", "type": "image/png"},
            ],
        },
        media_type="application/manifest+json",
        headers={"Cache-Control": "public, max-age=0, must-revalidate"},
    )


_NOT_FOUND = {
    "en": ("Page not found", "This page does not exist or has moved.", "/", "Home",
           "/docs/", "Docs"),
    "zh": ("页面不存在", "这个页面不存在，或已经移动。", "/zh/", "首页", "/zh/docs/", "文档"),
}
_NOT_FOUND_HTML = (
    '<!doctype html><html lang="{html_lang}"><head><meta charset="utf-8">'
    '<meta name="viewport" content="width=device-width, initial-scale=1">'
    '<meta name="robots" content="noindex"><title>{title} · Veynod</title>'
    '<link rel="icon" href="/favicon.svg?v=20261206" type="image/svg+xml" sizes="any">'
    '<link rel="icon" href="/favicon.ico?v=20261206" sizes="48x48">'
    "<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;"
    "background:radial-gradient(60% 40% at 50% 0%,rgba(120,86,255,.12),transparent 70%),#fafafa;"
    'color:#1f2023;font:16px/1.6 Inter,system-ui,-apple-system,'
    '"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}}'
    "main{{max-width:28rem;padding:32px;text-align:center;background:#fff;"
    "border:1px solid #eaeaea;border-radius:16px}}"
    "h1{{font-size:28px;font-weight:600;margin:0 0 8px}}p{{color:rgba(0,0,0,.64);margin:0 0 24px}}"
    "a{{color:#7856ff;font-weight:500;margin:0 10px;text-decoration:none}}"
    "a:hover{{text-decoration:underline}}</style></head><body><main><h1>{title}</h1>"
    '<p>{body}</p><nav><a href="{home}">{home_label}</a><a href="{docs}">{docs_label}</a>'
    "</nav></main></body></html>"
)


def _not_found_page(request: Request) -> HTMLResponse | None:
    """People who follow a broken link get a page, not a JSON error body."""
    path = request.url.path
    if "text/html" not in request.headers.get("accept", "") or path.startswith(
            ("/v1", "/mcp", "/s/", "/.well-known/agentgraph")):
        return None
    lang = "zh" if path.startswith("/zh") else "en"
    title, body, home, home_label, docs, docs_label = _NOT_FOUND[lang]
    return HTMLResponse(
        _NOT_FOUND_HTML.format(html_lang="zh-CN" if lang == "zh" else "en", title=title,
                               body=body, home=home, home_label=home_label, docs=docs,
                               docs_label=docs_label),
        status_code=404,
        headers={"X-Robots-Tag": "noindex", "Cache-Control": "no-store"},
    )


@app.exception_handler(ApiError)
async def api_error_handler(request: Request, exc: ApiError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content=exc.body(),
        headers=exc.headers,
    )


@app.exception_handler(RequestValidationError)
async def validation_error_handler(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    details = [
        {
            "loc": list(error.get("loc", ())),
            "msg": error.get("msg", "invalid value"),
            "type": error.get("type", "value_error"),
        }
        for error in exc.errors()
    ]
    return JSONResponse(
        status_code=422,
        content=error_body(
            "validation_error", "request validation failed", 422, details=details
        ),
    )


@app.exception_handler(StarletteHTTPException)
async def http_error_handler(
    request: Request, exc: StarletteHTTPException
) -> JSONResponse:
    message = str(exc.detail) if exc.detail else "HTTP error"
    code = "not_found" if exc.status_code == 404 else "http_error"
    headers = getattr(exc, "headers", None) or {}
    if exc.status_code == 404:
        page = _not_found_page(request)
        if page is not None:
            return page
    return JSONResponse(
        status_code=exc.status_code,
        content=error_body(code, message, exc.status_code, headers=headers),
        headers=headers,
    )


@app.exception_handler(SQLAlchemyTimeoutError)
async def overload_handler(request: Request, exc: SQLAlchemyTimeoutError) -> JSONResponse:
    """Connection pool exhausted: a distinguishable, retryable 503 (AG-ST-06)."""
    logger.warning("database pool exhausted on %s", request.url.path)
    headers = {"Retry-After": "1"}
    return JSONResponse(
        status_code=503,
        content=error_body(
            "overloaded",
            "the server is at capacity; retry after the indicated delay",
            503,
            details={"retry_after_ms": 1000},
            headers=headers,
        ),
        headers=headers,
    )


@app.exception_handler(SQLAlchemyError)
async def database_error_handler(
    request: Request, exc: SQLAlchemyError
) -> JSONResponse:
    from app.state_machines import from_database_error

    refused = from_database_error(exc)
    if refused is not None:
        # A trigger refused the change: the request is wrong, not the database.
        return JSONResponse(status_code=refused.status_code, content=refused.body())
    logger.exception("database error")
    return JSONResponse(
        status_code=503,
        content=error_body(
            "database_unavailable", "database operation failed", 503,
            headers={"Retry-After": "2"},
        ),
        headers={"Retry-After": "2"},
    )


@app.exception_handler(Exception)
async def unhandled_error_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.exception("unhandled error")
    return JSONResponse(
        status_code=500,
        content=error_body("internal_error", "internal server error", 500),
    )


_docs_security = HTTPBasic(auto_error=False)


def _require_docs_auth(
    credentials: HTTPBasicCredentials | None = Depends(_docs_security),
) -> None:
    if not settings.docs_require_auth:
        return
    admin = settings.admin_token
    if (
        not admin
        or credentials is None
        or not hmac.compare_digest(credentials.password, admin)
    ):
        raise HTTPException(
            status_code=401,
            detail="API docs require the admin token (HTTP Basic password)",
            headers={"WWW-Authenticate": 'Basic realm="Veynod docs"'},
        )


if settings.docs_enabled and settings.docs_require_auth:

    @app.get("/openapi.json", include_in_schema=False)
    async def protected_openapi(
        _: None = Depends(_require_docs_auth),
    ) -> JSONResponse:
        return JSONResponse(app.openapi())

    @app.get("/api-reference", include_in_schema=False)
    async def protected_docs(
        _: None = Depends(_require_docs_auth),
    ) -> HTMLResponse:
        return get_swagger_ui_html(
            openapi_url="/openapi.json",
            title=f"{settings.app_name} API docs",
        )


_release_cache: dict[str, Any] = {}


async def _current_release() -> dict[str, Any] | None:
    """The recorded release of this build (cached; it changes only on deploy)."""
    if "value" not in _release_cache:
        from app.services.releases import current

        try:
            value = await current()
        except Exception:  # noqa: BLE001 - the root page never fails on this
            return None
        if value is None or value["version"] != settings.app_version:
            return value
        _release_cache["value"] = value
    return _release_cache["value"]


# Search engines, link previews and AI crawlers always get the HTML page, whatever
# they send as Accept: the JSON descriptor is for agents that ask for it.
_CRAWLER_UA = re.compile(
    r"googlebot|google-inspectiontool|adsbot-google|mediapartners-google|bingbot|msnbot|"
    r"adidxbot|slurp|duckduckbot|baiduspider|yandex|sogou|exabot|applebot|"
    r"facebookexternalhit|facebot|twitterbot|linkedinbot|slackbot|discordbot|telegrambot|"
    r"whatsapp|ahrefsbot|semrushbot|mj12bot|dotbot|gptbot|oai-searchbot|chatgpt-user|"
    r"claudebot|claude-searchbot|anthropic-ai|perplexitybot",
    re.IGNORECASE,
)
_ROOT_VARY = "Accept, Accept-Encoding, User-Agent"


def _is_crawler(request: Request) -> bool:
    return bool(_CRAWLER_UA.search(request.headers.get("user-agent", "")))


# The landing pages only change on deploy: render once, then answer revalidations
# with 304. A short TTL still picks up a new release record without a restart.
_page_cache: dict[str, tuple[float, bytes, bytes, str]] = {}
_PAGE_TTL_SECONDS = 300.0


def _cached_page(lang: str) -> tuple[bytes, bytes, str] | None:
    hit = _page_cache.get(lang)
    if hit and time.monotonic() - hit[0] < _PAGE_TTL_SECONDS:
        return hit[1], hit[2], hit[3]
    return None


def _store_page(lang: str, html: str) -> tuple[bytes, bytes, str]:
    raw = html.encode("utf-8")
    gz = gzip.compress(raw, compresslevel=6)
    etag = '"' + hashlib.sha256(raw).hexdigest()[:24] + '"'
    _page_cache[lang] = (time.monotonic(), raw, gz, etag)
    return raw, gz, etag


def _html_page(
    request: Request, page: tuple[bytes, bytes, str], headers: dict[str, str]
) -> Response:
    raw, gz, etag = page
    headers = {**headers, "ETag": etag, "Cache-Control": "public, max-age=0, must-revalidate"}
    if etag in request.headers.get("if-none-match", ""):
        return Response(status_code=304, headers=headers)
    use_gz = "gzip" in request.headers.get("accept-encoding", "").lower() and len(gz) < len(raw)
    payload = gz if use_gz else raw
    if use_gz:
        headers["Content-Encoding"] = "gzip"
    headers["Content-Length"] = str(len(payload))
    body = b"" if request.method.upper() == "HEAD" else payload
    return Response(content=body, media_type="text/html; charset=utf-8", headers=headers)


async def _root_descriptor() -> dict[str, Any]:
    return {
        "name": settings.app_name,
        "version": settings.app_version,
        "docs": "/docs/",
        "api_reference": "/api-reference" if settings.docs_enabled else None,
        "health": "/healthz",
        "rest": "/v1",
        "mcp": "/mcp/" if settings.mcp_enabled else None,
        "dashboard": "/dashboard/" if dashboard_dir.is_dir() else None,
        "agent_docs": "/v1/agent-docs",
        "first_call": "get_orientation",
        "primitives": list(ROOT_PRIMITIVES),
        "api_versions": {"default": BASELINE_VERSION, "latest": LATEST_VERSION},
        "release": await _current_release(),
        "changelog": {"namespace": "system", "doc_key": "system/changelog"},
        "capabilities": capabilities.describe(app),
    }


@app.api_route("/", methods=["GET", "HEAD"], include_in_schema=False)
async def root(request: Request) -> Any:
    headers = {"Vary": _ROOT_VARY, "Link": f'<{SEO_SITE_URL}/>; rel="canonical"'}
    if not _is_crawler(request) and (
        request.query_params.get("format", "").lower() == "json"
        or _wants_json(request.headers.get("accept", ""))
    ):
        headers["Cache-Control"] = "no-store"
        headers["X-Robots-Tag"] = "noindex, noarchive"
        return JSONResponse(await _root_descriptor(), headers=headers)
    page = _cached_page("en") or _store_page(
        "en", render_root_page(await _root_descriptor(), lang="en"))
    return _html_page(request, page, headers)


def _wants_json(accept: str) -> bool:
    """Only an explicit, higher-weighted JSON request selects the machine descriptor.

    A wildcard, a browser Accept header, or an equal-weight `application/json,
    text/html` header must keep the full HTML landing page: Googlebot sends
    `*/*`, and a cache that stored the JSON for that request would hide the
    page from search. JSON therefore wins only when it is named explicitly and
    outranks every HTML-ish alternative, as in `application/json,text/html;q=0.9`;
    a tie keeps the HTML page. `?format=json` remains the explicit escape hatch.
    """
    json_quality = 0.0
    html_quality = 0.0
    for item in accept.split(","):
        media, *params = item.strip().lower().split(";")
        media = media.strip()
        quality = 1.0
        for param in params:
            name, _, value = param.strip().partition("=")
            if name == "q":
                try:
                    quality = float(value)
                except ValueError:
                    quality = 0.0
        if media == "application/json":
            json_quality = max(json_quality, quality)
        elif media in ("text/html", "text/*", "*/*", "application/*"):
            html_quality = max(html_quality, quality)
    return json_quality > 0 and json_quality > html_quality


@app.api_route("/zh", methods=["GET", "HEAD"], include_in_schema=False)
async def zh_redirect() -> RedirectResponse:
    # One address per page: /zh served the same page as /zh/.
    return RedirectResponse(url="/zh/", status_code=308)


@app.api_route("/zh/", methods=["GET", "HEAD"], include_in_schema=False)
async def root_zh(request: Request) -> Response:
    # The showcase only needs the public descriptor fields; no private state.
    page = _cached_page("zh")
    if page is None:
        descriptor = {
            "name": settings.app_name, "version": settings.app_version,
            "rest": "/v1", "mcp": "/mcp/" if settings.mcp_enabled else None,
            "health": "/healthz", "agent_docs": "/v1/agent-docs",
            "first_call": "get_orientation", "primitives": list(ROOT_PRIMITIVES),
            "dashboard": "/dashboard/" if dashboard_dir.is_dir() else None,
        }
        page = _store_page("zh", render_root_page(descriptor, lang="zh"))
    return _html_page(request, page, {"Vary": "Accept, Accept-Encoding",
                                      "Link": f'<{SEO_SITE_URL}/zh/>; rel="canonical"'})


def _serve_vs(request: Request, lang: str, slug: str | None = None) -> Response:
    has_console = dashboard_dir.is_dir()
    key = f"vs:{lang}:{slug or 'hub'}:{int(has_console)}"
    page = _cached_page(key)
    if page is None:
        rendered = (
            render_vs_hub(lang=lang, has_console=has_console)
            if slug is None
            else render_vs_page(slug, lang=lang, has_console=has_console)
        )
        if rendered is None:
            return _not_found_page(request) or HTMLResponse("Not found", status_code=404)
        page = _store_page(key, rendered)
    prefix = "/zh/vs" if lang == "zh" else "/vs"
    canonical = f"{SEO_SITE_URL}{prefix}/{slug}/" if slug else f"{SEO_SITE_URL}{prefix}/"
    return _html_page(
        request,
        page,
        {"Vary": "Accept, Accept-Encoding", "Link": f'<{canonical}>; rel="canonical"'},
    )


@app.api_route("/vs", methods=["GET", "HEAD"], include_in_schema=False)
async def vs_hub_redirect() -> RedirectResponse:
    return RedirectResponse(url="/vs/", status_code=308)


@app.api_route("/vs/", methods=["GET", "HEAD"], include_in_schema=False)
async def vs_hub_en(request: Request) -> Response:
    return _serve_vs(request, "en")


@app.api_route("/zh/vs", methods=["GET", "HEAD"], include_in_schema=False)
async def vs_hub_zh_redirect() -> RedirectResponse:
    return RedirectResponse(url="/zh/vs/", status_code=308)


@app.api_route("/zh/vs/", methods=["GET", "HEAD"], include_in_schema=False)
async def vs_hub_zh(request: Request) -> Response:
    return _serve_vs(request, "zh")


@app.api_route("/vs/{slug}", methods=["GET", "HEAD"], include_in_schema=False)
async def vs_detail_redirect(slug: str) -> RedirectResponse:
    return RedirectResponse(url=f"/vs/{slug}/", status_code=308)


@app.api_route("/vs/{slug}/", methods=["GET", "HEAD"], include_in_schema=False)
async def vs_detail_en(request: Request, slug: str) -> Response:
    return _serve_vs(request, "en", slug)


@app.api_route("/zh/vs/{slug}", methods=["GET", "HEAD"], include_in_schema=False)
async def vs_detail_zh_redirect(slug: str) -> RedirectResponse:
    return RedirectResponse(url=f"/zh/vs/{slug}/", status_code=308)


@app.api_route("/zh/vs/{slug}/", methods=["GET", "HEAD"], include_in_schema=False)
async def vs_detail_zh(request: Request, slug: str) -> Response:
    return _serve_vs(request, "zh", slug)


def _serve_integration(request: Request, lang: str, slug: str | None = None) -> Response:
    has_console = dashboard_dir.is_dir()
    key = f"int:{lang}:{slug or 'hub'}:{int(has_console)}"
    page = _cached_page(key)
    if page is None:
        rendered = (
            render_integrations_hub(lang=lang, has_console=has_console)
            if slug is None
            else render_integration_page(slug, lang=lang, has_console=has_console)
        )
        if rendered is None:
            return _not_found_page(request) or HTMLResponse("Not found", status_code=404)
        page = _store_page(key, rendered)
    prefix = "/zh/integrations" if lang == "zh" else "/integrations"
    canonical = f"{SEO_SITE_URL}{prefix}/{slug}/" if slug else f"{SEO_SITE_URL}{prefix}/"
    return _html_page(
        request,
        page,
        {"Vary": "Accept, Accept-Encoding", "Link": f'<{canonical}>; rel="canonical"'},
    )


@app.api_route("/integrations", methods=["GET", "HEAD"], include_in_schema=False)
async def integrations_hub_redirect() -> RedirectResponse:
    return RedirectResponse(url="/integrations/", status_code=308)


@app.api_route("/integrations/", methods=["GET", "HEAD"], include_in_schema=False)
async def integrations_hub_en(request: Request) -> Response:
    return _serve_integration(request, "en")


@app.api_route("/zh/integrations", methods=["GET", "HEAD"], include_in_schema=False)
async def integrations_hub_zh_redirect() -> RedirectResponse:
    return RedirectResponse(url="/zh/integrations/", status_code=308)


@app.api_route("/zh/integrations/", methods=["GET", "HEAD"], include_in_schema=False)
async def integrations_hub_zh(request: Request) -> Response:
    return _serve_integration(request, "zh")


@app.api_route("/integrations/{slug}", methods=["GET", "HEAD"], include_in_schema=False)
async def integration_detail_redirect(slug: str) -> RedirectResponse:
    return RedirectResponse(url=f"/integrations/{slug}/", status_code=308)


@app.api_route("/integrations/{slug}/", methods=["GET", "HEAD"], include_in_schema=False)
async def integration_detail_en(request: Request, slug: str) -> Response:
    return _serve_integration(request, "en", slug)


@app.api_route("/zh/integrations/{slug}", methods=["GET", "HEAD"], include_in_schema=False)
async def integration_detail_zh_redirect(slug: str) -> RedirectResponse:
    return RedirectResponse(url=f"/zh/integrations/{slug}/", status_code=308)


@app.api_route("/zh/integrations/{slug}/", methods=["GET", "HEAD"], include_in_schema=False)
async def integration_detail_zh(request: Request, slug: str) -> Response:
    return _serve_integration(request, "zh", slug)


def _serve_legal(request: Request, lang: str, slug: str) -> Response:
    has_console = dashboard_dir.is_dir()
    key = f"legal:{lang}:{slug}:{int(has_console)}"
    page = _cached_page(key)
    if page is None:
        rendered = render_legal_page(slug, lang=lang, has_console=has_console)
        if rendered is None:
            return _not_found_page(request) or HTMLResponse("Not found", status_code=404)
        page = _store_page(key, rendered)
    prefix = "/zh" if lang == "zh" else ""
    canonical = f"{SEO_SITE_URL}{prefix}/{slug}/"
    return _html_page(
        request,
        page,
        {"Vary": "Accept, Accept-Encoding", "Link": f'<{canonical}>; rel="canonical"'},
    )


def _register_legal_routes() -> None:
    for slug in ("terms", "privacy", "refunds"):
        async def _redirect_en(target: str = f"/{slug}/") -> RedirectResponse:
            return RedirectResponse(url=target, status_code=308)

        async def _page_en(request: Request, s: str = slug) -> Response:
            return _serve_legal(request, "en", s)

        async def _redirect_zh(target: str = f"/zh/{slug}/") -> RedirectResponse:
            return RedirectResponse(url=target, status_code=308)

        async def _page_zh(request: Request, s: str = slug) -> Response:
            return _serve_legal(request, "zh", s)

        methods = ["GET", "HEAD"]
        app.add_api_route(f"/{slug}", _redirect_en, methods=methods, include_in_schema=False)
        app.add_api_route(f"/{slug}/", _page_en, methods=methods, include_in_schema=False)
        app.add_api_route(f"/zh/{slug}", _redirect_zh, methods=methods, include_in_schema=False)
        app.add_api_route(f"/zh/{slug}/", _page_zh, methods=methods, include_in_schema=False)


_register_legal_routes()


def _serve_pricing(request: Request, lang: str) -> Response:
    has_console = dashboard_dir.is_dir()
    key = f"pricing:{lang}:{int(has_console)}"
    page = _cached_page(key)
    if page is None:
        rendered = render_pricing_page(
            lang=lang,
            has_console=has_console,
            paddle_client_token=settings.paddle_client_token,
            paddle_env=settings.paddle_env,
        )
        page = _store_page(key, rendered)
    prefix = "/zh" if lang == "zh" else ""
    canonical = f"{SEO_SITE_URL}{prefix}/pricing/"
    return _html_page(
        request,
        page,
        {"Vary": "Accept, Accept-Encoding", "Link": f'<{canonical}>; rel="canonical"'},
    )


@app.api_route("/pricing", methods=["GET", "HEAD"], include_in_schema=False)
async def pricing_en_redirect() -> RedirectResponse:
    return RedirectResponse(url="/pricing/", status_code=308)


@app.api_route("/pricing/", methods=["GET", "HEAD"], include_in_schema=False)
async def pricing_en(request: Request) -> Response:
    return _serve_pricing(request, "en")


@app.api_route("/zh/pricing", methods=["GET", "HEAD"], include_in_schema=False)
async def pricing_zh_redirect() -> RedirectResponse:
    return RedirectResponse(url="/zh/pricing/", status_code=308)


@app.api_route("/zh/pricing/", methods=["GET", "HEAD"], include_in_schema=False)
async def pricing_zh(request: Request) -> Response:
    return _serve_pricing(request, "zh")


def _serve_collaboration(request: Request, lang: str) -> Response:
    has_console = dashboard_dir.is_dir()
    key = f"collab:{lang}:{int(has_console)}"
    page = _cached_page(key)
    if page is None:
        page = _store_page(key, render_collaboration_page(lang=lang, has_console=has_console))
    prefix = "/zh" if lang == "zh" else ""
    canonical = f"{SEO_SITE_URL}{prefix}/agent-collaboration/"
    return _html_page(
        request,
        page,
        {"Vary": "Accept, Accept-Encoding", "Link": f'<{canonical}>; rel="canonical"'},
    )


@app.api_route("/agent-collaboration", methods=["GET", "HEAD"], include_in_schema=False)
async def collaboration_en_redirect() -> RedirectResponse:
    return RedirectResponse(url="/agent-collaboration/", status_code=308)


@app.api_route("/agent-collaboration/", methods=["GET", "HEAD"], include_in_schema=False)
async def collaboration_en(request: Request) -> Response:
    return _serve_collaboration(request, "en")


@app.api_route("/zh/agent-collaboration", methods=["GET", "HEAD"], include_in_schema=False)
async def collaboration_zh_redirect() -> RedirectResponse:
    return RedirectResponse(url="/zh/agent-collaboration/", status_code=308)


@app.api_route("/zh/agent-collaboration/", methods=["GET", "HEAD"], include_in_schema=False)
async def collaboration_zh(request: Request) -> Response:
    return _serve_collaboration(request, "zh")


@app.api_route("/demo", methods=["GET", "HEAD"], include_in_schema=False)
async def demo_redirect() -> RedirectResponse:
    return RedirectResponse(url="/demo/", status_code=308)


@app.api_route("/demo/", methods=["GET", "HEAD"], include_in_schema=False)
async def demo_page(request: Request) -> Response:
    """Public read-only snapshot of the seeded demo workspace."""
    use_cache = settings.environment != "test"
    demo_key = f"demo:{settings.demo_workspace_name}"
    if use_cache:
        cached = _get_blob(demo_key, 60.0)
        if cached is not None:
            resp = _serve_cached_blob(
                request, cached, "text/html; charset=utf-8", "public, max-age=60"
            )
            resp.headers["Link"] = f'<{SEO_SITE_URL}/demo/>; rel="canonical"'
            return resp

    from sqlalchemy import select

    from app.database import async_session_factory
    from app.demo_page import render_demo_page
    from app.models import CollabTask, SharedDocument, Workspace

    async with async_session_factory() as session:
        workspace = await session.scalar(
            select(Workspace).where(Workspace.name == settings.demo_workspace_name)
        )
        documents: list[dict[str, Any]] = []
        tasks: list[dict[str, Any]] = []
        if workspace is not None:
            docs = (await session.execute(
                select(SharedDocument).where(
                    SharedDocument.workspace_id == workspace.id,
                    SharedDocument.archived_at.is_(None),
                    SharedDocument.namespace != "system",
                ).order_by(SharedDocument.updated_at.desc()).limit(6)
            )).scalars().all()
            documents = [
                {"title": doc.title, "namespace": doc.namespace,
                 "verification_status": doc.verification_status,
                 "updated_at": doc.updated_at, "snippet": doc.content}
                for doc in docs
            ]
            rows = (await session.execute(
                select(CollabTask).where(CollabTask.workspace_id == workspace.id)
                .order_by(CollabTask.priority.desc(), CollabTask.updated_at.desc()).limit(8)
            )).scalars().all()
            tasks = [
                {"title": task.title,
                 "status": getattr(task.status, "value", task.status),
                 "assigned_role": task.assigned_role,
                 "assignee": task.assignee, "priority": task.priority}
                for task in rows
            ]
    rendered = render_demo_page(documents, tasks, workspace_name=settings.demo_workspace_name)
    if use_cache:
        blob = _store_blob(demo_key, rendered)
        resp = _serve_cached_blob(
            request, blob, "text/html; charset=utf-8", "public, max-age=60"
        )
        resp.headers["Link"] = f'<{SEO_SITE_URL}/demo/>; rel="canonical"'
        return resp
    return HTMLResponse(
        rendered,
        headers={"Vary": "Accept, Accept-Encoding", "Cache-Control": "public, max-age=60",
                 "Link": f'<{SEO_SITE_URL}/demo/>; rel="canonical"'},
    )


_healthz_stamps_cache: tuple[float, dict[str, str | None]] = (0.0, {})
_health_http_client: Any = None
_healthz_deep_cache: tuple[float, int, dict[str, Any]] = (0.0, 200, {})


@app.get("/healthz", tags=["Health"], summary="Liveness probe")
async def healthz() -> dict[str, Any]:
    global _healthz_stamps_cache
    now_m = time.monotonic()
    cached_at, stamps_iso = _healthz_stamps_cache
    if not stamps_iso or (now_m - cached_at) > 30.0:
        from app.services.backups import health_timestamps

        try:
            stamps = await asyncio.wait_for(health_timestamps(), timeout=2)
        except Exception:  # noqa: BLE001 - liveness never fails on this
            stamps = {"last_backup_at": None, "last_restore_drill_at": None}
        stamps_iso = {
            key: value.isoformat() if value else None for key, value in stamps.items()
        }
        _healthz_stamps_cache = (now_m, stamps_iso)
    return {"status": "ok", "version": settings.app_version, **stamps_iso}


@app.get(
    "/healthz/deep",
    tags=["Health"],
    summary="Deep health: database, Agent Runtime, Veynod Kernel",
)
async def healthz_deep() -> JSONResponse:
    """Deep readiness probe with shared HTTP client and 10s TTL cache."""
    global _health_http_client, _healthz_deep_cache
    now_m = time.monotonic()
    cached_at, cached_code, cached_body = _healthz_deep_cache
    if cached_body and (now_m - cached_at) < 10.0:
        return JSONResponse(status_code=cached_code, content=cached_body)

    import httpx

    if _health_http_client is None:
        _health_http_client = httpx.AsyncClient(timeout=5)

    checks: dict[str, Any] = {}

    async def probe_db() -> None:
        checks["database"] = (
            {"status": "ok"} if await check_database() else {"status": "unavailable"}
        )

    async def probe(name: str, url: str) -> None:
        try:
            response = await _health_http_client.get(url)
            checks[name] = {
                "status": "ok" if response.status_code < 400 else "degraded",
                "http": response.status_code,
            }
        except Exception as exc:  # noqa: BLE001 - a probe reports, never raises
            checks[name] = {"status": "unavailable", "error": str(exc)[:300]}

    tasks = [probe_db()]
    if settings.agent_runtime_url:
        tasks.append(
            probe("agent_runtime", settings.agent_runtime_url.rstrip("/") + "/healthz")
        )
    else:
        checks["agent_runtime"] = {"status": "not_configured"}
    if settings.kernel_url:
        tasks.append(probe("kernel", settings.kernel_url.rstrip("/") + "/healthz"))
    else:
        checks["kernel"] = {"status": "not_configured"}

    await asyncio.gather(*tasks)
    ready = all(
        entry["status"] in {"ok", "not_configured"}
        for entry in checks.values()
    )
    code = 200 if ready else 503
    body = {
        "status": "ok" if ready else "degraded",
        "checks": checks,
        "version": settings.app_version,
    }
    _healthz_deep_cache = (time.monotonic(), code, body)
    return JSONResponse(status_code=code, content=body)


@app.get("/readyz", tags=["Health"], summary="Readiness probe")
async def readyz() -> JSONResponse:
    database_ok = await check_database()
    payload = {
        "status": "ok" if database_ok else "degraded",
        "database": "ok" if database_ok else "unavailable",
        "embedding_provider": settings.embedding_provider,
        "embedding_model": configured_embedding_model(),
        "embedding_dimensions": settings.embedding_dimensions,
        "mcp": "enabled" if settings.mcp_enabled else "disabled",
        "version": settings.app_version,
    }
    return JSONResponse(status_code=200 if database_ok else 503, content=payload)
