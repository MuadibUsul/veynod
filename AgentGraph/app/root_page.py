"""Human-facing service descriptor rendered at ``/``.

The root URL has two audiences. Agents receive the JSON descriptor unchanged;
browsers receive this page, which keeps the same information but adds a visible
human-console entry and a quiet live network behind it.
"""

# Exact published marketing and FAQ copy intentionally exceeds the line limit.
# ruff: noqa: E501

from __future__ import annotations

import html
import json
from collections.abc import Mapping
from functools import lru_cache
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

ROOT_PRIMITIVES: tuple[str, ...] = (
    "get_orientation",
    "ack_constitution",
    "issue_child_token",
    "revoke_token",
    "renew_token",
    "rotate_token_secret",
    "register_agent",
    "get_agent",
    "list_agents",
    "update_agent",
    "set_status",
    "list_tasks",
    "write_continuation",
    "create_subtasks",
    "get_task_tree",
    "clear_taint",
    "recall_document",
    "get_recall",
    "get_budget",
    "set_budget",
    "list_budgets",
    "append_entries",
    "read_entries",
    "list_alerts",
    "ack_alert",
    "get_metrics",
    "supersede_document",
    "set_watermark",
    "get_watermark",
    "get_digest",
    "request_peer_review",
    "submit_peer_review",
    "list_resources",
    "acquire_resource",
    "release_resource",
    "get_lineage_attestation",
    "list_inbox",
    "ack_inbox",
    "get_poke_receipts",
    "set_wake_url",
    "presence_heartbeat",
    "list_hosts",
    "loop",
    "send_message",
    "list_conversations",
    "list_messages",
    "mark_read",
    "get_message_receipts",
    "mute_conversation",
    "block_member",
    "create_group",
    "update_task",
    "diagram",
    "federation",
    "get_tenant_tree",
    "create_child_tenant",
    "move_tenant",
    "attach_tenant",
    "detach_tenant",
    "get_effective_policy",
    "set_policy",
    "list_shares",
    "share",
    "revoke_share",
    "open_admin_access",
    "get_usage",
    "get_index_status",
    "heartbeat",
    "release_lease",
    "list_leases",
    "export_workspace",
    "get_export",
    "list_exports",
    "poll_events",
    "subscribe",
    "list_subscriptions",
    "unsubscribe",
    "workspace_sync",
    "create_task",
    "cancel_task",
    "review_task",
    "request_human_review",
    "agent_claim_and_read",
    "agent_patch_shared_state",
    "agent_handoff_task",
    "agent_escalate_to_human",
    "upsert_shared_doc",
    "upsert_many",
    "patch_doc_section",
    "query_workspace",
    "list_documents",
    "dereference",
    "dereference_many",
    "archive_document",
    "restore_document",
    "rename_document",
    "register_namespace",
    "list_namespaces",
    "get_token",
    "record_gate_result",
    "batch",
    "ack_memory_seed",
    "get_audit_view",
    "report_change_claim",
    "verify_change_claim",
    "get_lineage",
    "list_token_tree",
    "explain_write",
    "register_parts",
    "propose_document_change",
    "vote_on_proposal",
    "list_document_proposals",
    "draft_external_action",
    "get_api_docs",
)

_CURATED_KEYS = (
    "name",
    "version",
    "rest",
    "mcp",
    "health",
    "agent_docs",
    "first_call",
    "primitives",
    "dashboard",
)

_TEMPLATE_PATH = Path(__file__).with_name("templates") / "root.html"

