"""Verify bilingual /agent-collaboration/ boundary page, homepage SEO copy, and Gemini page."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app


def test_collaboration_boundary_pages_and_redirects():
    client = TestClient(app)
    for src, dst in (
        ("/agent-collaboration", "/agent-collaboration/"),
        ("/zh/agent-collaboration", "/zh/agent-collaboration/"),
    ):
        resp = client.get(src, follow_redirects=False)
        assert resp.status_code == 308
        assert resp.headers["location"] == dst

    en = client.get("/agent-collaboration/")
    assert en.status_code == 200
    assert "agent collaboration" in en.text.lower()
    assert "multi-agent orchestration" in en.text.lower()
    assert "agent harness" in en.text.lower()
    assert "agent cluster" in en.text.lower()
    assert 'href="/docs/quickstart/"' in en.text
    assert 'href="/integrations/gemini-cli/"' in en.text
    assert 'href="/vs/"' in en.text

    zh = client.get("/zh/agent-collaboration/")
    assert zh.status_code == 200
    assert "Agent 协作" in zh.text
    assert "多 Agent 编排" in zh.text
    assert "Agent Harness" in zh.text
    assert "Agent Cluster" in zh.text


def test_homepage_gemini_sitemap_and_llms_seo_alignment():
    client = TestClient(app)

    home = client.get("/", headers={"Accept": "text/html"}).text
    assert "Agent Collaboration" in home
    assert "Shared Blackboard" in home
    assert "MCP Control Plane" in home
    assert 'href="/agent-collaboration/"' in home

    gemini = client.get("/integrations/gemini-cli/").text
    assert "Connect Gemini CLI and Claude Code on One Shared Board | Veynod" in gemini
    assert "agent collaboration" in gemini.lower()

    sitemap = client.get("/sitemap.xml").text
    assert "/agent-collaboration/" in sitemap
    assert "/zh/agent-collaboration/" in sitemap

    llms = client.get("/llms.txt").text
    assert "https://veynod.com/agent-collaboration/" in llms
    assert "agent collaboration" in llms.lower()
