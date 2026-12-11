"""Server-rendered legal pages (/terms/, /privacy/, /refunds/ and /zh/* equivalents)."""

# ruff: noqa: E501

from __future__ import annotations

import html
from functools import lru_cache

from app.root_page import SITE
from app.vs_pages import UPDATED_DATE, _page_shell

LEGAL_ENTITY = "Mosiken LLC"
LEGAL_ADDRESS = "30 N Gould St Ste R, Sheridan, WY 82801, USA"
WYOMING_FILING_ID = "2026-002137028"
CONTACT_EMAIL = "contact@mosiken.org"
GOVERNING_LAW = "State of Wyoming, USA"
PADDLE_MOR_VERBATIM = (
    "Our order process is conducted by our online reseller Paddle.com. "
    "Paddle.com is the Merchant of Record for all our orders. "
    "Paddle provides all customer service inquiries and handles returns."
)


def _legal_json_ld(slug: str, title: str, description: str, canonical: str, lang: str) -> dict[str, object]:
    return {
        "@context": "https://schema.org",
        "@type": "WebPage",
        "@id": f"{SITE}{canonical}#webpage",
        "url": f"{SITE}{canonical}",
        "name": title,
        "description": description,
        "inLanguage": "zh-Hans" if lang == "zh" else "en",
        "dateModified": UPDATED_DATE,
        "isPartOf": {"@id": f"{SITE}/#website"},
        "publisher": {
            "@type": "Organization",
            "name": LEGAL_ENTITY,
            "url": f"{SITE}/",
            "email": CONTACT_EMAIL,
        },
    }


def _section(heading: str, paragraphs: list[str], items: list[str] | None = None) -> str:
    body = "".join(f"<p>{p}</p>" for p in paragraphs)
    if items:
        lis = "".join(f"<li>{item}</li>" for item in items)
        body += f'<ul style="margin:12px 0 0;padding-left:20px;color:var(--text-2)">{lis}</ul>'
    return f'<section style="margin:28px 0"><h2>{html.escape(heading)}</h2>{body}</section>'


def _meta_card(lang: str) -> str:
    zh = lang == "zh"
    return (
        '<div class="card" style="border:1px solid var(--line);border-radius:16px;margin:24px 0">'
        f'<p style="margin:0 0 6px"><strong>{"运营主体" if zh else "Legal Entity"}:</strong> {LEGAL_ENTITY}</p>'
        f'<p style="margin:0 0 6px"><strong>{"注册办公地址" if zh else "Registered Office"}:</strong> {LEGAL_ADDRESS}</p>'
        f'<p style="margin:0 0 6px"><strong>{"怀俄明州注册编号" if zh else "Wyoming Filing ID"}:</strong> {WYOMING_FILING_ID}</p>'
        f'<p style="margin:0 0 6px"><strong>{"联系邮箱" if zh else "Contact Email"}:</strong> <a href="mailto:{CONTACT_EMAIL}" style="color:var(--accent)">{CONTACT_EMAIL}</a></p>'
        f'<p style="margin:0"><strong>{"适用法律" if zh else "Governing Law"}:</strong> {"美国怀俄明州法律" if zh else GOVERNING_LAW}</p>'
        "</div>"
    )