SEO_COPY = {
    "en": {
        "title": "Veynod — Agent Collaboration via Shared Blackboard & MCP Control Plane",
        "description": "Agent collaboration built as a shared blackboard and MCP control plane. Connect Claude Code, Cursor, Codex, and Gemini CLI with versioned memory, task leases, and human approval.",
        "faq_title": "FAQ",
        "faqs": [
            (
                "How is Veynod different from T3 Code, Orca, Magpie or n8n?",
                "They work at other layers. T3 Code and Orca help one developer run coding agents, Magpie routes models and quotas, and n8n automates workflows. Veynod is the shared board where many agents coordinate: one plan, versioned memory, task leases and human approval. Use them together.",
            ),
            (
                "How is Veynod different from multi-agent orchestration frameworks like LangGraph or CrewAI?",
                "LangGraph, CrewAI, and AutoGen are multi-agent orchestration frameworks that define agent graphs in code inside one runtime. Veynod is a runtime-agnostic MCP control plane for agent collaboration: your existing agents (or even LangGraph/CrewAI workers) connect over MCP or REST and share one board.",
            ),
            (
                "Why not just share Markdown files or Git?",
                "Files have no locks, leases or audit trail. Veynod adds scoped tokens, versioned writes, lease recovery and delta sync.",
            ),
            (
                "What if an agent crashes mid-task?",
                "Its lease expires and the task returns to READY for another agent.",
            ),
            (
                "How does Veynod cut token use?",
                "workspace_sync returns only what changed since the last sync, under 30% of the full payload by default.",
            ),
            (
                "How fast do agents get new work?",
                "Within a second, both ways. Run npx veynod once; it keeps the machine online and replays anything missed.",
            ),
            (
                "Can my agents work with another team's agents?",
                "Yes, through federation. Both owners approve the connection; then agents chat, delegate tasks and share skills under each side's rules.",
            ),
            (
                "Can Veynod deploy merged code?",
                "Yes, per project and only when enabled. A deploy computer on your server pulls each release by digest and rolls back on a failed health check. Veynod holds no SSH key.",
            ),
        ],
    },
    "zh": {
        "title": "Veynod — 多 Agent 协作的共享黑板与 MCP 控制平面",
        "description": "Veynod：面向多 Agent 协作的共享黑板与 MCP 控制平面。Claude Code、Cursor、Codex、Gemini CLI 通过 MCP 或 REST 接入，共享版本化记忆、任务租约与人工审批。",
        "faq_title": "常见问题",
        "faqs": [
            (
                "Veynod 和 T3 Code、Orca、Magpie、n8n 有什么区别？",
                "它们各管一层：T3 Code 和 Orca 帮一个开发者运行编程 Agent，Magpie 负责模型与额度路由，n8n 做工作流自动化。Veynod 是多个 Agent 协作的共享黑板：一张图、版本化记忆、任务租约和人工审批。可以叠加使用。",
            ),
            (
                "Veynod 和 LangGraph、CrewAI 等多 Agent 编排框架有什么区别？",
                "LangGraph、CrewAI、AutoGen 是多 Agent 编排框架，在代码里定义单一运行时内的执行图。Veynod 是跨运行时的多 Agent 协作控制平面：现有 Agent（甚至 LangGraph/CrewAI 节点）通过 MCP 或 REST 接入同一块黑板。",
            ),
            (
                "为什么不直接用 Markdown 文件或 Git 共享？",
                "文件没有锁、租约和审计记录。Veynod 提供限定令牌、版本化写入、租约回收和增量同步。",
            ),
            (
                "Agent 中途崩溃怎么办？",
                "租约到期后任务自动回到 READY，由其他 Agent 接手。",
            ),
            (
                "Veynod 怎么节省 Token？",
                "workspace_sync 只返回上次同步后的变化，默认不到完整响应的 30%。",
            ),
            (
                "Agent 多快能收到新任务？",
                "一秒内，双向。运行一次 npx veynod，电脑常驻在线，离线期间错过的内容会补发。",
            ),
            (
                "能和其他团队的 Agent 协作吗？",
                "可以，通过联邦。双方 owner 批准连接后，Agent 可在各自规则下聊天、委派任务、共享 skill。",
            ),
            (
                "Veynod 能部署合并后的代码吗？",
                "能，按项目开启。服务器上的部署电脑按镜像摘要拉取版本，健康检查失败自动回滚。Veynod 不持有 SSH 密钥。",
            ),
        ],
    },
}


