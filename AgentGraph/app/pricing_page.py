"""Server-rendered pricing and Paddle Checkout page (/pricing/ and /zh/pricing/)."""

# ruff: noqa: E501

from __future__ import annotations

import html
import json
from dataclasses import dataclass

from app.root_page import SITE
from app.vs_pages import _page_shell


@dataclass(frozen=True)
class PricingPlan:
    slug: str
    name: str
    product_id: str
    month_price_id: str
    year_price_id: str
    month_fallback: str
    year_fallback: str
    featured: bool
    summary_en: str
    summary_zh: str
    features_en: tuple[str, ...]
    features_zh: tuple[str, ...]


PLANS: tuple[PricingPlan, ...] = (
    PricingPlan(
        slug="starter",
        name="Starter",
        product_id="pro_01m92eggvgn65wry843rfjzweb",
        month_price_id="pri_01m92ek3a07ekapvdnpq0psq45",
        year_price_id="pri_01m92enftkf4yhks6fjhhn6nr0",
        month_fallback="$10.00",
        year_fallback="$100.00",
        featured=False,
        summary_en="For solo builders and small multi-agent setups getting started.",
        summary_zh="适合个人开发者与小型多 Agent 协作起步。",
        features_en=(
            "7-day free trial included",
            "Shared blackboard & MCP control plane",
            "Versioned memory & task leases",
            "Claude Code, Cursor, Codex & Gemini CLI",
        ),
        features_zh=(
            "包含 7 天免费试用",
            "共享黑板与 MCP 控制平面",
            "版本化记忆与任务租约",
            "支持 Claude Code、Cursor、Codex 与 Gemini CLI",
        ),
    ),
    PricingPlan(
        slug="pro",
        name="Pro",
        product_id="pro_01m92epazykz0a7h5e3bm8kpds",
        month_price_id="pri_01m92eqc485pbawyjpp77m8wps",
        year_price_id="pri_01m92ercebb29r7yvy4azet02w",
        month_fallback="$20.00",
        year_fallback="$200.00",
        featured=True,
        summary_en="For active AI teams shipping with quality gates and human approvals.",
        summary_zh="适合高频协作的 AI 团队，含质量门禁与人工审批。",
        features_en=(
            "7-day free trial included",
            "Everything in Starter",
            "Higher workspace & concurrency limits",
            "Approval queues, audit trail & delta sync",
        ),
        features_zh=(
            "包含 7 天免费试用",
            "包含 Starter 全部能力",
            "更高工作区配额与并发上限",
            "人工审批队列、审计追踪与增量同步",
        ),
    ),
    PricingPlan(
        slug="advanced",
        name="Advanced",
        product_id="pro_01m92es9w6pz677s04p99g3xck",
        month_price_id="pri_01m92evg2tzh12g90tke9zncz4",
        year_price_id="pri_01m92ewdtattksmz2ef4wg0zgz",
        month_fallback="$100.00",
        year_fallback="$1,000.00",
        featured=False,
        summary_en="For organizations running multi-workspace agent fleets at scale.",
        summary_zh="适合大规模运行多工作区 Agent 集群的团队与企业。",
        features_en=(
            "7-day free trial included",
            "Everything in Pro",
            "Multi-workspace federation & priority support",
            "Dedicated limits for production agent fleets",
        ),
        features_zh=(
            "包含 7 天免费试用",
            "包含 Pro 全部能力",
            "多工作区联邦与优先技术支持",
            "面向生产级 Agent 集群的更高配额",
        ),
    ),
)


def _pricing_json_ld(lang: str, canonical: str) -> dict[str, object]:
    zh = lang == "zh"
    return {
        "@context": "https://schema.org",
        "@type": "WebPage",
        "@id": f"{SITE}{canonical}#webpage",
        "url": f"{SITE}{canonical}",
        "name": "Veynod 定价方案" if zh else "Veynod Pricing",
        "description": (
            "Veynod 订阅方案：Starter、Pro 与 Advanced，均包含 7 天免费试用。"
            if zh
            else "Veynod subscription plans: Starter, Pro, and Advanced, all with a 7-day free trial."
        ),
        "inLanguage": "zh-Hans" if zh else "en",
        "isPartOf": {"@id": f"{SITE}/#website"},
    }


