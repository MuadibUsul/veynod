"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../i18n";
import type {
  ApiRequest,
  BlobAttachment,
  BlobItem,
  DocumentDetail,
  DocumentPage,
  DocumentParts,
  DocumentSummary,
  DocumentVersion,
  DocumentVersionSummary,
} from "../types";
import { normalizeBase, pretty, relativeTime } from "../types";
import {
  awaitsDocumentReview,
  buildFinderIndex,
  cleanSegments,
  formatBytes,
  isTextPreviewable,
  sortFinderEntries,
  type FinderEntry,
  type FinderSmartScope,
  type FinderSortKey,
  type FinderViewMode,
} from "./finder-tree";
import { MarkdownContent } from "./markdown";
import {
  Empty,
  IconCheck,
  IconChevron,
  IconDocuments,
  IconLayers,
  IconLock,
  IconPlus,
  IconSidebar,
  IconUnlock,
  IconX,
  Modal,
  Spinner,
} from "./ui";

const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const VIEW_STORAGE_KEY = "veynod.finder.view";

function verificationTone(status: string): string {
  if (status === "VERIFIED") return "mint";
  if (status === "PENDING_REVIEW") return "amber";
  if (status === "DEPRECATED") return "rose";
  return "slate";
}

function encodeDocPath(docKey: string): string {
  return docKey
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function docUrl(workspaceId: string, docKey: string): string {
  return `/v1/admin/workspaces/${workspaceId}/documents/${encodeDocPath(docKey)}`;
}

function extensionBadge(entry: FinderEntry): { label: string; tone: string } {
  if (entry.kind === "doc") return { label: "MD", tone: "code" };
  const ext = entry.name.includes(".")
    ? entry.name.split(".").pop()?.slice(0, 4).toUpperCase() || "FILE"
    : "BIN";
  if (entry.fileType === "image") return { label: ext, tone: "image" };
  if (entry.fileType === "pdf") return { label: "PDF", tone: "pdf" };
  if (entry.fileType === "archive") return { label: ext, tone: "archive" };
  if (entry.fileType === "code" || entry.fileType === "data") return { label: ext, tone: "code" };
  return { label: ext, tone: "" };
}

function kindLabel(entry: FinderEntry, t: (s: string) => string): string {
  if (entry.kind === "folder") return t("Folder");
  if (entry.kind === "doc") return t("Markdown Document");
  switch (entry.fileType) {
    case "image":
      return t("Image");
    case "pdf":
      return t("PDF Document");
    case "code":
      return t("Source / Text");
    case "data":
      return t("Data File");
    case "archive":
      return t("Archive");
    default:
      return t("Binary File");
  }
}

interface NavLocation {
  scope: FinderSmartScope;
  folderPath: string;
}

interface ContextMenuState {
  x: number;
  y: number;
  entry: FinderEntry | null;
}

export function DocumentsView({
  workspaceId,
  apiBase = "",
  credential = "",
  sessionMode = false,
  documents,
  total,
  namespaceCounts,
  loadingMore,
  onLoadMore,
  selected,
  request,
  onSelect,
  onUpdated,
  onRemoved,
  onRefreshWorkspace,
  notify,
}: {
  workspaceId: string;
  apiBase?: string;
  credential?: string;
  sessionMode?: boolean;
  documents: DocumentSummary[];
  total: number;
  namespaceCounts: Record<string, number>;
  loadingMore: boolean;
  onLoadMore: () => void;
  filters?: {
    namespace: string;
    verificationStatus: string;
    tainted: string;
    updatedAfter: string;
    updatedBefore: string;
    sort: string;
  };
  onFiltersChange?: (next: {
    namespace: string;
    verificationStatus: string;
    tainted: string;
    updatedAfter: string;
    updatedBefore: string;
    sort: string;
  }) => void;
  selected: DocumentDetail | null;
  request: ApiRequest;
  onSelect: (docKey: string) => void;
  onUpdated: (doc: DocumentDetail) => void;
  onRemoved?: (docKey: string) => void;
  onRefreshWorkspace?: () => void;
  notify: (message: string) => void;
}) {
  const { t } = useI18n();

  // Finder chrome & view state
  const [viewMode, setViewMode] = useState<FinderViewMode>("icons");
  const [sortBy, setSortBy] = useState<FinderSortKey>("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [query, setQuery] = useState("");

  // Atomic navigation stack (Back / Forward / Up like macOS Finder & iOS Files)
  const [navState, setNavState] = useState<{ stack: NavLocation[]; index: number }>({
    stack: [{ scope: "all", folderPath: "" }],
    index: 0,
  });
  const lastNavAtRef = useRef(0);
  const currentNav =
    navState.stack[Math.min(Math.max(0, navState.index), navState.stack.length - 1)] ?? {
      scope: "all" as const,
      folderPath: "",
    };

  // Selected entry (folder, doc, or blob)
  const [activeUid, setActiveUid] = useState<string | null>(null);

  // Blobs, archived docs, custom empty folders, and document attachments
  const [blobs, setBlobs] = useState<BlobItem[]>([]);
  const [liveBlobBytes, setLiveBlobBytes] = useState(0);
  const [archivedDocs, setArchivedDocs] = useState<DocumentSummary[]>([]);
  const [virtualFolders, setVirtualFolders] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<BlobAttachment[]>([]);
  const [importTextAsDoc, setImportTextAsDoc] = useState(true);

  // Blob inline preview state (authenticated object URL or decoded text)
  const [blobObjectUrl, setBlobObjectUrl] = useState<string | null>(null);
  const [blobTextContent, setBlobTextContent] = useState<string | null>(null);
  const [blobPreviewBusy, setBlobPreviewBusy] = useState(false);

  // Document editor state
  const [mode, setMode] = useState<"preview" | "edit">("preview");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [frontmatterText, setFrontmatterText] = useState("{}");
  const [humanNote, setHumanNote] = useState("");
  const [lockDoc, setLockDoc] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Modals & overlays
  const [quickLookEntry, setQuickLookEntry] = useState<FinderEntry | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);

  const [showCreateDoc, setShowCreateDoc] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newContent, setNewContent] = useState("# New document\n\n");

  const [showCreateFolder, setShowCreateFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");

  const [showCreateNamespace, setShowCreateNamespace] = useState(false);
  const [newNamespaceSlug, setNewNamespaceSlug] = useState("");
  const [newNamespacePurpose, setNewNamespacePurpose] = useState("");

  const [renameTarget, setRenameTarget] = useState<DocumentSummary | null>(null);
  const [renamePath, setRenamePath] = useState("");

  const [showHistory, setShowHistory] = useState(false);
  const [versions, setVersions] = useState<DocumentVersionSummary[]>([]);
  const [versionPreview, setVersionPreview] = useState<DocumentVersion | null>(null);
  const [versionBusy, setVersionBusy] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);

  const [merged, setMerged] = useState<DocumentParts | null>(null);
  const [mergedBusy, setMergedBusy] = useState(false);

  // Restore persisted Finder view mode & virtual folders
  useEffect(() => {
    try {
      const savedView = window.localStorage.getItem(VIEW_STORAGE_KEY);
      if (savedView === "icons" || savedView === "list" || savedView === "columns") {
        setViewMode(savedView);
      }
    } catch {
      // Ignore storage restrictions.
    }
  }, []);

  useEffect(() => {
    setNavState({ stack: [{ scope: "all", folderPath: "" }], index: 0 });
    setQuery("");
    setActiveUid(null);
    try {
      const raw = window.localStorage.getItem(`veynod.finder.folders.${workspaceId}`);
      setVirtualFolders(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      setVirtualFolders([]);
    }
  }, [workspaceId]);

  const saveVirtualFolders = useCallback(
    (next: string[]) => {
      setVirtualFolders(next);
      try {
        window.localStorage.setItem(
          `veynod.finder.folders.${workspaceId}`,
          JSON.stringify(next),
        );
      } catch {
        // Session memory still holds it.
      }
    },
    [workspaceId],
  );

  const changeViewMode = (next: FinderViewMode) => {
    setViewMode(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Ignore.
    }
  };

  // Load workspace blobs & archived docs
  const loadBlobsAndTrash = useCallback(async () => {
    try {
      const res = await request<{ items: BlobItem[]; live_bytes?: number }>(
        `/v1/admin/workspaces/${workspaceId}/blobs?limit=300`,
      );
      setBlobs(res.items ?? []);
      setLiveBlobBytes(res.live_bytes ?? 0);
    } catch {
      setBlobs([]);
    }
    try {
      const arch = await request<DocumentPage>(
        `/v1/admin/workspaces/${workspaceId}/documents?include_archived=true&limit=200`,
      );
      setArchivedDocs((arch.items ?? []).filter((d) => Boolean(d.archived_at)));
    } catch {
      setArchivedDocs([]);
    }
  }, [request, workspaceId]);

  useEffect(() => {
    void loadBlobsAndTrash();
  }, [loadBlobsAndTrash]);

  // Sync selected document editor fields + load document blob attachments
  useEffect(() => {
    if (!selected) {
      setAttachments([]);
      return;
    }
    setTitle(selected.title);
    setContent(selected.content);
    setFrontmatterText(pretty(selected.frontmatter));
    setHumanNote(selected.human_note ?? "");
    setLockDoc(selected.locked_by_human);
    setMode("preview");
    setError(null);
    setActiveUid(`doc:${selected.id}`);

    void request<{ items?: BlobAttachment[]; attachments?: BlobAttachment[] }>(
      `${docUrl(workspaceId, selected.doc_key)}/blobs`,
    )
      .then((res) => setAttachments(res.items ?? res.attachments ?? []))
      .catch(() => setAttachments([]));
  }, [selected?.id, selected?.doc_key, selected?.version, request, workspaceId]);

  // Build unified virtual file-system tree
  const knownNamespaces = useMemo(() => {
    const names = new Set<string>(Object.keys(namespaceCounts));
    for (const d of documents) {
      if (d.namespace) names.add(d.namespace);
    }
    if (names.size === 0) names.add("default");
    return Array.from(names);
  }, [namespaceCounts, documents]);

  const index = useMemo(
    () =>
      buildFinderIndex({
        documents,
        archivedDocuments: archivedDocs,
        blobs,
        namespaces: knownNamespaces,
        virtualFolders,
      }),
    [documents, archivedDocs, blobs, knownNamespaces, virtualFolders],
  );

  const entryByUid = useMemo(() => {
    const map = new Map<string, FinderEntry>();
    for (const item of [...index.folderEntries, ...index.fileEntries, ...index.trashEntries]) {
      map.set(item.uid, item);
    }
    return map;
  }, [index]);

  const activeEntry = activeUid ? entryByUid.get(activeUid) ?? null : null;

  // Fetch authenticated preview when a binary blob is selected or opened in Quick Look
  const previewTargetBlob =
    (quickLookEntry?.kind === "blob" ? quickLookEntry.blob : null) ??
    (activeEntry?.kind === "blob" ? activeEntry.blob : null);

  useEffect(() => {
    let revokedUrl: string | null = null;
    let cancelled = false;
    setBlobObjectUrl(null);
    setBlobTextContent(null);

    if (!previewTargetBlob || !previewTargetBlob.available || previewTargetBlob.broken) {
      return;
    }

    const canPreviewMedia =
      previewTargetBlob.media_type.startsWith("image/") ||
      previewTargetBlob.media_type === "application/pdf" ||
      /\.(png|jpe?g|gif|webp|svg|pdf)$/i.test(previewTargetBlob.file_name);
    const canPreviewText =
      previewTargetBlob.byte_size <= 512 * 1024 &&
      isTextPreviewable(previewTargetBlob.file_name, previewTargetBlob.media_type);

    if (!canPreviewMedia && !canPreviewText) return;

    const rawPath = sessionMode
      ? `/v1/blobs/${previewTargetBlob.id}?inline=true`
      : `/v1/admin/workspaces/${workspaceId}/blobs/${previewTargetBlob.id}?inline=true`;
    const base = apiBase ? normalizeBase(apiBase) : "";

    setBlobPreviewBusy(true);
    fetch(`${base}${rawPath}`, {
      headers: credential ? { Authorization: `Bearer ${credential}` } : {},
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blobData = await res.blob();
        if (cancelled) return;
        if (canPreviewText && !canPreviewMedia) {
          const text = await blobData.text();
          if (!cancelled) setBlobTextContent(text);
        } else {
          revokedUrl = URL.createObjectURL(blobData);
          setBlobObjectUrl(revokedUrl);
        }
      })
      .catch(() => {
        // Non-fatal: inspector still shows metadata & download button.
      })
      .finally(() => {
        if (!cancelled) setBlobPreviewBusy(false);
      });

    return () => {
      cancelled = true;
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [previewTargetBlob?.id, apiBase, credential, sessionMode, workspaceId]);

  // Navigation helpers (atomic stack + index so history can never drift out of bounds)
  const navigateTo = useCallback((next: NavLocation) => {
    lastNavAtRef.current = Date.now();
    setQuery("");
    setNavState((prev) => {
      const clamped = Math.min(Math.max(0, prev.index), prev.stack.length - 1);
      const sliced = prev.stack.slice(0, clamped + 1);
      const top = sliced[sliced.length - 1];
      if (top && top.scope === next.scope && top.folderPath === next.folderPath) {
        return { stack: sliced, index: sliced.length - 1 };
      }
      const nextStack = [...sliced, next];
      return { stack: nextStack, index: nextStack.length - 1 };
    });
    if (next.folderPath) {
      setActiveUid(`folder:${next.folderPath}`);
    }
    setContextMenu(null);
  }, []);

  const goBack = () => {
    setNavState((prev) =>
      prev.index > 0 ? { ...prev, index: prev.index - 1 } : prev,
    );
  };
  const goForward = () => {
    setNavState((prev) =>
      prev.index < prev.stack.length - 1 ? { ...prev, index: prev.index + 1 } : prev,
    );
  };
  const goUp = useCallback(() => {
    if (!currentNav.folderPath) return;
    const segs = cleanSegments(currentNav.folderPath);
    const parent = segs.slice(0, -1).join("/");
    navigateTo({ scope: "all", folderPath: parent });
  }, [currentNav.folderPath, navigateTo]);

  // Compute displayed entries for current scope / folder / search query
  const displayedEntries = useMemo(() => {
    const needle = query.trim().toLowerCase();
    let pool: FinderEntry[];

    if (needle) {
      const base =
        currentNav.scope === "trash"
          ? index.trashEntries
          : [...index.folderEntries, ...index.fileEntries];
      pool = base.filter((entry) =>
        `${entry.name} ${entry.path} ${entry.author} ${entry.namespace}`
          .toLowerCase()
          .includes(needle),
      );
      return sortFinderEntries(pool, sortBy, sortDir);
    }

    switch (currentNav.scope) {
      case "trash":
        pool = index.trashEntries;
        break;
      case "recents": {
        const cutoff = Date.now() - RECENT_WINDOW_MS;
        pool = index.fileEntries.filter(
          (e) => e.modifiedAt && new Date(e.modifiedAt).getTime() >= cutoff,
        );
        return sortFinderEntries(pool, "modified", "desc");
      }
      case "docs":
        pool = currentNav.folderPath
          ? index.childrenOf(currentNav.folderPath).filter((e) => e.kind !== "blob")
          : index.fileEntries.filter((e) => e.kind === "doc");
        break;
      case "media":
        pool = index.fileEntries.filter((e) => e.kind === "blob");
        break;
      case "tag:verified":
        pool = index.fileEntries.filter((e) => e.doc?.verification_status === "VERIFIED");
        break;
      case "tag:review":
        pool = index.fileEntries.filter((e) => e.doc && awaitsDocumentReview(e.doc));
        break;
      case "tag:tainted":
        pool = index.fileEntries.filter((e) => e.doc?.tainted);
        break;
      case "tag:locked":
        pool = index.fileEntries.filter((e) => e.doc?.locked_by_human);
        break;
      case "all":
      default:
        pool = index.childrenOf(currentNav.folderPath);
        break;
    }

    return sortFinderEntries(pool, sortBy, sortDir);
  }, [currentNav, index, query, sortBy, sortDir]);

  // Miller Columns chain for viewMode === "columns"
  const millerColumns = useMemo(() => {
    if (viewMode !== "columns" || currentNav.scope !== "all" || query.trim()) return null;
    const segs = cleanSegments(currentNav.folderPath);
    const cols: { parentPath: string; selectedPath: string; items: FinderEntry[] }[] = [];

    for (let level = 0; level <= segs.length; level += 1) {
      const parent = segs.slice(0, level).join("/");
      const selectedChild = segs.slice(0, level + 1).join("/");
      const items = sortFinderEntries(index.childrenOf(parent), sortBy, sortDir);
      cols.push({ parentPath: parent, selectedPath: selectedChild, items });
    }
    return cols;
  }, [viewMode, currentNav, query, index, sortBy, sortDir]);

  const reviewCount = useMemo(
    () => documents.filter((d) => awaitsDocumentReview(d)).length,
    [documents],
  );
  const taintedCount = useMemo(
    () => documents.filter((d) => d.tainted && !d.archived_at).length,
    [documents],
  );
  const verifiedCount = useMemo(
    () => documents.filter((d) => d.verification_status === "VERIFIED" && !d.archived_at).length,
    [documents],
  );
  const lockedCount = useMemo(
    () => documents.filter((d) => d.locked_by_human && !d.archived_at).length,
    [documents],
  );

  // Select or open an entry
  const selectEntry = useCallback(
    (entry: FinderEntry) => {
      setActiveUid(entry.uid);
      if (entry.kind === "doc" && entry.doc && !entry.trashed) {
        onSelect(entry.doc.doc_key);
      }
    },
    [onSelect],
  );

  const activateEntry = useCallback(
    (entry: FinderEntry) => {
      setActiveUid(entry.uid);
      if (entry.kind === "folder") {
        navigateTo({ scope: "all", folderPath: entry.path });
        return;
      }
      if (entry.kind === "doc" && entry.doc && !entry.trashed) {
        onSelect(entry.doc.doc_key);
        setInspectorOpen(true);
        return;
      }
      setInspectorOpen(true);
    },
    [navigateTo, onSelect],
  );

  // Close context menu on window click/scroll
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [contextMenu]);

  // Finder keyboard shortcuts (Space -> Quick Look, Cmd/Ctrl+S -> Save in edit mode, Arrows)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput =
        target &&
        (target.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        if (mode === "edit" && selected) {
          event.preventDefault();
          void saveDocument();
        }
        return;
      }

      if (inInput) return;

      if (event.code === "Space" && activeEntry && activeEntry.kind !== "folder") {
        event.preventDefault();
        setQuickLookEntry((current) =>
          current?.uid === activeEntry.uid ? null : activeEntry,
        );
        return;
      }
      if (event.key === "Enter" && activeEntry?.kind === "folder") {
        event.preventDefault();
        navigateTo({ scope: "all", folderPath: activeEntry.path });
        return;
      }
      if (
        (event.key === "Backspace" || ((event.altKey || event.metaKey) && event.key === "ArrowUp")) &&
        currentNav.folderPath
      ) {
        event.preventDefault();
        goUp();
        return;
      }
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && displayedEntries.length > 0) {
        event.preventDefault();
        const idx = displayedEntries.findIndex((e) => e.uid === activeUid);
        const nextIdx =
          event.key === "ArrowDown"
            ? Math.min(displayedEntries.length - 1, idx + 1)
            : Math.max(0, idx <= 0 ? 0 : idx - 1);
        const next = displayedEntries[nextIdx];
        if (next) selectEntry(next);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeEntry, activeUid, displayedEntries, mode, selected]);

  // --------------------------------------------------- Mutations & Actions

  function defaultDocKeyPrefix(): string {
    const segs = cleanSegments(currentNav.folderPath);
    if (segs.length === 0) return "";
    if (segs.length === 1 && segs[0] === "default") return "";
    if (segs[0] === "default") return `${segs.slice(1).join("/")}/`;
    return `${segs.join("/")}/`;
  }

  function openNewDocModal() {
    setNewKey(defaultDocKeyPrefix());
    setNewTitle("");
    setNewContent("# New document\n\n");
    setShowCreateDoc(true);
  }

  async function createDocument() {
    setBusy(true);
    setError(null);
    try {
      const cleanedKey = newKey.trim().replace(/^\/+|\/+$/g, "");
      const result = await request<{ document: DocumentDetail }>(
        `/v1/admin/workspaces/${workspaceId}/documents`,
        {
          method: "POST",
          body: JSON.stringify({
            doc_key: cleanedKey,
            title: newTitle.trim() || undefined,
            content: newContent,
            frontmatter: {},
            expected_version: 0,
          }),
        },
      );
      setShowCreateDoc(false);
      onUpdated(result.document);
      onRefreshWorkspace?.();
      notify(t("Document {doc} created.", { doc: result.document.doc_key }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to create document"));
    } finally {
      setBusy(false);
    }
  }

  function createVirtualFolder() {
    const clean = newFolderName.trim().replace(/^\/+|\/+$/g, "");
    if (!clean) return;
    const base = currentNav.folderPath;
    const full = base ? `${base}/${clean}`.replace(/\/+/g, "/") : clean;
    if (!virtualFolders.includes(full)) {
      saveVirtualFolders([...virtualFolders, full]);
    }
    setNewFolderName("");
    setShowCreateFolder(false);
    navigateTo({ scope: "all", folderPath: full });
    notify(t("Folder {name} ready.", { name: clean }));
  }

  function removeVirtualFolder(folderPath: string) {
    const next = virtualFolders.filter(
      (f) => f !== folderPath && !f.startsWith(`${folderPath}/`),
    );
    saveVirtualFolders(next);
    if (currentNav.folderPath === folderPath || currentNav.folderPath.startsWith(`${folderPath}/`)) {
      const parent = cleanSegments(folderPath).slice(0, -1).join("/");
      navigateTo({ scope: "all", folderPath: parent });
    }
  }

  async function createNamespace() {
    const slug = newNamespaceSlug.trim().toLowerCase();
    if (!slug) return;
    setBusy(true);
    setError(null);
    try {
      await request(`/v1/admin/workspaces/${workspaceId}/namespaces`, {
        method: "POST",
        body: JSON.stringify({
          namespace: slug,
          purpose: newNamespacePurpose.trim() || `Workspace location ${slug}`,
        }),
      });
      setNewNamespaceSlug("");
      setNewNamespacePurpose("");
      setShowCreateNamespace(false);
      onRefreshWorkspace?.();
      navigateTo({ scope: "all", folderPath: slug });
      notify(t("Namespace {name} created.", { name: slug }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
    }
  }

  async function saveDocument() {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const frontmatter = JSON.parse(frontmatterText || "{}");
      if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
        throw new Error(t("Frontmatter must be a JSON object"));
      }
      const result = await request<{ document: DocumentDetail }>(
        docUrl(workspaceId, selected.doc_key),
        {
          method: "PUT",
          body: JSON.stringify({
            title,
            content,
            frontmatter,
            expected_version: selected.version,
            human_note: humanNote || undefined,
            lock: lockDoc,
          }),
        },
      );
      onUpdated(result.document);
      notify(
        t("Document {doc} saved as v{version}.", {
          doc: selected.doc_key,
          version: result.document.version,
        }),
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to save document"));
    } finally {
      setBusy(false);
    }
  }

  async function unlockDocument() {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const result = await request<{ document: DocumentDetail }>(
        docUrl(workspaceId, selected.doc_key),
        {
          method: "PUT",
          body: JSON.stringify({
            expected_version: selected.version,
            unlock: true,
            human_note: humanNote || undefined,
          }),
        },
      );
      onUpdated(result.document);
      notify(t("Document unlocked; agents may write again."));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to unlock document"));
    } finally {
      setBusy(false);
    }
  }

  async function verifyDocument(doc: DocumentSummary | DocumentDetail) {
    setBusy(true);
    setError(null);
    try {
      const result = await request<{ document: DocumentDetail }>(
        `${docUrl(workspaceId, doc.doc_key)}/verify`,
        {
          method: "POST",
          body: JSON.stringify({
            expected_version: doc.version,
            note: humanNote || undefined,
          }),
        },
      );
      onUpdated(result.document);
      notify(t("Document verified against its current content hash."));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to verify document"));
    } finally {
      setBusy(false);
    }
  }

  async function deprecateDocument(doc: DocumentSummary | DocumentDetail) {
    if (!window.confirm(t("Deprecate this document? Agents can still read it explicitly."))) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await request<{ document: DocumentDetail }>(
        `${docUrl(workspaceId, doc.doc_key)}/deprecate`,
        {
          method: "POST",
          body: JSON.stringify({
            expected_version: doc.version,
            note: humanNote || undefined,
          }),
        },
      );
      onUpdated(result.document);
      notify(t("Document deprecated."));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to deprecate document"));
    } finally {
      setBusy(false);
    }
  }

  async function moveEntryToTrash(entry: FinderEntry) {
    setBusy(true);
    setError(null);
    try {
      if (entry.kind === "doc" && entry.doc) {
        await request(`${docUrl(workspaceId, entry.doc.doc_key)}/archive`, {
          method: "POST",
          body: JSON.stringify({ reason: "Moved to Trash from Finder" }),
        });
        onRemoved?.(entry.doc.doc_key);
        await loadBlobsAndTrash();
        onRefreshWorkspace?.();
        notify(t("Moved to Trash."));
      } else if (entry.kind === "blob" && entry.blob) {
        await request(
          `/v1/admin/workspaces/${workspaceId}/blobs/${entry.blob.id}?force=true&reason=${encodeURIComponent("Moved to Trash from Finder")}`,
          { method: "DELETE" },
        );
        await loadBlobsAndTrash();
        notify(t("Moved to Trash."));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
    }
  }

  async function restoreEntryFromTrash(entry: FinderEntry) {
    setBusy(true);
    setError(null);
    try {
      if (entry.kind === "doc" && entry.doc) {
        const res = await request<{ document: DocumentDetail }>(
          `${docUrl(workspaceId, entry.doc.doc_key)}/restore`,
          { method: "POST", body: JSON.stringify({ reason: "Restored from Finder Trash" }) },
        );
        onUpdated(res.document);
        await loadBlobsAndTrash();
        onRefreshWorkspace?.();
        notify(t("Restored from Trash."));
      } else if (entry.kind === "blob" && entry.blob) {
        await request(
          `/v1/admin/workspaces/${workspaceId}/blobs/${entry.blob.id}/restore`,
          { method: "POST" },
        );
        await loadBlobsAndTrash();
        notify(t("Restored from Trash."));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
    }
  }

  async function purgeArchivedDocument(doc: DocumentSummary) {
    if (!window.confirm(`${t("Delete Permanently")} "${doc.doc_key}"?`)) return;
    setBusy(true);
    setError(null);
    try {
      await request(`${docUrl(workspaceId, doc.doc_key)}/purge`, {
        method: "POST",
        body: JSON.stringify({
          reason: "Permanently deleted from Finder Trash",
          confirm: doc.doc_key,
        }),
      });
      await loadBlobsAndTrash();
      onRefreshWorkspace?.();
      setActiveUid(null);
      notify(t("Permanently deleted."));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
    }
  }

  async function submitRenameDocument() {
    if (!renameTarget || !renamePath.trim()) return;
    const targetAlias = renamePath.trim().replace(/^\/+|\/+$/g, "");
    setBusy(true);
    setError(null);
    try {
      const oldKey = renameTarget.doc_key;
      const res = await request<{ document: DocumentDetail }>(
        `${docUrl(workspaceId, oldKey)}/rename`,
        {
          method: "POST",
          body: JSON.stringify({
            new_alias: targetAlias,
            expected_version: renameTarget.version,
          }),
        },
      );
      onRemoved?.(oldKey);
      onUpdated(res.document);
      onRefreshWorkspace?.();
      setRenameTarget(null);
      notify(t("Renamed to {path}.", { path: res.document.doc_key }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
    }
  }

  async function duplicateDocument(doc: DocumentSummary) {
    setBusy(true);
    setError(null);
    try {
      const full =
        selected?.doc_key === doc.doc_key
          ? selected
          : await request<DocumentDetail>(docUrl(workspaceId, doc.doc_key));
      const copyKey = `${doc.doc_key}-copy`;
      const created = await request<{ document: DocumentDetail }>(
        `/v1/admin/workspaces/${workspaceId}/documents`,
        {
          method: "POST",
          body: JSON.stringify({
            doc_key: copyKey,
            title: `${full.title} (Copy)`,
            content: full.content,
            frontmatter: full.frontmatter ?? {},
            expected_version: 0,
          }),
        },
      );
      onUpdated(created.document);
      onRefreshWorkspace?.();
      notify(t("Document {doc} created.", { doc: created.document.doc_key }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to create document"));
    } finally {
      setBusy(false);
    }
  }

  async function downloadEntry(entry: FinderEntry) {
    try {
      if (entry.kind === "doc" && entry.doc) {
        const full =
          selected?.doc_key === entry.doc.doc_key
            ? selected
            : await request<DocumentDetail>(docUrl(workspaceId, entry.doc.doc_key));
        const blob = new Blob([full.content], { type: "text/markdown;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        const leaf = cleanSegments(full.doc_key).pop() || "document";
        anchor.download = leaf.endsWith(".md") ? leaf : `${leaf}.md`;
        anchor.click();
        URL.revokeObjectURL(url);
        return;
      }
      if (entry.kind === "blob" && entry.blob) {
        const rawPath = sessionMode
          ? `/v1/blobs/${entry.blob.id}`
          : `/v1/admin/workspaces/${workspaceId}/blobs/${entry.blob.id}`;
        const base = apiBase ? normalizeBase(apiBase) : "";
        const res = await fetch(`${base}${rawPath}`, {
          headers: credential ? { Authorization: `Bearer ${credential}` } : {},
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.blob();
        const url = URL.createObjectURL(data);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = cleanSegments(entry.blob.file_name).pop() || entry.blob.file_name;
        anchor.click();
        URL.revokeObjectURL(url);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    }
  }

  async function handleUploadFiles(fileList: FileList | File[], attachToSelectedDoc = false) {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setBusy(true);
    setError(null);
    let uploaded = 0;
    const prefix = currentNav.folderPath ? `${currentNav.folderPath}/` : "";

    try {
      for (const file of files) {
        const isMarkdownOrText = /\.(md|markdown|txt)$/i.test(file.name);
        if (!attachToSelectedDoc && importTextAsDoc && isMarkdownOrText && file.size <= 1024 * 1024) {
          const textBody = await file.text();
          const stem = file.name.replace(/\.(md|markdown|txt)$/i, "");
          const keyPrefix = defaultDocKeyPrefix();
          const docKey = `${keyPrefix}${stem}`.replace(/^\/+|\/+$/g, "");
          const created = await request<{ document: DocumentDetail }>(
            `/v1/admin/workspaces/${workspaceId}/documents`,
            {
              method: "POST",
              body: JSON.stringify({
                doc_key: docKey,
                title: stem,
                content: textBody || `# ${stem}\n`,
                frontmatter: { imported_file: file.name },
                expected_version: 0,
              }),
            },
          );
          onUpdated(created.document);
          uploaded += 1;
          continue;
        }

        const targetName = attachToSelectedDoc ? file.name : `${prefix}${file.name}`;
        const media = file.type || "application/octet-stream";
        const createdBlob = await request<BlobItem>(
          `/v1/admin/workspaces/${workspaceId}/blobs?file_name=${encodeURIComponent(targetName)}&media_type=${encodeURIComponent(media)}`,
          {
            method: "POST",
            headers: { "Content-Type": media },
            body: file,
          },
        );
        if (attachToSelectedDoc && selected) {
          await request(`${docUrl(workspaceId, selected.doc_key)}/blobs`, {
            method: "POST",
            body: JSON.stringify({ blob_id: createdBlob.id, file_name: file.name }),
          });
        }
        uploaded += 1;
      }

      await loadBlobsAndTrash();
      onRefreshWorkspace?.();
      if (attachToSelectedDoc && selected) {
        const res = await request<{ items?: BlobAttachment[]; attachments?: BlobAttachment[] }>(
          `${docUrl(workspaceId, selected.doc_key)}/blobs`,
        );
        setAttachments(res.items ?? res.attachments ?? []);
      }
      notify(t("Uploaded {count} file(s).", { count: uploaded }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
    }
  }

  async function detachAttachment(blobId: string) {
    if (!selected) return;
    try {
      await request(`${docUrl(workspaceId, selected.doc_key)}/blobs/${blobId}`, {
        method: "DELETE",
      });
      setAttachments((prev) => prev.filter((item) => item.blob_id !== blobId));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    }
  }

  // History & Multi-part modals
  const partOf =
    selected && typeof selected.frontmatter?.part_of === "string"
      ? (selected.frontmatter.part_of as string)
      : null;

  async function openHistory(docKey: string) {
    setShowHistory(true);
    setVersionBusy(true);
    setVersionError(null);
    setVersionPreview(null);
    try {
      const result = await request<{ versions: DocumentVersionSummary[] }>(
        `${docUrl(workspaceId, docKey)}/versions`,
      );
      setVersions(result.versions);
      if (result.versions.length > 0) {
        const newest = await request<DocumentVersion>(
          `${docUrl(workspaceId, docKey)}/versions/${result.versions[0].version}`,
        );
        setVersionPreview(newest);
      }
    } catch (caught) {
      setVersionError(caught instanceof Error ? caught.message : t("Unable to load history"));
    } finally {
      setVersionBusy(false);
    }
  }

  async function previewVersion(version: number) {
    if (!selected) return;
    setVersionBusy(true);
    try {
      const detail = await request<DocumentVersion>(
        `${docUrl(workspaceId, selected.doc_key)}/versions/${version}`,
      );
      setVersionPreview(detail);
    } catch (caught) {
      setVersionError(caught instanceof Error ? caught.message : t("Unable to load version"));
    } finally {
      setVersionBusy(false);
    }
  }

  async function openMerged() {
    if (!partOf) return;
    setMergedBusy(true);
    setError(null);
    try {
      setMerged(
        await request<DocumentParts>(
          `/v1/admin/workspaces/${workspaceId}/document-parts?part_of=${encodeURIComponent(partOf)}`,
        ),
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to load the parts"));
    } finally {
      setMergedBusy(false);
    }
  }

  // Breadcrumb segments
  const breadcrumbs = useMemo(() => {
    const scopeLabels: Record<FinderSmartScope, string> = {
      all: t("All Files"),
      recents: t("Recents"),
      docs: t("Shared Docs"),
      media: t("Media & Uploads"),
      trash: t("Trash"),
      "tag:verified": t("VERIFIED"),
      "tag:review": t("Needs Review"),
      "tag:tainted": t("Tainted"),
      "tag:locked": t("Human Locked"),
    };
    const rootLabel = scopeLabels[currentNav.scope] ?? t("All Files");
    const segs = cleanSegments(currentNav.folderPath);
    const items: { label: string; nav: NavLocation }[] = [
      { label: rootLabel, nav: { scope: currentNav.scope, folderPath: "" } },
    ];
    segs.forEach((seg, idx) => {
      items.push({
        label: seg,
        nav: { scope: "all", folderPath: segs.slice(0, idx + 1).join("/") },
      });
    });
    return items;
  }, [currentNav, t]);

  const toggleSort = (column: FinderSortKey) => {
    if (sortBy === column) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(column);
      setSortDir(column === "modified" ? "desc" : "asc");
    }
  };

  // Drag & Drop handlers on stage
  const onDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDraggingOver(true);
  };
  const onDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingOver(false);
  };
  const onDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
  };
  const onDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDraggingOver(false);
    if (e.dataTransfer.files?.length) {
      void handleUploadFiles(e.dataTransfer.files, false);
    }
  };

  const openContextMenu = (e: React.MouseEvent, entry: FinderEntry | null) => {
    e.preventDefault();
    e.stopPropagation();
    if (entry) selectEntry(entry);
    const x = Math.min(e.clientX, window.innerWidth - 228);
    const y = Math.min(e.clientY, window.innerHeight - 280);
    setContextMenu({ x, y, entry });
  };

  const bodyClasses = [
    "finder-body",
    !sidebarOpen ? "sidebar-hidden" : "",
    !inspectorOpen ? "no-inspector" : "",
    inspectorOpen && mode === "edit" && selected ? "editing-wide" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className="finder-shell"
      onDragEnter={onDragEnter}
      onDragLeave={onDragLeave}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {/* Hidden file inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files) void handleUploadFiles(e.target.files, false);
          e.target.value = "";
        }}
      />
      <input
        ref={attachInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files) void handleUploadFiles(e.target.files, true);
          e.target.value = "";
        }}
      />

      {/* -------------------- macOS Frosted Top Toolbar -------------------- */}
      <div className="finder-toolbar">
        <div className="finder-toolbar-left">
          <button
            type="button"
            className={`finder-tool-btn${sidebarOpen ? " active" : ""}`}
            onClick={() => setSidebarOpen((open) => !open)}
            title={t("Sidebar")}
            aria-label={t("Sidebar")}
            style={{ padding: "0 8px" }}
          >
            <IconSidebar size={15} />
          </button>

          <div className="finder-nav-btns" role="group" aria-label="History">
            <button
              type="button"
              className="finder-nav-btn"
              onClick={goBack}
              disabled={navState.index <= 0}
              aria-label="Back"
            >
              ‹
            </button>
            <button
              type="button"
              className="finder-nav-btn"
              onClick={goForward}
              disabled={navState.index >= navState.stack.length - 1}
              aria-label="Forward"
            >
              ›
            </button>
            <button
              type="button"
              className="finder-nav-btn"
              onClick={goUp}
              disabled={!currentNav.folderPath}
              title={t("Up one level")}
              aria-label={t("Up one level")}
            >
              ↑
            </button>
          </div>

          <nav className="finder-title-crumbs" aria-label="Breadcrumb">
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <span key={`${crumb.label}-${idx}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  {idx > 0 && <span className="finder-crumb-sep">▸</span>}
                  <button
                    type="button"
                    className={`finder-crumb${isLast ? " current" : ""}`}
                    onClick={() => navigateTo(crumb.nav)}
                  >
                    {crumb.label}
                  </button>
                </span>
              );
            })}
          </nav>
        </div>

        <div className="finder-toolbar-center">
          <div className="finder-view-switch" role="group" aria-label="View mode">
            {(["icons", "list", "columns"] as const).map((v) => (
              <button
                key={v}
                type="button"
                className={`finder-view-btn${viewMode === v ? " active" : ""}`}
                onClick={() => changeViewMode(v)}
              >
                {t(v === "icons" ? "Icons" : v === "list" ? "List" : "Columns")}
              </button>
            ))}
          </div>
        </div>

        <div className="finder-toolbar-right">
          <div className="finder-search-box">
            <span className="finder-search-icon">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
            </span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("Search files & paths")}
              aria-label={t("Search files & paths")}
            />
            {query && (
              <button
                type="button"
                className="finder-search-clear"
                onClick={() => setQuery("")}
                aria-label="Clear"
              >
                ×
              </button>
            )}
          </div>

          <button
            type="button"
            className="finder-tool-btn"
            onClick={() => setShowCreateFolder(true)}
          >
            <IconPlus size={13} /> {t("New Folder")}
          </button>

          <button
            type="button"
            className="finder-tool-btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy}
          >
            ↑ {t("Upload")}
          </button>

          <button
            type="button"
            className="finder-tool-btn primary"
            onClick={openNewDocModal}
          >
            <IconPlus size={13} /> {t("New Doc")}
          </button>

          <button
            type="button"
            className={`finder-tool-btn${inspectorOpen ? " active" : ""}`}
            onClick={() => setInspectorOpen((open) => !open)}
          >
            {t("Inspector")}
          </button>
        </div>
      </div>

      {/* -------------------- Main 3-Pane Finder Body -------------------- */}
      <div className={bodyClasses}>
        {/* 1. Left Sidebar (Favorites / Locations / Tags) */}
        {sidebarOpen && (
          <aside className="finder-sidebar" aria-label={t("Library")}>
            <div className="finder-side-group">
              <div className="finder-side-head">{t("Favorites")}</div>
              {(
                [
                  { scope: "recents" as const, label: t("Recents"), count: undefined },
                  { scope: "all" as const, label: t("All Files"), count: index.fileEntries.length },
                  { scope: "docs" as const, label: t("Shared Docs"), count: documents.filter((d) => !d.archived_at).length },
                  { scope: "media" as const, label: t("Media & Uploads"), count: blobs.filter((b) => !b.broken && b.available).length },
                  { scope: "trash" as const, label: t("Trash"), count: index.trashEntries.length },
                ]
              ).map((item) => {
                const isActive =
                  currentNav.scope === item.scope &&
                  (item.scope !== "all" || currentNav.folderPath === "");
                return (
                  <button
                    key={item.scope}
                    type="button"
                    className={`finder-side-item${isActive ? " active" : ""}`}
                    onClick={() => navigateTo({ scope: item.scope, folderPath: "" })}
                  >
                    <span className="finder-side-icon">
                      {item.scope === "docs" ? <IconDocuments size={14} /> : <IconLayers size={14} />}
                    </span>
                    <span className="finder-side-label">{item.label}</span>
                    {typeof item.count === "number" && item.count > 0 && (
                      <span className="finder-side-count">{item.count}</span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="finder-side-group">
              <div className="finder-side-head">
                <span>{t("Locations")}</span>
                <button
                  type="button"
                  className="finder-side-add"
                  onClick={() => setShowCreateNamespace(true)}
                  title={t("New namespace / location")}
                >
                  <IconPlus size={12} />
                </button>
              </div>
              {index.namespaces.map((ns) => {
                const isActive =
                  currentNav.scope === "all" &&
                  (currentNav.folderPath === ns || currentNav.folderPath.startsWith(`${ns}/`));
                const count =
                  namespaceCounts[ns] ??
                  documents.filter((d) => d.namespace === ns && !d.archived_at).length;
                return (
                  <button
                    key={ns}
                    type="button"
                    className={`finder-side-item${isActive ? " active" : ""}`}
                    onClick={() => navigateTo({ scope: "all", folderPath: ns })}
                  >
                    <span className="finder-side-icon">
                      <IconLayers size={14} />
                    </span>
                    <span className="finder-side-label">{ns}</span>
                    <span className="finder-side-count">{count}</span>
                  </button>
                );
              })}
            </div>

            <div className="finder-side-group">
              <div className="finder-side-head">{t("Tags")}</div>
              <button
                type="button"
                className={`finder-side-item${currentNav.scope === "tag:review" ? " active" : ""}`}
                onClick={() => navigateTo({ scope: "tag:review", folderPath: "" })}
              >
                <span className="finder-tag-dot amber" />
                <span className="finder-side-label">{t("Needs Review")}</span>
                {reviewCount > 0 && <span className="finder-side-count warn">{reviewCount}</span>}
              </button>
              <button
                type="button"
                className={`finder-side-item${currentNav.scope === "tag:verified" ? " active" : ""}`}
                onClick={() => navigateTo({ scope: "tag:verified", folderPath: "" })}
              >
                <span className="finder-tag-dot mint" />
                <span className="finder-side-label">{t("VERIFIED")}</span>
                {verifiedCount > 0 && <span className="finder-side-count">{verifiedCount}</span>}
              </button>
              <button
                type="button"
                className={`finder-side-item${currentNav.scope === "tag:locked" ? " active" : ""}`}
                onClick={() => navigateTo({ scope: "tag:locked", folderPath: "" })}
              >
                <span className="finder-tag-dot cyan" />
                <span className="finder-side-label">{t("Human Locked")}</span>
                {lockedCount > 0 && <span className="finder-side-count">{lockedCount}</span>}
              </button>
              <button
                type="button"
                className={`finder-side-item${currentNav.scope === "tag:tainted" ? " active" : ""}`}
                onClick={() => navigateTo({ scope: "tag:tainted", folderPath: "" })}
              >
                <span className="finder-tag-dot rose" />
                <span className="finder-side-label">{t("Tainted")}</span>
                {taintedCount > 0 && <span className="finder-side-count warn">{taintedCount}</span>}
              </button>
            </div>

            <div className="finder-storage-box">
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>{t("Binary Storage")}</span>
                <strong style={{ color: "var(--ds-text-primary)" }}>
                  {formatBytes(liveBlobBytes)}
                </strong>
              </div>
              <div className="finder-storage-bar">
                <div
                  className="finder-storage-fill"
                  style={{
                    width: `${Math.min(100, Math.max(4, (liveBlobBytes / (100 * 1024 * 1024)) * 100))}%`,
                  }}
                />
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={importTextAsDoc}
                  onChange={(e) => setImportTextAsDoc(e.target.checked)}
                />
                <span>{t("Import .md/.txt as editable blackboard docs")}</span>
              </label>
            </div>
          </aside>
        )}

        {/* 2. Center File Stage (Icons / List / Miller Columns) */}
        <section
          className="finder-stage"
          onContextMenu={(e) => openContextMenu(e, null)}
        >
          {currentNav.scope === "trash" && index.trashEntries.length > 0 && (
            <div className="finder-trash-banner">
              <span>{t("Archived documents and deleted uploads appear here so you can put them back.")}</span>
            </div>
          )}

          {error && (
            <div className="inline-error" style={{ margin: "10px 14px 0" }}>
              {error}
            </div>
          )}

          {millerColumns ? (
            <div className="finder-columns">
              {millerColumns.map((col, colIdx) => (
                <div key={`col-${col.parentPath || "root"}-${colIdx}`} className="finder-column">
                  {col.items.length === 0 ? (
                    <span className="muted" style={{ padding: 10, fontSize: 12 }}>
                      {t("Empty folder")}
                    </span>
                  ) : (
                    col.items.map((entry) => {
                      const isBranchActive =
                        entry.kind === "folder" && col.selectedPath === entry.path;
                      const isLeafActive = activeUid === entry.uid;
                      return (
                        <button
                          key={entry.uid}
                          type="button"
                          className={`finder-col-item${isBranchActive || isLeafActive ? " active" : ""}`}
                          onClick={() => {
                            if (entry.kind === "folder") {
                              setActiveUid(entry.uid);
                              navigateTo({ scope: "all", folderPath: entry.path });
                            } else {
                              activateEntry(entry);
                            }
                          }}
                          onContextMenu={(e) => openContextMenu(e, entry)}
                        >
                          <span className={`finder-row-glyph ${entry.kind}`} />
                          <span className="finder-col-name">{entry.name}</span>
                          {entry.kind === "folder" && <IconChevron size={12} />}
                        </button>
                      );
                    })
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="finder-stage-scroll">
              {displayedEntries.length === 0 ? (
                <Empty
                  title={currentNav.scope === "trash" ? t("Trash is empty") : t("Empty folder")}
                  detail={
                    currentNav.scope === "trash"
                      ? t("Archived documents and deleted uploads appear here so you can put them back.")
                      : t("Drop files here, create a Markdown document, or add a subfolder.")
                  }
                  action={
                    currentNav.scope !== "trash" ? (
                      <div className="empty-actions">
                        <button type="button" className="button primary small" onClick={openNewDocModal}>
                          <IconPlus /> {t("New Doc")}
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          ↑ {t("Upload")}
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          onClick={() => setShowCreateFolder(true)}
                        >
                          <IconPlus /> {t("New Folder")}
                        </button>
                      </div>
                    ) : undefined
                  }
                />
              ) : viewMode === "list" ? (
                <table className="finder-list-table">
                  <thead>
                    <tr>
                      <th onClick={() => toggleSort("name")}>
                        {t("Title")} {sortBy === "name" ? (sortDir === "asc" ? "↑" : "↓") : ""}
                      </th>
                      <th onClick={() => toggleSort("kind")}>
                        {t("Kind")} {sortBy === "kind" ? (sortDir === "asc" ? "↑" : "↓") : ""}
                      </th>
                      <th onClick={() => toggleSort("size")}>
                        {t("Size / Version")} {sortBy === "size" ? (sortDir === "asc" ? "↑" : "↓") : ""}
                      </th>
                      <th onClick={() => toggleSort("modified")}>
                        {t("Modified")} {sortBy === "modified" ? (sortDir === "asc" ? "↑" : "↓") : ""}
                      </th>
                      <th>{t("Author")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedEntries.map((entry) => (
                      <tr
                        key={entry.uid}
                        className={`finder-list-row${activeUid === entry.uid ? " selected" : ""}`}
                        onClick={() => {
                          if (entry.kind === "folder") {
                            if (Date.now() - lastNavAtRef.current < 260) return;
                            activateEntry(entry);
                          } else {
                            selectEntry(entry);
                          }
                        }}
                        onDoubleClick={() => {
                          if (entry.kind !== "folder") activateEntry(entry);
                        }}
                        onContextMenu={(e) => openContextMenu(e, entry)}
                      >
                        <td>
                          <div className="finder-list-name-cell">
                            <span className={`finder-row-glyph ${entry.kind}`} />
                            <span title={entry.path}>{entry.name}</span>
                            {entry.doc?.tainted && (
                              <span className="finder-tag-dot rose" title={t("Tainted provenance")} />
                            )}
                            {entry.doc?.locked_by_human && <IconLock size={11} />}
                          </div>
                        </td>
                        <td>{kindLabel(entry, t)}</td>
                        <td className="mono">
                          {entry.kind === "folder"
                            ? t("{count} items", { count: entry.childCount ?? 0 })
                            : entry.kind === "doc"
                              ? `v${entry.version ?? 1}`
                              : formatBytes(entry.sizeBytes)}
                        </td>
                        <td>{entry.modifiedAt ? relativeTime(entry.modifiedAt) : "—"}</td>
                        <td>{entry.author || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="finder-icon-grid">
                  {displayedEntries.map((entry) => {
                    const badge = extensionBadge(entry);
                    return (
                      <button
                        key={entry.uid}
                        type="button"
                        className={`finder-tile${activeUid === entry.uid ? " selected" : ""}`}
                        onClick={() => {
                          if (entry.kind === "folder") {
                            if (Date.now() - lastNavAtRef.current < 260) return;
                            activateEntry(entry);
                          } else {
                            selectEntry(entry);
                          }
                        }}
                        onDoubleClick={() => {
                          if (entry.kind !== "folder") activateEntry(entry);
                        }}
                        onContextMenu={(e) => openContextMenu(e, entry)}
                      >
                        <span className="finder-tile-visual">
                          {entry.kind === "folder" ? (
                            <span
                              className={`macos-folder${entry.fileType === "namespace" ? " namespace" : ""}`}
                            />
                          ) : (
                            <span className="macos-doc-card">
                              <span className="macos-doc-lines">
                                <i />
                                <i />
                                <i />
                                <i />
                              </span>
                              <span className={`macos-ext-pill ${badge.tone}`}>{badge.label}</span>
                            </span>
                          )}
                          <span className="finder-tile-badges">
                            {entry.doc?.verification_status === "VERIFIED" && (
                              <span className="finder-mini-badge verified" title={t("VERIFIED")}>
                                ✓
                              </span>
                            )}
                            {entry.doc?.tainted && (
                              <span className="finder-mini-badge tainted" title={t("Tainted provenance")}>
                                !
                              </span>
                            )}
                            {entry.doc?.locked_by_human && (
                              <span className="finder-mini-badge locked" title={t("Human Locked")}>
                                🔒
                              </span>
                            )}
                          </span>
                        </span>
                        <span className="finder-tile-name" title={entry.path}>
                          {entry.name}
                        </span>
                        <span className="finder-tile-sub">
                          {entry.kind === "folder"
                            ? t("{count} items", { count: entry.childCount ?? 0 })
                            : entry.kind === "doc"
                              ? `v${entry.version ?? 1} · ${relativeTime(entry.modifiedAt)}`
                              : formatBytes(entry.sizeBytes)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Bottom macOS Status & Pagination Bar */}
          <div className="finder-statusbar">
            <span>
              {t("{count} items", { count: displayedEntries.length })}
              {documents.length < total ? ` · ${t("Loaded {loaded} / {total}", { loaded: documents.length, total })}` : ""}
              {activeEntry && activeEntry.kind !== "folder" ? ` · ${t("Press Space for Quick Look")}` : ""}
            </span>
            {documents.length < total && (
              <button
                type="button"
                className="button ghost small"
                onClick={onLoadMore}
                disabled={loadingMore}
                style={{ height: 22, padding: "0 8px", fontSize: 11 }}
              >
                {loadingMore ? <Spinner /> : null} {t("Load more")}
              </button>
            )}
          </div>
        </section>

        {/* 3. Right Inspector / Live Markdown Editor Pane */}
        {inspectorOpen && (
          <aside className="finder-inspector">
            {!activeEntry && !selected ? (
              <div className="doc-placeholder" style={{ padding: 28, textAlign: "center", margin: "auto" }}>
                <IconDocuments size={30} />
                <h2 style={{ marginTop: 12 }}>{t("Select a document")}</h2>
                <p style={{ maxWidth: 280, margin: "6px auto 0" }}>
                  {t("Shared documents combine structured frontmatter with Markdown, like a machine-readable Notion page.")}
                </p>
              </div>
            ) : activeEntry?.kind === "folder" ? (
              <>
                <div className="finder-inspector-head">
                  <div>
                    <h3 className="finder-inspector-title">{activeEntry.name}</h3>
                    <div className="finder-inspector-path">/{activeEntry.path}</div>
                  </div>
                </div>
                <div className="finder-inspector-body">
                  <div style={{ display: "flex", justifyContent: "center", padding: "18px 0 8px" }}>
                    <span className="macos-folder" style={{ transform: "scale(1.3)" }} />
                  </div>
                  <dl className="finder-meta-grid">
                    <dt>{t("Kind")}</dt>
                    <dd>{t("Folder")}</dd>
                    <dt>{t("Locations")}</dt>
                    <dd>{activeEntry.namespace}</dd>
                    <dt>{t("Size / Version")}</dt>
                    <dd>{t("{count} items", { count: activeEntry.childCount ?? 0 })}</dd>
                    {activeEntry.modifiedAt && (
                      <>
                        <dt>{t("Modified")}</dt>
                        <dd>{relativeTime(activeEntry.modifiedAt)}</dd>
                      </>
                    )}
                  </dl>
                  {currentNav.folderPath !== activeEntry.path ? (
                    <button
                      type="button"
                      className="finder-tool-btn primary"
                      style={{ justifyContent: "center" }}
                      onClick={() => navigateTo({ scope: "all", folderPath: activeEntry.path })}
                    >
                      {t("Open Folder")}
                    </button>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div className="pill" style={{ alignSelf: "flex-start" }}>
                        {t("Current folder")}
                      </div>
                      <button
                        type="button"
                        className="finder-tool-btn primary"
                        style={{ justifyContent: "center" }}
                        onClick={openNewDocModal}
                      >
                        <IconPlus size={13} /> {t("New Doc")}
                      </button>
                      <button
                        type="button"
                        className="finder-tool-btn"
                        style={{ justifyContent: "center" }}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        ↑ {t("Upload")}
                      </button>
                      <button
                        type="button"
                        className="finder-tool-btn"
                        style={{ justifyContent: "center" }}
                        onClick={() => setShowCreateFolder(true)}
                      >
                        <IconPlus size={13} /> {t("New Folder")}
                      </button>
                    </div>
                  )}
                  {virtualFolders.includes(activeEntry.path) && (activeEntry.childCount ?? 0) === 0 && (
                    <button
                      type="button"
                      className="finder-tool-btn"
                      style={{ justifyContent: "center", color: "var(--ds-danger)" }}
                      onClick={() => removeVirtualFolder(activeEntry.path)}
                    >
                      {t("Remove empty folder")}
                    </button>
                  )}
                </div>
              </>
            ) : activeEntry?.kind === "blob" && activeEntry.blob ? (
              <>
                <div className="finder-inspector-head">
                  <div>
                    <h3 className="finder-inspector-title">{activeEntry.name}</h3>
                    <div className="finder-inspector-path">{activeEntry.blob.file_name}</div>
                  </div>
                </div>
                <div className="finder-inspector-actions">
                  {!activeEntry.trashed ? (
                    <>
                      <button
                        type="button"
                        className="finder-tool-btn primary"
                        onClick={() => void downloadEntry(activeEntry)}
                      >
                        ↓ {t("Download")}
                      </button>
                      <button
                        type="button"
                        className="finder-tool-btn"
                        onClick={() => setQuickLookEntry(activeEntry)}
                      >
                        {t("Quick Look")}
                      </button>
                      <button
                        type="button"
                        className="finder-tool-btn"
                        onClick={() => void moveEntryToTrash(activeEntry)}
                        disabled={busy}
                      >
                        {t("Move to Trash")}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="finder-tool-btn primary"
                      onClick={() => void restoreEntryFromTrash(activeEntry)}
                      disabled={busy}
                    >
                      {t("Put Back")}
                    </button>
                  )}
                </div>
                <div className="finder-inspector-body">
                  {blobPreviewBusy ? (
                    <div className="finder-media-preview">
                      <Spinner />
                    </div>
                  ) : blobObjectUrl && activeEntry.fileType === "image" ? (
                    <div className="finder-media-preview">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={blobObjectUrl} alt={activeEntry.name} />
                    </div>
                  ) : blobObjectUrl && activeEntry.fileType === "pdf" ? (
                    <iframe
                      src={blobObjectUrl}
                      title={activeEntry.name}
                      style={{ width: "100%", height: 340, border: 0, borderRadius: 8 }}
                    />
                  ) : blobTextContent !== null ? (
                    <pre className="finder-code-preview">{blobTextContent}</pre>
                  ) : null}

                  <dl className="finder-meta-grid">
                    <dt>{t("Kind")}</dt>
                    <dd>{kindLabel(activeEntry, t)}</dd>
                    <dt>MIME</dt>
                    <dd className="mono">{activeEntry.blob.media_type}</dd>
                    <dt>{t("Size / Version")}</dt>
                    <dd className="mono">{formatBytes(activeEntry.blob.byte_size)}</dd>
                    <dt>{t("Author")}</dt>
                    <dd>{activeEntry.blob.uploader}</dd>
                    <dt>{t("Modified")}</dt>
                    <dd>{relativeTime(activeEntry.blob.created_at)}</dd>
                    <dt>SHA-256</dt>
                    <dd className="mono" title={activeEntry.blob.sha256}>
                      {activeEntry.blob.sha256.slice(0, 16)}…
                    </dd>
                  </dl>
                </div>
              </>
            ) : activeEntry?.trashed && activeEntry.doc ? (
              <>
                <div className="finder-inspector-head">
                  <div>
                    <h3 className="finder-inspector-title">{activeEntry.doc.title}</h3>
                    <div className="finder-inspector-path">{activeEntry.doc.doc_key}</div>
                  </div>
                </div>
                <div className="finder-inspector-actions">
                  <button
                    type="button"
                    className="finder-tool-btn primary"
                    onClick={() => void restoreEntryFromTrash(activeEntry)}
                    disabled={busy}
                  >
                    {t("Put Back")}
                  </button>
                  <button
                    type="button"
                    className="finder-tool-btn"
                    onClick={() => void purgeArchivedDocument(activeEntry.doc!)}
                    disabled={busy}
                  >
                    {t("Delete Permanently")}
                  </button>
                </div>
                <div className="finder-inspector-body">
                  <dl className="finder-meta-grid">
                    <dt>{t("Kind")}</dt>
                    <dd>{t("Markdown Document")}</dd>
                    <dt>{t("Locations")}</dt>
                    <dd>{activeEntry.doc.namespace}</dd>
                    <dt>{t("Size / Version")}</dt>
                    <dd>v{activeEntry.doc.version}</dd>
                    <dt>{t("Modified")}</dt>
                    <dd>{relativeTime(activeEntry.modifiedAt)}</dd>
                  </dl>
                </div>
              </>
            ) : selected ? (
              <>
                <div className="finder-inspector-head">
                  <div style={{ minWidth: 0 }}>
                    <h3 className="finder-inspector-title">
                      {selected.title}{" "}
                      <span
                        className={`doc-status-icon tone-${verificationTone(selected.verification_status)}`}
                        title={`${t(selected.verification_status)} · ${t(selected.trust_level)}`}
                      >
                        {selected.verification_status === "VERIFIED" ? <IconCheck size={11} /> : "?"}
                      </span>
                    </h3>
                    <div className="finder-inspector-path">
                      {selected.namespace} / {selected.doc_key} · v{selected.version} ·{" "}
                      {relativeTime(selected.updated_at)} · {selected.updated_by}
                    </div>
                  </div>
                </div>

                <div className="finder-inspector-actions">
                  <div className="finder-view-switch">
                    <button
                      type="button"
                      className={`finder-view-btn${mode === "preview" ? " active" : ""}`}
                      onClick={() => setMode("preview")}
                    >
                      {t("Preview")}
                    </button>
                    <button
                      type="button"
                      className={`finder-view-btn${mode === "edit" ? " active" : ""}`}
                      onClick={() => setMode("edit")}
                    >
                      {t("Edit")}
                    </button>
                  </div>

                  {mode === "edit" ? (
                    <button
                      type="button"
                      className="finder-tool-btn primary"
                      onClick={() => void saveDocument()}
                      disabled={busy}
                    >
                      {busy ? <Spinner /> : <IconCheck size={13} />} {t("Save human edit")}
                    </button>
                  ) : (
                    <>
                      {selected.verification_status !== "VERIFIED" && (
                        <button
                          type="button"
                          className="finder-tool-btn primary"
                          onClick={() => void verifyDocument(selected)}
                          disabled={busy}
                        >
                          <IconCheck size={13} /> {t("Verify")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="finder-tool-btn"
                        onClick={() => {
                          setRenameTarget(selected);
                          setRenamePath(selected.doc_key);
                        }}
                      >
                        {t("Rename / Move…")}
                      </button>
                      <button
                        type="button"
                        className="finder-tool-btn"
                        onClick={() => void openHistory(selected.doc_key)}
                      >
                        {t("History")}
                      </button>
                      {partOf && (
                        <button
                          type="button"
                          className="finder-tool-btn"
                          onClick={() => void openMerged()}
                          disabled={mergedBusy}
                        >
                          {t("Read all parts")}
                        </button>
                      )}
                      {selected.locked_by_human && (
                        <button
                          type="button"
                          className="finder-tool-btn"
                          onClick={() => void unlockDocument()}
                          disabled={busy}
                        >
                          <IconUnlock size={13} /> {t("Unlock")}
                        </button>
                      )}
                    </>
                  )}
                </div>

                <div className="finder-inspector-body">
                  {selected.tainted && (
                    <div className="pill rose" style={{ alignSelf: "flex-start" }}>
                      {t("Tainted provenance")}
                    </div>
                  )}

                  {mode === "preview" ? (
                    <>
                      {Object.keys(selected.frontmatter ?? {}).length > 0 && (
                        <div className="property-panel">
                          {Object.entries(selected.frontmatter).map(([key, value]) => (
                            <span key={key} className="property-chip">
                              <span>{key}</span>
                              <strong>
                                {typeof value === "string" ? value : JSON.stringify(value)}
                              </strong>
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="finder-attachments">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <span style={{ fontSize: 11.5, color: "var(--ds-text-muted)", fontWeight: 600 }}>
                            {t("Attachments")} ({attachments.length})
                          </span>
                          <button
                            type="button"
                            className="finder-side-add"
                            style={{ width: "auto", padding: "2px 6px", fontSize: 11 }}
                            onClick={() => attachInputRef.current?.click()}
                          >
                            + {t("Attach file")}
                          </button>
                        </div>
                        {attachments.map((att) => (
                          <div key={att.blob_id} className="finder-attachment-chip">
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {att.file_name} ({formatBytes(att.byte_size)})
                            </span>
                            <span style={{ display: "inline-flex", gap: 6, flexShrink: 0 }}>
                              <button
                                type="button"
                                className="finder-side-add"
                                style={{ width: "auto", padding: "2px 6px", fontSize: 11 }}
                                onClick={() =>
                                  void downloadEntry({
                                    uid: `blob:${att.blob_id}`,
                                    kind: "blob",
                                    name: att.file_name,
                                    path: att.file_name,
                                    parentPath: "",
                                    namespace: "uploads",
                                    modifiedAt: att.attached_at,
                                    author: att.attached_by,
                                    sizeBytes: att.byte_size,
                                    fileType: "binary",
                                    blob: {
                                      id: att.blob_id,
                                      sha256: att.sha256,
                                      file_name: att.file_name,
                                      media_type: att.media_type,
                                      byte_size: att.byte_size,
                                      uploader: att.attached_by,
                                      created_at: att.attached_at,
                                      available: att.available,
                                      broken: att.broken,
                                      download_url: att.download_url,
                                    },
                                  })
                                }
                              >
                                ↓
                              </button>
                              <button
                                type="button"
                                className="finder-side-add"
                                style={{ width: "auto", padding: "2px 6px", fontSize: 11 }}
                                onClick={() => void detachAttachment(att.blob_id)}
                                title={t("Detach")}
                              >
                                ×
                              </button>
                            </span>
                          </div>
                        ))}
                      </div>

                      <MarkdownContent content={selected.content} />

                      {selected.human_note && (
                        <div className="human-note">
                          <IconLock size={13} /> {selected.human_note}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="doc-edit-grid">
                      <label className="field">
                        <span>{t("Title")}</span>
                        <input value={title} onChange={(e) => setTitle(e.target.value)} />
                      </label>
                      <label className="field">
                        <span>{t("Frontmatter (JSON properties)")}</span>
                        <textarea
                          rows={5}
                          className="mono-input"
                          value={frontmatterText}
                          onChange={(e) => setFrontmatterText(e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span>{t("Markdown body")}</span>
                        <textarea
                          rows={18}
                          className="mono-input content-input"
                          value={content}
                          onChange={(e) => setContent(e.target.value)}
                        />
                      </label>
                      <div className="doc-edit-foot">
                        <label className="field">
                          <span>{t("Human note (broadcast on save)")}</span>
                          <input value={humanNote} onChange={(e) => setHumanNote(e.target.value)} />
                        </label>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={lockDoc}
                            onChange={(e) => setLockDoc(e.target.checked)}
                          />
                          {t("Lock this document against agent writes")}
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </aside>
        )}
      </div>

      {/* -------------------- Full-Window Drag & Drop Overlay -------------------- */}
      {draggingOver && (
        <div className="finder-dropzone">
          <span className="macos-folder" style={{ transform: "scale(1.35)", marginBottom: 8 }} />
          <strong style={{ fontSize: 16 }}>
            {t("Drop files here to upload into {folder}", {
              folder: currentNav.folderPath || t("All Files"),
            })}
          </strong>
          <span style={{ fontSize: 12.5, color: "var(--ds-text-secondary)" }}>
            {importTextAsDoc
              ? t("Import .md/.txt as editable blackboard docs")
              : t("Media & Uploads")}
          </span>
        </div>
      )}

      {/* -------------------- macOS Frosted Right-Click Context Menu -------------------- */}
      {contextMenu && (
        <div
          className="finder-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.entry ? (
            contextMenu.entry.trashed ? (
              <>
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    const target = contextMenu.entry!;
                    setContextMenu(null);
                    void restoreEntryFromTrash(target);
                  }}
                >
                  <span>{t("Put Back")}</span>
                </button>
                {contextMenu.entry.kind === "doc" && contextMenu.entry.doc && (
                  <button
                    type="button"
                    className="finder-ctx-item danger"
                    onClick={() => {
                      const doc = contextMenu.entry!.doc!;
                      setContextMenu(null);
                      void purgeArchivedDocument(doc);
                    }}
                  >
                    <span>{t("Delete Permanently")}</span>
                  </button>
                )}
              </>
            ) : (
              <>
                {contextMenu.entry.kind !== "folder" && (
                  <button
                    type="button"
                    className="finder-ctx-item"
                    onClick={() => {
                      setQuickLookEntry(contextMenu.entry);
                      setContextMenu(null);
                    }}
                  >
                    <span>{t("Quick Look")}</span>
                    <span className="finder-ctx-kbd">Space</span>
                  </button>
                )}
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    const target = contextMenu.entry!;
                    setContextMenu(null);
                    activateEntry(target);
                    if (target.kind === "doc") setMode("edit");
                  }}
                >
                  <span>{contextMenu.entry.kind === "folder" ? t("Open Folder") : t("Open & Edit")}</span>
                  <span className="finder-ctx-kbd">↵</span>
                </button>
                {contextMenu.entry.kind === "folder" &&
                  virtualFolders.includes(contextMenu.entry.path) &&
                  (contextMenu.entry.childCount ?? 0) === 0 && (
                    <button
                      type="button"
                      className="finder-ctx-item danger"
                      onClick={() => {
                        const target = contextMenu.entry!;
                        setContextMenu(null);
                        removeVirtualFolder(target.path);
                      }}
                    >
                      <span>{t("Remove empty folder")}</span>
                    </button>
                  )}
                {contextMenu.entry.kind === "doc" && contextMenu.entry.doc && (
                  <>
                    <div className="finder-ctx-sep" />
                    <button
                      type="button"
                      className="finder-ctx-item"
                      onClick={() => {
                        const doc = contextMenu.entry!.doc!;
                        setContextMenu(null);
                        setRenameTarget(doc);
                        setRenamePath(doc.doc_key);
                      }}
                    >
                      <span>{t("Rename / Move…")}</span>
                    </button>
                    <button
                      type="button"
                      className="finder-ctx-item"
                      onClick={() => {
                        const doc = contextMenu.entry!.doc!;
                        setContextMenu(null);
                        void duplicateDocument(doc);
                      }}
                    >
                      <span>{t("Duplicate")}</span>
                    </button>
                    {contextMenu.entry.doc.verification_status !== "VERIFIED" && (
                      <button
                        type="button"
                        className="finder-ctx-item"
                        onClick={() => {
                          const doc = contextMenu.entry!.doc!;
                          setContextMenu(null);
                          void verifyDocument(doc);
                        }}
                      >
                        <span>{t("Verify")}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="finder-ctx-item"
                      onClick={() => {
                        const doc = contextMenu.entry!.doc!;
                        setContextMenu(null);
                        void openHistory(doc.doc_key);
                      }}
                    >
                      <span>{t("History")}</span>
                    </button>
                    <button
                      type="button"
                      className="finder-ctx-item"
                      onClick={() => {
                        const doc = contextMenu.entry!.doc!;
                        setContextMenu(null);
                        void deprecateDocument(doc);
                      }}
                    >
                      <span>{t("Deprecate")}</span>
                    </button>
                  </>
                )}
                {contextMenu.entry.kind !== "folder" && (
                  <>
                    <div className="finder-ctx-sep" />
                    <button
                      type="button"
                      className="finder-ctx-item"
                      onClick={() => {
                        const target = contextMenu.entry!;
                        setContextMenu(null);
                        void downloadEntry(target);
                      }}
                    >
                      <span>{t("Download")}</span>
                    </button>
                    <button
                      type="button"
                      className="finder-ctx-item danger"
                      onClick={() => {
                        const target = contextMenu.entry!;
                        setContextMenu(null);
                        void moveEntryToTrash(target);
                      }}
                    >
                      <span>{t("Move to Trash")}</span>
                    </button>
                  </>
                )}
              </>
            )
          ) : (
            <>
              <button
                type="button"
                className="finder-ctx-item"
                onClick={() => {
                  setContextMenu(null);
                  setShowCreateFolder(true);
                }}
              >
                <span>{t("New Folder")}</span>
              </button>
              <button
                type="button"
                className="finder-ctx-item"
                onClick={() => {
                  setContextMenu(null);
                  openNewDocModal();
                }}
              >
                <span>{t("New Doc")}</span>
              </button>
              <button
                type="button"
                className="finder-ctx-item"
                onClick={() => {
                  setContextMenu(null);
                  fileInputRef.current?.click();
                }}
              >
                <span>{t("Upload")}</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* -------------------- macOS Quick Look Modal (Spacebar) -------------------- */}
      {quickLookEntry && (
        <Modal
          title={`${t("Quick Look")} · ${quickLookEntry.name}`}
          subtitle={quickLookEntry.path}
          onClose={() => setQuickLookEntry(null)}
          wide
          footer={
            <>
              <button
                type="button"
                className="button ghost"
                onClick={() => void downloadEntry(quickLookEntry)}
              >
                ↓ {t("Download")}
              </button>
              {quickLookEntry.kind === "doc" && quickLookEntry.doc && (
                <button
                  type="button"
                  className="button primary"
                  onClick={() => {
                    onSelect(quickLookEntry.doc!.doc_key);
                    setInspectorOpen(true);
                    setMode("edit");
                    setQuickLookEntry(null);
                  }}
                >
                  {t("Open & Edit")}
                </button>
              )}
              <button
                type="button"
                className="button ghost"
                onClick={() => setQuickLookEntry(null)}
              >
                {t("Close")}
              </button>
            </>
          }
        >
          {quickLookEntry.kind === "doc" ? (
            selected && selected.doc_key === quickLookEntry.doc?.doc_key ? (
              <MarkdownContent content={selected.content} />
            ) : (
              <Spinner />
            )
          ) : blobPreviewBusy ? (
            <Spinner />
          ) : blobObjectUrl && quickLookEntry.fileType === "image" ? (
            <div className="finder-media-preview" style={{ maxHeight: "65vh" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={blobObjectUrl} alt={quickLookEntry.name} style={{ maxHeight: "60vh" }} />
            </div>
          ) : blobObjectUrl && quickLookEntry.fileType === "pdf" ? (
            <iframe
              src={blobObjectUrl}
              title={quickLookEntry.name}
              style={{ width: "100%", height: "65vh", border: 0, borderRadius: 8 }}
            />
          ) : blobTextContent !== null ? (
            <pre className="finder-code-preview" style={{ maxHeight: "65vh" }}>
              {blobTextContent}
            </pre>
          ) : (
            <dl className="finder-meta-grid">
              <dt>{t("Kind")}</dt>
              <dd>{kindLabel(quickLookEntry, t)}</dd>
              <dt>{t("Size / Version")}</dt>
              <dd>{formatBytes(quickLookEntry.sizeBytes)}</dd>
            </dl>
          )}
        </Modal>
      )}

      {/* -------------------- Create Document Modal -------------------- */}
      {showCreateDoc && (
        <Modal
          title={t("New shared document")}
          subtitle={t("A doc_key is a stable path, e.g. strategy/btc_weekly_plan.")}
          onClose={() => setShowCreateDoc(false)}
          footer={
            <>
              <button type="button" className="button ghost" onClick={() => setShowCreateDoc(false)}>
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => void createDocument()}
                disabled={busy || !newKey.trim() || !newContent.trim()}
              >
                {busy ? <Spinner /> : <IconPlus />} {t("Create document")}
              </button>
            </>
          }
        >
          <label className="field">
            <span>{t("Document key")}</span>
            <input
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder="strategy/q4/roadmap"
              autoFocus
            />
          </label>
          <label className="field">
            <span>{t("Title")}</span>
            <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
          </label>
          <label className="field">
            <span>{t("Markdown body")}</span>
            <textarea
              rows={10}
              className="mono-input content-input"
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
            />
          </label>
        </Modal>
      )}

      {/* -------------------- Create Folder Modal -------------------- */}
      {showCreateFolder && (
        <Modal
          title={t("New Folder")}
          subtitle={currentNav.folderPath ? `/${currentNav.folderPath}/…` : "/default/…"}
          onClose={() => setShowCreateFolder(false)}
          footer={
            <>
              <button
                type="button"
                className="button ghost"
                onClick={() => setShowCreateFolder(false)}
              >
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button primary"
                onClick={createVirtualFolder}
                disabled={!newFolderName.trim()}
              >
                <IconPlus /> {t("Create folder")}
              </button>
            </>
          }
        >
          <label className="field">
            <span>{t("Folder name")}</span>
            <input
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="specs/api-v2"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter" && newFolderName.trim()) createVirtualFolder();
              }}
            />
          </label>
        </Modal>
      )}

      {/* -------------------- Create Namespace / Location Modal -------------------- */}
      {showCreateNamespace && (
        <Modal
          title={t("New namespace / location")}
          subtitle={t("Locations")}
          onClose={() => setShowCreateNamespace(false)}
          footer={
            <>
              <button
                type="button"
                className="button ghost"
                onClick={() => setShowCreateNamespace(false)}
              >
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => void createNamespace()}
                disabled={busy || !newNamespaceSlug.trim()}
              >
                {busy ? <Spinner /> : <IconPlus />} {t("Create")}
              </button>
            </>
          }
        >
          <label className="field">
            <span>{t("Namespace slug")}</span>
            <input
              value={newNamespaceSlug}
              onChange={(e) => setNewNamespaceSlug(e.target.value)}
              placeholder="architecture"
              autoFocus
            />
          </label>
          <label className="field">
            <span>{t("Title")}</span>
            <input
              value={newNamespacePurpose}
              onChange={(e) => setNewNamespacePurpose(e.target.value)}
              placeholder="System specs and ADRs"
            />
          </label>
        </Modal>
      )}

      {/* -------------------- Rename / Move Document Modal -------------------- */}
      {renameTarget && (
        <Modal
          title={t("Rename or move document")}
          subtitle={renameTarget.doc_key}
          onClose={() => setRenameTarget(null)}
          footer={
            <>
              <button
                type="button"
                className="button ghost"
                onClick={() => setRenameTarget(null)}
              >
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => void submitRenameDocument()}
                disabled={busy || !renamePath.trim() || renamePath.trim() === renameTarget.doc_key}
              >
                {busy ? <Spinner /> : <IconCheck />} {t("Save")}
              </button>
            </>
          }
        >
          <label className="field">
            <span>{t("New path (doc_key)")}</span>
            <input
              value={renamePath}
              onChange={(e) => setRenamePath(e.target.value)}
              placeholder="specs/v2/auth"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitRenameDocument();
              }}
            />
          </label>
        </Modal>
      )}

      {/* -------------------- Version History Modal -------------------- */}
      {showHistory && selected && (
        <Modal
          title={t("Version history · {doc}", { doc: selected.doc_key })}
          subtitle={t("Immutable content versions; verification is bound to the current hash.")}
          onClose={() => setShowHistory(false)}
          wide
        >
          {versionError && <div className="inline-error">{versionError}</div>}
          <div className="version-layout">
            <div className="version-list">
              {versions.length === 0 && (
                <span className="muted">{t("No versions recorded.")}</span>
              )}
              {versions.map((version) => (
                <button
                  key={version.version}
                  type="button"
                  className={`version-row ${
                    versionPreview?.version === version.version ? "active" : ""
                  }`}
                  onClick={() => void previewVersion(version.version)}
                >
                  <span className="version-number">v{version.version}</span>
                  <span className="version-main">
                    <span>{version.change_summary ?? t("content change")}</span>
                    <span className="version-meta">
                      {version.author} · {relativeTime(version.created_at)}
                    </span>
                  </span>
                  <span
                    className={`verification-dot tone-${verificationTone(version.verification_status)}`}
                  />
                </button>
              ))}
            </div>
            <div className="version-preview">
              {versionBusy ? (
                <Spinner />
              ) : versionPreview ? (
                <>
                  <div className="version-meta">
                    v{versionPreview.version} · {versionPreview.trust_level} ·{" "}
                    {versionPreview.content_hash.slice(0, 12)}…
                  </div>
                  <MarkdownContent content={versionPreview.content} />
                </>
              ) : (
                <span className="muted">{t("Select a version to inspect.")}</span>
              )}
            </div>
          </div>
        </Modal>
      )}

      {/* -------------------- Multi-part Document Modal -------------------- */}
      {merged && (
        <Modal
          title={merged.part_of}
          subtitle={t("{count} parts read as one, in part_index order.", { count: merged.count })}
          onClose={() => setMerged(null)}
          footer={
            <button type="button" className="button ghost" onClick={() => setMerged(null)}>
              {t("Close")}
            </button>
          }
        >
          {merged.truncated && (
            <div className="inline-note">{t("Too long to show in full; later parts are left out.")}</div>
          )}
          {merged.parts.map((part) => (
            <section key={`${part.namespace}/${part.doc_key}`} className="merged-part">
              <div className="doc-meta">
                <button
                  type="button"
                  className="button ghost small"
                  onClick={() => {
                    setMerged(null);
                    onSelect(part.doc_key);
                  }}
                >
                  {part.title || part.doc_key}
                </button>
                <span>v{part.version}</span>
                {part.tainted && <span className="pill rose">{t("Tainted provenance")}</span>}
              </div>
              <MarkdownContent content={part.content} />
            </section>
          ))}
        </Modal>
      )}
    </div>
  );
}
