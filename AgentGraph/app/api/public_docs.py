"""Plain-HTML documentation fallback at /docs.

Production serves the Next.js docs site (dashboard export) at /docs. Where no
console build exists (tests, API-only deployments) this router renders the
same content from ``app.docs_site`` as accessible HTML, so /docs is always the
public documentation and never the operator Swagger UI (now /api-reference).
"""

from __future__ import annotations

import html
import json
from functools import lru_cache
from typing import Any

from fastapi import APIRouter
from fastapi.responses import HTMLResponse, RedirectResponse

router = APIRouter(include_in_schema=False)
# Chinese docs as plain HTML, for deployments without the Chinese export.
zh_router = APIRouter(include_in_schema=False)


@lru_cache(maxsize=1)
def _site() -> dict[str, Any]:
    from app.docs_site import build

    return build()


def _t(value: Any, lang: str) -> str:
    if isinstance(value, dict):
        return value.get(lang) or value.get("en") or ""
    return str(value or "")


def _e(value: Any) -> str:
    return html.escape(str(value), quote=True)


def _block(block: dict[str, Any], lang: str) -> str:
    kind = block.get("type")
    if kind == "p":
        return f"<p>{_e(_t(block['text'], lang))}</p>"
    if kind == "h":
        return f"<h2>{_e(_t(block['text'], lang))}</h2>"
    if kind == "code":
        label = f"<figcaption>{_e(_t(block['label'], lang))}</figcaption>" if block.get(
            "label") else ""
        return f"<figure>{label}<pre><code>{_e(block['code'])}</code></pre></figure>"
    if kind == "markdown":
        return f"<pre class=\"md\">{_e(block['text'])}</pre>"
    if kind == "list":
        tag = "ol" if block.get("ordered") else "ul"
        rows = "".join(f"<li>{_e(_t(item, lang))}</li>" for item in block["items"])
        return f"<{tag}>{rows}</{tag}>"
    if kind == "callout":
        return f"<aside class=\"callout\">{_e(_t(block['text'], lang))}</aside>"
    if kind == "link":
        return f"<p><a href=\"{_e(block['href'])}\">{_e(_t(block['text'], lang))}</a></p>"
    if kind == "table":
        head = "".join(f"<th scope=\"col\">{_e(_t(col, lang))}</th>" for col in block["columns"])
        body = "".join(
            "<tr>" + "".join(f"<td>{_e(_t(cell, lang))}</td>" for cell in row) + "</tr>"
            for row in block["rows"]
        )
        return f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"
    return ""


def _api(groups: list[dict[str, Any]]) -> str:
    parts = []
    for group in groups:
        parts.append(f"<h2 id=\"{_e(group['group'])}\">{_e(group['group'])}</h2>")
        for endpoint in group["endpoints"]:
            parts.append(
                f"<h3><code>{_e(endpoint['method'])} {_e(endpoint['path'])}</code></h3>"
                f"<p>{_e(endpoint['summary'])}</p>"
            )
    return "".join(parts)


def _errors(errors: dict[str, Any]) -> str:
    rows = "".join(
        f"<tr><td><code>{_e(row['code'])}</code></td><td>{_e(row['http'])}</td>"
        f"<td>{_e(row['class'])}</td><td>{_e(row['rule'])}</td></tr>"
        for row in errors["codes"]
    )
    return ("<table><thead><tr><th scope=\"col\">code</th><th scope=\"col\">HTTP</th>"
            "<th scope=\"col\">class</th><th scope=\"col\">rule</th></tr></thead>"
            f"<tbody>{rows}</tbody></table>")


def _path(slug: str, lang: str) -> str:
    prefix = "/zh/docs/" if lang == "zh" else "/docs/"
    return prefix if slug == "introduction" else f"{prefix}{slug}/"