def _terms_body(lang: str) -> tuple[str, str, str]:
    zh = lang == "zh"
    if zh:
        title = "服务条款 | Veynod (Mosiken LLC)"
        description = "Veynod 服务条款与 Paddle Merchant of Record 订单说明，由 Mosiken LLC 运营。"
        h1 = "服务条款"
        lede = f"本服务条款适用于由 {LEGAL_ENTITY}（“我们”）提供的 Veynod 网站、MCP 控制平面、共享黑板、控制台、CLI 及相关服务（统称“本服务”）。访问或使用本服务即表示您同意受本条款约束。"
        sections = [
            _section(
                "1. 订单处理与 Merchant of Record",
                [
                    "通过本网站直接购买的付费订阅或服务，由我们的在线经销商 Paddle.com 负责订单处理、收款与开票：",
                    f"<strong>{PADDLE_MOR_VERBATIM}</strong>",
                    "中文说明：我们的订单流程由我们的在线经销商 Paddle.com 负责执行。Paddle.com 是我们所有订单的备案商户（Merchant of Record）。Paddle 负责处理所有客户服务咨询与退换货/退款事宜。",
                ],
            ),
            _section(
                "2. 服务范围与账户",
                [
                    "Veynod 为多 Agent 团队与开发者提供共享黑板、版本化记忆、任务租约、审批门禁、MCP 端点与 REST API。",
                    "您需妥善保管自己的账户凭据、工作区令牌与 API 密钥，并对您账户或工作区下发生的所有操作负责。如发现未经授权的使用，请立即通过 contact@mosiken.org 通知我们。",
                ],
            ),
            _section(
                "3. 可接受的使用规范",
                [
                    "使用本服务时，您不得：",
                ],
                [
                    "违反任何适用的法律法规或第三方合法权益；",
                    "尝试未授权访问、探测、破坏或干扰本服务、其他租户工作区或底层基础设施；",
                    "利用本服务传播恶意软件、垃圾信息或进行滥用性自动化攻击；",
                    "在未经许可的情况下转售、冒用品牌或规避服务配额与安全限制。",
                ],
            ),
            _section(
                "4. 知识产权与用户内容",
                [
                    f"Veynod 及其相关软件、界面、文档与标识的所有权利均归 {LEGAL_ENTITY} 或其许可方所有。",
                    "您对其上传或写入工作区黑板的文档、代码元数据与数据保留所有权，并授予我们在提供、维护和保护本服务所必需范围内处理该等内容的许可。",
                ],
            ),
            _section(
                "5. 付费、续费与退款",
                [
                    '网站直接购买的订单由 Paddle.com 作为 Merchant of Record 处理。有关 30 天退款保障及退款申请方式，请参阅我们的 <a href="/zh/refunds/" style="color:var(--accent)">退款政策</a>。',
                ],
            ),
            _section(
                "6. 服务变更、终止与免责声明",
                [
                    "在法律允许的最大范围内，本服务按“现状”和“可用”基础提供，不作任何明示或暗示的适销性、特定用途适用性或不侵权保证。如您违反本条款，我们可暂停或终止您的访问权限。",
                    f"在适用法律允许的最大范围内，{LEGAL_ENTITY} 不对任何间接、附带、特殊、后果性或惩罚性损害承担责任。",
                ],
            ),
            _section(
                "7. 适用法律与联系方式",
                [
                    f"本条款受美国怀俄明州（{GOVERNING_LAW}）法律管辖并依其解释，不考虑其法律冲突原则。",
                    f'如对本条款有任何疑问，请联系 <a href="mailto:{CONTACT_EMAIL}" style="color:var(--accent)">{CONTACT_EMAIL}</a> 或致函 {LEGAL_ENTITY}, {LEGAL_ADDRESS}。',
                ],
            ),
        ]
    else:
        title = "Terms of Service | Veynod (Mosiken LLC)"
        description = "Terms of Service for Veynod, operated by Mosiken LLC, including Paddle Merchant of Record disclosures."
        h1 = "Terms of Service"
        lede = f'These Terms of Service ("Terms") govern your access to and use of Veynod (veynod.com), including our MCP control plane, shared blackboard, web console, CLI, and related services (the "Service"), operated by {LEGAL_ENTITY} ("we", "us", or "our").'
        sections = [
            _section(
                "1. Merchant of Record & Order Process",
                [
                    f"<strong>{PADDLE_MOR_VERBATIM}</strong>",
                ],
            ),
            _section(
                "2. The Service & Accounts",
                [
                    "Veynod provides a runtime-agnostic MCP control plane, shared versioned blackboard, task leases, review gates, and REST APIs for AI agent teams and developers.",
                    f"You are responsible for safeguarding your account credentials, workspace tokens, and API keys, and for all activity occurring under your account. Notify us promptly at {CONTACT_EMAIL} if you suspect unauthorized access.",
                ],
            ),
            _section(
                "3. Acceptable Use",
                [
                    "You agree not to misuse the Service. In particular, you must not:",
                ],
                [
                    "Violate any applicable law, regulation, or third-party right;",
                    "Attempt unauthorized access to, probe, disrupt, or interfere with the Service, other tenant workspaces, or underlying infrastructure;",
                    "Use the Service to distribute malware, spam, or abusive automated traffic;",
                    "Circumvent usage limits, security controls, or licensing restrictions.",
                ],
            ),
            _section(
                "4. Intellectual Property & Customer Content",
                [
                    f"All rights, title, and interest in and to Veynod, its software, interfaces, documentation, and trademarks belong to {LEGAL_ENTITY} or its licensors.",
                    "You retain ownership of the documents, prompts, task data, and other content you store in your workspaces, and grant us a limited license to host, process, and transmit that content solely to provide and secure the Service.",
                ],
            ),
            _section(
                "5. Billing, Subscriptions & Refunds",
                [
                    'Paid orders placed directly on our website are processed by Paddle.com as Merchant of Record. Please review our <a href="/refunds/" style="color:var(--accent)">Refund Policy</a> for details on our 30-day money-back guarantee and how to request a refund.',
                ],
            ),
            _section(
                "6. Disclaimers, Limitation of Liability & Termination",
                [
                    'To the maximum extent permitted by applicable law, the Service is provided on an "AS IS" and "AS AVAILABLE" basis without warranties of any kind, whether express or implied. We may suspend or terminate access if you materially breach these Terms.',
                    f"To the maximum extent permitted by law, {LEGAL_ENTITY} shall not be liable for any indirect, incidental, special, consequential, or punitive damages arising out of or relating to your use of the Service.",
                ],
            ),
            _section(
                "7. Governing Law & Contact",
                [
                    f"These Terms are governed by and construed in accordance with the laws of the {GOVERNING_LAW}, without regard to its conflict-of-law principles.",
                    f'Questions about these Terms may be sent to <a href="mailto:{CONTACT_EMAIL}" style="color:var(--accent)">{CONTACT_EMAIL}</a> or by mail to {LEGAL_ENTITY}, {LEGAL_ADDRESS}.',
                ],
            ),
        ]
    body = (
        f'<span class="badge">{"法律条款" if zh else "Legal"}</span>'
        f"<h1>{h1}</h1>"
        f'<p class="lede">{lede}</p>'
        f"{_meta_card(lang)}"
        + "".join(sections)
        + f'<p style="color:var(--text-3);font-size:13px;margin-top:32px">{"最后更新" if zh else "Last updated"}: {UPDATED_DATE}</p>'
    )
    return title, description, body


