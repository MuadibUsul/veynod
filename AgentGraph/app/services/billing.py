"""Paddle Billing webhook verification, mirrored subscription state, and portal sessions."""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import time
import uuid
from datetime import datetime, timezone
from typing import Any

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import Principal, invalidate_principal_cache
from app.config import get_settings
from app.errors import ApiError
from app.pricing_page import PLANS
from app.services import usage as usage_service

logger = logging.getLogger("agentgraph.billing")
settings = get_settings()

SIGNATURE_TOLERANCE_SECONDS = 300
ACTIVE_STATUSES = ("active", "trialing", "past_due")

PRICE_TO_PLAN: dict[str, tuple[str, str]] = {}
PRODUCT_TO_PLAN: dict[str, str] = {}
for _plan in PLANS:
    PRODUCT_TO_PLAN[_plan.product_id] = _plan.slug
    PRICE_TO_PLAN[_plan.month_price_id] = (_plan.slug, "month")
    PRICE_TO_PLAN[_plan.year_price_id] = (_plan.slug, "year")

TIER_BUDGETS: dict[str, dict[str, int | float]] = {
    "free": {
        "monthly_token_budget": 10_000_000,
        "monthly_cost_budget_usd": 50.0,
        "max_requests_per_minute": 600,
        "max_concurrent_leases": 20,
    },
    "starter": {
        "monthly_token_budget": 50_000_000,
        "monthly_cost_budget_usd": 500.0,
        "max_requests_per_minute": 1_500,
        "max_concurrent_leases": 100,
    },
    "pro": {
        "monthly_token_budget": 250_000_000,
        "monthly_cost_budget_usd": 2_500.0,
        "max_requests_per_minute": 5_000,
        "max_concurrent_leases": 300,
    },
    "advanced": {
        "monthly_token_budget": 1_000_000_000,
        "monthly_cost_budget_usd": 10_000.0,
        "max_requests_per_minute": 15_000,
        "max_concurrent_leases": 1_000,
    },
}


