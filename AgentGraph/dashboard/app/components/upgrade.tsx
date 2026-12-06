"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useI18n } from "../i18n";
import { normalizeBase, shortDate } from "../types";

type BillingPlan = {
  slug: string;
  name: string;
  product_id: string;
  month_price_id: string;
  year_price_id: string;
  month_fallback: string;
  year_fallback: string;
  featured: boolean;
  summary_en: string;
  summary_zh: string;
  features_en: string[];
  features_zh: string[];
};

type BillingSubscription = {
  subscription_id: string;
  status: string;
  ui_state: string;
  plan_slug: string;
  price_id: string;
  billing_interval: string | null;
  next_billed_at: string | null;
  trial_ends_at: string | null;
  scheduled_change_action: string | null;
  scheduled_change_effective_at: string | null;
};

type BillingStatus = {
  workspace_id: string;
  tenant_id: string;
  user_id: string | null;
  email: string;
  tier: string;
  limits: { max_documents: number; max_slots: number };
  paddle_env: "sandbox" | "production";
  paddle_client_token: string;
  has_customer: boolean;
  portal_available: boolean;
  subscription: BillingSubscription | null;
  plans: BillingPlan[];
};

declare global {
  interface Window {
    Paddle?: {
      Environment: { set: (env: "sandbox" | "production") => void };
      Initialize: (opts: {
        token: string;
        eventCallback?: (ev: { name?: string }) => void;
      }) => void;
      PricePreview: (opts: {
        items: { priceId: string; quantity: number }[];
      }) => Promise<{
        data?: {
          details?: {
            lineItems?: {
              price?: { id?: string };
              formattedTotals?: { total?: string };
            }[];
          };
        };
      }>;
      Checkout: {
        open: (opts: Record<string, unknown>) => void;
      };
    };
  }
}

const DEFAULT_PLANS: BillingPlan[] = [
  {
    slug: "starter",
    name: "Starter",
    product_id: "pro_01m92eggvgn65wry843rfjzweb",
    month_price_id: "pri_01m92ek3a07ekapvdnpq0psq45",
    year_price_id: "pri_01m92enftkf4yhks6fjhhn6nr0",
    month_fallback: "$10.00",
    year_fallback: "$100.00",
    featured: false,
    summary_en: "For solo builders and small multi-agent setups.",
    summary_zh: "适合个人开发者与小型多 Agent 协作起步。",
    features_en: [
      "7-day free trial included",
      "50,000 shared documents & 100 slots",
      "Versioned memory & task leases",
    ],
    features_zh: [
      "包含 7 天免费试用",
      "50,000 篇共享文档与 100 个状态槽",
      "版本化记忆与任务租约",
    ],
  },
  {
    slug: "pro",
    name: "Pro",
    product_id: "pro_01m92epazykz0a7h5e3bm8kpds",
    month_price_id: "pri_01m92eqc485pbawyjpp77m8wps",
    year_price_id: "pri_01m92ercebb29r7yvy4azet02w",
    month_fallback: "$20.00",
    year_fallback: "$200.00",
    featured: true,
    summary_en: "For active AI teams shipping with quality gates and approvals.",
    summary_zh: "适合高频协作的 AI 团队，含质量门禁与人工审批。",
    features_en: [
      "7-day free trial included",
      "500,000 shared documents & 1,000 slots",
      "Approval queues, audit trail & delta sync",
    ],
    features_zh: [
      "包含 7 天免费试用",
      "500,000 篇共享文档与 1,000 个状态槽",
      "人工审批队列、审计追踪与增量同步",
    ],
  },
  {
    slug: "advanced",
    name: "Advanced",
    product_id: "pro_01m92es9w6pz677s04p99g3xck",
    month_price_id: "pri_01m92evg2tzh12g90tke9zncz4",
    year_price_id: "pri_01m92ewdtattksmz2ef4wg0zgz",
    month_fallback: "$100.00",
    year_fallback: "$1,000.00",
    featured: false,
    summary_en: "For organizations running multi-workspace agent fleets at scale.",
    summary_zh: "适合大规模运行多工作区 Agent 集群的团队与企业。",
    features_en: [
      "7-day free trial included",
      "2,000,000 shared documents & 5,000 slots",
      "Multi-workspace federation & priority support",
    ],
    features_zh: [
      "包含 7 天免费试用",
      "2,000,000 篇共享文档与 5,000 个状态槽",
      "多工作区联邦与优先技术支持",
    ],
  },
];

function ensurePaddleScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.Paddle) return Promise.resolve();
  const existing = document.getElementById("veynod-paddle-sdk") as HTMLScriptElement | null;
  if (existing) {
    return new Promise((resolve) => {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => resolve(), { once: true });
    });
  }
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.id = "veynod-paddle-sdk";
    script.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => resolve();
    document.head.appendChild(script);
  });
}

