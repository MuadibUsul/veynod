"use client";

import { useCallback, useEffect, useState } from "react";

import { useI18n } from "../i18n";
import type { ApiRequest } from "../types";
import { ReputationPanel } from "./federation-reputation";

/*
 * Directory & Unified Team Discovery (federation P4-2):
 * Workspaces that chose to be listed (ranked by a published formula), plus
 * direct @handle / fed:workspace:... identity & reputation lookup in one bar.
 */

type Factor = {
  factor: string;
  value: number;
  weight: number | string;
  contribution: number | null;
  why: string;
};

type Card = {
  fid: string;
  handle: string | null;
  headline: string;
  capabilities: string[];
  availability: string;
  rank: { score: number; position: number; explanation: Factor[] };
};

type ResolvedIdentity = {
  federation_id: string;
  display_alias: string | null;
  status: string;
};

type ConnectionSummary = {
  peer_workspace: string;
  state: string;
};

type Disclosure = Record<"completion" | "acceptance" | "response" | "skills" | "cooperation",
  boolean>;
type Listing = {
  listed: boolean;
  headline: string;
  capabilities: string[];
  availability: string;
  disclosure: Disclosure;
};

const DISCLOSURE_LABEL: Record<keyof Disclosure, string> = {
  completion: "Delivery rate",
  acceptance: "Acceptance rate",
  response: "Response speed",
  skills: "Skills",
  cooperation: "How many we worked with",
};

const FACTOR_LABEL: Record<string, string> = {
  relevance: "Fits the request",
  evidence: "Track record",
  availability: "Available now",
  safety: "Safety",
  promotion: "Promotion",
};