def _parse_iso(value: Any) -> datetime | None:
    if not value or not isinstance(value, str):
        return None
    clean = value.strip()
    if clean.endswith("Z"):
        clean = clean[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(clean)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _safe_uuid(value: Any) -> uuid.UUID | None:
    if not value:
        return None
    try:
        return uuid.UUID(str(value).strip())
    except (ValueError, TypeError):
        return None


def verify_paddle_signature(
    raw_body: bytes,
    signature_header: str,
    secret: str,
    *,
    tolerance_seconds: int = SIGNATURE_TOLERANCE_SECONDS,
    now_ts: float | None = None,
) -> None:
    """Verify Paddle Billing v2 HMAC-SHA256 signature (`ts=...;h1=...`)."""
    if not secret or not secret.strip():
        raise ValueError("PADDLE_WEBHOOK_SECRET is not configured")
    ts_val: str | None = None
    h1_vals: list[str] = []
    for part in signature_header.split(";"):
        key, _, val = part.strip().partition("=")
        key = key.strip().lower()
        val = val.strip()
        if key == "ts" and val:
            ts_val = val
        elif key == "h1" and val:
            h1_vals.append(val)
    if not ts_val or not h1_vals:
        raise ValueError("Malformed Paddle-Signature header")
    try:
        ts_int = int(ts_val)
    except ValueError as exc:
        raise ValueError("Invalid Paddle-Signature timestamp") from exc
    current = time.time() if now_ts is None else now_ts
    if tolerance_seconds > 0 and abs(current - ts_int) > tolerance_seconds:
        raise ValueError("Paddle-Signature timestamp outside tolerance window")
    signed_payload = f"{ts_val}:".encode() + raw_body
    expected = hmac.new(
        secret.strip().encode("utf-8"), signed_payload, hashlib.sha256
    ).hexdigest()
    if not any(hmac.compare_digest(expected, candidate) for candidate in h1_vals):
        raise ValueError("Paddle-Signature digest mismatch")


def resolve_plan_from_items(items: Any) -> tuple[str, str, str, str | None, str | None, str | None]:
    """Extract `(plan_slug, price_id, product_id, interval, currency, unit_amount)`."""
    first = items[0] if isinstance(items, list) and items else {}
    if not isinstance(first, dict):
        first = {}
    price = first.get("price") if isinstance(first.get("price"), dict) else {}
    price_id = str(price.get("id") or first.get("price_id") or "")
    product_id = str(
        price.get("product_id")
        or (first.get("product") or {}).get("id")
        or first.get("product_id")
        or ""
    )
    raw_cycle = price.get("billing_cycle")
    billing_cycle = raw_cycle if isinstance(raw_cycle, dict) else {}
    interval = str(billing_cycle.get("interval") or "") or None
    unit_price = price.get("unit_price") if isinstance(price.get("unit_price"), dict) else {}
    currency = str(unit_price.get("currency_code") or "") or None
    amount = str(unit_price.get("amount") or "") or None

    if price_id in PRICE_TO_PLAN:
        slug, mapped_interval = PRICE_TO_PLAN[price_id]
        return slug, price_id, product_id, interval or mapped_interval, currency, amount
    if product_id in PRODUCT_TO_PLAN:
        return PRODUCT_TO_PLAN[product_id], price_id, product_id, interval, currency, amount
    name_hint = str(
        price.get("name")
        or (first.get("product") or {}).get("name")
        or ""
    ).lower()
    if "advanced" in name_hint:
        return "advanced", price_id, product_id, interval, currency, amount
    if "pro" in name_hint:
        return "pro", price_id, product_id, interval, currency, amount
    return "starter", price_id, product_id, interval, currency, amount


async def _resolve_workspace_target(
    session: AsyncSession,
    *,
    custom_data: dict[str, Any],
    customer_id: str,
) -> tuple[uuid.UUID | None, uuid.UUID | None, str | None]:
    """Resolve `(workspace_id, user_id, tenant_id)` via customData -> user -> customer email."""
    ws_uuid = _safe_uuid(custom_data.get("workspace_id") or custom_data.get("workspaceId"))
    user_uuid = _safe_uuid(custom_data.get("user_id") or custom_data.get("userId"))
    email = str(custom_data.get("email") or "").strip().lower()

    if ws_uuid is not None:
        row = (
            await session.execute(
                text("SELECT id, tenant_id FROM workspaces WHERE id = :id"),
                {"id": ws_uuid},
            )
        ).mappings().one_or_none()
        if row is not None:
            return row["id"], user_uuid, row["tenant_id"]

    if user_uuid is not None:
        urow = (
            await session.execute(
                text(
                    "SELECT u.id AS user_id, w.id AS workspace_id, w.tenant_id "
                    "FROM human_users u JOIN workspaces w ON w.id = u.workspace_id "
                    "WHERE u.id = :uid"
                ),
                {"uid": user_uuid},
            )
        ).mappings().one_or_none()
        if urow is not None:
            return urow["workspace_id"], urow["user_id"], urow["tenant_id"]

    if not email and customer_id:
        email = (
            await session.scalar(
                text("SELECT email FROM paddle_customers WHERE customer_id = :cid"),
                {"cid": customer_id},
            )
            or ""
        ).strip().lower()

    if email:
        erow = (
            await session.execute(
                text(
                    "SELECT u.id AS user_id, w.id AS workspace_id, w.tenant_id "
                    "FROM human_users u JOIN workspaces w ON w.id = u.workspace_id "
                    "WHERE LOWER(u.email) = :email ORDER BY u.created_at ASC LIMIT 1"
                ),
                {"email": email},
            )
        ).mappings().one_or_none()
        if erow is not None:
            return erow["workspace_id"], erow["user_id"], erow["tenant_id"]

    return None, user_uuid, None


async def _recompute_workspace_tier(session: AsyncSession, workspace_id: uuid.UUID) -> str:
    """Apply the highest active mirrored subscription tier to `workspaces` + `workspace_budgets`."""
    rows = (
        await session.execute(
            text(
                "SELECT plan_slug, subscription_status FROM paddle_subscriptions "
                "WHERE workspace_id = :ws "
                "ORDER BY paddle_created_at DESC NULLS LAST, updated_at DESC"
            ),
            {"ws": workspace_id},
        )
    ).mappings().all()

    rank = {"free": 0, "starter": 1, "pro": 2, "advanced": 3}
    target_tier = "free"
    for r in rows:
        if r["subscription_status"] in ACTIVE_STATUSES:
            slug = r["plan_slug"] if r["plan_slug"] in rank else "starter"
            if rank[slug] > rank[target_tier]:
                target_tier = slug

    await session.execute(
        text("UPDATE workspaces SET tier = :tier WHERE id = :ws"),
        {"tier": target_tier, "ws": workspace_id},
    )
    preset = TIER_BUDGETS.get(target_tier, TIER_BUDGETS["starter"])
    await session.execute(
        text(
            "INSERT INTO workspace_budgets "
            "(workspace_id, monthly_token_budget, monthly_cost_budget_usd, "
            "max_requests_per_minute, max_concurrent_leases, updated_at) "
            "VALUES (:ws, :tokens, :cost, :rpm, :leases, NOW()) "
            "ON CONFLICT (workspace_id) DO UPDATE SET "
            "monthly_token_budget = GREATEST("
            "workspace_budgets.monthly_token_budget, EXCLUDED.monthly_token_budget), "
            "monthly_cost_budget_usd = GREATEST("
            "workspace_budgets.monthly_cost_budget_usd, EXCLUDED.monthly_cost_budget_usd), "
            "max_requests_per_minute = EXCLUDED.max_requests_per_minute, "
            "max_concurrent_leases = EXCLUDED.max_concurrent_leases, "
            "updated_at = NOW()"
        ),
        {
            "ws": workspace_id,
            "tokens": int(preset["monthly_token_budget"]),
            "cost": float(preset["monthly_cost_budget_usd"]),
            "rpm": int(preset["max_requests_per_minute"]),
            "leases": int(preset["max_concurrent_leases"]),
        },
    )
    ws_prefix = str(workspace_id)
    for k in [k for k in usage_service._RATE_LIMIT_META_CACHE if k[0] == ws_prefix]:
        usage_service._RATE_LIMIT_META_CACHE.pop(k, None)
    invalidate_principal_cache()
    return target_tier


async def _handle_customer_event(
    session: AsyncSession, data: dict[str, Any], event_at: datetime | None
) -> None:
    customer_id = str(data.get("id") or "").strip()
    email = str(data.get("email") or "").strip().lower()
    if not customer_id or not email:
        return
    await session.execute(
        text(
            "INSERT INTO paddle_customers (customer_id, email, last_event_at, updated_at) "
            "VALUES (:cid, :email, :event_at, NOW()) "
            "ON CONFLICT (customer_id) DO UPDATE SET "
            "email = EXCLUDED.email, "
            "last_event_at = EXCLUDED.last_event_at, "
            "updated_at = NOW() "
            "WHERE paddle_customers.last_event_at IS NULL "
            "OR EXCLUDED.last_event_at IS NULL "
            "OR paddle_customers.last_event_at <= EXCLUDED.last_event_at"
        ),
        {"cid": customer_id, "email": email, "event_at": event_at},
    )
    # If subscription.created arrived before customer.created without customData,
    # link those unattached subscriptions via the email bridge now.
    unlinked = (
        await session.execute(
            text(
                "SELECT subscription_id, custom_data FROM paddle_subscriptions "
                "WHERE customer_id = :cid AND workspace_id IS NULL"
            ),
            {"cid": customer_id},
        )
    ).mappings().all()
    touched_workspaces: set[uuid.UUID] = set()
    for sub in unlinked:
        ws_id, user_id, tenant_id = await _resolve_workspace_target(
            session, custom_data=sub["custom_data"] or {}, customer_id=customer_id
        )
        if ws_id is not None:
            await session.execute(
                text(
                    "UPDATE paddle_subscriptions SET workspace_id = :ws, "
                    "user_id = COALESCE(user_id, :uid), "
                    "tenant_id = COALESCE(tenant_id, :tid), updated_at = NOW() "
                    "WHERE subscription_id = :sid"
                ),
                {"ws": ws_id, "uid": user_id, "tid": tenant_id, "sid": sub["subscription_id"]},
            )
            touched_workspaces.add(ws_id)
    for ws_id in touched_workspaces:
        await _recompute_workspace_tier(session, ws_id)


async def _handle_subscription_event(
    session: AsyncSession, data: dict[str, Any], event_at: datetime | None
) -> None:
    sub_id = str(data.get("id") or "").strip()
    customer_id = str(data.get("customer_id") or "").strip()
    status = str(data.get("status") or "active").strip().lower()
    if not sub_id or not customer_id:
        return
    custom_data = data.get("custom_data") if isinstance(data.get("custom_data"), dict) else {}
    plan_slug, price_id, product_id, interval, currency, unit_amount = resolve_plan_from_items(
        data.get("items")
    )
    scheduled = (
        data.get("scheduled_change")
        if isinstance(data.get("scheduled_change"), dict)
        else {}
    )
    sched_action = str(scheduled.get("action") or "") or None
    sched_at = _parse_iso(scheduled.get("effective_at"))
    next_billed_at = _parse_iso(data.get("next_billed_at"))
    current_period = (
        data.get("current_billing_period")
        if isinstance(data.get("current_billing_period"), dict)
        else {}
    )
    trial_ends_at = (
        _parse_iso(current_period.get("ends_at")) if status == "trialing" else None
    )
    paddle_created_at = _parse_iso(data.get("created_at")) or event_at

    ws_id, user_id, tenant_id = await _resolve_workspace_target(
        session, custom_data=custom_data, customer_id=customer_id
    )
    currency_code = str(data.get("currency_code") or currency or "") or None

    updated = (
        await session.execute(
            text(
                "INSERT INTO paddle_subscriptions AS s ("
                "subscription_id, customer_id, workspace_id, tenant_id, user_id, "
                "subscription_status, plan_slug, price_id, product_id, billing_interval, "
                "currency_code, unit_amount, next_billed_at, trial_ends_at, "
                "scheduled_change_action, scheduled_change_effective_at, "
                "paddle_created_at, last_event_at, custom_data, updated_at"
                ") VALUES ("
                ":sid, :cid, :ws, :tid, :uid, :status, :plan, :price_id, :product_id, "
                ":interval, :currency, :amount, :next_billed, :trial_ends, "
                ":sched_action, :sched_at, :created_at, :event_at, CAST(:custom AS jsonb), NOW()"
                ") ON CONFLICT (subscription_id) DO UPDATE SET "
                "customer_id = EXCLUDED.customer_id, "
                "workspace_id = COALESCE(EXCLUDED.workspace_id, s.workspace_id), "
                "tenant_id = COALESCE(EXCLUDED.tenant_id, s.tenant_id), "
                "user_id = COALESCE(EXCLUDED.user_id, s.user_id), "
                "subscription_status = EXCLUDED.subscription_status, "
                "plan_slug = EXCLUDED.plan_slug, "
                "price_id = EXCLUDED.price_id, "
                "product_id = EXCLUDED.product_id, "
                "billing_interval = COALESCE(EXCLUDED.billing_interval, s.billing_interval), "
                "currency_code = COALESCE(EXCLUDED.currency_code, s.currency_code), "
                "unit_amount = COALESCE(EXCLUDED.unit_amount, s.unit_amount), "
                "next_billed_at = EXCLUDED.next_billed_at, "
                "trial_ends_at = EXCLUDED.trial_ends_at, "
                "scheduled_change_action = EXCLUDED.scheduled_change_action, "
                "scheduled_change_effective_at = EXCLUDED.scheduled_change_effective_at, "
                "paddle_created_at = COALESCE(EXCLUDED.paddle_created_at, s.paddle_created_at), "
                "last_event_at = EXCLUDED.last_event_at, "
                "custom_data = CASE WHEN EXCLUDED.custom_data = '{}'::jsonb "
                "THEN s.custom_data ELSE EXCLUDED.custom_data END, "
                "updated_at = NOW() "
                "WHERE s.last_event_at IS NULL OR EXCLUDED.last_event_at IS NULL "
                "OR s.last_event_at <= EXCLUDED.last_event_at "
                "RETURNING workspace_id"
            ),
            {
                "sid": sub_id,
                "cid": customer_id,
                "ws": ws_id,
                "tid": tenant_id,
                "uid": user_id,
                "status": status,
                "plan": plan_slug,
                "price_id": price_id,
                "product_id": product_id,
                "interval": interval,
                "currency": currency_code,
                "amount": unit_amount,
                "next_billed": next_billed_at,
                "trial_ends": trial_ends_at,
                "sched_action": sched_action,
                "sched_at": sched_at,
                "created_at": paddle_created_at,
                "event_at": event_at,
                "custom": json.dumps(custom_data),
            },
        )
    ).scalar_one_or_none()
    effective_ws = updated or ws_id
    if effective_ws is not None:
        await _recompute_workspace_tier(session, effective_ws)


async def process_paddle_event(session: AsyncSession, payload: dict[str, Any]) -> dict[str, Any]:
    """Idempotently process a verified Paddle webhook event."""
    event_id = str(payload.get("event_id") or "").strip()
    event_type = str(payload.get("event_type") or "").strip()
    occurred_at = _parse_iso(payload.get("occurred_at"))
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}

    if event_id:
        already = await session.scalar(
            text("SELECT 1 FROM paddle_webhook_events WHERE event_id = :eid"),
            {"eid": event_id},
        )
        if already:
            return {"received": True, "deduped": True, "event_type": event_type}

    if event_type in ("customer.created", "customer.updated"):
        await _handle_customer_event(session, data, occurred_at)
    elif event_type.startswith("subscription."):
        await _handle_subscription_event(session, data, occurred_at)
    elif event_type == "transaction.completed":
        # Ensure customer email mapping is captured if embedded on transaction.
        cust_id = str(data.get("customer_id") or "").strip()
        custom_data = data.get("custom_data") if isinstance(data.get("custom_data"), dict) else {}
        email = str(custom_data.get("email") or "").strip().lower()
        if cust_id and email:
            await _handle_customer_event(
                session, {"id": cust_id, "email": email}, occurred_at
            )

    if event_id:
        await session.execute(
            text(
                "INSERT INTO paddle_webhook_events (event_id, event_type, occurred_at) "
                "VALUES (:eid, :etype, :at) ON CONFLICT (event_id) DO NOTHING"
            ),
            {"eid": event_id, "etype": event_type or "unknown", "at": occurred_at},
        )
    await session.commit()
    return {"received": True, "deduped": False, "event_type": event_type}