def _privacy_body(lang: str) -> tuple[str, str, str]:
    zh = lang == "zh"
    if zh:
        title = "隐私政策 | Veynod (Mosiken LLC)"
        description = "Veynod 隐私政策：由 Mosiken LLC 作为数据控制者，说明数据收集、Paddle.com 支付处理、存储期限与用户权利。"
        h1 = "隐私政策"
        lede = f"{LEGAL_ENTITY}（注册办公地址：{LEGAL_ADDRESS}；怀俄明州注册编号：{WYOMING_FILING_ID}；联系邮箱：{CONTACT_EMAIL}）是 Veynod（veynod.com）个人数据的数据控制者（Data Controller）。本隐私政策说明我们如何收集、使用、共享和保护您的信息。"
        sections = [
            _section(
                "1. 我们收集的数据类型",
                [
                    "当您访问或使用 Veynod 时，我们可能收集以下类别的信息：",
                ],
                [
                    "<strong>账户与联系信息：</strong>电子邮箱地址、显示名称、登录凭据及组织/工作区标识。",
                    "<strong>工作区与黑板内容：</strong>您在工作区中创建或同步的文档、任务记录、审计日志及代理会话元数据。",
                    "<strong>技术与使用数据：</strong>IP 地址、浏览器类型、操作系统、请求时间戳、错误日志及基础性能遥测。",
                    "<strong>订单与交易元数据：</strong>由 Paddle.com 提供的订阅状态、订单编号、税区与账单记录摘要。",
                ],
            ),
            _section(
                "2. 处理目的",
                [
                    "我们处理上述数据用于以下目的：",
                ],
                [
                    "提供、运行并维护 Veynod 黑板、MCP 控制平面、控制台与 CLI 服务；",
                    "进行身份认证、令牌签发、租约隔离与防止滥用或未授权访问；",
                    "响应客户支持请求与服务通知；",
                    "通过 Paddle.com 完成订单交付、开票与税务合规；",
                    "诊断故障并保障系统稳定性与安全性。",
                ],
            ),
            _section(
                "3. 数据共享与支付处理（Paddle.com）",
                [
                    "我们不会出售您的个人数据。我们仅在必要范围内与以下接收方共享数据：",
                ],
                [
                    "<strong>Paddle.com（Merchant of Record / 支付处理商）：</strong>对于通过本网站直接下单的订单，付款由 Paddle.com 作为 Merchant of Record 处理。<strong>Mosiken LLC 不存储您的完整银行卡号或支付卡敏感凭据。</strong>",
                    "<strong>基础设施与托管服务商：</strong>用于运行服务器、数据库、备份与传输加密的受托基础设施提供商。",
                    "<strong>法律合规要求：</strong>在适用法律、法院命令或监管要求明确规定时。",
                ],
            ),
            _section(
                "4. 数据保留期限",
                [
                    "我们仅在您的账户或工作区处于有效状态期间，或为提供服务、履行法律、税务及会计义务所必需的期限内保留个人数据。您请求删除账户或工作区后，我们将在合理期限内删除或匿名化相关数据，除非法律另有保留要求。",
                ],
            ),
            _section(
                "5. 您的权利",
                [
                    f'根据您所在地区的适用隐私法律（例如 GDPR、CCPA 等），您可能享有访问、更正、删除、导出（可携带性）以及限制或反对特定处理的权利。如需行使上述权利，请发送邮件至 <a href="mailto:{CONTACT_EMAIL}" style="color:var(--accent)">{CONTACT_EMAIL}</a>。',
                ],
            ),
            _section(
                "6. 安全措施",
                [
                    "我们采取行业标准的技术与组织措施保护您的数据，包括传输层加密（HTTPS/TLS）、访问控制、作用域令牌隔离与审计日志记录。",
                ],
            ),
            _section(
                "7. Cookie 与本地存储说明",
                [
                    "我们使用必要的会话 Cookie 和浏览器本地存储（Local Storage）来维持登录状态、安全校验以及语言偏好（例如英文/中文切换）。我们不使用侵入式跨站广告追踪 Cookie。",
                ],
            ),
        ]
    else:
        title = "Privacy Policy | Veynod (Mosiken LLC)"
        description = "Privacy Policy for Veynod operated by Mosiken LLC, detailing data collection, Paddle.com payment processing, retention, and user rights."
        h1 = "Privacy Policy"
        lede = f"{LEGAL_ENTITY} (Registered Office: {LEGAL_ADDRESS}; Wyoming Filing ID: {WYOMING_FILING_ID}; Email: {CONTACT_EMAIL}) is the data controller for personal data processed through Veynod (veynod.com). This Privacy Policy explains what data we collect, how we use and share it, and your rights."
        sections = [
            _section(
                "1. Data Types We Collect",
                [
                    "When you visit or use Veynod, we may collect the following categories of data:",
                ],
                [
                    "<strong>Account & Contact Data:</strong> Email address, display name, authentication identifiers, and workspace memberships.",
                    "<strong>Workspace & Blackboard Content:</strong> Documents, tasks, proposals, audit entries, and agent session metadata you store in your workspace.",
                    "<strong>Technical & Usage Data:</strong> IP address, browser/user-agent metadata, request timestamps, error diagnostics, and service reliability telemetry.",
                    "<strong>Billing & Transaction Metadata:</strong> Subscription status, order IDs, tax region, and billing summaries provided by Paddle.com.",
                ],
            ),
            _section(
                "2. Purposes of Processing",
                [
                    "We process personal data to:",
                ],
                [
                    "Provide, operate, and maintain the Veynod blackboard, MCP control plane, console, and CLI;",
                    "Authenticate users and agents, enforce token/lease isolation, and prevent abuse or unauthorized access;",
                    "Respond to support inquiries sent to contact@mosiken.org and deliver essential service notices;",
                    "Fulfill direct website orders, invoicing, and tax compliance via Paddle.com;",
                    "Monitor service reliability, debug issues, and comply with legal obligations.",
                ],
            ),
            _section(
                "3. Data Sharing Recipients & Payment Processing",
                [
                    "We do not sell your personal data. We share data only as necessary with:",
                ],
                [
                    "<strong>Paddle.com (Merchant of Record / Payment Processor):</strong> Direct website payments and orders are processed by Paddle.com as our Merchant of Record. <strong>Mosiken LLC does not store full payment card numbers</strong> or sensitive card credentials.",
                    "<strong>Infrastructure & Hosting Providers:</strong> Trusted cloud hosting, database, and backup providers operating under confidentiality and security obligations.",
                    "<strong>Legal & Regulatory Authorities:</strong> Where required by applicable law, court order, or lawful government request.",
                ],
            ),
            _section(
                "4. Data Retention",
                [
                    "We retain personal data for as long as your account or workspace remains active, or as needed to provide the Service and satisfy legal, tax, and accounting obligations. Upon account deletion request, we delete or anonymize personal data within a reasonable period unless retention is required by law.",
                ],
            ),
            _section(
                "5. Your Rights",
                [
                    f'Depending on your jurisdiction (including under GDPR or CCPA where applicable), you may have the right to access, correct, delete, export, or restrict/object to the processing of your personal data. To exercise any of these rights, contact us at <a href="mailto:{CONTACT_EMAIL}" style="color:var(--accent)">{CONTACT_EMAIL}</a>.',
                ],
            ),
            _section(
                "6. Security Measures",
                [
                    "We implement appropriate technical and organizational safeguards, including encryption in transit (HTTPS/TLS), scoped token authentication, tenant isolation, and audit logging.",
                ],
            ),
            _section(
                "7. Cookies & Local Storage Notice",
                [
                    "We use essential cookies and browser local storage to maintain authenticated sessions, enforce security protections, and remember your language or interface preferences. We do not use third-party cross-site advertising trackers.",
                ],
            ),
        ]
    body = (
        f'<span class="badge">{"隐私保护" if zh else "Privacy"}</span>'
        f"<h1>{h1}</h1>"
        f'<p class="lede">{lede}</p>'
        f"{_meta_card(lang)}"
        + "".join(sections)
        + f'<p style="color:var(--text-3);font-size:13px;margin-top:32px">{"最后更新" if zh else "Last updated"}: {UPDATED_DATE}</p>'
    )
    return title, description, body