export function UpgradeCard({
  apiBase,
  sessionToken,
  currentTier = "free",
  onTierChanged,
}: {
  apiBase: string;
  sessionToken: string;
  currentTier?: string;
  onTierChanged?: (newTier: string) => void;
}) {
  const { lang } = useI18n();
  const zh = lang === "zh";
  const [open, setOpen] = useState(false);
  const [interval, setIntervalMode] = useState<"month" | "year">("month");
  const [billing, setBilling] = useState<BillingStatus | null>(null);
  const [localized, setLocalized] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [portalBusy, setPortalBusy] = useState(false);
  const paddleInitRef = useRef<string | null>(null);

  const recordEvent = useCallback(
    async (name: "upgrade_viewed" | "upgrade_intent", plan = "pro") => {
      try {
        await fetch(`${normalizeBase(apiBase)}/v1/human/product-events`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name, source: "sidebar", plan }),
          signal: AbortSignal.timeout(8000),
        });
      } catch {
        // Non-blocking product telemetry.
      }
    },
    [apiBase, sessionToken],
  );

  const onTierChangedRef = useRef(onTierChanged);
  onTierChangedRef.current = onTierChanged;
  const currentTierRef = useRef(currentTier);
  currentTierRef.current = currentTier;

  const fetchBilling = useCallback(async () => {
    try {
      const resp = await fetch(`${normalizeBase(apiBase)}/v1/human/billing`, {
        headers: { Authorization: `Bearer ${sessionToken}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as BillingStatus;
      setBilling(data);
      if (data.tier && data.tier !== currentTierRef.current && onTierChangedRef.current) {
        onTierChangedRef.current(data.tier);
      }
      return data;
    } catch {
      return null;
    }
  }, [apiBase, sessionToken]);

  useEffect(() => {
    void fetchBilling();
    try {
      const params = new URLSearchParams(window.location.search);
      const fromSession = sessionStorage.getItem("agentgraph.open_billing");
      if (params.get("billing") === "open" || fromSession === "1") {
        sessionStorage.removeItem("agentgraph.open_billing");
        setOpen(true);
      }
    } catch {
      // Ignore storage access errors.
    }
  }, [fetchBilling]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const fresh = (await fetchBilling()) ?? billing;
      const token = fresh?.paddle_client_token?.trim();
      if (!token || cancelled) return;
      await ensurePaddleScript();
      if (cancelled || !window.Paddle) return;
      if (paddleInitRef.current !== token) {
        try {
          if (fresh?.paddle_env === "sandbox") {
            window.Paddle.Environment.set("sandbox");
          }
          window.Paddle.Initialize({
            token,
            eventCallback: (ev) => {
              if (!ev?.name) return;
              if (ev.name === "checkout.completed") {
                setNotice(
                  zh
                    ? "订阅已提交！正在同步工作区套餐与配额…"
                    : "Subscription completed! Syncing workspace plan and quotas…",
                );
                window.setTimeout(() => void fetchBilling(), 1200);
                window.setTimeout(() => void fetchBilling(), 4000);
              } else if (ev.name === "checkout.error") {
                setNotice(
                  zh
                    ? "结账通道正在完成最终激活。你也可访问定价页或联系 contact@mosiken.org 优先开通。"
                    : "Online checkout is completing final merchant activation. You can also email contact@mosiken.org for priority setup.",
                );
              }
            },
          });
          paddleInitRef.current = token;
        } catch {
          // Ignore duplicate init.
        }
      }
      const plans = fresh?.plans?.length ? fresh.plans : DEFAULT_PLANS;
      const items = plans.flatMap((p) => [
        { priceId: p.month_price_id, quantity: 1 },
        { priceId: p.year_price_id, quantity: 1 },
      ]);
      try {
        const preview = await window.Paddle.PricePreview({ items });
        const nextPrices: Record<string, string> = {};
        for (const item of preview?.data?.details?.lineItems ?? []) {
          if (item?.price?.id && item?.formattedTotals?.total) {
            nextPrices[item.price.id] = item.formattedTotals.total;
          }
        }
        if (!cancelled && Object.keys(nextPrices).length > 0) {
          setLocalized(nextPrices);
        }
      } catch {
        // Fallback USD prices remain visible.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, billing, fetchBilling, zh]);

  const effectiveTier = billing?.tier ?? currentTier;
  const sub = billing?.subscription ?? null;
  const isPaid = ["starter", "pro", "advanced"].includes(effectiveTier);
  const plans = billing?.plans?.length ? billing.plans : DEFAULT_PLANS;

  async function openCheckout(plan: BillingPlan) {
    setNotice(null);
    void recordEvent("upgrade_intent", plan.slug);
    const priceId = interval === "year" ? plan.year_price_id : plan.month_price_id;
    const token = billing?.paddle_client_token?.trim();
    if (!token) {
      const qs = new URLSearchParams();
      if (billing?.email) qs.set("email", billing.email);
      if (billing?.workspace_id) qs.set("workspace_id", billing.workspace_id);
      if (billing?.tenant_id) qs.set("tenant_id", billing.tenant_id);
      if (billing?.user_id) qs.set("user_id", billing.user_id);
      qs.set("interval", interval);
      window.open(`${zh ? "/zh" : ""}/pricing/?${qs.toString()}`, "_blank", "noopener");
      return;
    }
    await ensurePaddleScript();
    if (!window.Paddle) {
      window.open(zh ? "/zh/pricing/" : "/pricing/", "_blank", "noopener");
      return;
    }
    const opts: Record<string, unknown> = {
      items: [{ priceId, quantity: 1 }],
      settings: {
        displayMode: "overlay",
        variant: "one-page",
        locale: zh ? "zh" : "en",
      },
    };
    if (billing?.email) {
      opts.customer = { email: billing.email };
    }
    if (billing) {
      opts.customData = {
        workspace_id: billing.workspace_id,
        tenant_id: billing.tenant_id,
        user_id: billing.user_id,
        email: billing.email,
      };
    }
    setOpen(false);
    window.Paddle.Checkout.open(opts);
  }

  async function openPortal() {
    setPortalBusy(true);
    setNotice(null);
    try {
      const resp = await fetch(`${normalizeBase(apiBase)}/v1/human/billing/portal`, {
        method: "POST",
        headers: { Authorization: `Bearer ${sessionToken}` },
        signal: AbortSignal.timeout(15000),
      });
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok || !body?.url) {
        setNotice(
          body?.error?.message ??
            (zh
              ? "暂时无法打开客户账单门户，请通过邮件收据中的管理链接或联系 contact@mosiken.org。"
              : "Could not open the billing portal right now; use your receipt link or email contact@mosiken.org."),
        );
        return;
      }
      window.open(String(body.url), "_blank", "noopener,noreferrer");
    } catch {
      setNotice(
        zh ? "网络请求超时，请稍后重试。" : "Request timed out; please try again.",
      );
    } finally {
      setPortalBusy(false);
    }
  }

  const tierTitle =
    effectiveTier === "advanced"
      ? "Advanced"
      : effectiveTier === "pro"
        ? "Pro"
        : effectiveTier === "starter"
          ? "Starter"
          : "Free";

  return (
    <>
      <button
        type="button"
        className="upgrade-card"
        onClick={() => {
          setNotice(null);
          setOpen(true);
          void recordEvent("upgrade_viewed");
        }}
      >
        <span className="upgrade-card-kicker">
          {isPaid
            ? sub?.ui_state === "trialing"
              ? `${tierTitle} · ${zh ? "试用中" : "Trial"}`
              : `${tierTitle} · ${zh ? "已开通" : "Active"}`
            : zh
              ? "7 天免费试用"
              : "7-day free trial"}
        </span>
        <strong>
          {isPaid
            ? zh
              ? "管理订阅与升级方案"
              : "Manage plan & billing"
            : zh
              ? "升级工作区方案"
              : "Upgrade workspace"}
        </strong>
        <small>
          {isPaid
            ? sub?.ui_state === "cancel_scheduled" && sub.scheduled_change_effective_at
              ? zh
                ? `将于 ${shortDate(sub.scheduled_change_effective_at)} 到期结束`
                : `Cancels on ${shortDate(sub.scheduled_change_effective_at)}`
              : zh
                ? "查看配额、发票或变更套餐。"
                : "View quotas, invoices, or switch plans."
            : zh
              ? "更高文档/槽位配额、质量门禁与多空间联邦。"
              : "Higher quotas, quality gates & federation."}
        </small>
      </button>

      {open &&
        createPortal(
          <div className="overlay" role="presentation" onClick={() => setOpen(false)}>
            <div
              className="modal upgrade-modal"
              style={{ maxWidth: 860, width: "min(94vw, 860px)" }}
              role="dialog"
              aria-modal="true"
              aria-labelledby="upgrade-title"
              onClick={(event) => event.stopPropagation()}
            >
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                }}
              >
                <div>
                  <span className="upgrade-card-kicker">
                    {zh ? `当前方案：${tierTitle}` : `Current plan: ${tierTitle}`}
                  </span>
                  <h2 id="upgrade-title" style={{ fontSize: 24, marginTop: 4 }}>
                    {zh ? "选择适合团队的 Veynod 方案" : "Choose a Veynod plan for your team"}
                  </h2>
                </div>
                <div
                  style={{
                    display: "inline-flex",
                    gap: 4,
                    padding: 4,
                    borderRadius: 999,
                    border: "1px solid var(--ds-border, #e5e7eb)",
                  }}
                >
                  <button
                    type="button"
                    className={`button ${interval === "month" ? "primary" : "subtle"}`}
                    style={{ borderRadius: 999, padding: "6px 14px", fontSize: 12.5 }}
                    onClick={() => setIntervalMode("month")}
                  >
                    {zh ? "按月付" : "Monthly"}
                  </button>
                  <button
                    type="button"
                    className={`button ${interval === "year" ? "primary" : "subtle"}`}
                    style={{ borderRadius: 999, padding: "6px 14px", fontSize: 12.5 }}
                    onClick={() => setIntervalMode("year")}
                  >
                    {zh ? "按年付 · 省 17%" : "Yearly · Save 17%"}
                  </button>
                </div>
              </div>

              {sub?.ui_state === "past_due" && (
                <p className="upgrade-note" style={{ color: "#d97706", fontWeight: 500 }}>
                  {zh
                    ? "当前订阅账单待支付，请在账单门户更新支付方式以免影响服务。"
                    : "Your subscription payment is past due. Update your payment method in the billing portal to avoid interruption."}
                </p>
              )}
              {sub?.ui_state === "cancel_scheduled" && sub.scheduled_change_effective_at && (
                <p className="upgrade-note">
                  {zh
                    ? `你的 ${sub.plan_slug.toUpperCase()} 订阅已设置取消，权益将保留至 ${shortDate(sub.scheduled_change_effective_at)}。`
                    : `Your ${sub.plan_slug.toUpperCase()} subscription is scheduled to cancel on ${shortDate(sub.scheduled_change_effective_at)}.`}
                </p>
              )}
              {notice && (
                <p className="upgrade-note" role="status" style={{ fontWeight: 500 }}>
                  {notice}
                </p>
              )}

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                  gap: 14,
                }}
              >
                {plans.map((plan) => {
                  const priceId =
                    interval === "year" ? plan.year_price_id : plan.month_price_id;
                  const priceText =
                    localized[priceId] ??
                    (interval === "year" ? plan.year_fallback : plan.month_fallback);
                  const isCurrent =
                    effectiveTier === plan.slug &&
                    sub?.status &&
                    ["active", "trialing", "past_due"].includes(sub.status);
                  const features = zh ? plan.features_zh : plan.features_en;
                  return (
                    <div
                      key={plan.slug}
                      style={{
                        border: plan.featured
                          ? "1.5px solid #7856ff"
                          : "1px solid var(--ds-border, #e5e7eb)",
                        borderRadius: 14,
                        padding: 18,
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong style={{ fontSize: 17 }}>{plan.name}</strong>
                        {plan.featured && (
                          <span className="upgrade-card-kicker">
                            {zh ? "推荐" : "Popular"}
                          </span>
                        )}
                      </div>
                      <p className="upgrade-note" style={{ minHeight: 38 }}>
                        {zh ? plan.summary_zh : plan.summary_en}
                      </p>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
                        <span style={{ fontSize: 28, fontWeight: 700 }}>{priceText}</span>
                        <small style={{ color: "var(--ds-text-muted)" }}>
                          {interval === "year" ? (zh ? "/ 年" : "/ yr") : zh ? "/ 月" : "/ mo"}
                        </small>
                      </div>
                      <button
                        type="button"
                        className={`button ${plan.featured ? "primary" : "ghost"} full`}
                        disabled={Boolean(isCurrent)}
                        onClick={() => void openCheckout(plan)}
                      >
                        {isCurrent
                          ? zh
                            ? "当前方案"
                            : "Current plan"
                          : isPaid
                            ? zh
                              ? `切换至 ${plan.name}`
                              : `Switch to ${plan.name}`
                            : zh
                              ? "开始 7 天免费试用"
                              : "Start 7-day free trial"}
                      </button>
                      <ul className="upgrade-list" style={{ marginTop: 4 }}>
                        {features.map((feat) => (
                          <li key={feat}>{feat}</li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  paddingTop: 6,
                }}
              >
                <span className="upgrade-note">
                  {zh
                    ? "Paddle.com 处理全球税务与发票 · 支持 30 天退款保障"
                    : "Processed by Paddle.com (Merchant of Record) · 30-day refund guarantee"}
                </span>
                <div style={{ display: "flex", gap: 8 }}>
                  {billing?.has_customer && (
                    <button
                      type="button"
                      className="button ghost"
                      disabled={portalBusy}
                      onClick={() => void openPortal()}
                    >
                      {portalBusy
                        ? zh
                          ? "打开中…"
                          : "Opening…"
                        : zh
                          ? "管理账单与发票"
                          : "Billing & invoices"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="button subtle"
                    onClick={() => setOpen(false)}
                  >
                    {zh ? "关闭" : "Close"}
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
