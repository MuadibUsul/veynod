"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { useI18n } from "../i18n";
import type { ApiRequest } from "../types";
import { relativeTime } from "../types";
import { ArchivePanel } from "./archive-panel";
import { AutomationModeCard } from "./automation";
import { Pipeline, Roster, Timeline, waited, type Overview } from "./flow-view";
import { HostsPanel } from "./hosts-panel";
import { useWorkspaceStream, type StreamEvent } from "./use-workspace-stream";

/*
 * The Loop is the engine; this page is its dashboard. It owns no work of its
 * own: the diagrams are the plan, and the Loop moves their pieces along. Three
 * lists side by side say what needs a person, how the engine runs and which
 * computers it has; then the pipeline (every piece of work, grouped the way it
 * was planned, with one state and a time in it), the agents and what just
 * happened. It reloads when the workspace stream says something changed.
 */

type Alert = {
  alert_id: string;
  rule: string;
  severity: "high" | "medium" | "low";
  subject: { kind: string; ref: string };
  last_seen: string;
};

type Unplaced = { placement_id: string; task_key: string | null; reason: string; note: string };
type Timings = { delivered_ms: number | null; worker_ready_ms: number | null;
  execution_started_ms: number | null; warm: boolean | null; delivery_note: string | null };
type Round = { status: string; reason: string | null; note: string | null; created_at: string;
  ended_at: string | null; stage?: string; report_note?: string | null; timings?: Timings | null };

// Why no runner can take a task, in the owner's words.
const UNPLACED_LABEL: Record<string, string> = {
  no_host_online: "No runner is online",
  no_host_for_role: "No runner can take this kind of task",
  no_host_for_namespace: "No runner may work in this namespace",
  no_host_with_capabilities: "No runner has the skills it needs",
  no_host_for_repo: "No runner can reach its repository",
  no_kernel_binding: "Its repository is not connected to a Kernel",
  no_host_with_runtime: "No runner has Claude Code or Codex ready",
  every_host_failed: "Every runner that could take it already failed it",
  hosts_out_of_quota: "Every runner that could take it is out of quota",
  no_reviewer_host: "No other computer can review it",
  no_supervisor_host: "No supervisor computer looks after the Loop",
};

// Reasons a computer fixes: the action goes to the Computers list.
const NEEDS_A_COMPUTER = new Set(["no_host_online", "no_host_with_runtime", "hosts_out_of_quota",
  "no_host_for_repo"]);
// The overview already lists these under "waits for your review": the person is the reviewer.
const PERSON_REVIEWS = new Set(["no_reviewer_host"]);

const ROUND_LABEL: Record<string, string> = {
  offered: "Supervisor round running",
  claimed: "Supervisor round running",
  delivered: "Last supervisor round finished",
  failed: "Last supervisor round failed",
  moved: "Last supervisor round was cut short",
  withdrawn: "Last supervisor round found nothing",
};
// How far the round really got. A round is done only when its computer
// reported finished: delivered, a worker being up and the work having begun are
// three separate facts, and none of them is shown as a finished round.
const ROUND_STAGE: Record<string, string> = {
  offered: "Round offered, not delivered yet",
  delivered: "Round delivered, no worker yet",
  ready: "Worker ready, round not started",
  started: "Supervisor round running",
  finished: "Last supervisor round finished",
  failed: "Last supervisor round failed",
  skipped: "Last supervisor round was skipped",
  not_delivered: "Last supervisor round did not reach the computer",
};
const ROUND_LAMP: Record<string, string> = {
  finished: "green", started: "green", failed: "red", skipped: "red", not_delivered: "red",
  offered: "amber", delivered: "amber", ready: "amber",
};

const ROUND_ENDED = new Set(["finished", "failed", "skipped", "not_delivered"]);

/** The stage says it while the round is open, and afterwards when it is a final one. */
function stageOf(round: Round): string | null {
  const open = round.status === "offered" || round.status === "claimed";
  return round.stage && (open || ROUND_ENDED.has(round.stage)) ? round.stage : null;
}

function roundLabel(round: Round): string {
  const stage = stageOf(round);
  // An ended round that never reported is told by how it ended (cut short, found nothing).
  return stage ? ROUND_STAGE[stage] ?? stage : ROUND_LABEL[round.status] ?? round.status;
}

