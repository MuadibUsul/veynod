"""Verify Paddle verification legal pages and site-wide footer links."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.legal_pages import (
    CONTACT_EMAIL,
    GOVERNING_LAW,
    LEGAL_ADDRESS,
    LEGAL_ENTITY,
    PADDLE_MOR_VERBATIM,
    WYOMING_FILING_ID,
)
from app.main import app
from app.root_page import render_root_page

FORBIDDEN = (
    "all sales final",
    "no refunds",
    "MuadibUsul",
    "广州衍川科技有限公司",
    "Guangzhou Yanchuan",
)


def _descriptor() -> dict:
    return {
        "name": "Veynod",
        "version": "3.6.8",
        "docs": "/docs/",
        "rest": "/v1",
        "mcp": "/mcp/",
        "dashboard": "/dashboard/",
    }


def test_homepages_have_legal_footer_and_no_forbidden_content():
    for lang, prefix in (("en", ""), ("zh", "/zh")):
        html = render_root_page(_descriptor(), lang=lang)
        assert f'href="{prefix}/terms/"' in html
        assert f'href="{prefix}/privacy/"' in html
        assert f'href="{prefix}/refunds/"' in html
        assert CONTACT_EMAIL in html
        assert LEGAL_ENTITY in html
        lower = html.lower()
        for bad in FORBIDDEN:
            assert bad.lower() not in lower


def test_legal_routes_return_200_and_satisfy_paddle_requirements():
    client = TestClient(app)
    for path in (
        "/terms/",
        "/privacy/",
        "/refunds/",
        "/zh/terms/",
        "/zh/privacy/",
        "/zh/refunds/",
    ):
        resp = client.get(path)
        assert resp.status_code == 200, path
        body = resp.text
        assert LEGAL_ENTITY in body
        assert LEGAL_ADDRESS in body
        assert CONTACT_EMAIL in body
        assert "noindex" not in resp.headers.get("X-Robots-Tag", "").lower()
        lower = body.lower()
        for bad in FORBIDDEN:
            assert bad.lower() not in lower

    terms_en = client.get("/terms/").text
    assert PADDLE_MOR_VERBATIM in terms_en
    assert WYOMING_FILING_ID in terms_en
    assert GOVERNING_LAW in terms_en

    terms_zh = client.get("/zh/terms/").text
    assert PADDLE_MOR_VERBATIM in terms_zh
    assert WYOMING_FILING_ID in terms_zh

    for path in ("/privacy/", "/zh/privacy/"):
        privacy = client.get(path).text
        assert "Paddle.com" in privacy
        assert "Mosiken LLC" in privacy
        assert "cookie" in privacy.lower() or "Cookie" in privacy

    for path in ("/refunds/", "/zh/refunds/"):
        refunds = client.get(path).text
        assert "https://paddle.net" in refunds
        assert "30" in refunds
        assert "Apple App Store" in refunds
        assert "Google Play" in refunds


def test_legal_trailing_slash_redirects():
    client = TestClient(app)
    for path in ("/terms", "/privacy", "/refunds", "/zh/terms", "/zh/privacy", "/zh/refunds"):
        resp = client.get(path, follow_redirects=False)
        assert resp.status_code == 308
        assert resp.headers["location"] == f"{path}/"


@pytest.mark.skipif(
    not (Path(__file__).resolve().parent.parent / "dashboard" / "out").is_dir(),
    reason="dashboard export is built separately from the product test suite",
)
def test_docs_export_includes_legal_footer():
    out_dir = Path(__file__).resolve().parent.parent / "dashboard" / "out"
    for rel, prefix in (("docs/index.html", ""), ("zh/docs/index.html", "/zh")):
        doc_html = (out_dir / rel).read_text(encoding="utf-8")
        assert f'href="{prefix}/terms/"' in doc_html
        assert f'href="{prefix}/privacy/"' in doc_html
        assert f'href="{prefix}/refunds/"' in doc_html
        assert CONTACT_EMAIL in doc_html
        assert LEGAL_ENTITY in doc_html
