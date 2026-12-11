"""Dedicated bilingual boundary page (/agent-collaboration/ and /zh/agent-collaboration/).

Clarifies the four distinct layers:
- agent collaboration (Veynod's core layer: shared blackboard & MCP control plane)
- multi-agent orchestration (in-process frameworks like LangGraph, CrewAI, AutoGen)
- agent harness (execution shells/runtimes like Claude Code, Codex, Gemini CLI, DeepSeek Harness)
- agent cluster (compute/infrastructure layer)
"""

# ruff: noqa: E501

from __future__ import annotations

import html
from functools import lru_cache

from app.root_page import SITE
from app.vs_pages import UPDATED_DATE, _page_shell


def _json_ld(lang: str, canonical: str, title: str, description: str, faqs: list[tuple[str, str]]) -> dict[str, object]:
    zh = lang == "zh"
    return {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "TechArticle",
                "@id": f"{SITE}{canonical}#article",
                "url": f"{SITE}{canonical}",
                "headline": title,
                "description": description,
                "inLanguage": "zh-Hans" if zh else "en",
                "dateModified": UPDATED_DATE,
                "publisher": {"@id": f"{SITE}/#organization"},
                "isPartOf": {"@id": f"{SITE}/#website"},
            },
            {
                "@type": "FAQPage",
                "@id": f"{SITE}{canonical}#faq",
                "mainEntity": [
                    {
                        "@type": "Question",
                        "name": q,
                        "acceptedAnswer": {"@type": "Answer", "text": a},
                    }
                    for q, a in faqs
                ],
            },
        ],
    }