def _render(slug: str, lang: str) -> str:
    site = _site()
    page = site["pages"][slug]
    title = next(
        _t(item["title"], lang)
        for group in site["nav"] for item in group["pages"] if item["slug"] == slug
    )
    current = ' aria-current="page"'

    def nav_item(item: dict[str, Any]) -> str:
        marker = current if item["slug"] == slug else ""
        return (f'<li><a href="{_e(_path(item["slug"], lang))}"{marker}>'
                f'{_e(_t(item["title"], lang))}</a></li>')

    nav = "".join(
        f'<li><span class="group">{_e(_t(group["title"], lang))}</span><ul>'
        + "".join(nav_item(item) for item in group["pages"])
        + "</ul></li>"
        for group in site["nav"]
    )
    body = "".join(_block(block, lang) for block in page["blocks"])
    if "api" in page:
        body += _api(page["api"])
    if "errors" in page:
        body += _errors(page["errors"])
    other = "zh" if lang == "en" else "en"
    switch = "中文" if lang == "en" else "English"
    html_lang = "zh-CN" if lang == "zh" else "en"
    base_url = site["base_url"]
    canonical = f"{base_url}{_path(slug, lang)}"
    seo = page.get("seo") or {}
    headline = _t(seo.get("title"), lang) or f"{title} · Veynod Docs"
    description = _t(seo.get("description"), lang) or _t(page["summary"], lang)
    breadcrumb = [
        {"@type": "ListItem", "position": 1, "name": "Veynod",
         "item": f"{base_url}/zh/" if lang == "zh" else f"{base_url}/"},
        {"@type": "ListItem", "position": 2, "name": "文档" if lang == "zh" else "Docs",
         "item": f"{base_url}{_path('introduction', lang)}"},
    ]
    if slug != "introduction":
        breadcrumb.append(
            {"@type": "ListItem", "position": 3, "name": title, "item": canonical}
        )
    jsonld = json.dumps(
        {
            "@context": "https://schema.org",
            "@graph": [
                {
                    "@type": "TechArticle",
                    "@id": f"{canonical}#article",
                    "headline": headline,
                    "description": description,
                    "url": canonical,
                    "inLanguage": "zh-Hans" if lang == "zh" else "en",
                    "mainEntityOfPage": {"@type": "WebPage", "@id": canonical},
                    "dateModified": "2026-11-25",
                    "isPartOf": {
                        "@type": "WebSite",
                        "@id": f"{base_url}/#website",
                        "name": "Veynod",
                        "url": f"{base_url}/",
                    },
                    "publisher": {
                        "@type": "Organization",
                        "@id": f"{base_url}/#organization",
                        "name": "Veynod",
                        "url": f"{base_url}/",
                        "logo": {
                            "@type": "ImageObject",
                            "url": f"{base_url}/apple-touch-icon.png",
                        },
                    },
                },
                {
                    "@type": "BreadcrumbList",
                    "@id": f"{canonical}#breadcrumb",
                    "itemListElement": breadcrumb,
                },
            ],
        },
        ensure_ascii=False,
    ).replace("</", "<\\/")
    switch_href = _path(slug, other)
    return f"""<!doctype html>
<html lang="{html_lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{_e(headline)}</title>
<meta name="description" content="{_e(description)}">
<meta name="robots" content="index, follow">
<link rel="canonical" href="{_e(canonical)}">
<link rel="alternate" hreflang="en" href="{_e(base_url + _path(slug, 'en'))}">
<link rel="alternate" hreflang="zh" href="{_e(base_url + _path(slug, 'zh'))}">
<link rel="alternate" hreflang="zh-Hans" href="{_e(base_url + _path(slug, 'zh'))}">
<link rel="alternate" hreflang="x-default" href="{_e(base_url + _path(slug, 'en'))}">
<link rel="icon" href="/favicon.svg?v=20261206" type="image/svg+xml" sizes="any">
<link rel="icon" href="/favicon.ico?v=20261206" sizes="48x48">
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=20261206">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Veynod">
<meta property="og:title" content="{_e(headline)}">
<meta property="og:description" content="{_e(description)}">
<meta property="og:url" content="{_e(canonical)}">
<meta property="og:image" content="{base_url}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{_e(headline)}">
<meta name="twitter:description" content="{_e(description)}">
<meta name="twitter:image" content="{base_url}/og.png">
<script type="application/ld+json">{jsonld}</script>
<style>
:root{{color-scheme:light}}
body{{margin:0;font:16px/1.65 Inter,system-ui,-apple-system,sans-serif;
color:#1f2023;background:#fafafa;-webkit-font-smoothing:antialiased}}
header{{position:sticky;top:0;z-index:10;display:flex;gap:16px;
align-items:center;justify-content:space-between;height:64px;padding:0 24px;
border-bottom:1px solid #eaeaea;background:rgba(250,250,250,.86);
backdrop-filter:blur(12px)}}
a{{color:#7856ff;text-decoration:none}}a:hover{{text-decoration:underline}}
main{{display:flex;gap:40px;max-width:1120px;margin:0 auto;padding:32px 24px 64px}}
nav{{width:240px;flex:none}}nav ul{{list-style:none;padding-left:0;margin:0}}
nav li{{margin:4px 0}}
nav .group{{font-weight:600;font-size:12px;text-transform:uppercase;
letter-spacing:.05em;color:#797979;margin-top:16px}}
article{{flex:1;min-width:0;background:#fff;border:1px solid #eaeaea;
border-radius:16px;padding:32px 36px}}
article h1{{margin-top:0;font-size:32px;letter-spacing:-.025em}}
pre{{background:#190512;color:#f6f4fa;padding:16px;overflow:auto;
border-radius:12px;font-size:13px}}
table{{border-collapse:collapse;width:100%}}
td,th{{border:1px solid #eaeaea;padding:10px 12px;text-align:left;vertical-align:top}}
th{{background:#fafafa;font-size:13px}}
.callout{{border-left:3px solid #7856ff;padding:12px 16px;
border-radius:0 10px 10px 0;background:#f4f3ff}}
@media (max-width:720px){{main{{flex-direction:column}}
nav{{width:auto}}article{{padding:22px}}}}
</style></head><body>
<a href="#content">{_e("Skip to content" if lang == "en" else "跳到正文")}</a>
<header><strong>Veynod Docs</strong>
<span><a href="{switch_href}">{switch}</a> ·
<a href="/dashboard/">{_e("Console" if lang == "en" else "控制台")}</a></span></header>
<main><nav aria-label="{_e("Documentation" if lang == "en" else "文档导航")}"><ul>{nav}</ul></nav>
<article id="content"><h1>{_e(title)}</h1><p>{_e(_t(page["summary"], lang))}</p>{body}</article>
</main>
<footer style="max-width:1120px;margin:0 auto;padding:0 24px 36px;color:#797979;
font-size:13px;display:flex;flex-wrap:wrap;gap:16px;justify-content:space-between">
<span>
<a href="/{'zh/' if lang == 'zh' else ''}terms/">{'服务条款' if lang == 'zh' else 'Terms'}</a> ·
<a href="/{'zh/' if lang == 'zh' else ''}privacy/">{'隐私政策' if lang == 'zh' else 'Privacy'}</a> ·
<a href="/{'zh/' if lang == 'zh' else ''}refunds/">{'退款政策' if lang == 'zh' else 'Refunds'}</a> ·
<a href="mailto:contact@mosiken.org">contact@mosiken.org</a>
</span>
<span>Mosiken LLC · 30 N Gould St Ste R, Sheridan, WY 82801, USA</span>
</footer></body></html>"""


