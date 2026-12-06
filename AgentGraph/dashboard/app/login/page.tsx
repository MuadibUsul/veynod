"use client";

import { useEffect, useRef, useState } from "react";

import { LanguageToggle, useI18n } from "../i18n";
import {
  IconEye,
  IconEyeOff,
  BrandMark,
  IconLock,
  IconMail,
} from "../components/ui";
import type { AuthConfig, AuthSession } from "../types";
import { normalizeBase } from "../types";

const SESSION_KEY = "agentgraph.session_token";
const TOKEN_KEY = "agentgraph.admin_token";
const BASE_KEY = "agentgraph.api_base";

type AuthMode = "login" | "register";

// A console page that needed a sign-in (e.g. /dashboard/cli/) leaves its path
// here; only same-console paths are honoured.
const RETURN_KEY = "agentgraph.return_to";
const GITHUB_STATE_KEY = "agentgraph.github_oauth_state";
const GITHUB_META_KEY = "agentgraph.github_oauth_meta";

function GitHubMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.09 3.29 9.4 7.86 10.92.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11.02 11.02 0 0 1 5.78 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.24 2.76.12 3.05.74.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14 0 1.55-.01 2.79-.01 3.17 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

function returnDestination(): string {
  try {
    const stored = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    if (stored && stored.startsWith("/dashboard/") && !stored.includes("//")) return stored;
  } catch {
    // Storage unavailable: fall back to the console.
  }
  return "/dashboard/";
}

