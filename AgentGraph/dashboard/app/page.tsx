"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { GovernanceSection } from "./components/governance";
import { AgentConnect, GettingStarted, type OnboardingStepId } from "./components/onboarding";
import { SettingsFrame, type SettingsNavGroup } from "./components/settings";
import { LanguageToggle, useI18n } from "./i18n";
import {
  CreateTaskModal,
  TaskBoard,
  TaskDetailModal,
} from "./components/task-board";
import {
  IconChevron,
  IconDocuments,
  IconFederation,
  IconLayers,
  IconPulse,
  IconClose,
  IconCopy,
  BrandMark,
  IconKey,
  IconLock,
  IconPlus,
  IconRefresh,
  IconSidebar,
  IconUnlock,
  Modal,
  Spinner,
} from "./components/ui";

const TabFallback = () => (
  <div className="card skeleton-card">
    <div className="skeleton line w40" />
    <div className="skeleton line w70" />
    <div className="skeleton line w55" />
  </div>
);

const DiagramView = dynamic(
  () => import("./components/diagram-view").then((m) => m.DiagramView),
  { loading: TabFallback },
);
const LoopView = dynamic(
  () => import("./components/loop-view").then((m) => m.LoopView),
  { loading: TabFallback },
);
const DocumentsView = dynamic(
  () => import("./components/documents").then((m) => m.DocumentsView),
  { loading: TabFallback },
);
const FederationView = dynamic(
  () => import("./components/federation").then((m) => m.FederationView),
  { loading: TabFallback },
);
const AgentsView = dynamic(
  () => import("./components/agents").then((m) => m.AgentsView),
  { loading: TabFallback },
);
const AuditView = dynamic(
  () => import("./components/audit").then((m) => m.AuditView),
  { loading: TabFallback },
);
const SituationView = dynamic(
  () => import("./components/situation").then((m) => m.SituationView),
  { loading: TabFallback },
);
const Blackboard = dynamic(
  () => import("./components/blackboard").then((m) => m.Blackboard),
  { loading: TabFallback },
);
const DeploysSettings = dynamic(
  () => import("./components/deploys-panel").then((m) => m.DeploysSettings),
  { loading: TabFallback },
);
const GovernanceView = dynamic(
  () => import("./components/governance").then((m) => m.GovernanceView),
  { loading: TabFallback },
);
const SupportAccessCard = dynamic(
  () => import("./components/support-access").then((m) => m.SupportAccessCard),
);
const UpgradeCard = dynamic(
  () => import("./components/upgrade").then((m) => m.UpgradeCard),
);
import type {
  AgentToken,
  ApiRequest,
  AuditPayload,
  AuthSession,
  Budget,
  DocumentDetail,
  DocumentPage,
  DocumentSummary,
  ExternalAction,
  HumanUser,
  KeyReveal,
  OpenQuestion,
  PathPolicy,
  Proposal,
  ReadyInfo,
  Slot,
  Stats,
  StreamEvent,
  TaskDetail,
  TaskSummary,
  TimelineItem,
  Usage,
  WebhookRule,
  DirectoryEntry,
  WorkspaceSummary,
} from "./types";
import {
  formatNumber,
  normalizeBase,
  pretty,
  relativeTime,
  tierLabel,
} from "./types";

// Set from package.json by next.config.mjs at build time.
const CONSOLE_BUILD = process.env.CONSOLE_BUILD ?? "dev";
const TOKEN_KEY = "agentgraph.admin_token";
const SESSION_KEY = "agentgraph.session_token";
const BASE_KEY = "agentgraph.api_base";
const SIDEBAR_KEY = "veynod.sidebar";

function sessionPath(path: string, workspaceId: string, method: string): string {
  const prefix = `/v1/admin/workspaces/${workspaceId}`;
  if (!path.startsWith(prefix)) return path;
  const rest = path.slice(prefix.length);
  if (rest === "/stats") return "/v1/human/workspace";
  if (rest === "/agent-onboarding") return "/v1/human/agent-onboarding";
  if (rest === "/agent-tokens" || rest.startsWith("/agent-tokens/") || rest.startsWith("/agent-tokens?")) {
    return `/v1/human${rest}`;
  }
  if (rest === "/namespaces") {
    return method === "POST" ? "/v1/namespaces" : "/v1/human/namespaces";
  }
  if (rest.startsWith("/namespaces/")) {
    return `/v1/human${rest}`;
  }
  if (rest === "/blobs" || rest.startsWith("/blobs/") || rest.startsWith("/blobs?")) {
    return `/v1${rest}`;
  }
  if (rest.startsWith("/fs/")) {
    return `/v1${rest}`;
  }
  if (rest.startsWith("/blackboard")) return `/v1/human${rest}`;
  if (rest === "/agents") return "/v1/agents?limit=200";
  if (rest.startsWith("/document-parts")) return `/v1/human${rest}`;
  if (rest === "/audit" || rest.startsWith("/audit?")) return `/v1/human/audit${rest.slice(6)}`;
  if (rest.startsWith("/batches")) return `/v1/human${rest}`;
  if (rest.startsWith("/proposals")) return `/v1/human${rest}`;
  if (rest.startsWith("/escalations")) return method === "POST" ? `/v1/human${rest}` : `/v1${rest}`;
  if (rest.startsWith("/policies")) return `/v1/human${rest}`;
  if (rest.startsWith("/webhooks")) return `/v1/human${rest}`;
  if (rest.startsWith("/external-actions")) return `/v1/human${rest}`;
  if (rest === "/budget") return "/v1/human/budget";
  if (rest === "/usage") return "/v1/human/usage";
  if (rest === "/reindex") return "/v1/human/reindex";
  if (rest === "/index-status") return "/v1/index/status";
  if (rest.startsWith("/human-users")) {
    return `/v1/human/accounts${rest.slice("/human-users".length)}`;
  }
  if (rest.startsWith("/timeline")) return `/v1/timeline${rest.slice("/timeline".length)}`;
  if (rest.startsWith("/alerts") || rest.startsWith("/metrics")) return `/v1${rest}`;
  if (rest === "/tasks" || rest.startsWith("/tasks?")) return `/v1/tasks${rest.slice(6)}`;
  if (rest.startsWith("/tasks/")) {
    if (rest.endsWith("/review") || rest.endsWith("/escalate")) {
      return `/v1/human${rest}`;
    }
    return `/v1/tasks${rest.slice(6)}`;
  }
  if (rest === "/slots" || rest.startsWith("/slots?")) return `/v1/slots${rest.slice(6)}`;
  if (rest.startsWith("/slots/")) {
    return method === "PUT" || method === "PATCH"
      ? `/v1/human${rest}`
      : `/v1/slots${rest.slice(6)}`;
  }
  if (rest === "/documents" || rest.startsWith("/documents?")) {
    return method === "POST" ? "/v1/human/documents" : `/v1/documents${rest.slice(10)}`;
  }
  if (rest.startsWith("/documents/")) {
    if (rest.includes("/versions") || rest.includes("/blobs")) {
      return `/v1/documents${rest.slice(10)}`;
    }
    if (
      rest.endsWith("/archive") ||
      rest.endsWith("/restore") ||
      rest.endsWith("/rename")
    ) {
      return `/v1/documents${rest.slice(10)}`;
    }
    if (rest.endsWith("/purge")) return `/v1/human${rest}`;
    if (rest.endsWith("/verify") || rest.endsWith("/deprecate")) return `/v1/human${rest}`;
    if (method === "PUT" || method === "PATCH") return `/v1/human${rest}`;
    return `/v1/documents${rest.slice(10)}`;
  }
  return path;
}
type Tab =
  | "diagram"
  | "loop"
  | "federation"
  | "situation"
  | "blackboard"
  | "tasks"
  | "documents"
  | "agents"
  | "governance"
  | "policies"
  | "operations"
  | "access"
  | "deploys"
  | "audit";
// Four places: the diagram, the Loop (with its tasks, agents and situation),
// the documents, and settings and records. Nothing else sits at the top.
// Settings lists its sections on the left (Linear / Claude Code style): what the
// workspace is and may do, how its work ships, then what waits for review and
// what it has recorded.
const LOOP_SECTIONS: Tab[] = ["loop", "tasks", "agents", "diagram", "situation"];
const SETTINGS_SECTIONS: Tab[] = [
  "access", "policies", "deploys", "operations", "governance", "blackboard", "audit",
];
const GOVERNANCE_PART: Partial<Record<Tab, GovernanceSection>> = {
  governance: "proposals",
  policies: "policies",
  operations: "operations",
  access: "access",
};