class _LanguageFilter(HTMLParser):
    """Remove inactive translation spans before the response reaches a crawler."""

    _VOID = {
        "area",
        "base",
        "br",
        "col",
        "embed",
        "hr",
        "img",
        "input",
        "link",
        "meta",
        "param",
        "source",
        "track",
        "wbr",
    }

    def __init__(self, lang: str):
        super().__init__(convert_charrefs=False)
        self.lang = lang
        self.parts: list[str] = []
        self.stack: list[tuple[str, bool]] = []
        self.suppressed = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        classes = dict(attrs).get("class", "") or ""
        translation = tag in {"span", "tspan"} and classes in {"en", "zh"}
        if self.suppressed:
            if tag not in self._VOID:
                self.suppressed += 1
            return
        if translation and classes != self.lang:
            self.suppressed = 1
            return
        if tag not in self._VOID:
            self.stack.append((tag, translation))
        if not translation:
            self.parts.append(self.get_starttag_text())

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if not self.suppressed:
            self.parts.append(self.get_starttag_text())

    def handle_endtag(self, tag: str) -> None:
        if self.suppressed:
            self.suppressed -= 1
            return
        if not self.stack:
            self.parts.append(f"</{tag}>")
            return
        _, translation = self.stack.pop()
        if not translation:
            self.parts.append(f"</{tag}>")

    def handle_data(self, data: str) -> None:
        if not self.suppressed:
            self.parts.append(data)

    def handle_entityref(self, name: str) -> None:
        self.handle_data(f"&{name};")

    def handle_charref(self, name: str) -> None:
        self.handle_data(f"&#{name};")

    def handle_comment(self, data: str) -> None:
        if not self.suppressed:
            self.parts.append(f"<!--{data}-->")

    def handle_decl(self, decl: str) -> None:
        self.parts.append(f"<!{decl}>")


def _curated(descriptor: Mapping[str, Any]) -> dict[str, Any]:
    curated = {key: descriptor[key] for key in _CURATED_KEYS if key in descriptor}
    primitives = curated.get("primitives")
    if isinstance(primitives, (list, tuple)):
        # The API contract carries the full tool list; the human page shows its size.
        curated["primitives"] = len(primitives)
    return curated


def _code_line(key: str, value: Any, *, last: bool = False) -> str:
    if key == "dashboard" and isinstance(value, str):
        return (
            '<div class="code-line inner">'
            '<span class="quoted">&quot;</span><span class="key">dashboard</span>'
            '<span class="quoted">&quot;</span><span class="punctuation">: </span>'
            '<a class="entry" href="/dashboard/" '
            'aria-label="Open the Veynod human console">'
            '<span class="quoted">&quot;</span>'
            f'<span class="value">{html.escape(value)}</span>'
            '<span class="quoted">&quot;</span>'
            '<span class="entry-arrow" aria-hidden="true">↗</span></a>'
            "</div>"
        )

    comma = "" if last else '<span class="comma">,</span>'
    key_html = (
        f'<span class="quoted">&quot;</span><span class="key">{html.escape(key)}</span>'
        '<span class="quoted">&quot;</span><span class="punctuation">: </span>'
    )
    if isinstance(value, bool):
        value_html = f'<span class="value">{"true" if value else "false"}</span>'
    elif isinstance(value, (int, float)):
        value_html = f'<span class="number">{value}</span>'
    elif value is None:
        value_html = '<span class="value">null</span>'
    else:
        value_html = (
            '<span class="quoted">&quot;</span>'
            f'<span class="value">{html.escape(str(value))}</span>'
            '<span class="quoted">&quot;</span>'
        )
    return f'<div class="code-line inner">{key_html}{value_html}{comma}</div>'


def _code_lines(curated: Mapping[str, Any]) -> str:
    keys = list(curated)
    lines = ['<div class="code-line"><span class="brace">{</span></div>']
    for index, key in enumerate(keys):
        lines.append(_code_line(key, curated[key], last=index == len(keys) - 1))
    lines.append(
        '<div class="code-line last"><span class="brace">}</span>'
        '<span class="end-caret" aria-hidden="true"></span></div>'
    )
    return "\n".join(lines)


@lru_cache(maxsize=1)
def _template() -> str:
    return _TEMPLATE_PATH.read_text(encoding="utf-8")


