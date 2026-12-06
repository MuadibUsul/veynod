from __future__ import annotations

import hashlib
import hmac
import json
import time

import pytest
from httpx import ASGITransport, AsyncClient

from app.config import get_settings
from app.main import app
from app.pricing_page import PLANS
from app.services.billing import (
    _subscription_ui_state,
    resolve_plan_from_items,
    verify_paddle_signature,
)
from app.services.exports import EPHEMERAL


def _sign(raw_body: bytes, secret: str, ts: int | None = None) -> str:
    stamp = int(time.time()) if ts is None else ts
    signed = f"{stamp}:".encode("ascii") + raw_body
    digest = hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()
    return f"ts={stamp};h1={digest}"


def test_verify_paddle_signature_accepts_valid_and_rotated_keys() -> None:
    secret = "pdl_ntfset_test_secret_123"
    body = b'{"event_id":"evt_01","event_type":"subscription.activated"}'
    header = _sign(body, secret)
    verify_paddle_signature(body, header, secret)

    ts = int(time.time())
    valid_h1 = _sign(body, secret, ts=ts).split("h1=")[1]
    dummy_h1 = "0" * 64
    rotated = f"ts={ts};h1={dummy_h1};h1={valid_h1}"
    verify_paddle_signature(body, rotated, secret)


def test_verify_paddle_signature_rejects_tampered_or_stale_payloads() -> None:
    secret = "pdl_ntfset_test_secret_123"
    body = b'{"event_id":"evt_01","event_type":"subscription.activated"}'
    header = _sign(body, secret)
    with pytest.raises(ValueError):
        verify_paddle_signature(body + b" ", header, secret)
    with pytest.raises(ValueError):
        verify_paddle_signature(body, header, "")
    with pytest.raises(ValueError):
        verify_paddle_signature(body, "", secret)

    stale_header = _sign(body, secret, ts=int(time.time()) - 600)
    with pytest.raises(ValueError):
        verify_paddle_signature(body, stale_header, secret)


def test_resolve_plan_from_all_live_price_and_product_ids() -> None:
    expected = {
        "starter": (
            "pro_01m92eggvgn65wry843rfjzweb",
            "pri_01m92ek3a07ekapvdnpq0psq45",
            "pri_01m92enftkf4yhks6fjhhn6nr0",
        ),
        "pro": (
            "pro_01m92epazykz0a7h5e3bm8kpds",
            "pri_01m92eqc485pbawyjpp77m8wps",
            "pri_01m92ercebb29r7yvy4azet02w",
        ),
        "advanced": (
            "pro_01m92es9w6pz677s04p99g3xck",
            "pri_01m92evg2tzh12g90tke9zncz4",
            "pri_01m92ewdtattksmz2ef4wg0zgz",
        ),
    }
    assert {p.slug for p in PLANS} == {"starter", "pro", "advanced"}
    for slug, (prod_id, month_id, year_id) in expected.items():
        s_m, p_m, pr_m, iv_m, _, _ = resolve_plan_from_items(
            [{"price": {"id": month_id, "product_id": prod_id}}]
        )
        assert (s_m, p_m, pr_m, iv_m) == (slug, month_id, prod_id, "month")

        s_y, p_y, pr_y, iv_y, _, _ = resolve_plan_from_items(
            [{"price": {"id": year_id, "product_id": prod_id}}]
        )
        assert (s_y, p_y, pr_y, iv_y) == (slug, year_id, prod_id, "year")

        s_p, _, pr_p, _, _, _ = resolve_plan_from_items(
            [{"price": {"id": "pri_unknown", "product_id": prod_id}}]
        )
        assert (s_p, pr_p) == (slug, prod_id)


def test_subscription_ui_state_distinguishes_scheduled_cancel_from_canceled() -> None:
    sched = {"subscription_status": "active", "scheduled_change_action": "cancel"}
    assert _subscription_ui_state(sched) == "cancel_scheduled"
    assert _subscription_ui_state({"subscription_status": "trialing"}) == "trialing"
    assert _subscription_ui_state({"subscription_status": "past_due"}) == "past_due"
    ended = {"subscription_status": "canceled", "scheduled_change_action": "cancel"}
    assert _subscription_ui_state(ended) == "canceled"


def test_tier_quotas_and_export_table_classification() -> None:
    assert {"paddle_customers", "paddle_subscriptions", "paddle_webhook_events"} <= EPHEMERAL
    cfg = get_settings()
    docs = [cfg.tier_limits(t)[0] for t in ("free", "starter", "pro", "advanced")]
    slots = [cfg.tier_limits(t)[1] for t in ("free", "starter", "pro", "advanced")]
    assert docs == sorted(docs) and len(set(docs)) == 4
    assert slots == sorted(slots) and len(set(slots)) == 4


async def test_webhook_rejects_unsigned_and_public_pages_serve_fast() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r_missing = await client.post("/v1/billing/paddle/webhook", content=b"{}")
        assert r_missing.status_code == 400

        bad_payload = json.dumps(
            {"event_id": "evt_1", "event_type": "subscription.activated"}
        ).encode()
        r_bad = await client.post(
            "/v1/billing/paddle/webhook",
            content=bad_payload,
            headers={"Paddle-Signature": "ts=1700000000;h1=deadbeef"},
        )
        assert r_bad.status_code == 500

        for path in ("/pricing/", "/zh/pricing/"):
            res = await client.get(path, headers={"Accept-Encoding": "gzip"})
            assert res.status_code == 200
            text = res.text
            assert "Free forever workspace" in text or "永久免费工作区" in text
            assert "Starter" in text and "Pro" in text and "Advanced" in text
            assert "Mosiken LLC" in text
            assert "/dashboard/login/?mode=register" in text

        r_llms = await client.get("/llms.txt", headers={"Accept-Encoding": "gzip"})
        assert r_llms.status_code == 200
        assert "https://veynod.com/pricing/" in r_llms.text
        etag = r_llms.headers.get("etag")
        assert etag
        r_304 = await client.get("/llms.txt", headers={"If-None-Match": etag})
        assert r_304.status_code == 304

        r_full = await client.get("/llms-full.txt", headers={"Accept-Encoding": "gzip"})
        assert r_full.status_code == 200
        assert "get_orientation" in r_full.text
