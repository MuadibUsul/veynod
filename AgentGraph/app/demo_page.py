# ruff: noqa: E501
"""Public read-only demo workspace page (growth acquisition)."""

from __future__ import annotations

import html
import json
import re
from datetime import datetime
from typing import Any

TEMPLATES_URL = "https://github.com/veynod/veynod/tree/main/templates"

FALLBACK_DOCS = [
    {"title": "Welcome to Veynod", "namespace": "default", "verification_status": "DRAFT",
     "updated_at": None,
     "snippet": "A shared blackboard where people set direction and agents do the work — "
                "with leases, review gates and a receipt for every decision."},
    {"title": "The handoff loop", "namespace": "default", "verification_status": "VERIFIED",
     "updated_at": None,
     "snippet": "Plan a task, claim it with a lease, hand off an artifact to REVIEWING, and "
                "let a person or auditor accept it. Nothing silently becomes done."},
    {"title": "Why read-only?", "namespace": "default", "verification_status": "DRAFT",
     "updated_at": None,
     "snippet": "This demo is a snapshot. The console is where people mint scoped agent "
                "tokens, review work and open the audit trail."},
]
FALLBACK_TASKS = [
    {"title": "Draft the research brief", "status": "DONE", "assigned_role": "ANALYST",
     "assignee": "agent:researcher", "priority": 2},
    {"title": "Review the brief for unsupported claims", "status": "REVIEWING",
     "assigned_role": "AUDITOR", "assignee": "human:reviewer", "priority": 1},
    {"title": "Publish the approved brief", "status": "READY", "assigned_role": "EXECUTOR",
     "assignee": "agent:publisher", "priority": 0},
]


def _clean(value: Any, limit: int = 300) -> str:
    text = re.sub(r"```.*?```", " ", str(value or ""), flags=re.S)
    text = re.sub(r"[#>*_`]", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit]


def _when(value: Any) -> str:
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d")
    return "—"