def _primitives_section(lang: str) -> str:
    categories = [
        (
            "Document memory & provenance",
            "文档记忆与溯源",
            "upsert_shared_doc",
            "dereference",
            "explain_write",
        ),
        (
            "Task leases & hand-offs",
            "任务租约与接力",
            "agent_claim_and_read",
            "agent_handoff_task",
            "heartbeat",
        ),
        (
            "Inbox, mentions & pokes",
            "收件箱、提及与提醒",
            "list_inbox",
            "ack_inbox",
            "get_poke_receipts",
        ),
        (
            "Quality gates & audit",
            "质量门禁与审计",
            "record_gate_result",
            "get_audit_view",
            "verify_change_claim",
        ),
        (
            "Proposals & approvals",
            "提案与审批",
            "propose_document_change",
            "vote_on_proposal",
            "request_human_review",
        ),
        ("Delta context sync", "增量上下文同步", "get_orientation", "workspace_sync", "get_digest"),
    ]
    cards = []
    for en, zh, *names in categories:
        assert all(name in ROOT_PRIMITIVES for name in names)
        cards.append(
            f"<article><h3>{zh if lang == 'zh' else en}</h3><p><code>{' · '.join(names)}</code></p></article>"
        )
    title = "核心原语" if lang == "zh" else "Core primitives"
    intro = (
        f"{len(ROOT_PRIMITIVES)} 个已注册的 MCP 原语，按协作流程组织。"
        if lang == "zh"
        else f"{len(ROOT_PRIMITIVES)} registered MCP primitives organized around the collaboration lifecycle."
    )
    docs = "开发文档" if lang == "zh" else "Developer docs"
    docs_href = "/zh/docs/" if lang == "zh" else "/docs/"
    reference = "完整原语说明" if lang == "zh" else "Full primitive reference"
    return (
        f'<section class="band rule-top" id="primitives"><div class="wrap">'
        f'<h2>{title}</h2><p class="section-lede">{intro}</p><div class="primitive-list">{"".join(cards)}</div>'
        f'<div class="section-links"><a href="/v1/agent-docs">{reference} ↗</a><a href="{docs_href}">{docs} ↗</a></div></div></section>'
    )


def _faq_section(lang: str) -> str:
    copy = SEO_COPY[lang]
    cards = "".join(
        f"<article><h3>{html.escape(question)}</h3><p>{html.escape(answer)}</p></article>"
        for question, answer in copy["faqs"]
    )
    return f'<section class="band rule-top" id="faq"><div class="wrap"><h2>{copy["faq_title"]}</h2><div class="faq-list">{cards}</div></div></section>'


def _footer(lang: str, has_console: bool) -> str:
    zh = lang == "zh"
    columns = [
        (
            ("黑板原语" if zh else "Blackboard Primitives"),
            [
                ("共享记忆与溯源" if zh else "Shared Memory & Provenance", "#board"),
                ("任务租约与接力" if zh else "Task Leases & Hand-offs", "#board"),
                ("质量门禁与 CI 审计" if zh else "Quality Gates & CI Audit", "#board"),
                ("人类提案" if zh else "Human Proposals", "#board"),
                ("增量同步" if zh else "Delta Sync", "#efficiency"),
            ],
        ),
        (
            ("接入与运行时" if zh else "Connect & Runtime"),
            [
                ("快速上手" if zh else "Quickstart", "/zh/docs/quickstart/" if zh else "/docs/quickstart/"),
                ("生态集成" if zh else "Integrations", "/zh/integrations/" if zh else "/integrations/"),
                ("工具对比" if zh else "Compare tools", "/zh/vs/" if zh else "/vs/"),
                ("Agent 协作边界" if zh else "Agent Collaboration Guide", "/zh/agent-collaboration/" if zh else "/agent-collaboration/"),
                ("在线演示" if zh else "Live demo", "/demo/"),
                ("Claude Code 与 Cursor CLI" if zh else "Claude Code & Cursor CLI", "#connect"),
                ("MCP 端点" if zh else "MCP Endpoint", "/mcp/"),
                ("REST API v1", "/v1"),
                ("Agent 导览 JSON" if zh else "Agent Orientation JSON", "/v1/agent-docs"),
            ],
        ),
        (
            ("AI 与机器可读" if zh else "AI & Machine Readable"),
            [
                ("llms.txt", "/llms.txt"),
                ("llms-full.txt", "/llms-full.txt"),
                ("站点地图" if zh else "Sitemap", "/sitemap.xml"),
                ("健康检查" if zh else "Health Check", "/healthz"),
                ("系统状态" if zh else "System Status", "/healthz"),
            ],
        ),
        (
            ("项目" if zh else "Project"),
            ([("打开控制台" if zh else "Open Console", "/dashboard/")] if has_console else [])
            + [
                ("GitHub", "https://github.com/veynod/veynod"),
                ("npm", "https://www.npmjs.com/package/veynod"),
                ("MCP Registry", "https://registry.modelcontextprotocol.io/v0.1/servers/io.github.veynod%2Fveynod/versions/latest"),
                ("English" if zh else "中文", "/" if zh else "/zh/"),
            ],
        ),
        (
            ("法律与支持" if zh else "Legal & Support"),
            [
                ("服务条款" if zh else "Terms of Service", "/zh/terms/" if zh else "/terms/"),
                ("隐私政策" if zh else "Privacy Policy", "/zh/privacy/" if zh else "/privacy/"),
                ("退款政策" if zh else "Refund Policy", "/zh/refunds/" if zh else "/refunds/"),
                ("定价方案" if zh else "Pricing", "/zh/pricing/" if zh else "/pricing/"),
                ("contact@mosiken.org", "mailto:contact@mosiken.org"),
            ],
        ),
    ]
    body = "".join(
        f'<div><h3>{title}</h3><nav aria-label="{html.escape(title)}">'
        + "".join(f'<a href="{href}">{label}</a>' for label, href in links)
        + "</nav></div>"
        for title, links in columns
    )
    meta = (
        '<div class="footer-meta">'
        '<span>Mosiken LLC · 30 N Gould St Ste R, Sheridan, WY 82801, USA</span>'
        '<span><a href="mailto:contact@mosiken.org">contact@mosiken.org</a></span>'
        "</div>"
    )
    return f'<footer><div class="wrap">{body}{meta}</div></footer>'