def _subscription_ui_state(sub: dict[str, Any] | None) -> str:
    if not sub:
        return "none"
    action = sub.get("scheduled_change_action")
    if action == "cancel" and sub.get("subscription_status") in ACTIVE_STATUSES:
        return "cancel_scheduled"
    if action == "pause" and sub.get("subscription_status") in ACTIVE_STATUSES:
        return "pause_scheduled"
    return str(sub.get("subscription_status") or "none")


async def get_human_billing_status(
    session: AsyncSession, principal: Principal
) -> dict[str, Any]:
    """Return local mirrored billing status and checkout config for the signed-in human."""
    ws = principal.workspace
    email = principal.agent_signature.strip().lower()
    sub_row = (
        await session.execute(
            text(
                "SELECT s.* FROM paddle_subscriptions s "
                "LEFT JOIN paddle_customers c ON c.customer_id = s.customer_id "
                "WHERE s.workspace_id = :ws "
                "OR s.user_id = CAST(:uid AS UUID) "
                "OR LOWER(c.email) = :email "
                "ORDER BY (s.subscription_status IN ('active', 'trialing', 'past_due')) DESC, "
                "s.paddle_created_at DESC NULLS LAST, s.updated_at DESC LIMIT 1"
            ),
            {
                "ws": ws.id,
                "uid": str(principal.user_id) if principal.user_id else None,
                "email": email,
            },
        )
    ).mappings().one_or_none()

    customer_id = sub_row["customer_id"] if sub_row else None
    if not customer_id and email:
        customer_id = await session.scalar(
            text("SELECT customer_id FROM paddle_customers WHERE LOWER(email) = :email LIMIT 1"),
            {"email": email},
        )

    sub_out = None
    if sub_row is not None:
        sub_dict = dict(sub_row)
        sub_out = {
            "subscription_id": sub_dict["subscription_id"],
            "status": sub_dict["subscription_status"],
            "ui_state": _subscription_ui_state(sub_dict),
            "plan_slug": sub_dict["plan_slug"],
            "price_id": sub_dict["price_id"],
            "product_id": sub_dict["product_id"],
            "billing_interval": sub_dict["billing_interval"],
            "currency_code": sub_dict["currency_code"],
            "next_billed_at": (
                sub_dict["next_billed_at"].isoformat() if sub_dict["next_billed_at"] else None
            ),
            "trial_ends_at": (
                sub_dict["trial_ends_at"].isoformat() if sub_dict["trial_ends_at"] else None
            ),
            "scheduled_change_action": sub_dict["scheduled_change_action"],
            "scheduled_change_effective_at": (
                sub_dict["scheduled_change_effective_at"].isoformat()
                if sub_dict["scheduled_change_effective_at"]
                else None
            ),
        }

    max_docs, max_slots = settings.tier_limits(ws.tier)
    return {
        "workspace_id": str(ws.id),
        "tenant_id": ws.tenant_id,
        "user_id": str(principal.user_id) if principal.user_id else None,
        "email": principal.agent_signature,
        "tier": ws.tier,
        "limits": {"max_documents": max_docs, "max_slots": max_slots},
        "paddle_env": settings.paddle_env,
        "paddle_client_token": settings.paddle_client_token.strip(),
        "has_customer": bool(customer_id),
        "portal_available": bool(customer_id and settings.paddle_api_key.strip()),
        "subscription": sub_out,
        "plans": [
            {
                "slug": p.slug,
                "name": p.name,
                "product_id": p.product_id,
                "month_price_id": p.month_price_id,
                "year_price_id": p.year_price_id,
                "month_fallback": p.month_fallback,
                "year_fallback": p.year_fallback,
                "featured": p.featured,
                "summary_en": p.summary_en,
                "summary_zh": p.summary_zh,
                "features_en": list(p.features_en),
                "features_zh": list(p.features_zh),
            }
            for p in PLANS
        ],
    }