export default function ConsolePage() {
  const { t, lang } = useI18n();
  const [mounted, setMounted] = useState(false);
  const [apiBase, setApiBase] = useState("http://localhost:8000");
  const [adminToken, setAdminToken] = useState("");
  const [sessionMode, setSessionMode] = useState(false);
  const [sessionToken, setSessionToken] = useState("");
  const [sessionUser, setSessionUser] = useState<HumanUser | null>(null);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [docTotal, setDocTotal] = useState(0);
  const [docCursor, setDocCursor] = useState<string | null>(null);
  const [docLoadingMore, setDocLoadingMore] = useState(false);
  const [docFilters, setDocFilters] = useState({
    namespace: "",
    verificationStatus: "",
    tainted: "",
    updatedAfter: "",
    updatedBefore: "",
    sort: "updated_desc",
  });
  const [agents, setAgents] = useState<AgentToken[]>([]);
  // The Loop page opens a diagram (and a chunk on it) here.
  const [diagramFocus, setDiagramFocus] = useState<{ diagram: string; chunk?: string; at: number } | null>(null);
  // A computer's keys are its seats, listed with the computer, not as agents.
  const [computerKeys, setComputerKeys] = useState(0);
  const [directory, setDirectory] = useState<DirectoryEntry[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [policies, setPolicies] = useState<PathPolicy[]>([]);
  const [budget, setBudget] = useState<Budget | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookRule[]>([]);
  const [actions, setActions] = useState<ExternalAction[]>([]);
  const [humanUsers, setHumanUsers] = useState<HumanUser[]>([]);
  const [audit, setAudit] = useState<AuditPayload>({ batches: [], diffs: [] });
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [tab, setTab] = useState<Tab>("loop");
  const [lastSettings, setLastSettings] = useState<Tab>("access");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => {
    try {
      setSidebarCollapsed(window.localStorage.getItem(SIDEBAR_KEY) === "collapsed");
    } catch {
      // Private windows keep no memory; the sidebar starts open.
    }
    try {
      const requested = new URLSearchParams(window.location.search).get("tab");
      if (requested === "federation" || requested === "loop" || requested === "documents" || requested === "diagram") {
        setTab(requested);
        if (requested === "documents") void import("./components/documents");
        else if (requested === "federation") void import("./components/federation");
        else if (requested === "diagram") void import("./components/diagram-view");
        else void import("./components/loop-view");
      } else {
        void import("./components/loop-view");
      }
    } catch {
      // Ignore malformed URLs.
    }
  }, []);
  function toggleSidebar() {
    setSidebarCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(SIDEBAR_KEY, next ? "collapsed" : "open");
      } catch {
        // The choice still holds for this page.
      }
      return next;
    });
  }
  useEffect(() => {
    // Ctrl/Cmd + B toggles the sidebar, as in most editors.
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "b") {
        const target = event.target as HTMLElement | null;
        if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) {
          return;
        }
        event.preventDefault();
        toggleSidebar();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    // "More" reopens on whichever secondary view was used last.
    if (SETTINGS_SECTIONS.includes(tab)) setLastSettings(tab);
  }, [tab]);
  const [selectedDocKey, setSelectedDocKey] = useState<string | null>(null);
  const [selectedDoc, setSelectedDoc] = useState<DocumentDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ready, setReady] = useState<ReadyInfo | null>(null);
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const [live, setLive] = useState(false);
  const [lastEvent, setLastEvent] = useState<StreamEvent | null>(null);

  const [showCreateWorkspace, setShowCreateWorkspace] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [newWorkspaceTier, setNewWorkspaceTier] = useState("developer_5usd");
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);

  const [showCreateTask, setShowCreateTask] = useState(false);
  // Getting-started checklist (signed-in people only): refresh and reopen.
  const [onboardingTick, setOnboardingTick] = useState(0);
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [mintSignal, setMintSignal] = useState(0);
  const [creatingTask, setCreatingTask] = useState(false);
  const [taskDetail, setTaskDetail] = useState<TaskDetail | null>(null);
  const [taskQuestion, setTaskQuestion] = useState<OpenQuestion | null>(null);
  const [taskBusy, setTaskBusy] = useState(false);

  const [slotEditor, setSlotEditor] = useState<Slot | null>(null);
  const [slotState, setSlotState] = useState("{}");
  const [slotNote, setSlotNote] = useState("");
  const [slotLock, setSlotLock] = useState(true);
  const [slotBusy, setSlotBusy] = useState(false);
  const [slotError, setSlotError] = useState<string | null>(null);

  const [keyReveal, setKeyReveal] = useState<KeyReveal | null>(null);
  const [copied, setCopied] = useState(false);

  const refreshRef = useRef<(quiet?: boolean) => void>(() => {});
  const lastEventIdRef = useRef<number | null>(null);
  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === selectedId) ?? null,
    [workspaces, selectedId],
  );
  // Operator privacy: an admin session sees a private workspace's counts,
  // never its content, unless the owner opened support access.
  const operatorLocked =
    !sessionMode && !!selectedWorkspace?.private && !selectedWorkspace?.support_access_until;
  const approvals = tasks.filter((task) =>
    ["AWAITING_HUMAN", "ESCALATED_TO_HUMAN"].includes(task.status),
  );

  useEffect(() => {
    const storedBase = localStorage.getItem(BASE_KEY);
    const devDefault =
      window.location.port === "3000" ? "http://localhost:8000" : window.location.origin;
    const base = storedBase || devDefault;
    const token =
      sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || "";
    const session = localStorage.getItem(SESSION_KEY) || "";
    setApiBase(base);
    setAdminToken(token);
    setSessionToken(session);
    setMounted(true);
    // /dashboard/deploy/ (the retired v1 gate page) sends people to Settings > Deploys.
    if (window.location.hash === "#deploys") setTab("deploys");
    void probe(base);
    if (session) {
      void connectWithSession(base, session, { silent: true });
    } else if (token) {
      void connectWith(base, token, { silent: true });
    } else {
      window.location.replace("/dashboard/login/");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowCreateWorkspace(false);
        setShowCreateTask(false);
        setTaskDetail(null);
        setSlotEditor(null);
        setKeyReveal(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    refreshRef.current = (quiet = true) => {
      if (!selectedId) return;
      if (quiet) void refreshLive(selectedId);
      else void loadWorkspace(selectedId, false);
    };
  });

  useEffect(() => {
    if (connected && selectedId) {
      setLoading(true);
      setStats(null);
      setTasks([]);
      setSlots([]);
      setDocuments([]);
      setAgents([]);
      setProposals([]);
      setPolicies([]);
      setBudget(null);
      setUsage(null);
      setWebhooks([]);
      setActions([]);
      setHumanUsers([]);
      setAudit({ batches: [], diffs: [] });
      setTimeline([]);
      setSelectedDoc(null);
      setSelectedDocKey(null);
      lastEventIdRef.current = null;
      docsLoadedForRef.current = null;
      secondaryLoadedForRef.current = null;
      void loadWorkspace(selectedId, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, selectedId]);

  useEffect(() => {
    if (!connected || !selectedId || !adminToken || sessionMode || operatorLocked) {
      setLive(false);
      return;
    }
    const controller = new AbortController();
    let stopped = false;
    let retry: number | undefined;
    let refresh: number | undefined;

    const scheduleRefresh = () => {
      if (document.visibilityState !== "visible") return;
      window.clearTimeout(refresh);
      refresh = window.setTimeout(() => refreshRef.current(true), 1200);
    };

    async function connectStream() {
      if (stopped) return;
      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${adminToken}`,
        };
        if (lastEventIdRef.current !== null) {
          headers["Last-Event-ID"] = String(lastEventIdRef.current);
        }
        const response = await fetch(
          `${normalizeBase(apiBase)}/v1/admin/workspaces/${selectedId}/stream?tables=context_slots,collab_tasks,shared_documents,timeline_streams`,
          {
            headers,
            signal: controller.signal,
          },
        );
        if (!response.ok || !response.body) {
          throw new Error(`SSE ${response.status}`);
        }
        setLive(true);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!stopped) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            if (!frame.includes("event: workspace")) continue;
            const dataLine = frame
              .split("\n")
              .find((line) => line.startsWith("data: "));
            if (!dataLine) continue;
            try {
              const event = JSON.parse(dataLine.slice(6)) as StreamEvent;
              setLastEvent(event);
              scheduleRefresh();
            } catch {
              // Ignore malformed frames.
            }
          }
        }
        if (!stopped) {
          setLive(false);
          retry = window.setTimeout(connectStream, 3000);
        }
      } catch (caught) {
        if (stopped) return;
        setLive(false);
        retry = window.setTimeout(connectStream, 3000);
      }
    }

    void connectStream();
    return () => {
      stopped = true;
      controller.abort();
      window.clearTimeout(retry);
      window.clearTimeout(refresh);
      setLive(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, selectedId, adminToken, apiBase, sessionMode, operatorLocked]);

  useEffect(() => {
    if (!connected || !selectedId || !sessionMode || tab !== "agents") return;
    refreshRef.current(true);
    const timer = window.setInterval(() => refreshRef.current(true), 15000);
    return () => window.clearInterval(timer);
  }, [connected, selectedId, sessionMode, tab]);

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const credential = sessionMode ? sessionToken : adminToken;
    headers.set("Authorization", `Bearer ${credential}`);
    const isBinary =
      init?.body instanceof Blob ||
      init?.body instanceof ArrayBuffer ||
      ArrayBuffer.isView(init?.body);
    if (init?.body && !isBinary && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const effectivePath =
      sessionMode && selectedId
        ? sessionPath(path, selectedId, method)
        : path;
    const url = `${normalizeBase(apiBase)}${effectivePath}`;
    const idempotent = method === "GET" || method === "HEAD";

    for (let attempt = 0; attempt < (idempotent ? 2 : 1); attempt += 1) {
      try {
        const response = await fetch(url, {
          ...init,
          headers,
          signal: init?.signal ?? AbortSignal.timeout(25000),
        });
        if (!response.ok) {
          if (idempotent && attempt === 0 && [502, 503, 504].includes(response.status)) {
            await new Promise((resolve) => window.setTimeout(resolve, 600));
            continue;
          }
          let message = `HTTP ${response.status}`;
          try {
            const body = await response.json();
            message = body?.error?.message ?? message;
          } catch {
            // Keep the HTTP status.
          }
          throw new Error(message);
        }
        return (await response.json()) as T;
      } catch (caught) {
        const raw = caught instanceof Error ? caught.message : String(caught);
        const timedOut =
          (caught instanceof DOMException && caught.name === "TimeoutError") ||
          /timed out|TimeoutError|aborted due to timeout/i.test(raw);
        if (idempotent && attempt === 0 && (timedOut || raw === "Failed to fetch")) {
          await new Promise((resolve) => window.setTimeout(resolve, 600));
          continue;
        }
        if (timedOut) {
          throw new Error(t("Server response timed out; please try again."));
        }
        throw caught;
      }
    }
    throw new Error(t("Unable to complete request."));
  }

  const requestImplRef = useRef(request);
  requestImplRef.current = request;
  const api: ApiRequest = useCallback(
    <T,>(path: string, init?: RequestInit) => requestImplRef.current<T>(path, init),
    [],
  );

  // Opening the audit trail is the checklist's last step; report it once.
  const auditVisited = useRef(false);
  useEffect(() => {
    if (!sessionMode || tab !== "audit" || auditVisited.current) return;
    auditVisited.current = true;
    void api("/v1/human/onboarding", {
      method: "POST",
      body: JSON.stringify({ action: "complete", step: "view_audit" }),
    })
      .then(() => setOnboardingTick((value) => value + 1))
      .catch(() => {
        // Optional bookkeeping; never interrupt the console.
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, sessionMode]);

  async function probe(base: string) {
    try {
      const response = await fetch(`${normalizeBase(base)}/readyz`, {
        signal: AbortSignal.timeout(5000),
      });
      const body = (await response.json()) as ReadyInfo;
      setReady(body);
      setServerOnline(response.ok && body.database === "ok");
    } catch {
      setServerOnline(false);
      setReady(null);
    }
  }

  async function connectWith(
    base: string,
    token: string,
    options: { silent?: boolean } = {},
  ) {
    const cleanBase = normalizeBase(base);
    const cleanToken = token.trim();
    setError(null);
    if (!cleanBase) {
      setError(t("API endpoint is required."));
      return;
    }
    if (!cleanToken) {
      setError(t("Admin token is required. Paste the ADMIN_TOKEN from the server."));
      return;
    }
    if (/\s/.test(token)) {
      setError(t("Admin token contains spaces. Paste it without spaces or line breaks."));
      return;
    }
    if (cleanToken.length < 8) {
      setError(t("Admin token is too short to be valid."));
      return;
    }
    setConnecting(true);
    try {
      const response = await fetch(`${cleanBase}/v1/admin/workspaces`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new Error(
            t("Admin token was rejected. It does not match this server's ADMIN_TOKEN."),
          );
        }
        if (response.status === 404) {
          throw new Error(
            t("Admin API not found at this endpoint. Check the API endpoint URL."),
          );
        }
        let message = `HTTP ${response.status}`;
        try {
          const body = await response.json();
          message = body?.error?.message ?? message;
        } catch {
          // Keep the HTTP status.
        }
        throw new Error(message);
      }
      const list = (await response.json()) as WorkspaceSummary[];
      setWorkspaces(list);
      setConnected(true);
      setSessionMode(false);
      setSessionToken("");
      setSessionUser(null);
      setApiBase(cleanBase);
      setAdminToken(cleanToken);
      localStorage.setItem(BASE_KEY, cleanBase);
      sessionStorage.setItem(TOKEN_KEY, cleanToken);
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(SESSION_KEY);
      setSelectedId((current) =>
        current && list.some((workspace) => workspace.id === current)
          ? current
          : list[0]?.id ?? null,
      );
      if (!options.silent) setNotice(t("Connected to the Veynod control plane."));
      void probe(cleanBase);
    } catch (caught) {
      setConnected(false);
      const message = caught instanceof Error ? caught.message : t("Unable to connect.");
      setError(
        message === "Failed to fetch"
          ? t("Could not reach the API endpoint. Check the URL, CORS, and network.")
          : message,
      );
    } finally {
      setConnecting(false);
    }
  }

  function applyWorkspaceSession(
    base: string,
    token: string,
    session: AuthSession,
  ) {
    const workspace = session.workspace;
    const summary: WorkspaceSummary = {
      ...workspace,
      documents: 0,
      slots: 0,
      tasks: 0,
      timeline_events: 0,
      last_activity_at: null,
    };
    setWorkspaces([summary]);
    setSelectedId(workspace.id);
    setApiBase(base);
    setAdminToken("");
    setSessionToken(token);
    setSessionUser(session.user);
    setSessionMode(true);
    setConnected(true);
    setError(null);
    localStorage.setItem(BASE_KEY, normalizeBase(base));
    localStorage.setItem(SESSION_KEY, token);
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    void probe(base);
  }

  async function connectWithSession(
    base: string,
    token: string,
    options: { silent?: boolean } = {},
  ) {
    setConnecting(true);
    setError(null);
    try {
      const response = await fetch(`${normalizeBase(base)}/v1/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new Error(t("Your session expired. Sign in again."));
      const me = (await response.json()) as {
        user: HumanUser;
        workspace: AuthSession["workspace"];
        role: string;
      };
      applyWorkspaceSession(base, token, {
        token,
        expires_at: "",
        user: me.user,
        workspace: me.workspace,
      });
      if (!options.silent) {
        setNotice(t("Signed in as {email}.", { email: me.user.email }));
      }
    } catch (caught) {
      setConnected(false);
      setSessionMode(false);
      localStorage.removeItem(SESSION_KEY);
      setError(
        caught instanceof Error ? caught.message : t("Unable to sign in."),
      );
    } finally {
      setConnecting(false);
    }
  }

  async function refreshWorkspaces() {
    if (sessionMode) {
      // The signed-in session has exactly one workspace; loadWorkspace keeps
      // its counts current without resetting them to zero here.
      return;
    }
    try {
      const list = await api<WorkspaceSummary[]>("/v1/admin/workspaces");
      setWorkspaces(list);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to refresh workspaces."));
    }
  }

  async function loadWorkspace(id: string, quiet: boolean) {
    if (!quiet) setLoading(true);
    const emergency = window.setTimeout(() => setLoading(false), 8000);
    const failures: string[] = [];

    const target = workspaces.find((item) => item.id === id);
    const locked = !sessionMode && !!target?.private && !target?.support_access_until;
    // A locked workspace only answers its counts: skip every content request.
    const call: ApiRequest = locked
      ? (<T,>(path: string, init?: RequestInit) =>
          /\/(stats|budget|usage)(\?|$)/.test(path)
            ? api<T>(path, init)
            : Promise.resolve(undefined as T)) as ApiRequest
      : api;

    async function loadOne<T>(
      label: string,
      promise: () => Promise<T>,
      apply: (value: T) => void,
      critical = false,
    ) {
      if (locked && !["stats", "budget", "usage"].includes(label)) return;
      try {
        apply(await promise());
      } catch (caught) {
        if (critical) {
          failures.push(
            caught instanceof Error ? caught.message : t("Request failed"),
          );
        }
        if (label === "stats") setLoading(false);
      }
    }

    // Phase 1: prioritize workspace stats so LoopView paints immediately without bandwidth contention;
    // load tasks/documents synchronously only if the user opened those tabs directly.
    await Promise.all([
      loadOne(
        "stats",
        () => call<Stats>(`/v1/admin/workspaces/${id}/stats`),
        (nextStats) => {
          setStats(nextStats);
          setLoading(false);
          setDocTotal((prev) => prev || nextStats.documents);
          setWorkspaces((current) =>
            current.map((workspace) =>
              workspace.id === id
                ? {
                    ...workspace,
                    documents: nextStats.documents,
                    slots: nextStats.slots,
                    tasks: nextStats.tasks,
                    timeline_events: nextStats.timeline_events,
                    last_activity_at: nextStats.last_activity_at,
                  }
                : workspace,
            ),
          );
        },
        true,
      ),
      ...(tab === "tasks"
        ? [
            loadOne(
              "tasks",
              () =>
                call<{ items: TaskSummary[] }>(
                  `/v1/admin/workspaces/${id}/tasks?limit=500`,
                ),
              (value) => setTasks(value.items),
              true,
            ),
          ]
        : []),
      ...(tab === "documents" || tab === "blackboard"
        ? [
            loadOne(
              "documents",
              () =>
                call<DocumentPage>(
                  `/v1/admin/workspaces/${id}/documents?${documentQuery(200, null)}`,
                ),
              (value) => {
                docsLoadedForRef.current = id;
                setDocuments(value.items);
                setDocTotal(value.total ?? value.items.length);
                setDocCursor(value.next_cursor ?? null);
              },
            ),
          ]
        : []),
    ]);
    window.clearTimeout(emergency);
    setLoading(false);
    if (!quiet) {
      setError(failures[0] ?? null);
    }

    // Phase 2: non-blocking badge counts (tasks, directory, proposals);
    // documents list (200 rows) stays deferred until Documents is actually opened!
    if (tab !== "tasks") {
      void loadOne(
        "tasks",
        () =>
          call<{ items: TaskSummary[] }>(
            `/v1/admin/workspaces/${id}/tasks?limit=200`,
          ),
        (value) => setTasks(value.items),
      );
    }
    void loadOne(
      "directory",
      () => call<{ items: DirectoryEntry[] }>(`/v1/admin/workspaces/${id}/agents`),
      (value) => setDirectory(value.items),
    );
    void loadOne(
      "proposals",
      () =>
        call<{ items: Proposal[] }>(
          `/v1/admin/workspaces/${id}/proposals?limit=50`,
        ),
      (value) => setProposals(value.items),
    );
    if (SETTINGS_SECTIONS.includes(tab) || tab === "agents" || tab === "situation") {
      void loadSecondaryWorkspace(id);
    }
  }

  const secondaryLoadedForRef = useRef<string | null>(null);
  const docsLoadedForRef = useRef<string | null>(null);
  const refreshInFlightRef = useRef(false);
  const refreshQueuedIdRef = useRef<string | null>(null);

  async function loadSecondaryWorkspace(id: string, force = false) {
    if (!force && secondaryLoadedForRef.current === id) return;
    const target = workspaces.find((item) => item.id === id);
    const locked = !sessionMode && !!target?.private && !target?.support_access_until;
    secondaryLoadedForRef.current = id;

    const safe = async <T,>(label: string, fn: () => Promise<T>, apply: (v: T) => void) => {
      if (locked && !["budget", "usage"].includes(label)) return;
      try {
        apply(await fn());
      } catch {
        // Non-critical secondary hydration.
      }
    };

    await Promise.allSettled([
      safe("slots", () => api<{ items: Slot[] }>(`/v1/admin/workspaces/${id}/slots?limit=200`), (v) => setSlots(v.items)),
      safe("agent-tokens", () => api<{ items: AgentToken[]; computer_keys?: number }>(`/v1/admin/workspaces/${id}/agent-tokens`), (v) => {
        setAgents(v.items);
        setComputerKeys(v.computer_keys ?? 0);
      }),
      safe("budget", () => api<Budget>(`/v1/admin/workspaces/${id}/budget`), setBudget),
      safe("usage", () => api<Usage>(`/v1/admin/workspaces/${id}/usage`), setUsage),
      safe("audit", () => api<AuditPayload>(`/v1/admin/workspaces/${id}/audit?limit=20`), setAudit),
      safe("timeline", () => api<{ items: TimelineItem[] }>(`/v1/admin/workspaces/${id}/timeline?limit=100&hours=168`), (v) => setTimeline(v.items)),
      safe("policies", () => api<{ items: PathPolicy[] }>(`/v1/admin/workspaces/${id}/policies`), (v) => setPolicies(v.items)),
      safe("webhooks", () => api<{ items: WebhookRule[] }>(`/v1/admin/workspaces/${id}/webhooks`), (v) => setWebhooks(v.items)),
      safe("actions", () => api<{ items: ExternalAction[] }>(`/v1/admin/workspaces/${id}/external-actions`), (v) => setActions(v.items)),
      safe("human-users", () => api<{ items: HumanUser[] }>(`/v1/admin/workspaces/${id}/human-users`), (v) => setHumanUsers(v.items)),
    ]);
  }

  useEffect(() => {
    if (!selectedId || !connected) return;
    if (SETTINGS_SECTIONS.includes(tab) || tab === "agents" || tab === "situation") {
      void loadSecondaryWorkspace(selectedId);
    }
    if ((tab === "documents" || tab === "blackboard") && docsLoadedForRef.current !== selectedId) {
      docsLoadedForRef.current = selectedId;
      void api<DocumentPage>(
        `/v1/admin/workspaces/${selectedId}/documents?${documentQuery(200, null)}`,
      )
        .then((value) => {
          setDocuments(value.items);
          setDocTotal(value.total ?? value.items.length);
          setDocCursor(value.next_cursor ?? null);
        })
        .catch(() => {
          docsLoadedForRef.current = null;
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, selectedId, connected]);

  async function refreshDocsAndStats(id: string) {
    await Promise.allSettled([
      api<Stats>(`/v1/admin/workspaces/${id}/stats`).then((nextStats) => {
        setStats(nextStats);
        setWorkspaces((current) =>
          current.map((w) =>
            w.id === id
              ? {
                  ...w,
                  documents: nextStats.documents,
                  slots: nextStats.slots,
                  tasks: nextStats.tasks,
                  timeline_events: nextStats.timeline_events,
                  last_activity_at: nextStats.last_activity_at,
                }
              : w,
          ),
        );
      }),
      api<DocumentPage>(
        `/v1/admin/workspaces/${id}/documents?${documentQuery(200, null)}`,
      ).then((value) => {
        setDocuments(value.items);
        setDocTotal(value.total ?? value.items.length);
        setDocCursor(value.next_cursor ?? null);
      }),
    ]);
  }

  async function refreshLive(id: string) {
    if (refreshInFlightRef.current) {
      refreshQueuedIdRef.current = id;
      return;
    }
    refreshInFlightRef.current = true;
    try {
      const jobs: Promise<unknown>[] = [
        api<{ items: DirectoryEntry[] }>(
          `/v1/admin/workspaces/${id}/agents`,
        ).then((value) => setDirectory(value.items)),
        api<Stats>(`/v1/admin/workspaces/${id}/stats`).then((nextStats) => {
          setStats(nextStats);
          setLoading(false);
          setWorkspaces((current) =>
            current.map((workspace) =>
              workspace.id === id
                ? {
                    ...workspace,
                    documents: nextStats.documents,
                    slots: nextStats.slots,
                    tasks: nextStats.tasks,
                    timeline_events: nextStats.timeline_events,
                    last_activity_at: nextStats.last_activity_at,
                  }
                : workspace,
            ),
          );
        }),
        api<{ items: TaskSummary[] }>(
          `/v1/admin/workspaces/${id}/tasks?limit=500`,
        ).then((value) => setTasks(value.items)),
        api<{ items: Slot[] }>(
          `/v1/admin/workspaces/${id}/slots?limit=200`,
        ).then((value) => setSlots(value.items)),
      ];
      if (tab === "blackboard") {
        jobs.push(
          api<{ items: TimelineItem[] }>(
            `/v1/admin/workspaces/${id}/timeline?limit=100&hours=168`,
          ).then((value) => setTimeline(value.items)),
        );
      }
      if (tab === "documents") {
        jobs.push(
          api<DocumentPage>(
            `/v1/admin/workspaces/${id}/documents?${documentQuery(100, null)}`,
          ).then((value) => {
            setDocuments(value.items);
            setDocTotal(value.total ?? value.items.length);
            setDocCursor(value.next_cursor ?? null);
          }),
        );
      }
      if (tab === "audit") {
        jobs.push(
          api<AuditPayload>(
            `/v1/admin/workspaces/${id}/audit?limit=20`,
          ).then((value) => setAudit(value)),
        );
      }
      await Promise.allSettled(jobs);
    } finally {
      refreshInFlightRef.current = false;
      const queued = refreshQueuedIdRef.current;
      refreshQueuedIdRef.current = null;
      if (queued && queued === selectedId) {
        window.setTimeout(() => void refreshLive(queued), 800);
      }
    }
  }

  function documentQuery(
    limit: number,
    cursor: string | null,
    filters = docFilters,
  ): string {
    const params = new URLSearchParams({ limit: String(limit) });
    if (filters.namespace.trim()) {
      params.set("namespace", filters.namespace.trim());
    }
    if (filters.verificationStatus) {
      params.set("verification_status", filters.verificationStatus);
    }
    if (filters.tainted) params.set("tainted", filters.tainted);
    if (filters.updatedAfter) {
      params.set("updated_after", `${filters.updatedAfter}T00:00:00Z`);
    }
    if (filters.updatedBefore) {
      params.set("updated_before", `${filters.updatedBefore}T23:59:59Z`);
    }
    params.set("sort", filters.sort);
    if (cursor) params.set("cursor", cursor);
    return params.toString();
  }

  async function applyDocumentFilters(next: typeof docFilters) {
    setDocFilters(next);
    if (!selectedId) return;
    setDocLoadingMore(true);
    try {
      const page = await api<DocumentPage>(
        `/v1/admin/workspaces/${selectedId}/documents?${documentQuery(100, null, next)}`,
      );
      setDocuments(page.items);
      setDocTotal(page.total ?? page.items.length);
      setDocCursor(page.next_cursor ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to load documents."));
    } finally {
      setDocLoadingMore(false);
    }
  }

  async function loadMoreDocuments() {
    if (!selectedId || !docCursor || docLoadingMore) return;
    setDocLoadingMore(true);
    try {
      const page = await api<DocumentPage>(
        `/v1/admin/workspaces/${selectedId}/documents?${documentQuery(100, docCursor)}`,
      );
      setDocuments((current) => {
        const seen = new Set(current.map((item) => item.id));
        return [...current, ...page.items.filter((item) => !seen.has(item.id))];
      });
      setDocCursor(page.next_cursor ?? null);
      setDocTotal(page.total ?? docTotal);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to load more documents."));
    } finally {
      setDocLoadingMore(false);
    }
  }

  async function openDocument(docKey: string) {
    if (!selectedId) return;
    setTab("documents");
    setSelectedDocKey(docKey);
    try {
      const doc = await api<DocumentDetail>(
        `/v1/admin/workspaces/${selectedId}/documents/${docKey
          .split("/")
          .map(encodeURIComponent)
          .join("/")}`,
      );
      setSelectedDoc(doc);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to open document."));
    }
  }

  async function disconnect() {
    const wasSession = sessionMode;
    if (sessionMode && sessionToken) {
      try {
        await fetch(`${normalizeBase(apiBase)}/v1/auth/logout`, {
          method: "POST",
          headers: { Authorization: `Bearer ${sessionToken}` },
          signal: AbortSignal.timeout(10000),
        });
      } catch {
        // Local sign-out still clears the browser session.
      }
    }
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(SESSION_KEY);
    setConnected(false);
    setSessionMode(false);
    setSessionToken("");
    setSessionUser(null);
    setAdminToken("");
    setWorkspaces([]);
    setSelectedId(null);
    setStats(null);
    setTasks([]);
    setSlots([]);
    setDocuments([]);
    setAgents([]);
    setProposals([]);
    setPolicies([]);
    setBudget(null);
    setUsage(null);
    setWebhooks([]);
    setActions([]);
    setHumanUsers([]);
    setAudit({ batches: [], diffs: [] });
    setTimeline([]);
    setKeyReveal(null);
    setTaskDetail(null);
    setLive(false);
    window.location.assign(wasSession ? "/dashboard/login/" : "/dashboard/connect/");
  }

  async function createWorkspace(event: React.FormEvent) {
    event.preventDefault();
    if (!newWorkspaceName.trim()) return;
    setCreatingWorkspace(true);
    setError(null);
    try {
      const created = await api<{
        workspace: { id: string; name: string };
        api_key: string;
      }>("/v1/admin/workspaces", {
        method: "POST",
        body: JSON.stringify({
          name: newWorkspaceName.trim(),
          tier: newWorkspaceTier,
        }),
      });
      setShowCreateWorkspace(false);
      setNewWorkspaceName("");
      setKeyReveal({
        key: created.api_key,
        name: created.workspace.name,
        kind: "workspace",
      });
      await refreshWorkspaces();
      setSelectedId(created.workspace.id);
      setNotice(`Workspace “${created.workspace.name}” created.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to create workspace."));
    } finally {
      setCreatingWorkspace(false);
    }
  }

  async function rotateWorkspaceKey() {
    if (!selectedWorkspace) return;
    const confirmed = window.confirm(
      `Rotate the commander key for “${selectedWorkspace.name}”? Existing integrations using it will stop working.`,
    );
    if (!confirmed) return;
    try {
      const rotated = await api<{ api_key: string }>(
        `/v1/admin/workspaces/${selectedWorkspace.id}/rotate-key`,
        { method: "POST" },
      );
      setKeyReveal({
        key: rotated.api_key,
        name: selectedWorkspace.name,
        kind: "rotated",
      });
      setNotice(t("Commander key rotated."));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to rotate key."));
    }
  }

  async function createTask(payload: Record<string, unknown>) {
    if (!selectedId) return;
    setCreatingTask(true);
    try {
      await api(`/v1/admin/workspaces/${selectedId}/tasks`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setShowCreateTask(false);
      setNotice(t("Task created and ready for claim."));
      await loadWorkspace(selectedId, true);
      await refreshWorkspaces();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to create task."));
    } finally {
      setCreatingTask(false);
    }
  }

  async function openTask(task: TaskSummary) {
    if (!selectedId) return;
    try {
      const detail = await api<TaskDetail>(
        `/v1/admin/workspaces/${selectedId}/tasks/${task.task_key}`,
      );
      setTaskDetail(detail);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to load task."));
    }
  }

  async function openTaskByKey(taskKey: string) {
    if (!selectedId) return;
    try {
      const detail = await api<TaskDetail>(
        `/v1/admin/workspaces/${selectedId}/tasks/${encodeURIComponent(taskKey)}`,
      );
      setTaskDetail(detail);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to load task."));
    }
  }

  // The question an agent asked about the open task, so the dialog can answer it.
  useEffect(() => {
    setTaskQuestion(null);
    if (!selectedId || !taskDetail) return;
    if (taskDetail.status !== "WAITING_HUMAN" && taskDetail.kind !== "escalation") return;
    let live = true;
    api<{ items: OpenQuestion[] }>(`/v1/admin/workspaces/${selectedId}/escalations?status=open`)
      .then((data) => {
        if (!live) return;
        setTaskQuestion(data.items.find((item) => item.task_key === taskDetail.task_key
          || item.escalation_task_key === taskDetail.task_key) ?? null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, taskDetail?.task_key, taskDetail?.status]);

  async function answerQuestion(optionId: string | null, answer: string) {
    if (!selectedId || !taskQuestion) return;
    setTaskBusy(true);
    try {
      await api(
        `/v1/admin/workspaces/${selectedId}/escalations/${encodeURIComponent(taskQuestion.id)}/resolve`,
        {
          method: "POST",
          body: JSON.stringify({ option_id: optionId ?? undefined, answer: answer.trim() || undefined }),
        },
      );
      setTaskDetail(null);
      await loadWorkspace(selectedId, true);
      setNotice(t("Answered. The task picks up from here."));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to send the answer."));
    } finally {
      setTaskBusy(false);
    }
  }

  async function reviewTask(decision: "approve" | "reject", feedback: string) {
    if (!selectedId || !taskDetail) return;
    setTaskBusy(true);
    try {
      const result = await api<{ escalated: boolean; task: TaskDetail }>(
        `/v1/admin/workspaces/${selectedId}/tasks/${taskDetail.task_key}/review`,
        {
          method: "POST",
          body: JSON.stringify({
            decision,
            feedback: feedback || undefined,
            expected_version: taskDetail.version,
          }),
        },
      );
      setTaskDetail(null);
      await loadWorkspace(selectedId, true);
      if (result.escalated) {
        setNotice(t("Task escalated to human review."));
      } else {
        setNotice(`Task ${decision === "approve" ? "approved" : "rejected"}.`);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to review task."));
    } finally {
      setTaskBusy(false);
    }
  }

  function openSlot(slot: Slot) {
    setSlotEditor(slot);
    setSlotState(pretty(slot.current_state));
    setSlotNote(slot.human_note ?? "");
    setSlotLock(true);
    setSlotError(null);
  }

  async function saveSlot(unlock = false) {
    if (!selectedId || !slotEditor) return;
    setSlotBusy(true);
    setSlotError(null);
    try {
      let state: Record<string, unknown> | undefined;
      if (!unlock) {
        const parsed = JSON.parse(slotState || "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error(t("State must be a JSON object"));
        }
        state = parsed as Record<string, unknown>;
      }
      await api(
        `/v1/admin/workspaces/${selectedId}/slots/${slotEditor.slot_key
          .split("/")
          .map(encodeURIComponent)
          .join("/")}`,
        {
          method: "PUT",
          body: JSON.stringify({
            state,
            expected_version: slotEditor.version,
            human_note: slotNote || undefined,
            ...(unlock ? { unlock: true } : { lock: slotLock }),
          }),
        },
      );
      setSlotEditor(null);
      await loadWorkspace(selectedId, true);
      setNotice(
        unlock
          ? t("Human lock released; agents may write again.")
          : t("State override saved and human sovereignty locked."),
      );
    } catch (caught) {
      setSlotError(caught instanceof Error ? caught.message : t("Unable to update slot."));
    } finally {
      setSlotBusy(false);
    }
  }

  async function copyKey() {
    if (!keyReveal) return;
    try {
      await navigator.clipboard.writeText(keyReveal.key);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(t("Clipboard access was blocked; select and copy the key manually."));
    }
  }

  async function reopenChecklist() {
    try {
      await api("/v1/human/onboarding", {
        method: "POST",
        body: JSON.stringify({ action: "reopen" }),
      });
    } catch {
      // Still show it locally; the next load re-reads the stored state.
    }
    setChecklistOpen(true);
    setOnboardingTick((tick) => tick + 1);
  }

  function navigateOnboarding(step: OnboardingStepId) {
    if (step === "create_token") {
      setTab("agents");
      setMintSignal((value) => value + 1);
    } else if (step === "connect_mcp") {
      setTab("agents");
      window.open("/docs/mcp/", "_blank", "noopener");
    } else if (step === "first_content") {
      setTab("tasks");
      setShowCreateTask(true);
    } else if (step === "human_review") {
      setTab("tasks");
    } else if (step === "view_audit") {
      setTab("audit");
    }
  }

  type Section = { id: Tab; label: string; count?: number; alert?: number };
  const pendingProposals = proposals.filter((item) => item.status === "PENDING").length;
  const loopSections: Section[] = [
    { id: "loop", label: t("Pipeline") },
    { id: "tasks", label: t("Tasks"), count: tasks.length, alert: approvals.length },
    {
      id: "agents",
      label: t("Computers & agents"),
      count: (agents.length + computerKeys) || undefined,
    },
    { id: "diagram", label: t("Blueprint") },
    ...(tab === "situation" ? [{ id: "situation" as Tab, label: t("Situation") }] : []),
  ];
  const settingsSections: Section[] = [
    { id: "access", label: t("Access & budget"), count: humanUsers.length },
    { id: "policies", label: t("Policies"), count: policies.length },
    { id: "deploys", label: t("Deploys") },
    {
      id: "operations",
      label: t("Operations"),
      count: webhooks.length + actions.length,
      alert: actions.filter((item) => item.status === "PENDING_APPROVAL").length,
    },
    { id: "governance", label: t("Document proposals"), count: pendingProposals, alert: pendingProposals },
    { id: "audit", label: t("History"), count: audit.total_batches ?? audit.batches.length },
    { id: "blackboard", label: t("State slots (advanced)"), count: slots.length },
  ];
  const pickSections = (ids: Tab[]) => ids.flatMap((id) => settingsSections.filter((item) => item.id === id));
  const settingsGroups: SettingsNavGroup[] = [
    { label: t("Workspace"), items: pickSections(["access", "policies"]) },
    { label: t("Shipping"), items: pickSections(["deploys", "operations"]) },
    { label: t("Review and records"), items: pickSections(["governance", "audit", "blackboard"]) },
  ];
  const SETTINGS_ABOUT: Partial<Record<Tab, string>> = {
    access: t("Who can sign in, what the workspace may spend, and whether the operator can read it."),
    policies: t("Path rules that decide who may write where. The most specific matching rule wins."),
    deploys: t("Where each project's merged images go, and when."),
    operations: t("Namespaces, webhooks that tell other systems what changed, and actions agents want to take outside."),
    governance: t("Changes agents propose to documents. A person applies or rejects each one."),
    blackboard: t("The live state agents share, what waits for a person, and recent overrides."),
    audit: t("Every write batch: who made it, what changed, and how to undo it."),
  };
  const inLoop = LOOP_SECTIONS.includes(tab);
  const inSettings = SETTINGS_SECTIONS.includes(tab);
  const sections = inLoop ? loopSections : inSettings ? settingsSections : null;
  const openMore = (next?: Tab) => setTab(next ?? lastSettings);
  const navItems: Array<{ id: string; label: string; active: boolean; alert?: number; icon: JSX.Element;
    go: () => void }> = [
    { id: "loop", label: t("Loop"), active: inLoop, alert: approvals.length, icon: <IconPulse />,
      go: () => setTab("loop") },
    { id: "documents", label: t("Documents"), active: tab === "documents",
      alert: pendingProposals || undefined, icon: <IconDocuments />,
      go: () => setTab("documents") },
    { id: "federation", label: t("Federation"), active: tab === "federation",
      icon: <IconFederation />, go: () => setTab("federation") },
    { id: "more", label: t("Settings"), active: inSettings,
      icon: <IconLayers />, go: () => openMore() },
  ];
  const place = navItems.find((item) => item.active)?.label;
  const settingsPanel = (panel: JSX.Element) => (inSettings ? (
    <SettingsFrame
      groups={settingsGroups}
      active={tab}
      onSelect={(id) => setTab(id as Tab)}
      title={settingsSections.find((item) => item.id === tab)?.label ?? t("Settings")}
      description={SETTINGS_ABOUT[tab]}
      navLabel={t("Settings sections")}
    >
      {panel}
    </SettingsFrame>
  ) : panel);
  const section = sections && tab !== "loop" ? sections.find((item) => item.id === tab)?.label : undefined;

  if (!mounted || (!sessionToken && !adminToken)) {
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          background: "var(--ds-surface-canvas, #fafafa)",
          color: "var(--ds-text-muted, #666)",
          fontSize: 13,
        }}
      >
        <span style={{ width: 22, height: 22, display: "inline-flex", flex: "none" }}>
          <BrandMark size={22} />
        </span>
        <Spinner />
        <span>{t("Connecting workspace…")}</span>
      </div>
    );
  }

  return (
    <div className={`shell${sidebarCollapsed ? " sidebar-collapsed" : ""}`} data-console-build={CONSOLE_BUILD} data-session={sessionMode ? "true" : "false"}>
      <a className="skip-link" href="#main-content">
        {t("Skip to workspace content")}
      </a>
      <aside className="sidebar" id="console-sidebar" hidden={sidebarCollapsed}>
        <div className="brand">
          <div className="brand-mark"><BrandMark size={24} /></div>
          <div className="brand-name">veynod</div>
        </div>

        {selectedWorkspace && !operatorLocked && (
          <nav className="side-nav" aria-label={t("Workspace views")}>
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                id={`view-tab-${item.id}`}
                className={`side-link${item.active ? " active" : ""}`}
                aria-current={item.active ? "page" : undefined}
                onClick={item.go}
              >
                {item.icon}
                <span>{item.label}</span>
                {typeof item.alert === "number" && item.alert > 0 && (
                  <span className="side-count">{item.alert}</span>
                )}
              </button>
            ))}
          </nav>
        )}

        {(!sessionMode || workspaces.length > 1) && (
          <>
            <div className="sidebar-head">
              <span>{t("Workspaces")}</span>
              {!sessionMode && (
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setShowCreateWorkspace(true)}
                  disabled={!connected}
                  aria-label={t("Create workspace")}
                  title={t("Create workspace")}
                >
                  <IconPlus size={15} />
                </button>
              )}
            </div>

            <nav className="workspace-list" aria-label={t("Workspaces")}>
              {!connected && <div className="list-hint">{t("Connect below to load workspaces.")}</div>}
              {connected && workspaces.length === 0 && (
                <div className="list-hint">{t("No workspaces yet. Create one to begin.")}</div>
              )}
              {workspaces.map((workspace) => (
                <button
                  key={workspace.id}
                  type="button"
                  className={`workspace-item ${workspace.id === selectedId ? "active" : ""}`}
                  onClick={() => setSelectedId(workspace.id)}
                  aria-current={workspace.id === selectedId ? "true" : undefined}
                >
                  <span className="workspace-avatar">{workspace.name.slice(0, 1).toUpperCase()}</span>
                  <span className="workspace-meta">
                    <span className="workspace-name">
                      {!sessionMode && workspace.private && (
                        <span
                          className="workspace-lock"
                          title={workspace.support_access_until
                            ? t("Private · support access open")
                            : t("Private: counts only")}
                        >
                          <IconLock size={11} />
                        </span>
                      )}
                      {workspace.name}
                    </span>
                    <span className="workspace-stats">
                      {t("{docs} docs · {tasks} tasks", {
                        docs: formatNumber(workspace.documents),
                        tasks: formatNumber(workspace.tasks),
                      })}
                    </span>
                  </span>
                  <span className="workspace-tier">
                    {workspace.tier === "advanced"
                      ? "Advanced"
                      : workspace.tier === "pro"
                        ? t("Pro")
                        : workspace.tier === "free"
                          ? t("Free")
                          : "Starter"}
                  </span>
                </button>
              ))}
            </nav>
          </>
        )}

        <div className="sidebar-spacer-upper" aria-hidden="true" />

        {sessionMode && sessionToken && selectedWorkspace && (
          <div className="sidebar-promo-slot">
            <UpgradeCard
              apiBase={apiBase}
              sessionToken={sessionToken}
              currentTier={selectedWorkspace.tier}
              onTierChanged={(newTier) => {
                setWorkspaces((prev) =>
                  prev.map((w) =>
                    w.id === selectedWorkspace.id ? { ...w, tier: newTier } : w,
                  ),
                );
              }}
            />
          </div>
        )}

        <div className="sidebar-spacer-lower" aria-hidden="true" />

        <div className="sidebar-footer-cluster">
          <div className={`server-chip ${serverOnline === false ? "offline" : ""}`}>
            <span className={`status-dot ${serverOnline === true ? "live" : serverOnline === false ? "dead" : ""}`} />
            <span>
              {serverOnline === null
                ? t("Checking gateway…")
                : serverOnline
                  ? `${t("Gateway online")}${ready ? ` · v${ready.version}` : ""}`
                  : t("Gateway unreachable")}
            </span>
          </div>

          <nav className="sidebar-help" aria-label={t("Help")}>
            <span>{t("Help")}</span>
            <a href="/docs/quickstart/" target="_blank" rel="noreferrer">{t("Quickstart")}</a>
            <a href="/docs/console/" target="_blank" rel="noreferrer">{t("Console tutorial")}</a>
            <a href="/docs/mcp/" target="_blank" rel="noreferrer">{t("MCP setup")}</a>
          </nav>

          {sessionMode ? (
            <div className="session-card">
              <div className="session-card-head">
                <span className="session-avatar">
                  {(sessionUser?.display_name || sessionUser?.email || "?").slice(0, 1).toUpperCase()}
                </span>
                <span>
                  <strong>{sessionUser?.display_name ?? sessionUser?.email}</strong>
                  <small>{selectedWorkspace?.name}</small>
                </span>
              </div>
              <button type="button" className="button subtle full" onClick={() => void disconnect()}>
                {t("Sign out")}
              </button>
            </div>
          ) : (
            <div className="session-card">
              <div className="session-card-head">
                <span className="session-avatar"><IconKey size={14} /></span>
                <span>
                  <strong>{t("Operator session")}</strong>
                  <small>{t("Admin token")}</small>
                </span>
              </div>
              <a className="button subtle full" href="/dashboard/growth/">
                {t("Growth metrics")}
              </a>
              <a className="button subtle full" href="/dashboard/connect/">
                {t("Connection settings")}
              </a>
              <button type="button" className="button subtle full" onClick={() => void disconnect()}>
                {t("Sign out")}
              </button>
            </div>
          )}
        </div>
      </aside>

      <main className="main" id="main-content" tabIndex={-1}>
        <header className="topbar">
          <button
            type="button"
            className="icon-button sidebar-toggle"
            onClick={toggleSidebar}
            aria-controls="console-sidebar"
            aria-expanded={!sidebarCollapsed}
            aria-label={sidebarCollapsed ? t("Show sidebar") : t("Hide sidebar")}
            title={`${sidebarCollapsed ? t("Show sidebar") : t("Hide sidebar")} (Ctrl+B)`}
          >
            <IconSidebar />
          </button>
          <div className="breadcrumbs">
            <span className={place ? "" : "crumb-current"}>{selectedWorkspace?.name ?? t("Overview")}</span>
            {place && (
              <>
                <span className="crumb-sep">/</span>
                <span className={section ? "" : "crumb-current"}>{place}</span>
              </>
            )}
            {section && (
              <>
                <span className="crumb-sep">/</span>
                <span className="crumb-current">{section}</span>
              </>
            )}
            {connected && !sessionMode && (
              <span className={`live-pill ${live ? "on" : ""}`}>
                <span className={`status-dot ${live ? "live" : "dead"}`} />
                {live ? t("LIVE") : t("RECONNECTING")}
              </span>
            )}
          </div>
          <div className="topbar-actions">
            <LanguageToggle />
            {sessionMode && (
              <button
                type="button"
                className="button ghost"
                onClick={() => void reopenChecklist()}
              >
                {t("Getting started")}
              </button>
            )}
            <a className="button ghost" href="/docs/" target="_blank" rel="noreferrer">
              {t("Docs")}
            </a>
            <button
              type="button"
              className="button ghost"
              onClick={() => {
                void refreshWorkspaces();
                if (selectedId) void loadWorkspace(selectedId, false);
              }}
              disabled={!connected}
            >
              <IconRefresh /> {t("Refresh")}
            </button>
            {tab === "loop" && (
              <button
                type="button"
                className="button ghost"
                onClick={() => setShowCreateTask(true)}
                disabled={!connected || !selectedId}
                data-modal-trigger="new-task"
              >
                <IconPlus /> {t("New task")}
              </button>
            )}
          </div>
        </header>

        <div className="content">
          {error && (
            <div className="banner error" role="alert">
              <strong>{t("Something went wrong.")}</strong> {error}
              <button
                type="button"
                className="banner-close"
                onClick={() => setError(null)}
                aria-label={t("Dismiss error")}
              >
                <IconClose size={15} />
              </button>
            </div>
          )}
          {notice && (
            <div className="banner notice" role="status">
              {notice}
              <button
                type="button"
                className="banner-close"
                onClick={() => setNotice(null)}
                aria-label={t("Dismiss notification")}
              >
                <IconClose size={15} />
              </button>
            </div>
          )}

          {!connected ? (
            <section className="welcome">
              <h1>
                {t("Shared blackboard for agents.")}<br />
                <span className="accent">{t("MCP control plane for AI teams.")}</span>
              </h1>
              <p className="lede">
                {t("Agents settle in, work as one team and build what you drew. You step in only where the decision is yours.")}
              </p>
              <div className="welcome-grid">
                <div className="welcome-card">
                  <span className="step">01</span>
                  <h3>{t("Connect the commander")}</h3>
                  <p>{t("Enter the API endpoint and ADMIN_TOKEN from your deployment in the sidebar.")}</p>
                </div>
                <div className="welcome-card">
                  <span className="step">02</span>
                  <h3>{t("Mint scoped agents")}</h3>
                  <p>{t("Give each runtime a role and namespace sandbox: SCOUT, ANALYST, AUDITOR, EXECUTOR.")}</p>
                </div>
                <div className="welcome-card">
                  <span className="step">03</span>
                  <h3>{t("Supervise live")}</h3>
                  <p>{t("Approve escalated tasks, override locked state, inspect L2 artifacts, undo whole sessions.")}</p>
                </div>
              </div>
              <div className="welcome-foot">
                <span className="pill">{t("Lease locks")}</span>
                <span className="pill">{t("L1 / L2 handoff")}</span>
                <span className="pill">{t("Human sovereignty")}</span>
                <span className="pill">{t("LISTEN / NOTIFY")}</span>
                <span className="pill">{t("Batch undo")}</span>
              </div>
            </section>
          ) : !selectedWorkspace ? (
            <section className="empty-state">
              <div className="empty-mark"><BrandMark size={56} /></div>
              <h2>{t("No workspace selected")}</h2>
              <p>{t("Create a workspace to provision a shared blackboard for your agent team.")}</p>
              <button type="button" className="button primary" onClick={() => setShowCreateWorkspace(true)}>
                <IconPlus /> {t("Create workspace")}
              </button>
            </section>
          ) : (
            <section className={`workspace-view${tab === "diagram" ? " canvas-mode" : ""}`}>
              {!sessionMode && tab !== "diagram" && (
                <div className="operator-row">
                  <span className={`tier tier-${selectedWorkspace.tier}`}>{tierLabel(selectedWorkspace.tier)}</span>
                  <span>{t("Active")} {relativeTime(stats?.last_activity_at ?? selectedWorkspace.last_activity_at)}</span>
                  <button type="button" className="button ghost small" onClick={rotateWorkspaceKey}>
                    <IconKey /> {t("Rotate commander key")}
                  </button>
                </div>
              )}

              {sessionMode && checklistOpen && (
                <GettingStarted
                  request={api}
                  refreshKey={onboardingTick}
                  forceOpen={checklistOpen}
                  onClosed={() => setChecklistOpen(false)}
                  onNavigate={navigateOnboarding}
                />
              )}

              {operatorLocked ? (
                <div className="card private-card">
                  <span className="privacy-pill private">{t("Private")}</span>
                  <h2>{t("This workspace's content is private")}</h2>
                  <p>
                    {t("As the operator you see its counts and changes above. Documents, tasks, agents and audit stay with its members. If the owner asks for help, they can open support access from their console; every request you make then appears in their log.")}
                  </p>
                </div>
              ) : (
              <>
              {sections && !inSettings && (
                <nav className="more-nav" aria-label={inLoop ? t("Loop sections") : t("Settings sections")}>
                  {sections.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`more-link${tab === item.id ? " active" : ""}`}
                      aria-current={tab === item.id ? "page" : undefined}
                      onClick={() => setTab(item.id)}
                    >
                      {item.label}
                      {typeof item.count === "number" && item.count > 0 && (
                        <span className={`more-count${item.alert ? " alert" : ""}`}>{item.count}</span>
                      )}
                    </button>
                  ))}
                </nav>
              )}

              {settingsPanel(<div
                className="tab-panel"
                role="tabpanel"
                id="view-panel"
                aria-labelledby={`view-tab-${inLoop ? "loop" : inSettings ? "more" : tab}`}
              >
              {loading && !stats ? (
                <div className="card skeleton-card">
                  <div className="skeleton line w40" />
                  <div className="skeleton line w70" />
                  <div className="skeleton line w55" />
                </div>
              ) : (
                <>
                  {tab === "diagram" && (
                    <DiagramView
                      workspaceId={selectedWorkspace.id}
                      apiBase={apiBase}
                      credential={sessionMode ? sessionToken : adminToken}
                      request={api}
                      sessionMode={sessionMode}
                      notify={setNotice}
                      onOpenTask={(key) => void openTaskByKey(key)}
                      onOpenLoop={() => setTab("loop")}
                      focus={diagramFocus}
                    />
                  )}
                  {tab === "loop" && (
                    <LoopView
                      workspaceId={selectedWorkspace.id}
                      apiBase={apiBase}
                      credential={sessionMode ? sessionToken : adminToken}
                      sessionMode={sessionMode}
                      request={api}
                      notify={setNotice}
                      waitingReview={approvals.length}
                      onOpenTasks={() => setTab("tasks")}
                      onOpenTask={(key) => void openTaskByKey(key)}
                      onOpenComputers={() => setTab("agents")}
                      onOpenSituation={() => setTab("situation")}
                      onOpenDeploys={() => setTab("deploys")}
                      onOpenDiagram={(diagram, chunk) => {
                        setDiagramFocus({ diagram, chunk, at: Date.now() });
                        setTab("diagram");
                      }}
                    />
                  )}
                  {tab === "blackboard" && (
                    <Blackboard
                      slots={slots}
                      tasks={tasks}
                      timeline={timeline}
                      namespaceCounts={stats?.document_namespaces ?? {}}
                      onOpenSlot={openSlot}
                      onOpenTask={openTask}
                    />
                  )}
                  {tab === "tasks" && (
                    <TaskBoard
                      tasks={tasks}
                      directory={directory}
                      onOpen={openTask}
                      onCreate={() => setShowCreateTask(true)}
                    />
                  )}
                  {tab === "federation" && (
                    <FederationView request={api} notify={setNotice} sessionMode={sessionMode} />
                  )}
                  {tab === "documents" && (
                    <>
                      {proposals.length > 0 && (
                        <div className={`doc-proposals-bar${pendingProposals > 0 ? " pending" : ""}`}>
                          <span className="doc-proposals-copy">
                            <i className={`lamp ${pendingProposals > 0 ? "amber" : "cyan"}`} />
                            {pendingProposals > 0
                              ? t("{n} agent document proposals wait for your review", { n: pendingProposals })
                              : t("{n} agent document proposals recorded", { n: proposals.length })}
                          </span>
                          <button
                            type="button"
                            className={pendingProposals > 0 ? "button primary small" : "button ghost small"}
                            onClick={() => setTab("governance")}
                          >
                            {pendingProposals > 0 ? t("Review proposals") : t("View proposals")} →
                          </button>
                        </div>
                      )}
                      <DocumentsView
                        workspaceId={selectedWorkspace.id}
                        apiBase={apiBase}
                        credential={sessionMode ? sessionToken : adminToken}
                        sessionMode={sessionMode}
                        documents={documents}
                        total={docTotal}
                        namespaceCounts={stats?.document_namespaces ?? {}}
                        loadingMore={docLoadingMore}
                        onLoadMore={() => void loadMoreDocuments()}
                        filters={docFilters}
                        onFiltersChange={(next) => void applyDocumentFilters(next)}
                        selected={selectedDoc}
                        request={api}
                        onSelect={openDocument}
                        onRefreshWorkspace={() => void refreshDocsAndStats(selectedWorkspace.id)}
                        onRemoved={(docKey) => {
                          if (selectedDocKey === docKey) {
                            setSelectedDoc(null);
                            setSelectedDocKey(null);
                          }
                          setDocuments((current) =>
                            current.filter((item) => item.doc_key !== docKey),
                          );
                          setDocTotal((total) => Math.max(0, total - 1));
                        }}
                        onUpdated={(doc) => {
                          setSelectedDoc(doc);
                          setSelectedDocKey(doc.doc_key);
                          setDocuments((current) => {
                            const exists = current.some(
                              (item) => item.id === doc.id || item.doc_key === doc.doc_key,
                            );
                            if (!exists) setDocTotal((total) => total + 1);
                            return exists
                              ? current.map((item) =>
                                  item.id === doc.id || item.doc_key === doc.doc_key ? doc : item,
                                )
                              : [{ ...doc }, ...current];
                          });
                        }}
                        notify={setNotice}
                      />
                    </>
                  )}
                  {tab === "agents" && (
                    <AgentsView
                      workspaceId={selectedWorkspace.id}
                      tokens={agents}
                      computerKeys={computerKeys}
                      directory={directory}
                      sessionMode={sessionMode}
                      request={api}
                      onRefresh={async () => {
                        await loadSecondaryWorkspace(selectedWorkspace.id, true);
                      }}
                      onKey={(key, name, token) =>
                        setKeyReveal({
                          key,
                          name,
                          kind: "agent",
                          role: token?.role_scope,
                          namespaces: token?.allowed_namespaces,
                        })
                      }
                      notify={setNotice}
                      openCreateSignal={mintSignal}
                    />
                  )}
                  {tab === "deploys" && (
                    <DeploysSettings request={api} notify={setNotice} canManage={sessionMode} />
                  )}
                  {tab === "access" && sessionMode && sessionToken && (
                    <SupportAccessCard apiBase={apiBase} sessionToken={sessionToken} />
                  )}
                  {GOVERNANCE_PART[tab] && (
                    <GovernanceView
                      section={GOVERNANCE_PART[tab] as GovernanceSection}
                      workspaceId={selectedWorkspace.id}
                      proposals={proposals}
                      policies={policies}
                      budget={budget}
                      usage={usage}
                      webhooks={webhooks}
                      actions={actions}
                      users={humanUsers}
                      request={api}
                      onRefresh={async () => {
                        await loadSecondaryWorkspace(selectedWorkspace.id, true);
                      }}
                      notify={setNotice}
                    />
                  )}
                  {tab === "situation" && (
                    <SituationView
                      workspaceId={selectedWorkspace.id}
                      request={api}
                      notify={setNotice}
                    />
                  )}
                  {tab === "audit" && (
                    <AuditView
                      workspaceId={selectedWorkspace.id}
                      audit={audit}
                      request={api}
                      onRefresh={async () => {
                        await loadSecondaryWorkspace(selectedWorkspace.id, true);
                      }}
                      notify={setNotice}
                    />
                  )}
                </>
              )}
              </div>)}
              </>
              )}
            </section>
          )}
        </div>
      </main>

      {showCreateWorkspace && (
        <Modal
          title={t("New workspace")}
          subtitle={t("An isolated blackboard: documents, tasks, slots, agents and audit.")}
          onClose={() => setShowCreateWorkspace(false)}
        >
          <form onSubmit={createWorkspace}>
            <label className="field">
              <span>{t("Name")}</span>
              <input
                value={newWorkspaceName}
                onChange={(event) => setNewWorkspaceName(event.target.value)}
                placeholder={t("Quant & Research Hub")}
                maxLength={128}
                autoFocus
                required
              />
            </label>
            <label className="field">
              <span>{t("Tier")}</span>
              <select value={newWorkspaceTier} onChange={(event) => setNewWorkspaceTier(event.target.value)}>
                <option value="free">{t("Free")}</option>
                <option value="starter">Starter</option>
                <option value="pro">{t("Pro")}</option>
                <option value="advanced">Advanced</option>
              </select>
            </label>
            <div className="modal-actions">
              <button type="button" className="button ghost" onClick={() => setShowCreateWorkspace(false)}>
                {t("Cancel")}
              </button>
              <button type="submit" className="button primary" disabled={creatingWorkspace || !newWorkspaceName.trim()}>
                {creatingWorkspace ? <><Spinner /> {t("Creating…")}</> : t("Create workspace")}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {showCreateTask && selectedWorkspace && (
        <CreateTaskModal
          busy={creatingTask}
          onClose={() => setShowCreateTask(false)}
          onCreate={createTask}
        />
      )}

      {taskDetail && (
        <TaskDetailModal
          task={taskDetail}
          directory={directory}
          api={api}
          busy={taskBusy}
          onClose={() => setTaskDetail(null)}
          onReview={reviewTask}
          question={taskQuestion}
          onAnswer={answerQuestion}
          onOpenTask={(key) => void openTaskByKey(key)}
          docTitle={(key) => documents.find((document) => document.doc_key === key)?.title}
          onOpenArtifact={(uri) => {
            const docKey = uri.replace(/^doc:\/\/+/, "");
            void openDocument(docKey);
            setTaskDetail(null);
          }}
        />
      )}

      {slotEditor && (
        <Modal
          title={
            <span className="modal-title-row">
              <span className="mono">{slotEditor.slot_key}</span>
              <span className="version-chip">v{slotEditor.version}</span>
            </span>
          }
          subtitle={t("Human override is version-checked and broadcast as an interrupt.")}
          onClose={() => setSlotEditor(null)}
          wide
          footer={
            <>
              <button type="button" className="button ghost" onClick={() => setSlotEditor(null)}>
                {t("Cancel")}
              </button>
              {slotEditor.locked_by_human && (
                <button
                  type="button"
                  className="button danger"
                  onClick={() => void saveSlot(true)}
                  disabled={slotBusy}
                >
                  {slotBusy ? <Spinner /> : <IconUnlock />} {t("Unlock for agents")}
                </button>
              )}
              <button
                type="button"
                className="button primary"
                onClick={() => void saveSlot(false)}
                disabled={slotBusy}
              >
                {slotBusy ? <Spinner /> : <IconLock />} {t("Save human override")}
              </button>
            </>
          }
        >
          {slotError && <div className="inline-error">{slotError}</div>}
          <label className="field">
            <span>{t("Current state (JSON)")}</span>
            <textarea
              rows={10}
              className="mono-input"
              value={slotState}
              onChange={(event) => setSlotState(event.target.value)}
            />
          </label>
          <label className="field">
            <span>{t("Human note (broadcast to agents)")}</span>
            <input
              value={slotNote}
              onChange={(event) => setSlotNote(event.target.value)}
              placeholder={t("Risk off until CPI clears.")}
            />
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={slotLock}
              onChange={(event) => setSlotLock(event.target.checked)}
            />
            {t("Take human sovereignty lock (agents cannot write until unlocked)")}
          </label>
        </Modal>
      )}

      {keyReveal && (
        <Modal
          title={keyReveal.name}
          subtitle={
            keyReveal.kind === "agent"
              ? t("Agent token minted. Store it in the runtime now.")
              : keyReveal.kind === "rotated"
                ? t("Commander key rotated. Update existing integrations.")
                : t("Workspace provisioned. Store the commander key now.")
          }
          onClose={() => setKeyReveal(null)}
        >
          <div className="key-box">
            <code>{keyReveal.key}</code>
            <button type="button" className="button ghost" onClick={copyKey}>
              {copied ? t("Copied") : <><IconCopy /> {t("Copy")}</>}
            </button>
          </div>
          {keyReveal.kind === "agent" ? (
            <AgentConnect
              apiBase={apiBase}
              agentKey={keyReveal.key}
              agentName={keyReveal.name}
              role={keyReveal.role}
              namespaces={keyReveal.namespaces}
            />
          ) : (
            <div className="key-note">
              {t("Use it as")} <code>Authorization: Bearer …</code>.{" "}
              {t("Agent runtimes should instead receive a scoped")}{" "}
              <code>agt_</code> {t("token from the Agents tab.")}
            </div>
          )}
          <div className="modal-actions">
            <button
              type="button"
              className="button primary"
              onClick={() => {
                setKeyReveal(null);
                setOnboardingTick((tick) => tick + 1);
              }}
            >
              {t("I’ve stored it")}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