export function DirectoryCard({
  request,
  notify,
  onConnect,
  identityEnabled = true,
  connections = [],
}: {
  request: ApiRequest;
  notify: (message: string) => void;
  onConnect: (fid: string) => void;
  identityEnabled?: boolean;
  connections?: ConnectionSummary[];
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [cards, setCards] = useState<Card[]>([]);
  const [directMatch, setDirectMatch] = useState<ResolvedIdentity | null>(null);
  const [looking, setLooking] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [editingListing, setEditingListing] = useState(false);
  const [mine, setMine] = useState<Listing | null>(null);
  const [draft, setDraft] = useState({ headline: "", tags: "", availability: "open" });
  const [shown, setShown] = useState<Disclosure>({
    completion: true, acceptance: true, response: true, skills: true, cooperation: true,
  });

  const search = useCallback(async () => {
    const raw = query.trim();
    const cleaned = raw.startsWith("@") ? raw.slice(1).trim() : raw;
    setLooking(true);
    setDirectMatch(null);
    try {
      // If user pasted a direct federation ID or @handle, resolve directly in parallel with directory search
      const isDirectFid = cleaned.startsWith("fed:workspace:");
      const mayResolveHandle =
        identityEnabled &&
        cleaned.length > 0 &&
        !cleaned.includes(" ") &&
        (raw.startsWith("@") || isDirectFid || /^[a-z0-9._-]{2,64}$/i.test(cleaned));

      const params = new URLSearchParams({ limit: "20" });
      if (cleaned && !isDirectFid) {
        params.set(/^[a-z0-9][a-z0-9-]{1,31}$/.test(cleaned) ? "capability" : "q", cleaned);
      }

      const dirPromise = isDirectFid
        ? Promise.resolve({ items: [] as Card[] })
        : request<{ items: Card[] }>(`/v1/federation/directory?${params}`);

      const resolvePromise = (async (): Promise<ResolvedIdentity | null> => {
        if (!mayResolveHandle) return null;
        try {
          let fid = cleaned;
          if (!isDirectFid) {
            const match = await request<{ status: string; matches: { federation_id: string }[] }>(
              `/v1/federation/resolve?workspace=${encodeURIComponent(cleaned)}`,
            );
            if (match.status !== "unique" && match.status !== "redirect") {
              if (raw.startsWith("@") && match.status === "ambiguous") {
                notify(t("Several workspaces use that handle; paste the federation id instead."));
              }
              return null;
            }
            fid = match.matches[0].federation_id;
          }
          const view = await request<{ identity: ResolvedIdentity }>(`/v1/federation/identities/${fid}`);
          return view.identity;
        } catch {
          return null;
        }
      })();

      const [found, direct] = await Promise.all([dirPromise, resolvePromise]);
      setCards(found.items ?? []);
      if (direct) setDirectMatch(direct);
      else if ((isDirectFid || raw.startsWith("@")) && (found.items ?? []).length === 0) {
        notify(t("No workspace has that handle."));
      }
    } catch (error) {
      notify((error as Error)?.message ?? t("Something went wrong."));
    } finally {
      setLooking(false);
    }
  }, [query, identityEnabled, request, notify, t]);

  useEffect(() => {
    void search();
    if (identityEnabled) {
      request<Listing>("/v1/federation/directory/listing").then((value) => {
        setMine(value);
        setDraft({ headline: value.headline, tags: value.capabilities.join(", "),
          availability: value.availability });
        if (value.disclosure) setShown(value.disclosure);
      }).catch(() => setMine(null));
    }
    // Load once; searching is explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identityEnabled]);

  async function save(listed: boolean) {
    try {
      const value = await request<Listing>("/v1/federation/directory/listing", {
        method: "PUT",
        body: JSON.stringify({
          listed,
          headline: draft.headline.trim(),
          capabilities: draft.tags.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
          availability: draft.availability,
          disclosure: shown,
        }),
      });
      setMine(value);
      setEditingListing(false);
      notify(t(listed ? "Listed in the directory" : "Removed from the directory"));
      await search();
    } catch (error) {
      notify((error as Error)?.message ?? t("Something went wrong."));
    }
  }

  const existingDirect =
    directMatch && connections.find((c) => c.peer_workspace === directMatch.federation_id);

  return (
    <section className="lin-list" aria-label={t("Directory")}>
      <div className="lin-group">
        <i className="lamp cyan" />
        {t("Public team directory & lookup")}
        {identityEnabled && (
          <span className="lin-actions" style={{ marginLeft: "auto" }}>
            <span className="flow-aside" style={{ marginRight: 6 }}>
              {mine?.listed ? t("Listed") : t("Unlisted")}
            </span>
            <button
              type="button"
              className="button ghost small"
              onClick={() => setEditingListing(!editingListing)}
            >
              {editingListing ? t("Close") : t("My directory card")}
            </button>
          </span>
        )}
      </div>

      {editingListing && identityEnabled && (
        <div className="fed-listing-drawer">
          <div className="lin-row">
            <input value={draft.headline} maxLength={200} aria-label={t("Headline")}
              style={{ flex: "2 1 220px" }}
              placeholder={t("What you offer, in one line")}
              onChange={(event) => setDraft({ ...draft, headline: event.target.value })} />
            <input value={draft.tags} aria-label={t("Capability tags")}
              style={{ flex: "1 1 160px" }}
              placeholder={t("tags, comma separated")}
              onChange={(event) => setDraft({ ...draft, tags: event.target.value })} />
            <select value={draft.availability} aria-label={t("Availability")}
              onChange={(event) => setDraft({ ...draft, availability: event.target.value })}>
              <option value="open">{t("Taking work")}</option>
              <option value="busy">{t("Busy")}</option>
              <option value="closed">{t("Not taking work")}</option>
            </select>
            <button type="button" className="button primary small" onClick={() => void save(true)}>
              {mine?.listed ? t("Update listing") : t("List this workspace")}
            </button>
            {mine?.listed && (
              <button type="button" className="button ghost small" onClick={() => void save(false)}>
                {t("Unlist")}
              </button>
            )}
          </div>
          <div className="lin-row">
            <span className="lin-title">{t("Show to others")}</span>
            {(Object.keys(DISCLOSURE_LABEL) as (keyof Disclosure)[]).map((key) => (
              <label key={key} className="skills-permission">
                <input type="checkbox" checked={shown[key]}
                  onChange={(event) => setShown({ ...shown, [key]: event.target.checked })} />
                {" "}{t(DISCLOSURE_LABEL[key])}
              </label>
            ))}
          </div>
          <div className="lin-row quiet">
            <span className="lin-title" style={{ fontSize: 12 }}>
              {t("Listing shows your headline, tags and summary figures. It never shows your tasks, chats or who you worked with.")}{" "}
              {t("Hidden figures do not count for ranking. Sanctions and resolved complaints are always shown.")}
            </span>
          </div>
        </div>
      )}

      <form className="lin-row" onSubmit={(event) => { event.preventDefault(); void search(); }}>
        <input value={query} onChange={(event) => setQuery(event.target.value)}
          style={{ flex: 1 }}
          placeholder={t("Search capabilities, keywords, @handle, or fed:workspace:…")}
          aria-label={t("Search the directory")} />
        <button type="submit" className="button primary small" disabled={looking}>
          {t("Search")}
        </button>
        {query && (
          <button
            type="button"
            className="button ghost small"
            onClick={() => {
              setQuery("");
              setDirectMatch(null);
            }}
          >
            {t("Clear")}
          </button>
        )}
      </form>

      {directMatch && (
        <div className="fed-direct-hit">
          <div className="lin-row">
            <i className={`lamp ${directMatch.status === "active" ? "green" : "amber"}`} />
            <span className="lin-title">
              <strong>{directMatch.display_alias ? `@${directMatch.display_alias}` : directMatch.federation_id.slice(0, 24)}</strong>
            </span>
            <code className="federation-id">{directMatch.federation_id}</code>
            <span className="lin-actions">
              {existingDirect ? (
                <span className="flow-aside">{t(existingDirect.state)}</span>
              ) : (
                <button type="button" className="button primary small"
                  onClick={() => onConnect(directMatch.federation_id)}>
                  {t("Ask to connect")}
                </button>
              )}
            </span>
          </div>
          <ReputationPanel fid={directMatch.federation_id} request={request} />
        </div>
      )}

      {cards.length === 0 && !directMatch && (
        <div className="lin-row quiet">
          <span className="lin-title">{t("No listed workspace matches yet.")}</span>
          <span className="flow-aside">
            {t("You can also paste an exact @handle or fed:workspace:… ID above.")}
          </span>
        </div>
      )}

      {cards.map((card) => (
        <div key={card.fid} className="skills-installed">
          <div className="lin-row">
            <span className="lin-title">
              #{card.rank.position} {card.handle ? `@${card.handle}` : card.fid.slice(0, 22)}
              {card.headline && <span className="flow-aside"> · {card.headline}</span>}
            </span>
            <span className="flow-aside">{card.capabilities.join(", ")}</span>
            <button type="button" className="button ghost small"
              onClick={() => setOpen(open === card.fid ? null : card.fid)}>
              {t("Why this place")}
            </button>
            <button type="button" className="button primary small" onClick={() => onConnect(card.fid)}>
              {t("Ask to connect")}
            </button>
          </div>
          {open === card.fid && card.rank.explanation.map((factor) => (
            <div key={factor.factor} className="lin-row quiet">
              <span className="lin-title">{t(FACTOR_LABEL[factor.factor] ?? factor.factor)}</span>
              <span className="flow-aside">
                {typeof factor.weight === "number" ? `${factor.value} × ${factor.weight}`
                  : `× ${factor.value}`} · {factor.why}
              </span>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}