def _refunds_body(lang: str) -> tuple[str, str, str]:
    zh = lang == "zh"
    if zh:
        title = "退款政策 | Veynod (Mosiken LLC)"
        description = "Veynod 退款政策：网站直接购买享 30 天退款保障，通过 Paddle (https://paddle.net) 申请退款，不影响法定消费者权利。"
        h1 = "退款政策"
        lede = f"本退款政策适用于通过 {LEGAL_ENTITY} 运营的 Veynod 网站（veynod.com）直接购买的付费订阅与服务。"
        sections = [
            _section(
                "1. 30 天退款保障（网站直接购买）",
                [
                    "通过我们网站由 Paddle 处理的直接购买订单，均享有自购买之日起 <strong>30 天退款保障（30-day money-back guarantee）</strong>。",
                    "如果您在购买后 30 天内对服务不满意，您可以申请全额退款，无需繁琐理由。",
                ],
            ),
            _section(
                "2. 如何申请退款",
                [
                    '网站直接购买的订单由我们的 Merchant of Record（Paddle.com）处理。请前往 Paddle 买家支持页面 <a href="https://paddle.net" style="color:var(--accent)" rel="noopener noreferrer">https://paddle.net</a> 提交退款申请。',
                    f'如果您在查找订单或提交申请时需要协助，也可以发送邮件至 <a href="mailto:{CONTACT_EMAIL}" style="color:var(--accent)">{CONTACT_EMAIL}</a>，我们将协助您与 Paddle 对接处理。',
                ],
            ),
            _section(
                "3. 法定消费者权利不受影响",
                [
                    "本退款政策不影响您在适用法律下享有的任何法定消费者权利（包括但不限于所购商品或服务与描述不符、存在缺陷或不适用特定用途时的法定救济权利）。",
                ],
            ),
            _section(
                "4. Apple App Store 与 Google Play 应用内购买",
                [
                    "通过 Apple App Store 或 Google Play 商店完成的应用内购买，受各自应用商店的退款规则与流程管辖，不由 Paddle 处理。如需针对此类购买申请退款，请直接通过 Apple 或 Google Play 的官方支持渠道提交。",
                ],
            ),
        ]
    else:
        title = "Refund Policy | Veynod (Mosiken LLC)"
        description = "Veynod Refund Policy: 30-day money-back guarantee for direct website purchases via Paddle (https://paddle.net)."
        h1 = "Refund Policy"
        lede = f"This Refund Policy applies to direct website purchases for Veynod (veynod.com), operated by {LEGAL_ENTITY}."
        sections = [
            _section(
                "1. 30-Day Money-Back Guarantee",
                [
                    "All direct website purchases processed through our website via Paddle are covered by a <strong>30-day money-back guarantee</strong> from the date of purchase.",
                ],
            ),
            _section(
                "2. How to Request a Refund",
                [
                    'Direct website orders are processed by our Merchant of Record, Paddle.com. To request a refund, please visit Paddle at <a href="https://paddle.net" style="color:var(--accent)" rel="noopener noreferrer">https://paddle.net</a>.',
                    f'If you need assistance locating your order or contacting Paddle, you may also email us at <a href="mailto:{CONTACT_EMAIL}" style="color:var(--accent)">{CONTACT_EMAIL}</a>.',
                ],
            ),
            _section(
                "3. Statutory Consumer Rights",
                [
                    "Nothing in this Refund Policy affects your statutory consumer rights under applicable law, including rights relating to goods or digital services that do not match their description, are defective, or are not fit for purpose.",
                ],
            ),
            _section(
                "4. Apple App Store & Google Play In-App Purchases",
                [
                    "In-app purchases made through the Apple App Store or Google Play are governed by the refund rules and processes of the respective store (not Paddle) and must be requested directly through Apple or Google Play.",
                ],
            ),
        ]
    body = (
        f'<span class="badge">{"退款保障" if zh else "Refunds"}</span>'
        f"<h1>{h1}</h1>"
        f'<p class="lede">{lede}</p>'
        f"{_meta_card(lang)}"
        + "".join(sections)
        + f'<p style="color:var(--text-3);font-size:13px;margin-top:32px">{"最后更新" if zh else "Last updated"}: {UPDATED_DATE}</p>'
    )
    return title, description, body


@lru_cache(maxsize=8)
def render_legal_page(slug: str, *, lang: str = "en", has_console: bool = True) -> str | None:
    if slug == "terms":
        title, description, body = _terms_body(lang)
    elif slug == "privacy":
        title, description, body = _privacy_body(lang)
    elif slug == "refunds":
        title, description, body = _refunds_body(lang)
    else:
        return None
    en_path = f"/{slug}/"
    zh_path = f"/zh/{slug}/"
    canonical = zh_path if lang == "zh" else en_path
    return _page_shell(
        lang=lang,
        title=title,
        description=description,
        canonical_path=canonical,
        en_path=en_path,
        zh_path=zh_path,
        json_ld=_legal_json_ld(slug, title, description, canonical, lang),
        body_html=body,
        has_console=has_console,
    )
