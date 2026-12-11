"""Verify /pricing/ and /zh/pricing/ routes, Paddle price IDs, and sitemap inclusion."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app
from app.pricing_page import PLANS


def test_pricing_routes_return_200_with_all_paddle_ids():
    client = TestClient(app)
    for path in ("/pricing/", "/zh/pricing/"):
        resp = client.get(path)
        assert resp.status_code == 200, path
        body = resp.text
        assert "cdn.paddle.com/paddle/v2/paddle.js" in body
        assert "Paddle.PricePreview" in body
        assert "Paddle.Checkout.open" in body
        for plan in PLANS:
            assert plan.name in body
            assert plan.month_price_id in body
            assert plan.year_price_id in body


def test_pricing_trailing_slash_redirects_and_sitemap():
    client = TestClient(app)
    for src, dst in (("/pricing", "/pricing/"), ("/zh/pricing", "/zh/pricing/")):
        resp = client.get(src, follow_redirects=False)
        assert resp.status_code == 308
        assert resp.headers["location"] == dst

    sitemap = client.get("/sitemap.xml").text
    assert "/pricing/" in sitemap
    assert "/zh/pricing/" in sitemap