function roundLamp(round: Round): string {
  const stage = stageOf(round);
  if (stage) return ROUND_LAMP[stage] ?? "";
  return round.status === "delivered" ? "green" : round.status === "withdrawn" ? "" : "red";
}

const ms = (value: number | null | undefined) => (value === null || value === undefined
  ? "—" : value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(1)} s`);

const MODE_LABEL: Record<string, string> = {
  manual: "Ask me every step",
  semi: "Small calls automatically",
  full: "Do it all, I only accept the result",
};

const RULE_LABEL: Record<string, string> = {
  stuck_task: "A task's holder is gone",
  retry_storm: "An agent keeps retrying",
  idle_spin: "An agent is spinning idle",
  unclaimed_task: "A task waits for someone",
  diagram_board_mismatch: "The diagram disagrees with the board",
  merge_queue_stall: "The merge queue is stuck",
  repeated_orphan: "A task keeps losing its holder",
  conflict_anomaly: "Agents keep colliding on a document",
  cost_anomaly: "Spending jumped",
  index_backlog: "Search indexing is behind",
  taint_spread: "Untrusted content is spreading",
};

const RELOAD_ON = /^(HOST_|TASK_|CHUNK_|DIAGRAM_|LOOP_ROUND|PLACEMENT_|AGENT_PRESENCE|DEPLOY_|task\.)/;

// Why a finished task was flagged, in words (the reason codes come from the server).
function lookReason(reason: string | undefined, t: (text: string) => string): string {
  if (!reason) return "";
  const code = reason.split(":")[0];
  const words: Record<string, string> = {
    risk_flag: "the agent flagged a risk",
    acceptance_not_met: "not every acceptance item was met",
    manual_acceptance: "its author asked for a person's look",
    owner_topic: "it touches money, identity, legal matters, data or a commitment",
    sampled: "a routine sample",
  };
  return words[code] ? t(words[code]) : reason;
}

type Need = { key: string; tone: "red" | "amber" | "violet" | "cyan"; title: string; detail?: string;
  action?: { label: string; run?: () => void; href?: string } };

export function LoopView({
  workspaceId,
  apiBase,
  credential,
  sessionMode,
  request,
  notify,
  waitingReview,
  onOpenTasks,
  onOpenTask,
  onOpenSituation,
  onOpenDiagram,
  onOpenDeploys,
}: {
  workspaceId: string;
  apiBase: string;
  credential: string;
  sessionMode: boolean;
  request: ApiRequest;
  notify: (message: string) => void;
  waitingReview: number;
  onOpenTasks: () => void;
  onOpenTask: (key: string) => void;
  onOpenSituation: () => void;
  onOpenDiagram: (key: string, chunk?: string) => void;
  /** Deploys live under Settings > Deploys. */
  onOpenDeploys: () => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [unplaced, setUnplaced] = useState<Unplaced[]>([]);
  const [round, setRound] = useState<Round | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [editingMode, setEditingMode] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [howSupervise, setHowSupervise] = useState(false);
  const [hostsKey, setHostsKey] = useState(0);
  const [tab, setTab] = useState<"pipeline" | "computers" | "activity">("pipeline");
  const [showAllNeeds, setShowAllNeeds] = useState(false);

  const load = useCallback(async () => {
    await Promise.allSettled([
      request<{ items: Alert[] }>(`/v1/admin/workspaces/${workspaceId}/alerts?state=open`)
        .then((result) => setAlerts(result.items.filter((item) => item.severity === "high")))
        .catch(() => setAlerts([])),
      request<{ needs_you: Unplaced[] }>("/v1/runner/placements?open_only=true")
        .then((placements) => setUnplaced(placements.needs_you))
        .catch(() => setUnplaced([])),
      request<{ items: Round[] }>("/v1/runner/placements?step=supervise&limit=5")
        .then((rounds) => setRound(rounds.items.find((item) => item.status !== "unplaced") ?? null))
        .catch(() => {}),
      request<Overview>("/v1/loop/overview")
        .then((nextOverview) => setOverview(nextOverview))
        .catch(() => {}),
      ...(sessionMode
        ? [
            request<{ mode: string }>("/v1/human/automation")
              .then((res) => setMode(res.mode))
              .catch(() => setMode(null)),
          ]
        : []),
    ]);
  }, [request, workspaceId, sessionMode]);

  useEffect(() => {
    void load();
  }, [load]);

  // Reload a moment after the stream says something changed; a burst is one reload.
  const refresh = useRef<number | undefined>(undefined);
  const onEvent = useCallback((event: StreamEvent) => {
    const kind = event.event_type || event.type || "";
    if (!RELOAD_ON.test(kind) && event.table !== "collab_tasks") return;
    window.clearTimeout(refresh.current);
    refresh.current = window.setTimeout(() => {
      setHostsKey((value) => value + 1);
      void load();
    }, 800);
  }, [load]);
  useEffect(() => () => window.clearTimeout(refresh.current), []);
  const live = useWorkspaceStream({
    apiBase,
    credential,
    path: sessionMode
      ? "/v1/stream?tables=collab_tasks,timeline_streams"
      : `/v1/admin/workspaces/${workspaceId}/stream?tables=collab_tasks,timeline_streams`,
    onEvent,
  });

  // A flagged task the person looked at and found fine. A redo (with a note) is
  // made from the task itself: it opens a follow-up task.
  const looksFine = async (key: string) => {
    try {
      await request(`/v1/tasks/${encodeURIComponent(key)}/attention`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "ok" }),
      });
      notify(t("Marked as looked at"));
      void load();
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  };

  // --- what needs a person, each with the one thing to do about it.
  const needs: Need[] = [];
  const deploy = overview?.needs_you.deploy ?? [];
  if (deploy.length) {
    needs.push({
      key: "deploy", tone: "violet",
      title: t("{n} approved tasks wait for a deploy", { n: deploy.length }),
      detail: deploy.slice(0, 3).map((item) => item.key).join(", ") + (deploy.length > 3 ? " …" : ""),
      action: { label: t("How to ship"), href: "/dashboard/deploy/" },
    });
  }
  for (const run of overview?.needs_you.deploys ?? []) {
    needs.push({
      key: `deploy-run-${run.run_id}`, tone: "red",
      title: run.status === "rolled_back"
        ? t("A deploy of {project} was rolled back", { project: run.project })
        : t("A deploy of {project} failed", { project: run.project }),
      detail: [run.commit?.slice(0, 7), run.note, waited(run.ended_at, t)].filter(Boolean).join(" · "),
      action: { label: t("Deploys"), run: onOpenDeploys },
    });
  }
  const waitingItems = overview?.needs_you.waiting ?? [];
  const listed = new Set(waitingItems.map((item) => item.key));
  for (const item of waitingItems.slice(0, 3)) {
    const review = item.why === "review";
    needs.push({
      key: `waiting-${item.key}`, tone: review ? "cyan" : "red",
      title: review ? t("A task waits for your review")
        : item.asked_by ? t("{who} waits for your answer", { who: item.asked_by }) : t("A task waits for your answer"),
      detail: `${item.title} · ${waited(item.since, t)}`,
      action: { label: review ? t("Review") : t("Answer it"), run: () => onOpenTask(item.key) },
    });
  }
  // Finished on trust and flagged: a look, not an approval. Nothing waits on them.
  const look = overview?.needs_you.look ?? [];
  for (const item of look.slice(0, 3)) {
    needs.push({
      key: `look-${item.key}`, tone: "cyan",
      title: t("Finished, worth a look: {title}", { title: item.title }),
      detail: [lookReason(item.reasons[0], t), waited(item.since, t)].filter(Boolean).join(" · "),
      action: { label: t("Looks fine"), run: () => void looksFine(item.key) },
    });
  }
  if (look.length > 3) {
    needs.push({
      key: "look-more", tone: "cyan",
      title: t("{n} more finished tasks are worth a look", { n: look.length - 3 }),
      action: { label: t("Open them"), run: onOpenTasks },
    });
  }
  if (waitingReview > 0) {
    needs.push({
      key: "review", tone: "cyan", title: `${waitingReview} ${t("tasks wait for your review")}`,
      action: { label: t("Review"), run: onOpenTasks },
    });
  }
  const groups = new Map<string, Unplaced[]>();
  for (const item of unplaced) {
    if (PERSON_REVIEWS.has(item.reason) && item.task_key && listed.has(item.task_key)) continue;
    groups.set(item.reason || item.note, [...(groups.get(item.reason || item.note) ?? []), item]);
  }
  for (const [reason, items] of Array.from(groups.entries())) {
    const keys = items.map((item) => item.task_key).filter((key): key is string => Boolean(key));
    const label = t(UNPLACED_LABEL[reason] ?? items[0].note);
    needs.push({
      key: `unplaced-${reason}`, tone: "amber",
      title: items.length > 1 ? t("{label} ({n} tasks)", { label, n: items.length }) : label,
      detail: keys.slice(0, 2).join(", ") + (keys.length > 2 ? " …" : ""),
      action: reason === "no_supervisor_host"
        ? { label: t("How"), run: () => setHowSupervise((value) => !value) }
        : NEEDS_A_COMPUTER.has(reason)
          ? { label: t("Computers"), run: () => setTab("computers") }
          : keys[0] ? { label: t("Open it"), run: () => onOpenTask(keys[0]) } : undefined,
    });
  }
  if (alerts.length) {
    const rules = Array.from(new Set(alerts.map((alert) => t(RULE_LABEL[alert.rule] ?? alert.rule))));
    needs.push({
      key: "alerts", tone: "red",
      title: t("{n} alerts", { n: alerts.length }),
      detail: rules.join(" · "),
      action: { label: t("Situation"), run: onOpenSituation },
    });
  }
  const quotaWaiting = unplaced.filter((item) => item.reason === "hosts_out_of_quota").length;
  const noSupervisor = unplaced.some((item) => item.reason === "no_supervisor_host");
  const today = overview?.today;
  const visibleNeeds = showAllNeeds ? needs : needs.slice(0, 5);
  const supervisorTimingTitle = round?.timings
    ? [
      `${t("Poke delivered")} ${ms(round.timings.delivered_ms)}`,
      `${t("Worker ready")} ${ms(round.timings.worker_ready_ms)}`,
      `${t("Work began")} ${ms(round.timings.execution_started_ms)}`,
      round.timings.delivery_note,
    ].filter(Boolean).join(" · ")
    : undefined;
  const roundErrorNote = round && (round.stage === "failed" || round.stage === "skipped"
    || round.stage === "not_delivered" || round.status === "moved")
    ? (round.report_note ?? round.note ?? round.timings?.delivery_note ?? round.reason)
    : null;
  const onlineAgents = overview ? overview.agents.filter((agent) => agent.presence.online).length : 0;

  return (
    <div className="loop">
      <div className="loop-vitals" role="group" aria-label={t("Loop status")}>
        <div className="loop-vital">
          <i className={`lamp ${needs.length ? "red" : live ? "green" : ""}`} />
          <b>{needs.length ? t("{n} need you", { n: needs.length }) : t("All clear")}</b>
        </div>
        {mode && (
          <button type="button" className="loop-vital loop-vital-btn" aria-expanded={editingMode}
            onClick={() => setEditingMode((value) => !value)}>
            <span className="loop-vital-k">{t("Automation")}</span>
            <b>{t(MODE_LABEL[mode] ?? mode)}</b>
          </button>
        )}
        <div className="loop-vital" title={supervisorTimingTitle || roundErrorNote || undefined}>
          <i className={`lamp ${round ? roundLamp(round) : noSupervisor ? "amber" : ""}`} />
          <span className="loop-vital-k">{t("Supervisor")}</span>
          <b>{round ? t(roundLabel(round)) : noSupervisor ? t("No supervisor computer") : t("No round yet")}</b>
          {round && <small>{relativeTime(round.ended_at ?? round.created_at)}</small>}
        </div>
        {today && (
          <div className="loop-vital loop-vital-spark"
            title={t("Approved {a} · sent back {r} · done {d}", { a: today.approved, r: today.returned, d: today.done })}>
            <span className="loop-vital-k">{t("Last 24 h")}</span>
            <b>{t("Approved {a} · done {d}", { a: today.approved, d: today.done })}</b>
            <Spark hours={today.hours} />
          </div>
        )}
      </div>

      {editingMode && sessionMode && <AutomationModeCard request={request} notify={notify} />}

      {(needs.length > 0 || howSupervise) && (
        <section className="lin-list loop-needs-card" aria-label={t("Needs you")}>
          <div className="lin-group">
            <i className="lamp red" />
            {t("Needs you")}
            <span className="lin-count">{needs.length}</span>
            {needs.length > 5 && (
              <span className="flow-aside">
                <button type="button" className="button ghost small" onClick={() => setShowAllNeeds((v) => !v)}>
                  {showAllNeeds ? t("Show less") : t("Show all ({n})", { n: needs.length })}
                </button>
              </span>
            )}
          </div>
          {visibleNeeds.map((need) => (
            <div key={need.key} className="lin-row need-row">
              <i className={`lamp ${need.tone}`} />
              <span className="need-text">
                <b>{need.title}</b>
                {need.detail && <small>{need.detail}</small>}
              </span>
              {need.action?.href && (
                <a className={`button small${need.key === "deploy" ? " primary" : " ghost"}`} href={need.action.href}>
                  {need.action.label}
                </a>
              )}
              {need.action?.run && (
                <button type="button" className="button ghost small" onClick={need.action.run}>{need.action.label}</button>
              )}
            </div>
          ))}
          {howSupervise && (
            <div className="lin-row quiet hosts-empty-row">
              <span className="lin-title">{t("On one computer that should look after the Loop, run:")}</span>
              <code>npx veynod@latest --supervisor</code>
            </div>
          )}
        </section>
      )}

      <div className="loop-tabs" role="tablist" aria-label={t("Loop views")}>
        <button type="button" role="tab" aria-selected={tab === "pipeline"}
          className={`loop-tab${tab === "pipeline" ? " active" : ""}`} onClick={() => setTab("pipeline")}>
          {t("Pipeline")}
          {overview && <span className="loop-tab-count">{overview.open}</span>}
        </button>
        <button type="button" role="tab" aria-selected={tab === "computers"}
          className={`loop-tab${tab === "computers" ? " active" : ""}`} onClick={() => setTab("computers")}>
          {t("Computers")}
          {quotaWaiting > 0 && <span className="loop-tab-dot amber" />}
        </button>
        <button type="button" role="tab" aria-selected={tab === "activity"}
          className={`loop-tab${tab === "activity" ? " active" : ""}`} onClick={() => setTab("activity")}>
          {t("Activity")}
          {overview && <span className="loop-tab-count">{onlineAgents}/{overview.agents.length}</span>}
        </button>
      </div>

      {tab === "pipeline" && (
        overview ? (
          <Pipeline overview={overview} live={live} onOpenTask={onOpenTask} onOpenDiagram={onOpenDiagram}
            onOpenArchive={() => setArchiveOpen(true)} />
        ) : (
          <section className="lin-list" aria-busy="true"><div className="skeleton block" /></section>
        )
      )}

      {tab === "computers" && (
        <HostsPanel request={request} notify={notify} refreshKey={hostsKey} canManage={sessionMode}
          waitingForQuota={quotaWaiting} />
      )}

      {tab === "activity" && overview && (
        <div className="loop-pair loop-duo">
          <Roster agents={overview.agents} />
          <Timeline events={overview.timeline} onOpenTask={onOpenTask} onOpenDiagram={onOpenDiagram} />
        </div>
      )}

      {archiveOpen && (
        <ArchivePanel
          boardPath={sessionMode ? "/v1/human/blackboard" : `/v1/admin/workspaces/${workspaceId}/blackboard`}
          fetcher={(path) => request(path)}
          onClose={() => setArchiveOpen(false)}
          onOpen={(key) => onOpenTask(key)}
        />
      )}
    </div>
  );
}

/** Approvals and completions per hour over the last day, as two thin lines. */
function Spark({ hours }: { hours: { approved: number; done: number }[] }) {
  const peak = Math.max(1, ...hours.map((hour) => Math.max(hour.approved, hour.done)));
  const line = (pick: (hour: { approved: number; done: number }) => number) =>
    hours.map((hour, index) => `${(index / Math.max(1, hours.length - 1)) * 100},${26 - (pick(hour) / peak) * 22}`).join(" ");
  return (
    <svg className="flow-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
      <polyline className="spark-approved" points={line((hour) => hour.approved)} />
      <polyline className="spark-done" points={line((hour) => hour.done)} />
    </svg>
  );
}