@lru_cache(maxsize=8)
def render_collaboration_page(lang: str = "en", has_console: bool = True) -> str:
    zh = lang == "zh"
    en_path, zh_path = "/agent-collaboration/", "/zh/agent-collaboration/"
    canonical = zh_path if zh else en_path
    prefix = "/zh" if zh else ""

    if zh:
        title = "Agent 协作 vs 多 Agent 编排、Harness 与集群：四层边界指南 | Veynod"
        description = (
            "讲清 Agent 协作（共享黑板与 MCP 控制平面）、多 Agent 编排框架（LangGraph/CrewAI）、"
            "Agent Harness（Claude Code/Gemini CLI）与 Agent Cluster 的层次边界与组合用法。"
        )
        badge = "架构边界 · 四层对照"
        h1 = "Agent 协作、多 Agent 编排、Harness 与集群有什么区别？"
        lede = (
            "这四个词经常被混用，但它们分别位于不同的技术层。"
            "Veynod 专注在 <strong>Agent 协作层（Agent Collaboration）</strong>——"
            "通过共享黑板与 MCP 控制平面，让不同运行时的代理共享版本化记忆、任务租约与人工审批；"
            "Veynod 不是编排框架、不是 Agent Harness，也不是算力集群。"
        )
        rows = [
            (
                "Agent 协作层<br>（Agent Collaboration）",
                "跨运行时共享状态、版本化记忆、依赖任务租约、质量门禁与人工审批。",
                "<strong>Veynod</strong>（共享黑板 + MCP 控制平面）",
                "把 Claude Code、Cursor、Codex、Gemini CLI 等不同工具接到同一块板上协同交付。",
            ),
            (
                "多 Agent 编排框架<br>（Multi-Agent Orchestration）",
                "在单一代码库或运行时内，用代码定义节点、边、路由与状态图。",
                "LangGraph、CrewAI、AutoGen",
                "适合在应用进程内部编排确定性工作流；可作为单个节点通过 MCP/REST 接入 Veynod。",
            ),
            (
                "Agent Harness<br>（执行壳 / 运行时）",
                "把模型包装成可执行代理：文件读写、终端命令、工具调用与上下文循环。",
                "Claude Code、Codex、Gemini CLI、DeepSeek Harness",
                "负责单个代理如何干活；多个 Harness 通过 Veynod 共享计划与进度。",
            ),
            (
                "Agent Cluster<br>（算力与节点集群）",
                "管理多台机器、容器池、GPU/CPU 调度与进程扩缩容。",
                "Kubernetes、Nomad、自建多机集群",
                "提供底层算力与执行环境；Veynod 负责机器上代理之间的任务协作与审批，不替代基础设施调度。",
            ),
        ]
        faqs = [
            (
                "Veynod 是多 Agent 编排框架（multi-agent orchestration framework）吗？",
                "不是。LangGraph、CrewAI、AutoGen 在代码里编排进程内代理图；Veynod 是外置于运行时的 MCP 控制平面与共享黑板，负责多工具、多机器之间的 Agent 协作。",
            ),
            (
                "Veynod 是 Agent Harness 吗？",
                "不是。Claude Code、Gemini CLI、Codex 和 DeepSeek Harness 是执行任务的 Agent Harness。Veynod 通过 npx veynod 和 MCP 把这些 Harness 接到同一块黑板上协作。",
            ),
            (
                "可以把编排框架或不同 Harness 一起接到 Veynod 吗？",
                "可以。例如用 Gemini CLI 做大上下文调研、用 Claude Code 写代码、再让一个 LangGraph 服务作为专家节点，通过 MCP 或 REST 共用同一套任务租约与人工审批门禁。",
            ),
        ]
        sections_html = """
<h2>为什么 Veynod 主攻「Agent 协作」而不是重造编排框架或 Harness？</h2>
<p>现实研发团队很少把所有工作锁死在某一个 Python 框架里：一个开发者可能同时开着 <a href="{prefix}/integrations/claude-code/" style="color:var(--accent)">Claude Code</a>、<a href="{prefix}/integrations/gemini-cli/" style="color:var(--accent)">Gemini CLI</a>、<a href="{prefix}/integrations/cursor/" style="color:var(--accent)">Cursor</a> 与 <a href="{prefix}/integrations/codex/" style="color:var(--accent)">Codex</a>，甚至还会挂载内部脚本或 <a href="{prefix}/vs/langgraph/" style="color:var(--accent)">LangGraph</a> / <a href="{prefix}/vs/crewai/" style="color:var(--accent)">CrewAI</a> 服务。</p>
<p>一旦跨出单一进程，真正的痛点不再是「怎么写状态图」，而是<strong>多代理如何共享真相、避免重复改同一份代码、在崩溃后自动交接任务，以及在合并前由人拍板</strong>。这正是共享黑板与 MCP 控制平面解决的协作问题。</p>
"""
        links_html = f"""
<div class="cta-row">
  <a class="pill primary" href="{prefix}/">返回 Veynod 首页</a>
  <a class="pill" href="{prefix}/docs/quickstart/">阅读快速上手文档</a>
  <a class="pill" href="{prefix}/integrations/gemini-cli/">Gemini CLI + Claude Code 接入</a>
  <a class="pill" href="{prefix}/vs/">查看控制面 vs 编排框架对比</a>
</div>
"""
        table_headers = ("概念层", "解决什么问题", "代表产品", "与 Veynod 的关系")
        crumb_label = "Agent 协作边界"
        faq_heading = "常见问题"
    else:
        title = "Agent Collaboration vs Multi-Agent Orchestration, Harness & Cluster | Veynod"
        description = (
            "Clear architectural boundary between agent collaboration (shared blackboard & MCP control plane), "
            "multi-agent orchestration frameworks (LangGraph/CrewAI), agent harnesses (Claude Code/Gemini CLI), and agent clusters."
        )
        badge = "Architecture · Layer Boundaries"
        h1 = "Agent Collaboration vs. Orchestration, Harness & Agent Cluster"
        lede = (
            "These four terms describe different layers of the stack. "
            "Veynod focuses strictly on <strong>agent collaboration</strong> — a shared blackboard and MCP control plane "
            "where agents across runtimes share versioned memory, task leases, and human approval. "
            "Veynod is not an orchestration framework, not an agent harness, and not an infrastructure cluster."
        )
        rows = [
            (
                "Agent Collaboration<br>(Shared Blackboard / MCP Control Plane)",
                "Cross-runtime shared state, versioned memory with provenance, time-bounded task leases, quality gates, and human approval.",
                "<strong>Veynod</strong>",
                "Core layer: connects Claude Code, Cursor, Codex, Gemini CLI, and custom REST/MCP agents onto one shared board.",
            ),
            (
                "Multi-Agent Orchestration<br>(In-Process Framework)",
                "Defining stateful graphs, edges, roles, and execution loops inside application code.",
                "LangGraph, CrewAI, AutoGen",
                "Complementary: a LangGraph or CrewAI worker can join a Veynod workspace over MCP or REST without making Veynod a code framework.",
            ),
            (
                "Agent Harness<br>(Execution Runtime / Shell)",
                "Wrapping an LLM with tool calling, terminal access, file editing, and a local execution loop.",
                "Claude Code, Codex, Gemini CLI, DeepSeek Harness",
                "Connected clients: Veynod wires existing harnesses together over MCP rather than replacing them.",
            ),
            (
                "Agent Cluster<br>(Compute & Fleet Infrastructure)",
                "Provisioning machines, container pools, GPU/CPU scheduling, and process autoscaling.",
                "Kubernetes, Nomad, multi-host runner pools",
                "Infrastructure layer: Veynod coordinates tasks and approvals across machines without acting as a cluster scheduler.",
            ),
        ]
        faqs = [
            (
                "Is Veynod a multi-agent orchestration framework like LangGraph or CrewAI?",
                "No. Multi-agent orchestration frameworks define agent graphs inside code in one runtime. Veynod is an external, runtime-agnostic MCP control plane for agent collaboration across tools and machines.",
            ),
            (
                "Is Veynod an agent harness?",
                "No. Claude Code, Codex, Gemini CLI, and DeepSeek Harness are agent harnesses that execute local loops and tools. Veynod connects multiple harnesses to one shared blackboard via MCP.",
            ),
            (
                "Can I combine orchestration frameworks and different harnesses on Veynod?",
                "Yes. You can connect Gemini CLI for large-context research, Claude Code or Codex for implementation, and a LangGraph or CrewAI worker over REST/MCP — all sharing one task graph, delta sync, and human approval queue.",
            ),
        ]
        sections_html = """
<h2>Why Veynod focuses on agent collaboration instead of being another harness or framework</h2>
<p>Real engineering teams rarely standardize on a single in-process Python framework. One team may run <a href="/integrations/claude-code/" style="color:var(--accent)">Claude Code</a>, <a href="/integrations/gemini-cli/" style="color:var(--accent)">Gemini CLI</a>, <a href="/integrations/cursor/" style="color:var(--accent)">Cursor</a>, and <a href="/integrations/codex/" style="color:var(--accent)">Codex</a> alongside custom workers or <a href="/vs/langgraph/" style="color:var(--accent)">LangGraph</a> / <a href="/vs/crewai/" style="color:var(--accent)">CrewAI</a> services.</p>
<p>Once work crosses process or tool boundaries, the hard problem is no longer defining a local graph in code — it is <strong>keeping shared memory versioned, preventing duplicate edits with task leases, recovering from crashes, and gating merges on human approval</strong>. That is the agent collaboration layer Veynod owns.</p>
"""
        links_html = """
<div class="cta-row">
  <a class="pill primary" href="/">Back to Veynod Home</a>
  <a class="pill" href="/docs/quickstart/">Read the Quickstart</a>
  <a class="pill" href="/integrations/gemini-cli/">Connect Gemini CLI &amp; Claude Code</a>
  <a class="pill" href="/vs/">Control Plane vs. Frameworks (/vs/)</a>
</div>
"""
        table_headers = ("Layer", "What It Solves", "Examples", "Relationship to Veynod")
        crumb_label = "Agent Collaboration"
        faq_heading = "FAQ"

    self_attr = ' class="self"'
    table_rows = "".join(
        f"<tr><th>{layer}</th><td>{solves}</td><td>{examples}</td>"
        f"<td{self_attr if idx == 0 else ''}>{rel}</td></tr>"
        for idx, (layer, solves, examples, rel) in enumerate(rows)
    )
    faq_html = "".join(
        f'<div class="faq-item"><h3>{html.escape(q)}</h3><p>{html.escape(a)}</p></div>'
        for q, a in faqs
    )

    body = (
        f'<nav class="crumb" aria-label="Breadcrumb">'
        f'<a href="{prefix or "/"}">{"首页" if zh else "Home"}</a>'
        f"<span>/</span><span>{crumb_label}</span>"
        f"</nav>"
        f'<span class="badge">{badge}</span>'
        f"<h1>{html.escape(h1)}</h1>"
        f'<p class="lede">{lede}</p>'
        f"{links_html}"
        f'<div class="table-wrap"><table><thead><tr>'
        f"<th>{table_headers[0]}</th><th>{table_headers[1]}</th><th>{table_headers[2]}</th><th>{table_headers[3]}</th>"
        f"</tr></thead><tbody>{table_rows}</tbody></table></div>"
        f"{sections_html}"
        f"<h2>{faq_heading}</h2>"
        f"{faq_html}"
    )

    return _page_shell(
        lang=lang,
        canonical_path=canonical,
        en_path=en_path,
        zh_path=zh_path,
        title=title,
        description=description,
        json_ld=_json_ld(lang, canonical, title, description, faqs),
        body_html=body,
        has_console=has_console,
    )