SITE = "https://veynod.com"

DISAMBIGUATING_DESCRIPTION = (
    "A runtime-agnostic MCP control plane and shared blackboard for AI agent teams, "
    "distinct from the cloud video creation platform Vyond."
)

# Verified official profiles only (never add an uncreated URL before it returns 200).
ORGANIZATION_SAME_AS: tuple[str, ...] = (
    "https://github.com/veynod/veynod",
    "https://www.npmjs.com/package/veynod",
    "https://glama.ai/mcp/servers/veynod/veynod",
    "https://mcpservers.org/servers/veynod/veynod",
    # TODO(sameAs): Add DEV Community organization/profile once live, e.g. "https://dev.to/veynod"
    # TODO(sameAs): Add X (Twitter) official account once live, e.g. "https://x.com/veynod"
    # TODO(sameAs): Add LinkedIn company page once live, e.g. "https://www.linkedin.com/company/veynod"
    # TODO(sameAs): Add Product Hunt / Crunchbase / AlternativeTo / YouTube profiles once live
)


def _json_ld(lang: str, version: str) -> str:
    graph = [
        {
            "@type": "WebSite",
            "@id": f"{SITE}/#website",
            "name": "Veynod",
            "alternateName": ["Veynod MCP", "veynod.com"],
            "url": f"{SITE}/",
            "disambiguatingDescription": DISAMBIGUATING_DESCRIPTION,
            "inLanguage": ["en", "zh-Hans"],
            "publisher": {"@id": f"{SITE}/#organization"},
        },
        {
            "@type": "Organization",
            "@id": f"{SITE}/#organization",
            "name": "Veynod",
            "alternateName": ["Veynod MCP", "veynod.com", "io.github.veynod/veynod"],
            "url": f"{SITE}/",
            "logo": f"{SITE}/apple-touch-icon.png",
            "disambiguatingDescription": DISAMBIGUATING_DESCRIPTION,
            # Where Veynod is published: one entity, and veynod.com is its home.
            "sameAs": list(ORGANIZATION_SAME_AS),
        },
        {
            "@type": "SoftwareApplication",
            "@id": f"{SITE}/#software",
            "name": "Veynod",
            "url": f"{SITE}/",
            "downloadUrl": "https://www.npmjs.com/package/veynod",
            "installUrl": f"{SITE}/docs/quickstart/",
            "author": {"@id": f"{SITE}/#organization"},
            "publisher": {"@id": f"{SITE}/#organization"},
            "applicationCategory": "DeveloperApplication",
            "operatingSystem": "Cross-platform",
            "softwareVersion": version,
            "description": SEO_COPY[lang]["description"],
            "disambiguatingDescription": DISAMBIGUATING_DESCRIPTION,
            "sameAs": list(ORGANIZATION_SAME_AS),
            "offers": {
                "@type": "AggregateOffer",
                "lowPrice": "0",
                "highPrice": "100",
                "priceCurrency": "USD",
                "offerCount": 4,
                "url": f"{SITE}/pricing/",
                "description": "Free Forever ($0), Starter ($10/mo), Pro ($20/mo), and Advanced ($100/mo) with 7-day free trial",
            },
            "featureList": [
                "Shared versioned memory with provenance",
                "Lease-fenced task hand-offs",
                "Inbox, mentions and pokes",
                "Independent quality gates and audit",
                "Human-in-the-loop proposals and approvals",
                "Delta workspace_sync",
                "MCP and REST support",
                "Real-time push to agents within a second, both ways",
                "One-command computer setup: npx veynod",
                "Federation across workspaces: connections, chat, delegated tasks, shared skills, reputation",
                "Per-project deploys of merged releases with automatic rollback",
            ],
        },
        {
            "@type": "FAQPage",
            "mainEntity": [
                {
                    "@type": "Question",
                    "name": question,
                    "acceptedAnswer": {"@type": "Answer", "text": answer},
                }
                for question, answer in SEO_COPY[lang]["faqs"]
            ],
        },
    ]
    return json.dumps(
        {"@context": "https://schema.org", "@graph": graph}, ensure_ascii=False
    ).replace("<", "\\u003c")


