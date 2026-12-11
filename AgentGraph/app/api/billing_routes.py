"""Paddle Billing webhook and authenticated human console billing routes."""

from __future__ import annotations

import json
import logging

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.auth import Principal, get_human_account
from app.config import get_settings
from app.database import async_session_factory
from app.services import billing as billing_service

logger = logging.getLogger("agentgraph.billing.routes")
settings = get_settings()

webhook_router = APIRouter(tags=["Billing"])
human_billing_router = APIRouter(prefix="/v1/human/billing", tags=["Human Console"])


@webhook_router.post(
    "/v1/billing/paddle/webhook",
    include_in_schema=False,
)
async def paddle_webhook(request: Request) -> JSONResponse:
    signature = request.headers.get("paddle-signature") or ""
    raw_body = await request.body()
    if not signature or not raw_body:
        return JSONResponse({"error": "Missing signature or body"}, status_code=400)
    try:
        billing_service.verify_paddle_signature(
            raw_body, signature, settings.paddle_webhook_secret
        )
        payload = json.loads(raw_body.decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("Webhook payload must be a JSON object")
        async with async_session_factory() as session:
            result = await billing_service.process_paddle_event(session, payload)
        return JSONResponse(result, status_code=200)
    except Exception:
        logger.exception("Paddle webhook verification or processing failed")
        # Single non-2xx status per Paddle webhook contract so rotated secrets
        # or transient DB errors are safely retried without losing events.
        return JSONResponse({"error": "Webhook processing error"}, status_code=500)


@human_billing_router.get(
    "",
    summary="Mirrored workspace subscription status and checkout configuration",
)
async def get_billing(
    principal: Principal = Depends(get_human_account),
) -> dict:
    async with async_session_factory() as platform_session:
        return await billing_service.get_human_billing_status(platform_session, principal)


@human_billing_router.post(
    "/portal",
    summary="Create a temporary Paddle Customer Portal session URL",
)
async def open_billing_portal(
    principal: Principal = Depends(get_human_account),
) -> dict:
    async with async_session_factory() as platform_session:
        return await billing_service.create_customer_portal_session(platform_session, principal)