async def create_customer_portal_session(
    session: AsyncSession, principal: Principal
) -> dict[str, str]:
    """Mint a fresh Paddle Customer Portal overview URL for the authenticated owner/admin."""
    if principal.human_role not in ("OWNER", "ADMIN"):
        raise ApiError(403, "forbidden", "only workspace owners or admins can manage billing")
    email = principal.agent_signature.strip().lower()
    rows = (
        await session.execute(
            text(
                "SELECT s.customer_id, s.subscription_id FROM paddle_subscriptions s "
                "LEFT JOIN paddle_customers c ON c.customer_id = s.customer_id "
                "WHERE s.workspace_id = :ws "
                "OR s.user_id = CAST(:uid AS UUID) "
                "OR LOWER(c.email) = :email "
                "ORDER BY s.paddle_created_at DESC NULLS LAST LIMIT 25"
            ),
            {
                "ws": principal.workspace.id,
                "uid": str(principal.user_id) if principal.user_id else None,
                "email": email,
            },
        )
    ).mappings().all()

    customer_id = rows[0]["customer_id"] if rows else None
    if not customer_id and email:
        customer_id = await session.scalar(
            text("SELECT customer_id FROM paddle_customers WHERE LOWER(email) = :email LIMIT 1"),
            {"email": email},
        )
    if not customer_id:
        raise ApiError(
            404,
            "no_billing_customer",
            "no active Paddle billing profile was found for this account yet",
        )
    api_key = settings.paddle_api_key.strip()
    if not api_key:
        raise ApiError(
            503,
            "portal_not_configured",
            "self-service portal requires PADDLE_API_KEY; contact contact@mosiken.org for changes",
        )
    sub_ids = list(
        dict.fromkeys(
            r["subscription_id"]
            for r in rows
            if r["customer_id"] == customer_id and r["subscription_id"]
        )
    )[:25]
    base_url = (
        "https://sandbox-api.paddle.com"
        if settings.paddle_env == "sandbox"
        else "https://api.paddle.com"
    )
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post(
            f"{base_url}/customers/{customer_id}/portal-sessions",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={"subscription_ids": sub_ids} if sub_ids else {},
        )
    if resp.status_code >= 400:
        logger.error("Paddle portal session failed (%s): %s", resp.status_code, resp.text[:300])
        raise ApiError(
            502,
            "billing_portal_failed",
            "could not open the billing portal; please try again shortly",
        )
    body = resp.json()
    overview_url = (
        ((body.get("data") or {}).get("urls") or {}).get("general") or {}
    ).get("overview")
    if not overview_url:
        raise ApiError(502, "billing_portal_failed", "invalid portal response from Paddle")
    return {"url": str(overview_url)}