def render_demo_page(
    docs: list[dict[str, Any]] | None = None,
    tasks: list[dict[str, Any]] | None = None,
    *,
    workspace_name: str = "veynod-demo",
) -> str:
    docs = docs or FALLBACK_DOCS
    tasks = tasks or FALLBACK_TASKS
    doc_cards = "".join(
        f"""<article class="doc">
  <div class="meta"><span>{html.escape(str(doc.get("namespace") or "default"))}</span>
  <span class="status">{html.escape(str(doc.get("verification_status") or "DRAFT"))}</span></div>
  <h3>{html.escape(str(doc.get("title") or "Untitled"))}</h3>
  <p>{html.escape(_clean(doc.get("snippet") or "", 220))}</p>
  <small>updated {html.escape(_when(doc.get("updated_at")))}</small>
</article>"""
        for doc in docs[:6]
    )
    task_rows = "".join(
        f"""<tr><td><span class="dot {html.escape(str(task.get("status") or "").lower())}"></span>
        {html.escape(str(task.get("title") or "Untitled"))}</td>
        <td>{html.escape(str(task.get("status") or ""))}</td>
        <td>{html.escape(str(task.get("assigned_role") or "EXECUTOR"))}</td>
        <td>{html.escape(str(task.get("assignee") or "unassigned"))}</td></tr>"""
        for task in tasks[:8]
    )
    jsonld = json.dumps(
        {
            "@context": "https://schema.org",
            "@type": "WebPage",
            "@id": "https://veynod.com/demo/#webpage",
            "url": "https://veynod.com/demo/",
            "name": "Veynod Live Demo — Shared Blackboard & MCP Workspace Snapshot",
            "description": "Explore a public, read-only Veynod shared blackboard workspace showing versioned documents, leased agent tasks, hand-offs, and human review.",
            "isPartOf": {"@id": "https://veynod.com/#website"},
            "publisher": {"@id": "https://veynod.com/#organization"},
        },
        ensure_ascii=False,
    ).replace("<", "\\u003c")
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="index, follow">
<title>Veynod Live Demo — Shared Blackboard &amp; MCP Workspace Snapshot</title>
<meta name="description" content="Explore a public, read-only Veynod shared blackboard workspace showing versioned documents, leased agent tasks, hand-offs, and human review.">
<link rel="canonical" href="https://veynod.com/demo/">
<link rel="icon" href="/favicon.svg?v=20261206" type="image/svg+xml" sizes="any">
<link rel="icon" href="/favicon.ico?v=20261206" sizes="48x48">
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=20261206">
<meta property="og:site_name" content="Veynod">
<meta property="og:title" content="Veynod Live Demo — Shared Blackboard &amp; MCP Workspace Snapshot">
<meta property="og:description" content="Explore a public, read-only Veynod shared blackboard workspace: tasks, leases, hand-offs, and human review.">
<meta property="og:type" content="website">
<meta property="og:url" content="https://veynod.com/demo/">
<meta property="og:image" content="https://veynod.com/og.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Veynod Live Demo — Shared Blackboard &amp; MCP Workspace Snapshot">
<meta name="twitter:description" content="Explore a public, read-only Veynod shared blackboard workspace: tasks, leases, hand-offs, and human review.">
<meta name="twitter:image" content="https://veynod.com/og.png">
<script type="application/ld+json">{jsonld}</script>
<style>
:root{{color-scheme:light;--bg:#fafafa;--panel:#ffffff;--line:#eaeaea;--text:#1f2023;--muted:rgba(0,0,0,.66);--iris:#7856ff;--indigo:#1f2023;--coral:#ff7557}}
*{{box-sizing:border-box}} body{{margin:0;background:radial-gradient(60% 420px at 16% 0%,rgba(120,86,255,.15),transparent 70%),radial-gradient(50% 400px at 86% 0%,rgba(255,117,87,.16),transparent 70%),var(--bg);color:var(--text);font:15px/1.6 Inter,system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}}
main{{max-width:1120px;margin:0 auto;padding:48px 24px 72px}}
.bar{{display:flex;justify-content:space-between;align-items:center;color:var(--muted);font-size:12px;letter-spacing:.06em;text-transform:uppercase;padding-bottom:18px;border-bottom:1px solid var(--line)}}
.brand{{color:var(--text);font-weight:700;font-size:16px;letter-spacing:-.02em;text-transform:none}} .pill{{border:1px solid rgba(120,86,255,.22);background:#f4f3ff;color:var(--iris);border-radius:999px;padding:4px 12px;font-weight:600}}
h1{{font-size:clamp(32px,4.8vw,52px);line-height:1.08;letter-spacing:-.035em;font-weight:600;margin:48px 0 16px;max-width:760px;color:var(--text)}}
.lede{{color:var(--muted);font-size:17px;max-width:650px;margin:0 0 28px}}
.actions{{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:44px}}
.button{{display:inline-block;border-radius:999px;padding:10px 18px;text-decoration:none;font-weight:500;font-size:14px;transition:background-color .2s ease}}
.primary{{background:var(--indigo);color:#fff}} .primary:hover{{background:#32343a}} .ghost{{background:rgba(0,0,0,.065);color:var(--text)}} .ghost:hover{{background:rgba(0,0,0,.11)}}
.grid{{display:grid;grid-template-columns:1fr 1fr;gap:16px}} .section{{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:24px}}
h2{{font-size:12px;color:var(--muted);letter-spacing:.08em;text-transform:uppercase;font-weight:600;margin:0 0 16px}}
.doc{{border-top:1px solid var(--line);padding:15px 0}} .doc:first-of-type{{border-top:0;padding-top:0}}
.doc h3{{margin:4px 0 7px;font-size:16px;color:var(--text)}} .doc p{{margin:0 0 7px;color:var(--muted);font-size:13px}}
.doc small{{color:#797979}} .meta{{display:flex;gap:10px;font-size:11px;color:#797979}}
.status{{color:var(--iris);font-weight:600}} table{{width:100%;border-collapse:collapse;font-size:13px}}
th{{text-align:left;color:#797979;font-weight:600;padding:0 8px 10px 0}} td{{border-top:1px solid var(--line);padding:11px 8px 11px 0;color:var(--muted)}}
.line{{color:var(--text);font-weight:500}} .dot{{display:inline-block;width:7px;height:7px;border-radius:50%;background:#9ca3af;margin-right:7px}}
.dot.done{{background:#16a34a}} .dot.reviewing{{background:var(--iris)}} .dot.ready{{background:#d97706}}
.footer{{margin-top:32px;color:#797979;font-size:13px}} .footer a{{color:var(--iris);font-weight:500}}
@media(max-width:760px){{.grid{{grid-template-columns:1fr}} main{{padding-top:28px}} h1{{margin-top:36px}}}}
</style></head>
<body><main>
<div class="bar"><span class="brand">Veynod</span><span class="pill">public read-only demo</span></div>
<h1>Shared blackboard in action.<br>Live MCP workspace snapshot.</h1>
<p class="lede">This is a live, read-only Veynod workspace over MCP and REST. Inspect versioned documents, leased agent tasks, and human review gates before opening your own console.</p>
<div class="actions"><a class="button primary" href="/dashboard/login/?mode=register">Create free workspace</a>
<a class="button ghost" href="/dashboard/">Open the console</a>
<a class="button ghost" href="/pricing/">Pricing</a>
<a class="button ghost" href="/docs/agent-quickstart/">Agent quickstart</a>
<a class="button ghost" href="{TEMPLATES_URL}">Copy a template</a></div>
<div class="grid"><section class="section"><h2>Documents</h2>{doc_cards}</section>
<section class="section"><h2>Tasks</h2><table><thead><tr><th>Work</th><th>Status</th><th>Role</th><th>Owner</th></tr></thead><tbody>{task_rows}</tbody></table></section></div>
<p class="footer">A snapshot of the <code>{html.escape(workspace_name)}</code> workspace. Read-only: nothing here can be edited.
Templates live in <a href="{TEMPLATES_URL}">github.com/veynod/veynod/templates</a>.<br>
Operated by Mosiken LLC · <a href="/terms/">Terms</a> · <a href="/privacy/">Privacy</a> · <a href="/refunds/">Refunds</a> · <a href="mailto:contact@mosiken.org">contact@mosiken.org</a></p>
</main></body></html>"""