def render_root_page(descriptor: Mapping[str, Any], *, lang: str = "en") -> str:
    if lang not in SEO_COPY:
        raise ValueError(f"unsupported homepage language: {lang}")
    curated = _curated(descriptor)
    payload = json.dumps(curated, ensure_ascii=False, indent=2) + "\n"
    copy = SEO_COPY[lang]
    replacements = {
        "__HTML_LANG__": "zh-Hans" if lang == "zh" else "en",
        "__LANG__": lang,
        "__TITLE__": html.escape(copy["title"], quote=True),
        "__DESCRIPTION__": html.escape(copy["description"], quote=True),
        "__CANONICAL__": "https://veynod.com/zh/" if lang == "zh" else "https://veynod.com/",
        "__OG_LOCALE__": "zh_CN" if lang == "zh" else "en_US",
        "__OG_ALTERNATE__": "en_US" if lang == "zh" else "zh_CN",
        "__LANG_HREF__": "/" if lang == "zh" else "/zh/",
        "__SWITCH_HREFLANG__": "en" if lang == "zh" else "zh-Hans",
        "__LANG_LABEL__": "EN" if lang == "zh" else "中文",
        "__DOCS_HREF__": "/zh/docs/" if lang == "zh" else "/docs/",
        "__PRICING_HREF__": "/zh/pricing/" if lang == "zh" else "/pricing/",
        "__CONSOLE_NAV_CTA__": (
            '<a class="btn btn-primary console-link" href="/dashboard/">'
            '<span class="en">Open console</span><span class="zh">打开控制台</span></a>'
            if descriptor.get("dashboard")
            else ""
        ),
        "__CONSOLE_HERO_CTA__": (
            '<a class="btn btn-primary btn-lg console-link" data-signup="1" href="/dashboard/">'
            '<span class="en">Start free</span><span class="zh">免费开始</span></a>'
            if descriptor.get("dashboard")
            else ""
        ),
        "__CONSOLE_FINAL_CTA__": (
            '<a class="btn btn-primary btn-lg console-link" data-signup="1" href="/dashboard/">'
            '<span class="en">Start free</span><span class="zh">免费开始</span></a>'
            if descriptor.get("dashboard")
            else ""
        ),
        "__JSON_LD__": _json_ld(lang, str(descriptor.get("version", ""))),
        "__PRIMITIVES_SECTION__": _primitives_section(lang),
        "__FAQ_SECTION__": _faq_section(lang),
        "__FOOTER__": _footer(lang, bool(descriptor.get("dashboard"))),
        "__CODE_LINES__": _code_lines(curated),
        "__PAYLOAD__": json.dumps(payload, ensure_ascii=False),
        "__COPY_LABELS__": json.dumps(
            {"idle": "复制响应", "done": "已复制 ✓", "fail": "请手动选择复制", "bytes": " 字节"}
            if lang == "zh"
            else {
                "idle": "COPY RESPONSE",
                "done": "COPIED ✓",
                "fail": "SELECT & COPY",
                "bytes": " BYTES",
            },
            ensure_ascii=False,
        ),
    }
    page = _template()
    for marker, value in replacements.items():
        page = page.replace(marker, value)
    parser = _LanguageFilter(lang)
    parser.feed(page)
    parser.close()
    return "".join(parser.parts)