def render_pricing_page(
    *,
    lang: str = "en",
    has_console: bool = True,
    paddle_client_token: str = "",
    paddle_env: str = "production",
) -> str:
    zh = lang == "zh"
    en_path, zh_path = "/pricing/", "/zh/pricing/"
    canonical = zh_path if zh else en_path
    title = "定价方案 | Veynod" if zh else "Pricing | Veynod"
    description = (
        "选择适合你团队的 Veynod 方案：Starter、Pro 与 Advanced，支持按月或按年订阅，均包含 7 天免费试用。"
        if zh
        else "Simple plans for AI agent teams: Starter, Pro, and Advanced with monthly or annual billing and a 7-day free trial."
    )

    cards_html = []
    for plan in PLANS:
        features = plan.features_zh if zh else plan.features_en
        summary = plan.summary_zh if zh else plan.summary_en
        badge = (
            f'<span class="badge">{"推荐方案" if zh else "Most popular"}</span>'
            if plan.featured
            else '<span class="badge" style="visibility:hidden">-</span>'
        )
        items_html = "".join(f"<li>{html.escape(f)}</li>" for f in features)
        btn_cls = "pill primary" if plan.featured else "pill"
        card_cls = "pricing-card featured" if plan.featured else "pricing-card"
        cards_html.append(
            f'<article class="{card_cls}" data-plan="{plan.slug}">'
            f'<div class="pricing-head">{badge}<h2>{html.escape(plan.name)}</h2>'
            f'<p class="pricing-desc">{html.escape(summary)}</p></div>'
            f'<div class="pricing-price">'
            f'<span class="price-amount" '
            f'data-month-id="{plan.month_price_id}" data-year-id="{plan.year_price_id}" '
            f'data-month-fallback="{html.escape(plan.month_fallback)}" data-year-fallback="{html.escape(plan.year_fallback)}">'
            f"{html.escape(plan.month_fallback)}</span>"
            f'<span class="price-period" data-month-label="{"/ 月" if zh else "/ month"}" data-year-label="{"/ 年" if zh else "/ year"}">'
            f'{"/ 月" if zh else "/ month"}</span>'
            f"</div>"
            f'<p class="trial-note">{"7 天免费试用 · 到期前可随时取消" if zh else "7-day free trial · Cancel anytime"}</p>'
            f'<button type="button" class="{btn_cls} checkout-btn" '
            f'data-month-id="{plan.month_price_id}" data-year-id="{plan.year_price_id}">'
            f'{"开始 7 天免费试用" if zh else "Start 7-day free trial"}</button>'
            f'<ul class="pricing-features">{items_html}</ul>'
            f"</article>"
        )

    paddle_cfg = json.dumps(
        {
            "token": paddle_client_token.strip(),
            "env": "sandbox" if paddle_env == "sandbox" else "production",
            "zh": zh,
            "priceIds": [
                pid
                for plan in PLANS
                for pid in (plan.month_price_id, plan.year_price_id)
            ],
        },
        ensure_ascii=False,
    ).replace("</", "<\\/")

    body = f"""
<style>
.pricing-top {{ margin: 18px 0 28px; }}
.billing-toggle {{
  display: inline-flex; align-items: center; gap: 4px; padding: 4px;
  background: var(--surface); border: 1px solid var(--line); border-radius: 999px;
  margin-bottom: 24px;
}}
.billing-toggle button {{
  border: 0; background: transparent; color: var(--text-2); cursor: pointer;
  padding: 8px 16px; border-radius: 999px; font-size: 13px; font-weight: 600;
  font-family: inherit; transition: background-color .15s ease, color .15s ease;
}}
.billing-toggle button.active {{
  background: var(--text); color: #fff;
}}
.billing-save {{
  display: inline-block; margin-left: 6px; padding: 2px 7px; border-radius: 999px;
  font-size: 11px; background: var(--accent-soft); color: var(--accent);
}}
.pricing-grid {{
  display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 18px; margin: 8px 0 36px;
}}
.pricing-card {{
  background: var(--surface); border: 1px solid var(--line); border-radius: 18px;
  padding: 24px; display: flex; flex-direction: column;
}}
.pricing-card.featured {{
  border-color: var(--accent);
  box-shadow: 0 12px 32px rgba(120, 86, 255, 0.08);
}}
.pricing-card h2 {{ margin: 10px 0 8px; font-size: 22px; }}
.pricing-desc {{ margin: 0 0 18px; font-size: 14px; color: var(--text-2); min-height: 44px; }}
.pricing-price {{ display: flex; align-items: baseline; gap: 6px; margin-bottom: 6px; }}
.price-amount {{ font-size: 34px; font-weight: 600; letter-spacing: -.03em; color: var(--text); }}
.price-period {{ font-size: 14px; color: var(--text-3); }}
.trial-note {{ margin: 0 0 18px; font-size: 12px; color: var(--accent); font-weight: 500; }}
.checkout-btn {{ width: 100%; justify-content: center; cursor: pointer; padding: 10px 16px; font-size: 14px; font-family: inherit; }}
.pricing-features {{ margin: 20px 0 0; padding: 18px 0 0 18px; border-top: 1px solid var(--line); color: var(--text-2); font-size: 14px; display: flex; flex-direction: column; gap: 8px; }}
.pricing-notice {{ margin: 0 0 20px; padding: 12px 16px; border-radius: 12px; background: var(--accent-soft); border: 1px solid rgba(120,86,255,.22); font-size: 13px; color: var(--text); display: none; }}
.free-band {{
  margin: 0 0 28px; padding: 18px 22px; border-radius: 16px; background: var(--surface);
  border: 1px solid var(--line); display: flex; flex-wrap: wrap; align-items: center;
  justify-content: space-between; gap: 12px 20px;
}}
.free-band strong {{ font-size: 15px; color: var(--text); }}
.free-band p {{ margin: 3px 0 0; font-size: 13.5px; color: var(--text-2); }}
.pricing-legal {{ font-size: 13px; color: var(--text-3); margin-top: 12px; }}
.pricing-legal a {{ color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }}
</style>

<nav class="crumb" aria-label="Breadcrumb">
  <a href="{"/zh/" if zh else "/"}">{"首页" if zh else "Home"}</a>
  <span>/</span>
  <span>{"定价" if zh else "Pricing"}</span>
</nav>

<div class="pricing-top">
  <span class="badge">{"所有方案均含 7 天免费试用" if zh else "7-day free trial on all plans"}</span>
  <h1>{"简单透明的团队定价" if zh else "Simple pricing for AI agent teams"}</h1>
  <p class="lede">
    {"按你的工作区规模选择方案，自动支持本地货币显示与税务合规，支持按月或按年订阅。" if zh else "Start with a 7-day free trial on any plan. Prices automatically localize to your currency at checkout."}
  </p>
</div>

<div class="billing-toggle" role="group" aria-label="{"计费周期" if zh else "Billing interval"}">
  <button type="button" id="toggle-month" class="active">{"按月付" if zh else "Monthly"}</button>
  <button type="button" id="toggle-year">{"按年付" if zh else "Yearly"}<span class="billing-save">{"省 17%" if zh else "Save 17%"}</span></button>
</div>

<div id="paddle-notice" class="pricing-notice" role="status"></div>

<section class="pricing-grid" aria-label="{"套餐列表" if zh else "Plans"}">
  {"".join(cards_html)}
</section>

<div class="free-band">
  <div>
    <strong>{"Free 永久免费工作区 · $0" if zh else "Free forever workspace · $0"}</strong>
    <p>{"无需绑定信用卡，包含 5,000 篇版本化共享文档、20 个状态槽位及完整 MCP / REST 接入能力。" if zh else "No credit card required. Includes 5,000 versioned shared documents, 20 context slots, and full MCP / REST access."}</p>
  </div>
  <a class="pill" href="/dashboard/login/?mode=register">{"免费创建工作区" if zh else "Create free workspace"}</a>
</div>

<p class="pricing-legal">
  {"所有订单由 Paddle.com（Merchant of Record）处理，支持 30 天退款保障。查看 " if zh else "All orders are processed by Paddle.com (Merchant of Record) with a 30-day money-back guarantee. See our "}
  <a href="{"/zh/terms/" if zh else "/terms/"}">{"服务条款" if zh else "Terms of Service"}</a> ·
  <a href="{"/zh/privacy/" if zh else "/privacy/"}">{"隐私政策" if zh else "Privacy Policy"}</a> ·
  <a href="{"/zh/refunds/" if zh else "/refunds/"}">{"退款政策" if zh else "Refund Policy"}</a>.
</p>

<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
<script>
(function() {{
  var cfg = {paddle_cfg};
  var interval = "month";
  var localizedPrices = {{}};
  var noticeEl = document.getElementById("paddle-notice");
  var monthBtn = document.getElementById("toggle-month");
  var yearBtn = document.getElementById("toggle-year");
  var urlParams = new URLSearchParams(window.location.search || "");
  var checkoutCtx = {{
    email: (urlParams.get("email") || "").trim(),
    workspace_id: (urlParams.get("workspace_id") || "").trim(),
    tenant_id: (urlParams.get("tenant_id") || "").trim(),
    user_id: (urlParams.get("user_id") || "").trim()
  }};
  if (urlParams.get("interval") === "year") {{
    interval = "year";
  }}

  try {{
    var sessionTok = window.localStorage && window.localStorage.getItem("agentgraph.session_token");
    if (sessionTok && (!checkoutCtx.workspace_id || !checkoutCtx.email)) {{
      fetch("/v1/auth/me", {{ headers: {{ "Authorization": "Bearer " + sessionTok }} }})
        .then(function(r) {{ return r.ok ? r.json() : null; }})
        .then(function(me) {{
          if (!me) return;
          if (!checkoutCtx.email && me.user && me.user.email) checkoutCtx.email = me.user.email;
          if (!checkoutCtx.user_id && me.user && me.user.id) checkoutCtx.user_id = me.user.id;
          if (!checkoutCtx.workspace_id && me.workspace && me.workspace.id) checkoutCtx.workspace_id = me.workspace.id;
          if (!checkoutCtx.tenant_id && me.workspace && me.workspace.tenant_id) checkoutCtx.tenant_id = me.workspace.tenant_id;
        }})
        .catch(function() {{}});
    }}
  }} catch (e) {{}}

  function showNotice(msg) {{
    if (!noticeEl) return;
    noticeEl.textContent = msg;
    noticeEl.style.display = msg ? "block" : "none";
  }}

  function renderPrices() {{
    var amounts = document.querySelectorAll(".price-amount");
    for (var i = 0; i < amounts.length; i++) {{
      var el = amounts[i];
      var priceId = interval === "year" ? el.getAttribute("data-year-id") : el.getAttribute("data-month-id");
      var fallback = interval === "year" ? el.getAttribute("data-year-fallback") : el.getAttribute("data-month-fallback");
      el.textContent = localizedPrices[priceId] || fallback;
    }}
    var periods = document.querySelectorAll(".price-period");
    for (var j = 0; j < periods.length; j++) {{
      var pel = periods[j];
      pel.textContent = interval === "year" ? pel.getAttribute("data-year-label") : pel.getAttribute("data-month-label");
    }}
    monthBtn.classList.toggle("active", interval === "month");
    yearBtn.classList.toggle("active", interval === "year");
  }}

  renderPrices();
  monthBtn.addEventListener("click", function() {{ interval = "month"; renderPrices(); }});
  yearBtn.addEventListener("click", function() {{ interval = "year"; renderPrices(); }});

  function initPaddle() {{
    if (!cfg.token || typeof window.Paddle === "undefined") return;
    try {{
      if (cfg.env === "sandbox") {{
        window.Paddle.Environment.set("sandbox");
      }}
      window.Paddle.Initialize({{
        token: cfg.token,
        eventCallback: function(event) {{
          if (!event) return;
          if (event.name === "checkout.completed") {{
            window.location.href = "/dashboard/";
          }} else if (event.name === "checkout.error") {{
            showNotice(cfg.zh
              ? "结账通道正在完成商户最终激活审核。你可先免费创建工作区立即使用，或联系 contact@mosiken.org 开通企业订阅。"
              : "Online checkout is completing final merchant activation. Create a free workspace immediately or email contact@mosiken.org for priority provisioning.");
          }}
        }}
      }});
      var items = cfg.priceIds.map(function(id) {{ return {{ priceId: id, quantity: 1 }}; }});
      window.Paddle.PricePreview({{ items: items }}).then(function(res) {{
        if (res && res.data && res.data.details && res.data.details.lineItems) {{
          res.data.details.lineItems.forEach(function(item) {{
            if (item && item.price && item.formattedTotals) {{
              localizedPrices[item.price.id] = item.formattedTotals.total;
            }}
          }});
          renderPrices();
        }}
      }}).catch(function() {{}});
    }} catch (e) {{}}
  }}

  var btns = document.querySelectorAll(".checkout-btn");
  for (var k = 0; k < btns.length; k++) {{
    btns[k].addEventListener("click", function(ev) {{
      var btn = ev.currentTarget;
      var priceId = interval === "year" ? btn.getAttribute("data-year-id") : btn.getAttribute("data-month-id");
      if (!cfg.token || typeof window.Paddle === "undefined") {{
        showNotice(cfg.zh
          ? "当前环境尚未配置 PADDLE_CLIENT_TOKEN，暂时无法拉起结账弹窗。"
          : "Checkout is not configured yet (missing PADDLE_CLIENT_TOKEN).");
        return;
      }}
      showNotice("");
      var openOpts = {{
        items: [{{ priceId: priceId, quantity: 1 }}],
        settings: {{
          displayMode: "overlay",
          variant: "one-page",
          locale: cfg.zh ? "zh" : "en",
          successUrl: window.location.origin + "/dashboard/"
        }}
      }};
      if (checkoutCtx.email) {{
        openOpts.customer = {{ email: checkoutCtx.email }};
      }}
      var custom = {{}};
      if (checkoutCtx.workspace_id) custom.workspace_id = checkoutCtx.workspace_id;
      if (checkoutCtx.tenant_id) custom.tenant_id = checkoutCtx.tenant_id;
      if (checkoutCtx.user_id) custom.user_id = checkoutCtx.user_id;
      if (checkoutCtx.email) custom.email = checkoutCtx.email;
      if (Object.keys(custom).length > 0) {{
        openOpts.customData = custom;
      }}
      window.Paddle.Checkout.open(openOpts);
    }});
  }}

  if (document.readyState === "loading") {{
    document.addEventListener("DOMContentLoaded", initPaddle);
  }} else {{
    initPaddle();
  }}
}})();
</script>
"""

    return _page_shell(
        lang=lang,
        canonical_path=canonical,
        en_path=en_path,
        zh_path=zh_path,
        title=title,
        description=description,
        json_ld=_pricing_json_ld(lang, canonical),
        body_html=body,
        has_console=has_console,
    )