export default function LoginPage() {
  const { t } = useI18n();
  const [apiBase, setApiBase] = useState("");
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [busy, setBusy] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const googleRef = useRef<HTMLDivElement>(null);
  const googleSignInRef = useRef<(credential: string) => Promise<void>>(
    async () => undefined,
  );

  useEffect(() => {
    const storedBase = localStorage.getItem(BASE_KEY);
    const base =
      storedBase ||
      (window.location.port === "3000"
        ? "http://localhost:8000"
        : window.location.origin);
    setApiBase(base);

    let ghCode: string | null = null;
    let ghState: string | null = null;
    let ghError: string | null = null;
    try {
      const params = new URLSearchParams(window.location.search);
      const qMode = (params.get("mode") || "").toLowerCase();
      if (qMode === "register" || qMode === "signup") {
        setMode("register");
      }
      if (params.get("billing") === "open") {
        sessionStorage.setItem("agentgraph.open_billing", "1");
      }
      ghCode = params.get("code");
      ghState = params.get("state");
      ghError = params.get("error_description") || params.get("error");
      if (ghCode || ghError) {
        window.history.replaceState({}, "", window.location.pathname);
      }
    } catch {
      // Ignore URL/storage errors.
    }

    void fetch(`${normalizeBase(base)}/v1/auth/config`, {
      signal: AbortSignal.timeout(10000),
    })
      .then(async (response) => {
        if (response.ok) setAuthConfig((await response.json()) as AuthConfig);
      })
      .catch(() => undefined);

    if (ghError) {
      setCheckingSession(false);
      setError(ghError);
      return;
    }

    if (ghCode) {
      setCheckingSession(false);
      setBusy(true);
      const expectedState = sessionStorage.getItem(GITHUB_STATE_KEY);
      sessionStorage.removeItem(GITHUB_STATE_KEY);
      let meta: { display_name?: string; workspace_name?: string } = {};
      try {
        meta = JSON.parse(sessionStorage.getItem(GITHUB_META_KEY) || "{}");
        sessionStorage.removeItem(GITHUB_META_KEY);
      } catch {
        // ignore
      }
      if (!expectedState || ghState !== expectedState) {
        setBusy(false);
        setError(t("GitHub state check failed; please try signing in again."));
        return;
      }
      const redirectUri = `${window.location.origin}${window.location.pathname}`;
      void fetch(`${normalizeBase(base)}/v1/auth/github`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: ghCode,
          redirect_uri: redirectUri,
          display_name: meta.display_name || undefined,
          workspace_name: meta.workspace_name || undefined,
        }),
        signal: AbortSignal.timeout(30000),
      })
        .then(async (response) => {
          if (!response.ok) {
            let message = t("GitHub sign-in failed.");
            try {
              const body = await response.json();
              message = body?.error?.message ?? message;
            } catch {
              // Keep generic message.
            }
            throw new Error(message);
          }
          await finish((await response.json()) as AuthSession);
        })
        .catch((caught) => {
          setError(caught instanceof Error ? caught.message : t("GitHub sign-in failed."));
        })
        .finally(() => setBusy(false));
      return;
    }

    const existing = localStorage.getItem(SESSION_KEY);
    if (existing) {
      void fetch(`${normalizeBase(base)}/v1/auth/me`, {
        headers: { Authorization: `Bearer ${existing}` },
        signal: AbortSignal.timeout(8000),
      }).then((response) => {
        if (response.ok) {
          window.location.replace(returnDestination());
        } else {
          localStorage.removeItem(SESSION_KEY);
          setCheckingSession(false);
        }
      }).catch(() => setCheckingSession(false));
    } else if (
      sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY)
    ) {
      window.location.replace("/dashboard/");
    } else {
      setCheckingSession(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!authConfig?.google_client_id || !googleRef.current) return;
    let cancelled = false;
    const initialize = () => {
      if (cancelled || !googleRef.current) return;
      const google = (window as unknown as {
        google?: {
          accounts?: {
            id?: {
              initialize: (options: Record<string, unknown>) => void;
              renderButton: (element: HTMLElement, options: Record<string, unknown>) => void;
            };
          };
        };
      }).google;
      const id = google?.accounts?.id;
      if (!id) return;
      id.initialize({
        client_id: authConfig.google_client_id,
        callback: (response: { credential?: string }) => {
          if (response.credential) void googleSignInRef.current(response.credential);
        },
      });
      const widthSource =
        googleRef.current.closest(".auth-card")?.querySelector(".auth-form") ??
        googleRef.current;
      const measured =
        googleRef.current.getBoundingClientRect().width ||
        widthSource.getBoundingClientRect().width ||
        320;
      const width = Math.max(220, Math.min(400, Math.floor(measured) - 2));
      googleRef.current.replaceChildren();
      id.renderButton(googleRef.current, {
        theme: "outline",
        size: "large",
        shape: "rectangular",
        logo_alignment: "left",
        width,
        text: "continue_with",
      });
    };
    const existing = document.getElementById("google-identity-script");
    if (existing) {
      initialize();
    } else {
      const script = document.createElement("script");
      script.id = "google-identity-script";
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.onload = initialize;
      document.head.appendChild(script);
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authConfig]);

  async function finish(session: AuthSession) {
    localStorage.setItem(SESSION_KEY, session.token);
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.setItem(BASE_KEY, normalizeBase(apiBase));
    window.location.assign(returnDestination());
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const registering = mode === "register";
      const response = await fetch(
        `${normalizeBase(apiBase)}/v1/auth/${registering ? "register" : "login"}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            registering
              ? {
                  email,
                  password,
                  display_name: displayName,
                  workspace_name: workspaceName || undefined,
                }
              : { email, password },
          ),
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!response.ok) {
        let message = t("Unable to sign in.");
        try {
          const body = await response.json();
          message = body?.error?.message ?? message;
        } catch {
          // Keep the generic message.
        }
        throw new Error(message);
      }
      await finish((await response.json()) as AuthSession);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to sign in."));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    googleSignInRef.current = googleSignIn;
  });

  async function googleSignIn(credential: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`${normalizeBase(apiBase)}/v1/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          credential,
          ...(mode === "register"
            ? {
                display_name: displayName.trim() || undefined,
                workspace_name: workspaceName.trim() || undefined,
              }
            : {}),
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) {
        let message = t("Google sign-in failed.");
        try {
          const body = await response.json();
          message = body?.error?.message ?? message;
        } catch {
          // Keep the generic message.
        }
        throw new Error(message);
      }
      await finish((await response.json()) as AuthSession);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Google sign-in failed."));
    } finally {
      setBusy(false);
    }
  }

  function startGithubSignIn() {
    setError(null);
    if (!authConfig?.github_enabled || !authConfig.github_client_id) {
      setError(
        t("GitHub OAuth is awaiting server configuration (GITHUB_CLIENT_ID & GITHUB_CLIENT_SECRET)."),
      );
      return;
    }
    setBusy(true);
    try {
      const state =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      sessionStorage.setItem(GITHUB_STATE_KEY, state);
      if (mode === "register") {
        sessionStorage.setItem(
          GITHUB_META_KEY,
          JSON.stringify({
            display_name: displayName.trim() || undefined,
            workspace_name: workspaceName.trim() || undefined,
          }),
        );
      } else {
        sessionStorage.removeItem(GITHUB_META_KEY);
      }
      const redirectUri = `${window.location.origin}${window.location.pathname}`;
      const params = new URLSearchParams({
        client_id: authConfig.github_client_id,
        redirect_uri: redirectUri,
        scope: "read:user user:email",
        state,
      });
      window.location.assign(`https://github.com/login/oauth/authorize?${params.toString()}`);
    } catch (caught) {
      setBusy(false);
      setError(caught instanceof Error ? caught.message : t("GitHub sign-in failed."));
    }
  }

  if (checkingSession) {
    return null;
  }

  return (
    <div className="auth-page">
      <div className="auth-aurora" aria-hidden />
      <div className="auth-grid-layer" aria-hidden />
      <header className="auth-header">
        <a className="auth-brand" href="/">
          <span className="auth-brand-mark"><BrandMark size={34} /></span>
          <span>
            <strong>veynod</strong>
            <small>{t("Shared blackboard for agents")}</small>
          </span>
        </a>
        <div className="auth-header-actions">
          <a className="auth-docs-link" href="/pricing/">{t("Pricing")}</a>
          <a className="auth-docs-link" href="/docs/">{t("Docs")}</a>
          <LanguageToggle />
        </div>
      </header>

      <main className="auth-main">
        <section className="auth-story">
          <h1>
            {t("One shared blackboard.")}
            <br />
            <span className="auth-gradient">{t("Ship as one agent team.")}</span>
          </h1>
          <p className="auth-lede">
            {t("Connect Claude Code, Cursor and Codex to one workspace with shared plans, memory and task leases. Step in only where the decision is yours.")}
          </p>

          <div className="auth-board" aria-hidden>
            <div className="auth-board-bar">
              <span className="auth-board-dots"><i /><i /><i /></span>
              <span className="auth-board-title">{t("Shared blackboard · live")}</span>
              <span className="status-dot live" />
            </div>
            <ol className="auth-board-feed">
              <li style={{ animationDelay: "0.2s" }}>
                <span className="who">agent:scout</span>
                <span className="what">{t("wrote research/brief · v4")}</span>
                <span className="stamp">grant rw</span>
              </li>
              <li style={{ animationDelay: "0.9s" }}>
                <span className="who">agent:analyst</span>
                <span className="what">{t("claimed T-12 · lease 5 min")}</span>
                <span className="stamp">lease</span>
              </li>
              <li style={{ animationDelay: "1.6s" }}>
                <span className="who">system</span>
                <span className="what">{t("lease expired · T-9 back to READY")}</span>
                <span className="stamp">auto</span>
              </li>
              <li style={{ animationDelay: "2.3s" }}>
                <span className="who">gate</span>
                <span className="what">{t("CI · tests · audit passed")}</span>
                <span className="stamp ok">3/3</span>
              </li>
              <li className="human" style={{ animationDelay: "3.0s" }}>
                <span className="who">{t("you")}</span>
                <span className="what">{t("approved proposal P-7")}</span>
                <span className="stamp">human</span>
              </li>
            </ol>
          </div>

          <ul className="auth-pillars">
            <li>{t("Versioned memory")}</li>
            <li>{t("Lease-fenced tasks")}</li>
            <li>{t("Human approval")}</li>
          </ul>

        </section>

        <section className="auth-card-wrap">
          <div className="auth-card">
            <div className="auth-card-head">
              <h2>{mode === "login" ? t("Welcome back") : t("Create your account")}</h2>
              <p>
                {mode === "login"
                  ? t("Continue to your workspace.")
                  : t("A free workspace, ready for your first agent team.")}
              </p>
            </div>

            <div className="auth-tabs" role="tablist" aria-label={t("Account access")}>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                className={`auth-tab ${mode === "login" ? "active" : ""}`}
                onClick={() => {
                  setMode("login");
                  setError(null);
                }}
              >
                {t("Sign in")}
              </button>
              {authConfig?.signup_enabled !== false && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "register"}
                  className={`auth-tab ${mode === "register" ? "active" : ""}`}
                  onClick={() => {
                    setMode("register");
                    setError(null);
                  }}
                >
                  {t("Create account")}
                </button>
              )}
            </div>

            <form className="auth-form" onSubmit={submit}>
              {mode === "register" && (
                <div className="auth-form-row">
                  <label className="field">
                    <span>{t("Your name")}</span>
                    <input
                      value={displayName}
                      onChange={(event) => setDisplayName(event.target.value)}
                      placeholder={t("Ada Lovelace")}
                      autoComplete="name"
                      required
                    />
                  </label>
                  <label className="field">
                    <span>{t("Workspace name")}</span>
                    <input
                      value={workspaceName}
                      onChange={(event) => setWorkspaceName(event.target.value)}
                      placeholder={t("My Agent Workspace")}
                      autoComplete="organization"
                      maxLength={128}
                    />
                  </label>
                </div>
              )}
              <label className="field">
                <span>{t("Email")}</span>
                <div className="auth-input">
                  <IconMail size={16} />
                  <input
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@example.com"
                    autoComplete="email"
                    required
                  />
                </div>
              </label>
              <label className="field">
                <span>{t("Password")}</span>
                <div className="auth-input">
                  <IconLock size={16} />
                  <input
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder={
                      mode === "register"
                        ? t("At least 8 characters")
                        : t("Your password")
                    }
                    autoComplete={mode === "register" ? "new-password" : "current-password"}
                    minLength={8}
                    required
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? t("Hide password") : t("Show password")}
                    aria-pressed={showPassword}
                  >
                    {showPassword ? <IconEyeOff size={16} /> : <IconEye size={16} />}
                  </button>
                </div>
              </label>
              {error && <div className="inline-error" role="alert">{error}</div>}
              <button type="submit" className="auth-submit" disabled={busy}>
                {busy
                  ? t("Please wait…")
                  : mode === "register"
                    ? t("Create free workspace")
                    : t("Enter workspace")}
                <span aria-hidden>→</span>
              </button>
            </form>

            <div className="auth-divider"><span>{t("or")}</span></div>
            <div className="oauth-stack">
              {authConfig?.google_enabled && (
                <div ref={googleRef} className="google-button" />
              )}
              <button
                type="button"
                className="github-auth-button"
                disabled={busy}
                onClick={startGithubSignIn}
              >
                <span className="github-auth-icon"><GitHubMark size={18} /></span>
                <span>{t("Continue with GitHub")}</span>
              </button>
            </div>

            <div className="auth-card-foot">
              <span className="auth-foot-note">
                <IconLock size={12} />
                {t("Free workspace · no card required")}
              </span>
            </div>
          </div>
          <p className="auth-legal">
            {t("By continuing, you agree to the workspace terms and acceptable-use policy.")}{" "}
            <a href="/terms/" style={{ color: "inherit", textDecoration: "underline" }}>Terms</a>
            {" · "}
            <a href="/privacy/" style={{ color: "inherit", textDecoration: "underline" }}>Privacy</a>
            {" · "}
            <a href="/refunds/" style={{ color: "inherit", textDecoration: "underline" }}>Refunds</a>
          </p>
        </section>
      </main>
    </div>
  );
}
