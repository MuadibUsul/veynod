"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { useI18n } from "../i18n";
import type {
  ApiRequest,
  Budget,
  ExternalAction,
  HumanUser,
  HumanUserCreated,
  PathPolicy,
  Proposal,
  Usage,
  WebhookRule,
} from "../types";
import { relativeTime } from "../types";
import { BudgetCircuits } from "./circuits";
import { ProposalDiff } from "./proposal-diff";
import { Empty, IconCheck, IconClose, IconPulse, Modal, Spinner } from "./ui";
import { SettingRow, SettingsFooter, SettingsGroup } from "./settings";

export type GovernanceSection = "proposals" | "policies" | "operations" | "access";

function statusTone(status: string): string {
  if (status === "APPLIED" || status === "SUCCEEDED" || status === "ACTIVE") return "mint";
  if (status === "REJECTED" || status === "FAILED") return "rose";
  if (status === "PENDING" || status === "APPROVED" || status === "EXECUTING") return "amber";
  return "slate";
}

export function GovernanceView({
  section,
  workspaceId,
  proposals,
  policies,
  budget,
  usage,
  webhooks,
  actions,
  users,
  request,
  onRefresh,
  notify,
}: {
  section: GovernanceSection;
  workspaceId: string;
  proposals: Proposal[];
  policies: PathPolicy[];
  budget: Budget | null;
  usage: Usage | null;
  webhooks: WebhookRule[];
  actions: ExternalAction[];
  users: HumanUser[];
  request: ApiRequest;
  onRefresh: () => Promise<void>;
  notify: (message: string) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [selectedProposal, setSelectedProposal] = useState<Proposal | null>(null);
  const [showPolicy, setShowPolicy] = useState(false);
  const [showWebhook, setShowWebhook] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const [createdAccount, setCreatedAccount] = useState<HumanUserCreated | null>(null);

  const [policyName, setPolicyName] = useState("reviewed-docs");
  const [policyType, setPolicyType] = useState("document");
  const [policyPattern, setPolicyPattern] = useState("reviewed/*");
  const [policyRoles, setPolicyRoles] = useState<string[]>(["ANALYST"]);
  const [policyProposal, setPolicyProposal] = useState(true);
  const [policySchema, setPolicySchema] = useState(
    '{\n  "type": "object",\n  "required": ["status"]\n}',
  );
  const [policyMaxBytes, setPolicyMaxBytes] = useState("");

  const [webhookName, setWebhookName] = useState("ops-sink");
  const [webhookUrl, setWebhookUrl] = useState("https://example.com/agentgraph");
  const [webhookEvents, setWebhookEvents] = useState("DOC_CREATED,DOC_UPDATED");

  const [accountEmail, setAccountEmail] = useState("");
  const [accountName, setAccountName] = useState("");
  const [accountRole, setAccountRole] = useState("REVIEWER");

  const [budgetTokens, setBudgetTokens] = useState(String(budget?.monthly_token_budget ?? 10000000));
  const [budgetCost, setBudgetCost] = useState(String(budget?.monthly_cost_budget_usd ?? 1000));
  const [budgetRate, setBudgetRate] = useState(String(budget?.max_requests_per_minute ?? 600));

  const pending = useMemo(
    () => proposals.filter((item) => item.status === "PENDING"),
    [proposals],
  );
  const [proposalFilter, setProposalFilter] = useState<"pending" | "all">("all");
  const [proposalPage, setProposalPage] = useState(1);
  const PROPOSALS_PER_PAGE = 8;
  const visibleProposals = useMemo(
    () => (proposalFilter === "pending" ? pending : proposals),
    [proposalFilter, pending, proposals],
  );
  const proposalPages = Math.max(1, Math.ceil(visibleProposals.length / PROPOSALS_PER_PAGE));
  const safeProposalPage = Math.min(proposalPage, proposalPages);
  const pagedProposals = useMemo(
    () =>
      visibleProposals.slice(
        (safeProposalPage - 1) * PROPOSALS_PER_PAGE,
        safeProposalPage * PROPOSALS_PER_PAGE,
      ),
    [visibleProposals, safeProposalPage],
  );

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await action();
      await onRefresh();
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "TimeoutError") {
        // The server may still finish the action: say so and show the latest state.
        setError(t("The request timed out; the action may still have completed. Showing the latest state."));
        await onRefresh().catch(() => undefined);
      } else {
        setError(caught instanceof Error ? caught.message : t("Operation failed."));
      }
    } finally {
      setBusy(null);
    }
  }

  async function applyProposal(proposal: Proposal) {
    await run(`apply:${proposal.id}`, async () => {
      await request(
        `/v1/admin/workspaces/${workspaceId}/proposals/${proposal.id}/apply`,
        {
          method: "POST",
          body: JSON.stringify({
            rebase: true,
            note: reviewNote || undefined,
          }),
        },
      );
      setSelectedProposal(null);
      setReviewNote("");
      notify(t("Proposal for {doc} applied.", { doc: proposal.doc_key }));
    });
  }

  async function rejectProposal(proposal: Proposal) {
    await run(`reject:${proposal.id}`, async () => {
      await request(
        `/v1/admin/workspaces/${workspaceId}/proposals/${proposal.id}/reject`,
        {
          method: "POST",
          body: JSON.stringify({ note: reviewNote || undefined }),
        },
      );
      setSelectedProposal(null);
      setReviewNote("");
      notify(t("Proposal for {doc} rejected.", { doc: proposal.doc_key }));
    });
  }

  async function createPolicy() {
    await run("policy:create", async () => {
      let schema: Record<string, unknown> = {};
      if (policySchema.trim()) schema = JSON.parse(policySchema);
      await request(`/v1/admin/workspaces/${workspaceId}/policies`, {
        method: "POST",
        body: JSON.stringify({
          name: policyName,
          resource_type: policyType,
          pattern: policyPattern,
          require_proposal: policyProposal,
          allowed_roles: policyRoles,
          json_schema: schema,
          max_content_bytes: policyMaxBytes ? Number(policyMaxBytes) : null,
        }),
      });
      setShowPolicy(false);
      notify(t("Path policy created."));
    });
  }

  async function togglePolicy(policy: PathPolicy) {
    await run(`policy:${policy.id}`, async () => {
      await request(
        `/v1/admin/workspaces/${workspaceId}/policies/${policy.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ active: !policy.active }),
        },
      );
      notify(t("Policy {name} {state}.", { name: policy.name, state: policy.active ? t("disabled") : t("enabled") }));
    });
  }

  async function deletePolicy(policy: PathPolicy) {
    if (!window.confirm(`Delete policy “${policy.name}”?`)) return;
    await run(`policy:${policy.id}`, async () => {
      await request(
        `/v1/admin/workspaces/${workspaceId}/policies/${policy.id}`,
        { method: "DELETE" },
      );
      notify(t("Policy deleted."));
    });
  }

  async function createWebhook() {
    await run("webhook:create", async () => {
      await request(`/v1/admin/workspaces/${workspaceId}/webhooks`, {
        method: "POST",
        body: JSON.stringify({
          name: webhookName,
          url: webhookUrl,
          event_types: webhookEvents
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean),
        }),
      });
      setShowWebhook(false);
      notify(t("Webhook rule created."));
    });
  }

  async function testWebhook(rule: WebhookRule) {
    await run(`webhook:${rule.id}`, async () => {
      const result = await request<{ ok: boolean; status_code: number | null; error: string | null }>(
        `/v1/admin/workspaces/${workspaceId}/webhooks/${rule.id}/test`,
        { method: "POST" },
      );
      if (result.ok) notify(`Webhook delivered (HTTP ${result.status_code}).`);
      else setError(result.error ?? t("Webhook test failed."));
    });
  }

  type NamespaceRow = { namespace: string; documents?: number; auto_registered?: boolean;
    owner?: string | null };
  const [namespaces, setNamespaces] = useState<NamespaceRow[]>([]);
  const [reserved, setReserved] = useState<string[]>([]);
  const [nsQuery, setNsQuery] = useState("");
  const [nsEmptyOnly, setNsEmptyOnly] = useState(false);
  const [nsPage, setNsPage] = useState(1);
  const [actionsPage, setActionsPage] = useState(1);
  const NS_PER_PAGE = 8;
  const ACTIONS_PER_PAGE = 5;

  const emptyNamespaceCount = useMemo(
    () =>
      namespaces.filter(
        (item) =>
          (item.documents ?? 0) === 0 &&
          item.namespace !== "default" &&
          !reserved.includes(item.namespace),
      ).length,
    [namespaces, reserved],
  );

  const filteredNamespaces = useMemo(() => {
    const q = nsQuery.trim().toLowerCase();
    return namespaces.filter((item) => {
      if (nsEmptyOnly) {
        const removableEmpty =
          (item.documents ?? 0) === 0 &&
          item.namespace !== "default" &&
          !reserved.includes(item.namespace);
        if (!removableEmpty) return false;
      }
      if (!q) return true;
      return (
        item.namespace.toLowerCase().includes(q) ||
        (item.owner ?? "").toLowerCase().includes(q)
      );
    });
  }, [namespaces, nsQuery, nsEmptyOnly, reserved]);

  const nsPages = Math.max(1, Math.ceil(filteredNamespaces.length / NS_PER_PAGE));
  const safeNsPage = Math.min(nsPage, nsPages);
  const pagedNamespaces = useMemo(
    () =>
      filteredNamespaces.slice(
        (safeNsPage - 1) * NS_PER_PAGE,
        safeNsPage * NS_PER_PAGE,
      ),
    [filteredNamespaces, safeNsPage],
  );

  const actionPages = Math.max(1, Math.ceil(actions.length / ACTIONS_PER_PAGE));
  const safeActionsPage = Math.min(actionsPage, actionPages);
  const pagedActions = useMemo(
    () =>
      actions.slice(
        (safeActionsPage - 1) * ACTIONS_PER_PAGE,
        safeActionsPage * ACTIONS_PER_PAGE,
      ),
    [actions, safeActionsPage],
  );

  const loadNamespaces = useCallback(async () => {
    try {
      const listed = await request<{ items: NamespaceRow[]; reserved?: string[] }>(
        `/v1/admin/workspaces/${workspaceId}/namespaces`);
      setNamespaces(listed.items);
      setReserved(listed.reserved ?? []);
    } catch {
      setNamespaces([]);
    }
  }, [request, workspaceId]);
  useEffect(() => {
    if (section !== "operations") return;
    void loadNamespaces();
  }, [section, loadNamespaces]);

  // 2026-10-24 decision 1: owners remove empty namespaces (evil-trial-ns).
  async function deleteNamespace(name: string) {
    if (!window.confirm(t("Remove the empty namespace “{name}”? This cannot be undone.", { name }))) return;
    await run(`namespace:${name}`, async () => {
      await request(`/v1/human/namespaces/${encodeURIComponent(name)}`, { method: "DELETE" });
      notify(t("Namespace {name} removed.", { name }));
      await loadNamespaces();
    });
  }

  async function deleteWebhook(rule: WebhookRule) {
    if (!window.confirm(`Delete webhook “${rule.name}”?`)) return;
    await run(`webhook:${rule.id}`, async () => {
      await request(
        `/v1/admin/workspaces/${workspaceId}/webhooks/${rule.id}`,
        { method: "DELETE" },
      );
      notify(t("Webhook deleted."));
    });
  }

  async function approveAction(action: ExternalAction) {
    await run(`action:${action.id}`, async () => {
      await request(
        `/v1/admin/workspaces/${workspaceId}/external-actions/${action.id}/approve`,
        { method: "POST" },
      );
      notify(t("External action approved for dispatch."));
    });
  }

  async function rejectAction(action: ExternalAction) {
    await run(`action:${action.id}`, async () => {
      await request(
        `/v1/admin/workspaces/${workspaceId}/external-actions/${action.id}/reject`,
        { method: "POST", body: JSON.stringify({ note: "Rejected by human" }) },
      );
      notify(t("External action rejected."));
    });
  }

  async function compensateAction(action: ExternalAction) {
    await run(`action:${action.id}`, async () => {
      await request(
        `/v1/admin/workspaces/${workspaceId}/external-actions/${action.id}/compensate`,
        { method: "POST", body: JSON.stringify({}) },
      );
      notify(t("Compensation queued."));
    });
  }

  async function saveBudget() {
    await run("budget", async () => {
      await request(`/v1/admin/workspaces/${workspaceId}/budget`, {
        method: "PUT",
        body: JSON.stringify({
          monthly_token_budget: Number(budgetTokens),
          monthly_cost_budget_usd: Number(budgetCost),
          max_requests_per_minute: Number(budgetRate),
          max_concurrent_leases: budget?.max_concurrent_leases ?? 100,
        }),
      });
      notify(t("Budget limits saved."));
    });
  }

  async function createAccount() {
    await run("account:create", async () => {
      const created = await request<HumanUserCreated>(
        `/v1/admin/workspaces/${workspaceId}/human-users`,
        {
          method: "POST",
          body: JSON.stringify({
            email: accountEmail,
            display_name: accountName,
            role: accountRole,
          }),
        },
      );
      setCreatedAccount(created);
      setShowAccount(false);
      setAccountEmail("");
      setAccountName("");
      notify(t("Human account created; share the temporary password once."));
    });
  }

  // Index repair (2026-10-22 retest): only broken indexes by default; a full
  // rebuild re-embeds everything, so it is a separate, confirmed action.
  const [indexHealth, setIndexHealth] = useState<IndexHealth | null>(null);
  const loadIndexHealth = useCallback(async () => {
    try {
      setIndexHealth(await request<IndexHealth>(`/v1/admin/workspaces/${workspaceId}/index-status`));
    } catch {
      setIndexHealth(null);
    }
  }, [request, workspaceId]);
  useEffect(() => {
    if (section !== "operations") return;
    void loadIndexHealth();
  }, [section, loadIndexHealth]);

  async function reindex(mode: "repair" | "full") {
    if (
      mode === "full" &&
      !window.confirm(t("A full rebuild re-embeds every document and spends embedding quota. Continue?"))
    ) {
      return;
    }
    await run(`reindex:${mode}`, async () => {
      const result = await request<{ queued: number }>(
        `/v1/admin/workspaces/${workspaceId}/reindex`,
        { method: "POST", body: JSON.stringify(mode === "full" ? { mode, confirm: "REBUILD" } : { mode }) },
      );
      notify(t("Queued {count} document(s) for indexing; they are embedded in the background.", { count: result.queued }));
      await loadIndexHealth();
    });
  }
  const broken = indexHealth ? indexHealth.repairable + indexHealth.failed_jobs : 0;

  return (
    <section className="governance">
      {error && (
        <div className="inline-error" role="alert">
          {error}
          <button type="button" className="icon-button" onClick={() => setError(null)} aria-label={t("Dismiss error")}>
            <IconClose size={14} />
          </button>
        </div>
      )}

      {section === "proposals" && (
        <div className="governance-panel">
          {proposals.length > 0 && (
            <div className="panel-toolbar" style={{ marginBottom: 12 }}>
              <div className="segmented small" role="group">
                <button
                  type="button"
                  className={proposalFilter === "all" ? "active" : ""}
                  onClick={() => {
                    setProposalFilter("all");
                    setProposalPage(1);
                  }}
                >
                  {t("All ({count})", { count: proposals.length })}
                </button>
                <button
                  type="button"
                  className={proposalFilter === "pending" ? "active" : ""}
                  onClick={() => {
                    setProposalFilter("pending");
                    setProposalPage(1);
                  }}
                >
                  {t("Pending ({count})", { count: pending.length })}
                </button>
              </div>
              {proposalPages > 1 && (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {t("Page {page} / {pages} · {total} total", {
                      page: safeProposalPage,
                      pages: proposalPages,
                      total: visibleProposals.length,
                    })}
                  </span>
                  <button
                    type="button"
                    className="button ghost small"
                    disabled={safeProposalPage <= 1}
                    onClick={() => setProposalPage((p) => Math.max(1, p - 1))}
                  >
                    {t("Previous page")}
                  </button>
                  <button
                    type="button"
                    className="button ghost small"
                    disabled={safeProposalPage >= proposalPages}
                    onClick={() => setProposalPage((p) => Math.min(proposalPages, p + 1))}
                  >
                    {t("Next page")}
                  </button>
                </div>
              )}
            </div>
          )}
          {visibleProposals.length === 0 ? (
            <Empty title={t("No proposals yet")} detail={t("Agents can submit a proposal with POST /v1/documents/{doc_key}/proposals.")} />
          ) : (
            <div className="proposal-grid">
              {pagedProposals.map((proposal) => (
                <article key={proposal.id} className="proposal-card">
                  <header className="proposal-head">
                    <div>
                      <div className="mono proposal-doc">{proposal.doc_key}</div>
                      <strong>{proposal.title}</strong>
                    </div>
                    <span className={`pill ${statusTone(proposal.status)}`}>{t(proposal.status)}</span>
                  </header>
                  <div className="proposal-meta">
                    <span>{t("base v{version}", { version: proposal.base_version })}</span>
                    <span>{t(proposal.mode)}</span>
                    <span>{t("score {score} / {count} vote(s)", { score: proposal.vote_score.toFixed(1), count: proposal.vote_count })}</span>
                    {proposal.tainted && <span className="pill rose">{t("tainted source")}</span>}
                  </div>
                  <pre className="proposal-body">{proposal.content.slice(0, 800)}</pre>
                  {proposal.content.length > 800 && (
                    <p className="proposal-truncated muted">
                      {t("Preview: first 800 of {total} characters. Open Review for the changes and the full text.", {
                        total: proposal.content.length.toLocaleString(),
                      })}
                    </p>
                  )}
                  {proposal.conflict_details && (
                    <div className="inline-error">{t("Rebase conflict — review the latest document before applying.")}</div>
                  )}
                  <footer className="proposal-actions">
                    <span className="muted">{t("by {actor} · {time}", { actor: proposal.created_by, time: relativeTime(proposal.created_at) })}</span>
                    {proposal.status === "PENDING" && (
                      <>
                        <button
                          type="button"
                          className="button ghost small"
                          onClick={() => {
                            setSelectedProposal(proposal);
                            setReviewNote("");
                          }}
                        >
                          {t("Review")}
                        </button>
                        <button
                          type="button"
                          className="button primary small"
                          onClick={() => {
                            setSelectedProposal(proposal);
                            setReviewNote("");
                          }}
                        >
                          <IconCheck /> {t("Apply")}
                        </button>
                      </>
                    )}
                  </footer>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {section === "policies" && (
        <div className="governance-panel">
          <div className="panel-toolbar">
            <p className="section-sub">
              {t("Policies match resource keys with glob patterns. A require_proposal path rejects direct agent writes.")}
            </p>
            <button type="button" className="button primary" onClick={() => setShowPolicy(true)}>
              {t("New policy")}
            </button>
          </div>
          {policies.length === 0 ? (
            <Empty title={t("No path policies")} detail={t("Writes are currently unrestricted by path. Add a policy to require review on sensitive namespaces.")} />
          ) : (
            <div className="policy-list">
              {policies.map((policy) => (
                <article key={policy.id} className={`policy-card ${policy.active ? "" : "inactive"}`}>
                  <div className="policy-main">
                    <div className="policy-title">
                      <strong>{policy.name}</strong>
                      <span className="pill slate">{t(policy.resource_type)}</span>
                      {policy.require_proposal && <span className="pill amber">{t("proposal required")}</span>}
                      {!policy.active && <span className="pill rose">{t("disabled")}</span>}
                    </div>
                    <div className="mono muted">{policy.pattern}</div>
                    <div className="policy-meta">
                      <span>{t("roles:")} {policy.allowed_roles.length ? policy.allowed_roles.join(", ") : t("all")}</span>
                      <span>{t("priority")} {policy.priority}</span>
                      {policy.max_content_bytes && <span>{t("max {bytes} bytes", { bytes: policy.max_content_bytes })}</span>}
                      {Object.keys(policy.json_schema).length > 0 && <span>{t("JSON Schema")}</span>}
                    </div>
                  </div>
                  <div className="policy-actions">
                    <button type="button" className="button ghost small" onClick={() => void togglePolicy(policy)}>
                      {policy.active ? t("Disable") : t("Enable")}
                    </button>
                    <button type="button" className="button danger small" onClick={() => void deletePolicy(policy)}>
                      {t("Delete")}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {section === "operations" && (
        <>
          <SettingsGroup
            title={t("Search index")}
            description={t("Documents are embedded for semantic search. Repair rebuilds only what is broken.")}
          >
            <SettingRow
              lamp={broken ? "red" : "green"}
              label={broken
                ? t("{count} broken index(es)", { count: broken })
                : t("Every index is current; nothing to repair.")}
              description={indexHealth && indexHealth.pending_jobs + indexHealth.deferred_jobs > 0
                ? t("{count} waiting to be indexed", { count: indexHealth.pending_jobs + indexHealth.deferred_jobs })
                : undefined}
            >
              <button
                type="button"
                className="button ghost small"
                onClick={() => void reindex("repair")}
                disabled={busy !== null || broken === 0}
              >
                {busy === "reindex:repair" ? <Spinner /> : <IconPulse />} {t("Repair broken indexes")}
              </button>
              <button type="button" className="button ghost small" onClick={() => void reindex("full")}
                disabled={busy !== null}>
                {t("Full rebuild…")}
              </button>
            </SettingRow>
          </SettingsGroup>

          <SettingsGroup
            title={t("Namespaces")}
            description={t("An empty namespace (no live documents, no open tasks) can be removed.")}
            action={
              namespaces.length > 0 ? (
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <input
                    value={nsQuery}
                    onChange={(event) => {
                      setNsQuery(event.target.value);
                      setNsPage(1);
                    }}
                    placeholder={t("Filter namespaces…")}
                    style={{
                      width: 170,
                      height: 30,
                      padding: "0 10px",
                      borderRadius: 8,
                      border: "1px solid var(--ds-border-default)",
                      background: "var(--ds-surface-inset)",
                      fontSize: 12,
                    }}
                  />
                  {emptyNamespaceCount > 0 && (
                    <button
                      type="button"
                      className={`button ${nsEmptyOnly ? "primary" : "ghost"} small`}
                      onClick={() => {
                        setNsEmptyOnly((v) => !v);
                        setNsPage(1);
                      }}
                    >
                      {t("Empty only ({count})", { count: emptyNamespaceCount })}
                    </button>
                  )}
                </div>
              ) : undefined
            }
          >
            {namespaces.length === 0 ? (
              <SettingRow
                label={t("No namespaces")}
                description={t("Namespaces appear when agents or people first write to them.")}
              />
            ) : filteredNamespaces.length === 0 ? (
              <SettingRow
                label={t("No matching namespaces")}
              >
                <button
                  type="button"
                  className="button ghost small"
                  onClick={() => {
                    setNsQuery("");
                    setNsEmptyOnly(false);
                    setNsPage(1);
                  }}
                >
                  {t("Clear filters")}
                </button>
              </SettingRow>
            ) : (
              <>
                {pagedNamespaces.map((item) => {
                  const locked = item.namespace === "default" || reserved.includes(item.namespace);
                  const empty = (item.documents ?? 0) === 0;
                  return (
                    <SettingRow
                      key={item.namespace}
                      label={<span className="mono">{item.namespace}</span>}
                      description={[
                        t("{count} document(s)", { count: item.documents ?? 0 }),
                        item.owner,
                        item.auto_registered ? t("auto-registered") : null,
                      ].filter(Boolean).join(" · ")}
                    >
                      {!locked && empty ? (
                        <button
                          type="button"
                          className="button danger small"
                          disabled={busy === `namespace:${item.namespace}`}
                          onClick={() => void deleteNamespace(item.namespace)}
                        >
                          {t("Remove")}
                        </button>
                      ) : !locked ? (
                        <span className="muted" style={{ fontSize: 12 }} title={t("Archive its documents first")}>
                          {t("In use")}
                        </span>
                      ) : null}
                    </SettingRow>
                  );
                })}
                {nsPages > 1 && (
                  <SettingsFooter>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 12 }}>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {t("Page {page} / {pages} · {total} total", {
                          page: safeNsPage,
                          pages: nsPages,
                          total: filteredNamespaces.length,
                        })}
                      </span>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={safeNsPage <= 1}
                          onClick={() => setNsPage((p) => Math.max(1, p - 1))}
                        >
                          {t("Previous page")}
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={safeNsPage >= nsPages}
                          onClick={() => setNsPage((p) => Math.min(nsPages, p + 1))}
                        >
                          {t("Next page")}
                        </button>
                      </div>
                    </div>
                  </SettingsFooter>
                )}
              </>
            )}
          </SettingsGroup>

          <SettingsGroup
            title={t("Webhooks")}
            description={t("Signed, persistent, retried deliveries from the outbox.")}
            action={
              <button type="button" className="button ghost small" onClick={() => setShowWebhook(true)}>
                {t("New rule")}
              </button>
            }
          >
            {webhooks.length === 0 ? (
              <SettingRow
                label={t("No webhook rules")}
                description={t("Add an endpoint to receive signed workspace events.")}
              />
            ) : (
              webhooks.map((rule) => {
                const dead = (rule.dead_deliveries ?? 0) > 0 || Boolean(rule.disabled_at);
                return (
                  <SettingRow
                    key={rule.id}
                    lamp={dead ? "red" : rule.active ? "green" : ""}
                    tone={dead ? "need" : undefined}
                    label={
                      <>
                        {rule.name}
                        {(rule.wake_for?.length ?? 0) > 0 && (
                          <span className="pill violet" title={t("Wakes this agent while it is offline")}>
                            {t("wake")} · {rule.wake_for?.[0]}
                          </span>
                        )}
                      </>
                    }
                    description={
                      <>
                        <span className="mono">{rule.url}</span>
                        <span className="setting-desc-line">
                          {[
                            rule.event_types.join(", "),
                            rule.active ? t("active") : t("paused"),
                            t("{count} recent failure(s)", { count: rule.consecutive_failures }),
                            dead
                              ? rule.disabled_at
                                ? t("Disabled after 24 h of failures")
                                : t("{count} DEAD in 7 days", { count: rule.dead_deliveries ?? 0 })
                              : null,
                          ].filter(Boolean).join(" · ")}
                        </span>
                        {dead && rule.last_error && <span className="setting-desc-line rose-text">{rule.last_error}</span>}
                      </>
                    }
                  >
                    <button type="button" className="button ghost small" onClick={() => void testWebhook(rule)}>
                      {t("Test")}
                    </button>
                    <button type="button" className="button danger small" onClick={() => void deleteWebhook(rule)}>
                      {t("Delete")}
                    </button>
                  </SettingRow>
                );
              })
            )}
          </SettingsGroup>

          <SettingsGroup
            title={t("External actions")}
            description={t("Agent-proposed side effects wait for human approval; compensations are explicit.")}
          >
            {actions.length === 0 ? (
              <SettingRow
                label={t("No external actions")}
                description={t("Agents propose them with POST /v1/external-actions.")}
              />
            ) : (
              <>
                {pagedActions.map((action) => {
                  const hasCompensation = Boolean(
                    action.compensation_payload &&
                      Object.keys(action.compensation_payload).length > 0,
                  );
                  return (
                    <SettingRow
                      key={action.id}
                      tone={action.status === "PENDING_APPROVAL" ? "need" : undefined}
                      label={
                        <>
                          {action.action_type}
                          <span className={`pill ${statusTone(action.status)}`}>{t(action.status)}</span>
                        </>
                      }
                      description={
                        <>
                          <span className="mono">{action.method} {action.target_url}</span>
                          {action.payload && (
                            <pre className="json-preview" aria-label="Action payload">
                              {JSON.stringify(action.payload, null, 2)}
                            </pre>
                          )}
                          {action.headers && Object.keys(action.headers).length > 0 && (
                            <pre className="json-preview" aria-label="Action headers">
                              {JSON.stringify(action.headers, null, 2)}
                            </pre>
                          )}
                          <span className="setting-desc-line">
                            {t("{attempts}/{max} attempts", { attempts: action.attempts, max: action.max_attempts })}
                            {" · "}{t("by")} {action.created_by}
                          </span>
                          {action.last_error && <span className="setting-desc-line danger-text">{action.last_error}</span>}
                        </>
                      }
                    >
                      {action.status === "PENDING_APPROVAL" && (
                        <>
                          <button type="button" className="button primary small" onClick={() => void approveAction(action)}>
                            {t("Approve")}
                          </button>
                          <button type="button" className="button danger small" onClick={() => void rejectAction(action)}>
                            {t("Reject")}
                          </button>
                        </>
                      )}
                      {["SUCCEEDED", "FAILED"].includes(action.status) && hasCompensation && (
                        <button type="button" className="button ghost small" onClick={() => void compensateAction(action)}>
                          {t("Compensate")}
                        </button>
                      )}
                    </SettingRow>
                  );
                })}
                {actionPages > 1 && (
                  <SettingsFooter>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 12 }}>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {t("Page {page} / {pages} · {total} total", {
                          page: safeActionsPage,
                          pages: actionPages,
                          total: actions.length,
                        })}
                      </span>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={safeActionsPage <= 1}
                          onClick={() => setActionsPage((p) => Math.max(1, p - 1))}
                        >
                          {t("Previous page")}
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={safeActionsPage >= actionPages}
                          onClick={() => setActionsPage((p) => Math.min(actionPages, p + 1))}
                        >
                          {t("Next page")}
                        </button>
                      </div>
                    </div>
                  </SettingsFooter>
                )}
              </>
            )}
          </SettingsGroup>
        </>
      )}

      {section === "access" && (
        <>
          <SettingsGroup
            title={t("Budget")}
            description={t("Monthly token/cost envelopes and per-minute request ceilings.")}
          >
            <SettingRow
              label={t("Tokens used (30d)")}
              description={t("limit {value}", { value: budget?.monthly_token_budget.toLocaleString() ?? "—" })}
            >
              <span className="setting-value tabular">{usage?.tokens_used.toLocaleString() ?? "—"}</span>
            </SettingRow>
            <SettingRow
              label={t("Cost used (30d)")}
              description={t("limit {value}", { value: `$${budget?.monthly_cost_budget_usd.toFixed(2) ?? "—"}` })}
            >
              <span className="setting-value tabular">${usage?.cost_usd_used.toFixed(2) ?? "—"}</span>
            </SettingRow>
            <SettingRow htmlFor="budget-tokens" label={t("Monthly token budget")}>
              <input id="budget-tokens" value={budgetTokens} onChange={(event) => setBudgetTokens(event.target.value)}
                inputMode="numeric" />
            </SettingRow>
            <SettingRow htmlFor="budget-cost" label={t("Monthly cost budget (USD)")}>
              <input id="budget-cost" value={budgetCost} onChange={(event) => setBudgetCost(event.target.value)}
                inputMode="decimal" />
            </SettingRow>
            <SettingRow htmlFor="budget-rate" label={t("Requests per minute")} description={t("fixed window")}>
              <input id="budget-rate" value={budgetRate} onChange={(event) => setBudgetRate(event.target.value)}
                inputMode="numeric" />
            </SettingRow>
            <SettingsFooter>
              <button type="button" className="button primary small" onClick={() => void saveBudget()}>
                {t("Save budget")}
              </button>
            </SettingsFooter>
          </SettingsGroup>

          <BudgetCircuits request={request} />

          <SettingsGroup
            title={t("Human accounts")}
            description={t("OWNER can administer; REVIEWER can approve; VIEWER is read-only.")}
            action={
              <button type="button" className="button ghost small" onClick={() => setShowAccount(true)}>
                {t("New account")}
              </button>
            }
          >
            {users.length === 0 ? (
              <SettingRow
                label={t("No human accounts")}
                description={t("Create an OWNER account before using the human console API.")}
              />
            ) : (
              users.map((user) => (
                <SettingRow
                  key={user.id}
                  lamp={user.is_active ? "green" : ""}
                  label={user.display_name}
                  description={`${user.email} · ${t("last login")} ${relativeTime(user.last_login_at)}`}
                >
                  <span className="pill slate">{t(user.role)}</span>
                  {!user.is_active && <span className="pill rose">{t("disabled")}</span>}
                </SettingRow>
              ))
            )}
          </SettingsGroup>
        </>
      )}

      {selectedProposal && (
        <Modal
          title={t("Review {doc}", { doc: selectedProposal.doc_key })}
          subtitle={t("Applying uses three-way rebase; overlapping edits return a conflict instead of silently overwriting.")}
          onClose={() => setSelectedProposal(null)}
          wide
          footer={
            <>
              <button type="button" className="button ghost" onClick={() => setSelectedProposal(null)}>
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button danger"
                onClick={() => void rejectProposal(selectedProposal)}
                disabled={busy !== null || !reviewNote.trim()}
                title={reviewNote.trim() ? undefined : t("A rejection needs a reason: write a review note first.")}
              >
                {t("Reject")}
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => void applyProposal(selectedProposal)}
                disabled={busy !== null}
              >
                {busy ? <Spinner /> : <IconCheck />} {t("Apply proposal")}
              </button>
            </>
          }
        >
          <div className="proposal-meta">
            <span>{t("base v{version}", { version: selectedProposal.base_version })}</span>
            <span>{t("{count} vote(s)", { count: selectedProposal.vote_count })}</span>
            <span>{t("score {score}", { score: selectedProposal.vote_score.toFixed(1) })}</span>
          </div>
          <ProposalDiff proposal={selectedProposal} workspaceId={workspaceId} request={request} />
          <label className="field">
            <span>{t("Review note")}</span>
            <textarea rows={3} value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} />
          </label>
        </Modal>
      )}

      {showPolicy && (
        <Modal title={t("New path policy")} subtitle={t("The most specific matching active policy wins.")} onClose={() => setShowPolicy(false)}>
          <div className="form-grid">
            <label className="field">
              <span>{t("Name")}</span>
              <input value={policyName} onChange={(event) => setPolicyName(event.target.value)} />
            </label>
            <label className="field">
              <span>{t("Resource type")}</span>
              <select value={policyType} onChange={(event) => setPolicyType(event.target.value)}>
                <option value="document">{t("document")}</option>
                <option value="slot">{t("slot")}</option>
                <option value="task">{t("task")}</option>
              </select>
            </label>
            <label className="field">
              <span>{t("Glob pattern")}</span>
              <input value={policyPattern} onChange={(event) => setPolicyPattern(event.target.value)} placeholder="reviewed/*" />
            </label>
            <label className="field">
              <span>{t("Max content bytes (optional)")}</span>
              <input value={policyMaxBytes} onChange={(event) => setPolicyMaxBytes(event.target.value)} inputMode="numeric" />
            </label>
          </div>
          <label className="checkbox-row">
            <input type="checkbox" checked={policyProposal} onChange={(event) => setPolicyProposal(event.target.checked)} />
            {t("Require a reviewed proposal for direct agent writes")}
          </label>
          <fieldset className="role-fieldset">
            <legend>{t("Allowed agent roles")}</legend>
            {["SCOUT", "ANALYST", "AUDITOR", "EXECUTOR"].map((role) => (
              <label key={role} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={policyRoles.includes(role)}
                  onChange={(event) =>
                    setPolicyRoles((current) =>
                      event.target.checked ? [...current, role] : current.filter((item) => item !== role),
                    )
                  }
                />
                {t(role)}
              </label>
            ))}
          </fieldset>
          <label className="field">
            <span>{t("Frontmatter JSON Schema")}</span>
            <textarea rows={7} className="mono-input" value={policySchema} onChange={(event) => setPolicySchema(event.target.value)} />
          </label>
          <div className="modal-actions">
            <button type="button" className="button ghost" onClick={() => setShowPolicy(false)}>
              {t("Cancel")}
            </button>
            <button type="button" className="button primary" onClick={() => void createPolicy()} disabled={busy !== null}>
              {t("Create policy")}
            </button>
          </div>
        </Modal>
      )}

      {showWebhook && (
        <Modal title={t("New webhook rule")} subtitle={t("Deliveries are signed with HMAC-SHA256 and retried with backoff.")} onClose={() => setShowWebhook(false)}>
          <label className="field">
            <span>{t("Name")}</span>
            <input value={webhookName} onChange={(event) => setWebhookName(event.target.value)} />
          </label>
          <label className="field">
            <span>{t("HTTPS endpoint")}</span>
            <input value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} spellCheck={false} />
          </label>
          <label className="field">
            <span>{t("Event types (comma-separated)")}</span>
            <input value={webhookEvents} onChange={(event) => setWebhookEvents(event.target.value)} />
          </label>
          <div className="modal-actions">
            <button type="button" className="button ghost" onClick={() => setShowWebhook(false)}>
              {t("Cancel")}
            </button>
            <button type="button" className="button primary" onClick={() => void createWebhook()} disabled={busy !== null}>
              {t("Create rule")}
            </button>
          </div>
        </Modal>
      )}

      {showAccount && (
        <Modal title={t("New human account")} subtitle={t("The temporary password is shown once.")} onClose={() => setShowAccount(false)}>
          <label className="field">
            <span>{t("Email")}</span>
            <input value={accountEmail} onChange={(event) => setAccountEmail(event.target.value)} type="email" />
          </label>
          <label className="field">
            <span>{t("Display name")}</span>
            <input value={accountName} onChange={(event) => setAccountName(event.target.value)} />
          </label>
          <label className="field">
            <span>{t("Role")}</span>
            <select value={accountRole} onChange={(event) => setAccountRole(event.target.value)}>
              <option value="OWNER">{t("OWNER")}</option>
              <option value="REVIEWER">{t("REVIEWER")}</option>
              <option value="VIEWER">{t("VIEWER")}</option>
            </select>
          </label>
          <div className="modal-actions">
            <button type="button" className="button ghost" onClick={() => setShowAccount(false)}>
              {t("Cancel")}
            </button>
            <button type="button" className="button primary" onClick={() => void createAccount()} disabled={busy !== null}>
              {t("Create account")}
            </button>
          </div>
        </Modal>
      )}

      {createdAccount && (
        <Modal title={t("Account created")} subtitle={t("Copy the temporary password now; it cannot be recovered.")} onClose={() => setCreatedAccount(null)}>
          <div className="key-box">
            <code>{createdAccount.temporary_password}</code>
          </div>
          <p className="section-sub">
            {t("Sign in with")} <strong>{createdAccount.user.email}</strong> {t("via POST /v1/auth/login, then use the returned bearer token on /v1/human endpoints.")}
          </p>
          <div className="modal-actions">
            <button type="button" className="button primary" onClick={() => setCreatedAccount(null)}>
              {t("Stored securely")}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

interface IndexHealth {
  pending_jobs: number;
  deferred_jobs: number;
  failed_jobs: number;
  repairable: number;
}