@router.get("/docs")
async def docs_root() -> RedirectResponse:
    return RedirectResponse(url="/docs/", status_code=308)


def _not_found(lang: str) -> HTMLResponse:
    home = "/zh/docs/" if lang == "zh" else "/docs/"
    return HTMLResponse("<!doctype html><title>Not found</title><p>Not found. "
                        f"<a href=\"{home}\">Docs home</a></p>", status_code=404)


@router.get("/docs/", response_class=HTMLResponse)
async def docs_index() -> HTMLResponse:
    return HTMLResponse(_render("introduction", "en"))


@router.get("/docs/{slug}/", response_class=HTMLResponse)
async def docs_page(slug: str) -> HTMLResponse:
    if slug not in _site()["pages"]:
        return _not_found("en")
    return HTMLResponse(_render(slug, "en"))


@zh_router.get("/zh/docs")
async def zh_docs_root() -> RedirectResponse:
    return RedirectResponse(url="/zh/docs/", status_code=308)


@zh_router.get("/zh/docs/", response_class=HTMLResponse)
async def zh_docs_index() -> HTMLResponse:
    return HTMLResponse(_render("introduction", "zh"))


@zh_router.get("/zh/docs/{slug}/", response_class=HTMLResponse)
async def zh_docs_page(slug: str) -> HTMLResponse:
    if slug not in _site()["pages"]:
        return _not_found("zh")
    return HTMLResponse(_render(slug, "zh"))
