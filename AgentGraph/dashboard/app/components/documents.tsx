"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
  EMPTY_FS_STATE,
  FINDER_TAG_COLORS,
  formatBytes,
  isTextPreviewable,
  sortFinderEntries,
  type FinderEntry,
  type FinderSmartScope,
  type FinderSortKey,
  type FinderTagColor,
  type FinderViewMode,
  type ServerFsState,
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
  Modal,
  Spinner,
} from "./ui";

const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const VIEW_STORAGE_KEY = "veynod.finder.view";
const DND_MIME = "application/x-veynod-finder-uids";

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

interface FinderBrowserTab {
  id: string;
  kind: "browser";
  stack: NavLocation[];
  index: number;
}

interface FinderFileTab {
  id: string;
  kind: "file";
  entryUid: string;
  title: string;
}

type FinderTab = FinderBrowserTab | FinderFileTab;

interface ContextMenuState {
  x: number;
  y: number;
  entry: FinderEntry | null;
}

interface ClipboardState {
  mode: "copy" | "cut";
  uids: string[];
}

interface MarqueeBox {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

// Recursive WebKit FileSystemEntry reader for dragging entire desktop folders into the browser
async function readDroppedEntries(dataTransfer: DataTransfer): Promise<{ file: File; relativePath: string }[]> {
  const results: { file: File; relativePath: string }[] = [];
  const items = Array.from(dataTransfer.items || []);
  const webkitEntries = items
    .map((item) =>
      typeof (item as DataTransferItem & { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry === "function"
        ? (item as DataTransferItem & { webkitGetAsEntry: () => FileSystemEntry | null }).webkitGetAsEntry()
        : null,
    )
    .filter((e): e is FileSystemEntry => Boolean(e));

  if (webkitEntries.length === 0) {
    return Array.from(dataTransfer.files || []).map((file) => ({
      file,
      relativePath: file.webkitRelativePath || file.name,
    }));
  }

  async function traverse(entry: FileSystemEntry, prefix: string): Promise<void> {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File>((resolve, reject) => {
        fileEntry.file(resolve, reject);
      });
      results.push({ file, relativePath: prefix ? `${prefix}/${file.name}` : file.name });
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const children: FileSystemEntry[] = [];
      // readEntries returns batches of up to 100 entries until empty
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });
        if (!batch || batch.length === 0) break;
        children.push(...batch);
      }
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      for (const child of children) {
        await traverse(child, nextPrefix);
      }
    }
  }

  for (const entry of webkitEntries) {
    await traverse(entry, "");
  }
  return results;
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

  // Chrome & view mode
  const [viewMode, setViewMode] = useState<FinderViewMode>("icons");
  const [sortBy, setSortBy] = useState<FinderSortKey>("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Right Preview Pane is optional (off by default so Finder has full desktop stage; double-click opens full file tabs!)
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [query, setQuery] = useState("");

  // Finder Tabs (Browser Tabs + Full-Canvas File Tabs)
  const [tabs, setTabs] = useState<FinderTab[]>([
    { id: "tab-root", kind: "browser", stack: [{ scope: "all", folderPath: "" }], index: 0 },
  ]);
  const [activeTabId, setActiveTabId] = useState("tab-root");

  const activeTab = useMemo(
    () => tabs.find((tb) => tb.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId],
  );

  // Active browser tab (even when viewing a file tab, remember the most recent browser tab)
  const activeBrowserTab = useMemo((): FinderBrowserTab => {
    if (activeTab?.kind === "browser") return activeTab;
    const found = tabs.find((tb): tb is FinderBrowserTab => tb.kind === "browser");
    return (
      found ?? {
        id: "tab-root",
        kind: "browser",
        stack: [{ scope: "all", folderPath: "" }],
        index: 0,
      }
    );
  }, [activeTab, tabs]);

  const currentNav: NavLocation = useMemo(() => {
    const idx = Math.min(Math.max(0, activeBrowserTab.index), activeBrowserTab.stack.length - 1);
    return activeBrowserTab.stack[idx] ?? { scope: "all", folderPath: "" };
  }, [activeBrowserTab]);

  // Selection, Tree Expansion, Inline Rename, Clipboard, Drag & Marquee
  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set());
  const [anchorUid, setAnchorUid] = useState<string | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set(["default"]));
  const [renamingUid, setRenamingUid] = useState<string | null>(null);
  const [renamingDraft, setRenamingDraft] = useState("");
  const [clipboard, setClipboard] = useState<ClipboardState | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const springTimerRef = useRef<number | null>(null);
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null);
  const stageScrollRef = useRef<HTMLDivElement>(null);
  const tileRefs = useRef<Map<string, HTMLElement>>(new Map());

  // Server filesystem state, blobs, archived docs, attachments
  const [fsState, setFsState] = useState<ServerFsState>(EMPTY_FS_STATE);
  const [blobs, setBlobs] = useState<BlobItem[]>([]);
  const [liveBlobBytes, setLiveBlobBytes] = useState(0);
  const [archivedDocs, setArchivedDocs] = useState<DocumentSummary[]>([]);
  const [attachments, setAttachments] = useState<BlobAttachment[]>([]);
  const [importTextAsDoc, setImportTextAsDoc] = useState(true);

  // Blob & Media inline preview state
  const [blobObjectUrl, setBlobObjectUrl] = useState<string | null>(null);
  const [blobTextContent, setBlobTextContent] = useState<string | null>(null);
  const [blobPreviewBusy, setBlobPreviewBusy] = useState(false);
  const [imageZoom, setImageZoom] = useState(1);

  // Document editor state (used in Full-Canvas File Tab & Inspector)
  const [docViewMode, setDocViewMode] = useState<"preview" | "split" | "edit">("preview");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [frontmatterText, setFrontmatterText] = useState("{}");
  const [humanNote, setHumanNote] = useState("");
  const [lockDoc, setLockDoc] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Modals & Overlays
  const [quickLookEntry, setQuickLookEntry] = useState<FinderEntry | null>(null);
  const [infoEntry, setInfoEntry] = useState<FinderEntry | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [draggingExternalFiles, setDraggingExternalFiles] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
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

  const [showGoToFolder, setShowGoToFolder] = useState(false);
  const [goToPathDraft, setGoToPathDraft] = useState("");

  const [showHistory, setShowHistory] = useState(false);
  const [versions, setVersions] = useState<DocumentVersionSummary[]>([]);
  const [versionPreview, setVersionPreview] = useState<DocumentVersion | null>(null);
  const [versionBusy, setVersionBusy] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);

  const [merged, setMerged] = useState<DocumentParts | null>(null);
  const [mergedBusy, setMergedBusy] = useState(false);

  // Restore saved view mode
  useEffect(() => {
    try {
      const savedView = window.localStorage.getItem(VIEW_STORAGE_KEY);
      if (savedView === "icons" || savedView === "list" || savedView === "columns") {
        setViewMode(savedView);
      }
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const changeViewMode = (next: FinderViewMode) => {
    setViewMode(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Ignore.
    }
  };

  // Reset state on workspace switch
  useEffect(() => {
    setTabs([
      { id: "tab-root", kind: "browser", stack: [{ scope: "all", folderPath: "" }], index: 0 },
    ]);
    setActiveTabId("tab-root");
    setSelectedUids(new Set());
    setAnchorUid(null);
    setRenamingUid(null);
    setQuery("");
    setError(null);
  }, [workspaceId]);

  // Load server filesystem state, blobs, and archived documents
  const loadFilesystemData = useCallback(async () => {
    try {
      const state = await request<ServerFsState>(
        `/v1/admin/workspaces/${workspaceId}/fs/state`,
      );
      setFsState({
        folders: state.folders ?? {},
        trashed_folders: state.trashed_folders ?? {},
        doc_paths: state.doc_paths ?? {},
        blob_clones: state.blob_clones ?? {},
        tags: state.tags ?? {},
      });

      // One-time migration of any legacy localStorage folders into server filesystem
      try {
        const legacyKey = `veynod.finder.folders.${workspaceId}`;
        const rawLegacy = window.localStorage.getItem(legacyKey);
        if (rawLegacy) {
          const parsed = JSON.parse(rawLegacy) as string[];
          window.localStorage.removeItem(legacyKey);
          for (const folder of parsed) {
            if (folder && !state.folders?.[folder]) {
              await request(`/v1/admin/workspaces/${workspaceId}/fs/mkdir`, {
                method: "POST",
                body: JSON.stringify({ path: folder }),
              });
            }
          }
        }
      } catch {
        // Ignore legacy migration errors.
      }
    } catch {
      setFsState(EMPTY_FS_STATE);
    }

    try {
      const res = await request<{ items: BlobItem[]; live_bytes?: number }>(
        `/v1/admin/workspaces/${workspaceId}/blobs?limit=400`,
      );
      setBlobs(res.items ?? []);
      setLiveBlobBytes(res.live_bytes ?? 0);
    } catch {
      setBlobs([]);
    }

    try {
      const arch = await request<DocumentPage>(
        `/v1/admin/workspaces/${workspaceId}/documents?include_archived=true&limit=250`,
      );
      setArchivedDocs((arch.items ?? []).filter((d) => Boolean(d.archived_at)));
    } catch {
      setArchivedDocs([]);
    }
  }, [request, workspaceId]);

  useEffect(() => {
    void loadFilesystemData();
  }, [loadFilesystemData]);

  // Sync selected document editor fields + load attachments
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
    setError(null);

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
        fsState,
      }),
    [documents, archivedDocs, blobs, knownNamespaces, fsState],
  );

  const entryByUid = useMemo(() => {
    const map = new Map<string, FinderEntry>();
    for (const item of [...index.folderEntries, ...index.fileEntries, ...index.trashEntries]) {
      map.set(item.uid, item);
    }
    return map;
  }, [index]);

  const primarySelectedUid = useMemo(() => {
    if (anchorUid && selectedUids.has(anchorUid)) return anchorUid;
    const first = selectedUids.values().next();
    return first.done ? null : first.value;
  }, [anchorUid, selectedUids]);

  const activeEntry = primarySelectedUid ? entryByUid.get(primarySelectedUid) ?? null : null;
  const activeFileTabEntry =
    activeTab?.kind === "file" ? entryByUid.get(activeTab.entryUid) ?? null : null;

  // Determine which binary blob needs authenticated preview fetching (File Tab, Quick Look, or Preview Pane)
  const previewTargetEntry =
    quickLookEntry ??
    activeFileTabEntry ??
    (inspectorOpen || viewMode === "columns" ? activeEntry : null);
  const previewTargetBlob =
    previewTargetEntry?.kind === "blob" ? previewTargetEntry.blob ?? null : null;

  useEffect(() => {
    let revokedUrl: string | null = null;
    let cancelled = false;
    setBlobObjectUrl(null);
    setBlobTextContent(null);
    setImageZoom(1);

    if (!previewTargetBlob || !previewTargetBlob.available || previewTargetBlob.broken) {
      return;
    }

    const media = (previewTargetBlob.media_type || "").toLowerCase();
    const canPreviewMedia =
      media.startsWith("image/") ||
      media === "application/pdf" ||
      media.startsWith("audio/") ||
      media.startsWith("video/") ||
      /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|pdf|mp3|wav|ogg|m4a|mp4|webm|mov)$/i.test(
        previewTargetBlob.file_name,
      );
    const canPreviewText =
      previewTargetBlob.byte_size <= 1024 * 1024 &&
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
        // Non-fatal: metadata & download still available.
      })
      .finally(() => {
        if (!cancelled) setBlobPreviewBusy(false);
      });

    return () => {
      cancelled = true;
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [previewTargetBlob?.id, apiBase, credential, sessionMode, workspaceId]);

  // ------------------------------------------------ Finder Tab & Folder Navigation

  const navigateTo = useCallback(
    (next: NavLocation, targetTabId?: string) => {
      const cleanFolder = cleanSegments(next.folderPath).join("/");
      const normalized: NavLocation = { scope: next.scope, folderPath: cleanFolder };

      setQuery("");
      setRenamingUid(null);
      setContextMenu(null);

      setTabs((prev) => {
        const browserId =
          targetTabId ??
          (prev.find((tb) => tb.id === activeTabId)?.kind === "browser"
            ? activeTabId
            : prev.find((tb) => tb.kind === "browser")?.id);

        if (!browserId) {
          const newId = `tab-${Date.now()}`;
          setActiveTabId(newId);
          return [...prev, { id: newId, kind: "browser", stack: [normalized], index: 0 }];
        }

        setActiveTabId(browserId);
        return prev.map((tb) => {
          if (tb.id !== browserId || tb.kind !== "browser") return tb;
          const clamped = Math.min(Math.max(0, tb.index), tb.stack.length - 1);
          const sliced = tb.stack.slice(0, clamped + 1);
          const top = sliced[sliced.length - 1];
          if (top && top.scope === normalized.scope && top.folderPath === normalized.folderPath) {
            return { ...tb, stack: sliced, index: sliced.length - 1 };
          }
          const nextStack = [...sliced, normalized];
          return { ...tb, stack: nextStack, index: nextStack.length - 1 };
        });
      });

      if (cleanFolder) {
        setSelectedUids(new Set([`folder:${cleanFolder}`]));
        setAnchorUid(`folder:${cleanFolder}`);
      } else {
        setSelectedUids(new Set());
        setAnchorUid(null);
      }
    },
    [activeTabId],
  );

  const openFolderInNewTab = useCallback((folderPath: string, scope: FinderSmartScope = "all") => {
    const cleanFolder = cleanSegments(folderPath).join("/");
    const newId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setTabs((prev) => [
      ...prev,
      { id: newId, kind: "browser", stack: [{ scope, folderPath: cleanFolder }], index: 0 },
    ]);
    setActiveTabId(newId);
    setContextMenu(null);
  }, []);

  const openFileInTab = useCallback(
    (entry: FinderEntry, editImmediately = false) => {
      if (entry.kind === "doc" && entry.doc && !entry.trashed) {
        onSelect(entry.doc.doc_key);
        setDocViewMode(editImmediately ? "split" : "preview");
      }
      setTabs((prev) => {
        const existing = prev.find(
          (tb): tb is FinderFileTab => tb.kind === "file" && tb.entryUid === entry.uid,
        );
        if (existing) {
          setActiveTabId(existing.id);
          return prev;
        }
        const newId = `file-${entry.uid}`;
        setActiveTabId(newId);
        return [...prev, { id: newId, kind: "file", entryUid: entry.uid, title: entry.name }];
      });
    },
    [onSelect],
  );

  const closeTab = useCallback(
    (tabId: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      setTabs((prev) => {
        const remaining = prev.filter((tb) => tb.id !== tabId);
        const hasBrowser = remaining.some((tb) => tb.kind === "browser");
        const nextTabs: FinderTab[] = hasBrowser
          ? remaining
          : [
              {
                id: "tab-root",
                kind: "browser",
                stack: [{ scope: "all", folderPath: "" }],
                index: 0,
              },
              ...remaining,
            ];
        if (activeTabId === tabId) {
          setActiveTabId(nextTabs[nextTabs.length - 1].id);
        }
        return nextTabs;
      });
    },
    [activeTabId],
  );

  const goBack = () => {
    setTabs((prev) =>
      prev.map((tb) =>
        tb.id === activeBrowserTab.id && tb.kind === "browser" && tb.index > 0
          ? { ...tb, index: tb.index - 1 }
          : tb,
      ),
    );
    if (activeTab?.kind === "file") setActiveTabId(activeBrowserTab.id);
  };

  const goForward = () => {
    setTabs((prev) =>
      prev.map((tb) =>
        tb.id === activeBrowserTab.id &&
        tb.kind === "browser" &&
        tb.index < tb.stack.length - 1
          ? { ...tb, index: tb.index + 1 }
          : tb,
      ),
    );
    if (activeTab?.kind === "file") setActiveTabId(activeBrowserTab.id);
  };

  const goUp = useCallback(() => {
    if (!currentNav.folderPath) return;
    const segs = cleanSegments(currentNav.folderPath);
    navigateTo({ scope: "all", folderPath: segs.slice(0, -1).join("/") });
  }, [currentNav.folderPath, navigateTo]);

  // ----------------------------------------- Displayed Entries & Tree Flattening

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

    if (currentNav.scope.startsWith("color:")) {
      const color = currentNav.scope.slice("color:".length) as FinderTagColor;
      pool = [...index.folderEntries, ...index.fileEntries].filter((e) =>
        e.colorTags.includes(color),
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
          : index.childrenOf("").filter((e) => e.kind === "folder" || e.kind === "doc");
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

  // Expandable Nested Tree Rows for List View (macOS Finder disclosure triangles)
  const listTreeRows = useMemo(() => {
    const canTree =
      (currentNav.scope === "all" || currentNav.scope === "docs") && !query.trim();
    if (!canTree) {
      return displayedEntries.map((entry) => ({ entry, depth: 0 }));
    }

    const rows: { entry: FinderEntry; depth: number }[] = [];
    const walk = (items: FinderEntry[], depth: number) => {
      for (const item of items) {
        if (currentNav.scope === "docs" && item.kind === "blob") continue;
        rows.push({ entry: item, depth });
        if (item.kind === "folder" && expandedFolders.has(item.path) && depth < 10) {
          const children = sortFinderEntries(index.childrenOf(item.path), sortBy, sortDir);
          walk(children, depth + 1);
        }
      }
    };
    walk(displayedEntries, 0);
    return rows;
  }, [currentNav.scope, displayedEntries, expandedFolders, index, query, sortBy, sortDir]);

  // Miller Columns chain (works in "all" and "docs" scopes)
  const millerColumns = useMemo(() => {
    if (
      viewMode !== "columns" ||
      (currentNav.scope !== "all" && currentNav.scope !== "docs") ||
      query.trim()
    ) {
      return null;
    }
    const segs = cleanSegments(currentNav.folderPath);
    const cols: { parentPath: string; selectedPath: string; items: FinderEntry[] }[] = [];

    for (let level = 0; level <= segs.length; level += 1) {
      const parent = segs.slice(0, level).join("/");
      const selectedChild = segs.slice(0, level + 1).join("/");
      let items = sortFinderEntries(index.childrenOf(parent), sortBy, sortDir);
      if (currentNav.scope === "docs") {
        items = items.filter((e) => e.kind !== "blob");
      }
      cols.push({ parentPath: parent, selectedPath: selectedChild, items });
    }
    return cols;
  }, [viewMode, currentNav, query, index, sortBy, sortDir]);

  // ----------------------------------------- Selection & Activation Mechanics

  const visibleOrder = useMemo(
    () =>
      viewMode === "list" ? listTreeRows.map((r) => r.entry) : displayedEntries,
    [viewMode, listTreeRows, displayedEntries],
  );

  const handleSelectClick = useCallback(
    (entry: FinderEntry, e?: React.MouseEvent) => {
      const isToggle = Boolean(e?.metaKey || e?.ctrlKey);
      const isRange = Boolean(e?.shiftKey);

      if (isRange && anchorUid) {
        const aIdx = visibleOrder.findIndex((item) => item.uid === anchorUid);
        const bIdx = visibleOrder.findIndex((item) => item.uid === entry.uid);
        if (aIdx !== -1 && bIdx !== -1) {
          const [lo, hi] = aIdx < bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
          const rangeSet = new Set<string>(isToggle ? Array.from(selectedUids) : []);
          for (let i = lo; i <= hi; i += 1) {
            rangeSet.add(visibleOrder[i].uid);
          }
          setSelectedUids(rangeSet);
          return;
        }
      }

      if (isToggle) {
        setSelectedUids((prev) => {
          const next = new Set(prev);
          if (next.has(entry.uid)) next.delete(entry.uid);
          else next.add(entry.uid);
          return next;
        });
        setAnchorUid(entry.uid);
      } else {
        setSelectedUids(new Set([entry.uid]));
        setAnchorUid(entry.uid);
      }

      if (entry.kind === "doc" && entry.doc && !entry.trashed) {
        onSelect(entry.doc.doc_key);
      }
    },
    [anchorUid, onSelect, selectedUids, visibleOrder],
  );

  const activateEntry = useCallback(
    (entry: FinderEntry) => {
      if (entry.trashed) {
        setInfoEntry(entry);
        return;
      }
      if (entry.kind === "folder") {
        navigateTo({ scope: "all", folderPath: entry.path });
        return;
      }
      openFileInTab(entry, false);
    },
    [navigateTo, openFileInTab],
  );

  // Start inline rename (macOS Finder Enter key)
  const startInlineRename = useCallback((entry: FinderEntry) => {
    if (entry.trashed) return;
    if (entry.kind === "folder" && entry.fileType === "namespace" && !entry.parentPath) {
      // Top-level system namespace slug should stay stable unless subfolders are renamed; still allow creating subfolders.
      if (entry.path === "default" || entry.path === "uploads") return;
    }
    setRenamingUid(entry.uid);
    const editableName =
      entry.kind === "doc" ? entry.name.replace(/\.md$/i, "") : entry.name;
    setRenamingDraft(editableName);
  }, []);

  // ----------------------------------------- Rubber-Band Marquee Drag Selection

  const onStageMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || viewMode !== "icons") return;
    const target = e.target as HTMLElement;
    if (
      target.closest(".finder-tile") ||
      target.closest("button") ||
      target.closest("input")
    ) {
      return;
    }
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
      setSelectedUids(new Set());
      setAnchorUid(null);
      setRenamingUid(null);
    }
    const startX = e.clientX;
    const startY = e.clientY;
    setMarquee({ startX, startY, curX: startX, curY: startY });

    const onMove = (ev: MouseEvent) => {
      const box = { startX, startY, curX: ev.clientX, curY: ev.clientY };
      setMarquee(box);
      const left = Math.min(box.startX, box.curX);
      const right = Math.max(box.startX, box.curX);
      const top = Math.min(box.startY, box.curY);
      const bottom = Math.max(box.startY, box.curY);
      if (right - left < 4 && bottom - top < 4) return;

      const hits = new Set<string>();
      tileRefs.current.forEach((el, uid) => {
        const rect = el.getBoundingClientRect();
        const intersects =
          rect.left < right &&
          rect.right > left &&
          rect.top < bottom &&
          rect.bottom > top;
        if (intersects) hits.add(uid);
      });
      setSelectedUids(hits);
    };

    const onUp = () => {
      setMarquee(null);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // ----------------------------------------- Server-Backed File System Actions

  const applyServerState = (next?: ServerFsState) => {
    if (!next) return;
    setFsState({
      folders: next.folders ?? {},
      trashed_folders: next.trashed_folders ?? {},
      doc_paths: next.doc_paths ?? {},
      blob_clones: next.blob_clones ?? {},
      tags: next.tags ?? {},
    });
  };

  async function commitInlineRename(entry: FinderEntry) {
    const rawNew = renamingDraft.trim().replace(/[\\/]+/g, "-");
    setRenamingUid(null);
    if (!rawNew) return;
    const currentComparable =
      entry.kind === "doc" ? entry.name.replace(/\.md$/i, "") : entry.name;
    if (rawNew === currentComparable || rawNew === entry.name) return;

    const destPath = entry.parentPath ? `${entry.parentPath}/${rawNew}` : rawNew;
    setBusy(true);
    setError(null);
    try {
      const res = await request<{ moved: number; state: ServerFsState }>(
        `/v1/admin/workspaces/${workspaceId}/fs/move`,
        {
          method: "POST",
          body: JSON.stringify({ moves: [{ uid: entry.uid, dest_path: destPath }] }),
        },
      );
      applyServerState(res.state);
      await loadFilesystemData();
      onRefreshWorkspace?.();
      notify(t("Renamed to {path}.", { path: destPath }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
    }
  }

  const moveEntriesIntoFolder = useCallback(
    async (uids: string[], targetFolderPath: string) => {
      const destFolder = cleanSegments(targetFolderPath).join("/");
      const moves: { uid: string; dest_path: string }[] = [];

      for (const uid of uids) {
        const item = entryByUid.get(uid);
        if (!item || item.trashed) continue;
        const leaf =
          item.kind === "doc" ? item.name.replace(/\.md$/i, "") : item.name;
        const destPath = destFolder ? `${destFolder}/${leaf}` : leaf;
        if (destPath === item.path) continue;
        if (item.kind === "folder" && (destPath === item.path || destPath.startsWith(`${item.path}/`))) {
          continue;
        }
        moves.push({ uid: item.uid, dest_path: destPath });
      }

      if (moves.length === 0) return;
      setBusy(true);
      setError(null);
      try {
        const res = await request<{ moved: number; state: ServerFsState }>(
          `/v1/admin/workspaces/${workspaceId}/fs/move`,
          {
            method: "POST",
            body: JSON.stringify({ moves }),
          },
        );
        applyServerState(res.state);
        await loadFilesystemData();
        onRefreshWorkspace?.();
        notify(t("Moved {count} item(s).", { count: moves.length }));
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
      } finally {
        setBusy(false);
      }
    },
    [entryByUid, loadFilesystemData, notify, onRefreshWorkspace, request, t, workspaceId],
  );

  const pasteIntoFolder = useCallback(
    async (targetFolderPath: string) => {
      if (!clipboard || clipboard.uids.length === 0) return;
      const destFolder = cleanSegments(targetFolderPath).join("/");

      if (clipboard.mode === "cut") {
        await moveEntriesIntoFolder(clipboard.uids, destFolder);
        setClipboard(null);
        return;
      }

      const copies: { uid: string; dest_path: string }[] = [];
      const existingPaths = new Set(
        [...index.folderEntries, ...index.fileEntries].map((e) => e.path),
      );

      for (const uid of clipboard.uids) {
        const item = entryByUid.get(uid);
        if (!item) continue;
        const rawLeaf =
          item.kind === "doc" ? item.name.replace(/\.md$/i, "") : item.name;
        let destPath = destFolder ? `${destFolder}/${rawLeaf}` : rawLeaf;
        if (existingPaths.has(destPath)) {
          if (item.kind === "blob" && rawLeaf.includes(".")) {
            const dot = rawLeaf.lastIndexOf(".");
            const stem = rawLeaf.slice(0, dot);
            const ext = rawLeaf.slice(dot);
            destPath = destFolder ? `${destFolder}/${stem}-copy${ext}` : `${stem}-copy${ext}`;
          } else {
            destPath = `${destPath}-copy`;
          }
        }
        copies.push({ uid: item.uid, dest_path: destPath });
      }

      if (copies.length === 0) return;
      setBusy(true);
      setError(null);
      try {
        const res = await request<{ copied: number; state: ServerFsState }>(
          `/v1/admin/workspaces/${workspaceId}/fs/copy`,
          {
            method: "POST",
            body: JSON.stringify({ copies }),
          },
        );
        applyServerState(res.state);
        await loadFilesystemData();
        onRefreshWorkspace?.();
        notify(t("Pasted {count} item(s).", { count: copies.length }));
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
      } finally {
        setBusy(false);
      }
    },
    [
      clipboard,
      entryByUid,
      index.fileEntries,
      index.folderEntries,
      loadFilesystemData,
      moveEntriesIntoFolder,
      notify,
      onRefreshWorkspace,
      request,
      t,
      workspaceId,
    ],
  );

  const duplicateEntries = useCallback(
    async (uids: string[]) => {
      const copies: { uid: string; dest_path: string }[] = [];
      for (const uid of uids) {
        const item = entryByUid.get(uid);
        if (!item || item.trashed) continue;
        const rawLeaf =
          item.kind === "doc" ? item.name.replace(/\.md$/i, "") : item.name;
        let copyLeaf = `${rawLeaf}-copy`;
        if (item.kind === "blob" && rawLeaf.includes(".")) {
          const dot = rawLeaf.lastIndexOf(".");
          copyLeaf = `${rawLeaf.slice(0, dot)}-copy${rawLeaf.slice(dot)}`;
        }
        const destPath = item.parentPath ? `${item.parentPath}/${copyLeaf}` : copyLeaf;
        copies.push({ uid: item.uid, dest_path: destPath });
      }
      if (copies.length === 0) return;
      setBusy(true);
      setError(null);
      try {
        const res = await request<{ copied: number; state: ServerFsState }>(
          `/v1/admin/workspaces/${workspaceId}/fs/copy`,
          { method: "POST", body: JSON.stringify({ copies }) },
        );
        applyServerState(res.state);
        await loadFilesystemData();
        onRefreshWorkspace?.();
        notify(t("Pasted {count} item(s).", { count: copies.length }));
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
      } finally {
        setBusy(false);
      }
    },
    [entryByUid, loadFilesystemData, notify, onRefreshWorkspace, request, t, workspaceId],
  );

  const moveEntriesToTrash = useCallback(
    async (uids: string[]) => {
      const cleanUids = uids.filter((u) => {
        const it = entryByUid.get(u);
        return it && !it.trashed && it.path !== "default";
      });
      if (cleanUids.length === 0) return;
      setBusy(true);
      setError(null);
      try {
        const res = await request<{ trashed: number; state: ServerFsState }>(
          `/v1/admin/workspaces/${workspaceId}/fs/trash`,
          { method: "POST", body: JSON.stringify({ uids: cleanUids }) },
        );
        applyServerState(res.state);
        for (const u of cleanUids) {
          const item = entryByUid.get(u);
          if (item?.doc) onRemoved?.(item.doc.doc_key);
        }
        setSelectedUids(new Set());
        await loadFilesystemData();
        onRefreshWorkspace?.();
        notify(t("Moved to Trash."));
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
      } finally {
        setBusy(false);
      }
    },
    [entryByUid, loadFilesystemData, notify, onRefreshWorkspace, onRemoved, request, t, workspaceId],
  );

  const restoreEntriesFromTrash = useCallback(
    async (uids: string[]) => {
      if (uids.length === 0) return;
      setBusy(true);
      setError(null);
      try {
        const res = await request<{ restored: number; state: ServerFsState }>(
          `/v1/admin/workspaces/${workspaceId}/fs/restore`,
          { method: "POST", body: JSON.stringify({ uids }) },
        );
        applyServerState(res.state);
        await loadFilesystemData();
        onRefreshWorkspace?.();
        notify(t("Restored from Trash."));
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
      } finally {
        setBusy(false);
      }
    },
    [loadFilesystemData, notify, onRefreshWorkspace, request, t, workspaceId],
  );

  async function handleEmptyTrash() {
    if (!window.confirm(t("Empty the Trash permanently?"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await request<{ purged: number; state: ServerFsState }>(
        `/v1/admin/workspaces/${workspaceId}/fs/empty-trash`,
        { method: "POST" },
      );
      applyServerState(res.state);
      await loadFilesystemData();
      onRefreshWorkspace?.();
      notify(t("Trash emptied."));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
    }
  }

  async function toggleTagColor(entry: FinderEntry, color: FinderTagColor) {
    const canonicalUid = entry.uid.replace(/^trash-/, "");
    const nextColors = entry.colorTags.includes(color)
      ? entry.colorTags.filter((c) => c !== color)
      : [...entry.colorTags, color];
    try {
      const res = await request<{ state: ServerFsState }>(
        `/v1/admin/workspaces/${workspaceId}/fs/tag`,
        {
          method: "POST",
          body: JSON.stringify({ uid: canonicalUid, colors: nextColors }),
        },
      );
      applyServerState(res.state);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    }
  }

  async function downloadAsZip(uids: string[]) {
    if (uids.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const rawPath = sessionMode
        ? "/v1/fs/zip"
        : `/v1/admin/workspaces/${workspaceId}/fs/zip`;
      const base = apiBase ? normalizeBase(apiBase) : "";
      const res = await fetch(`${base}${rawPath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
        },
        body: JSON.stringify({ uids, base_folder: currentNav.folderPath }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.blob();
      const disp = res.headers.get("Content-Disposition") || "";
      const match = disp.match(/filename\*=UTF-8''([^;]+)/i);
      const fileName = match ? decodeURIComponent(match[1]) : "veynod-files.zip";
      const url = URL.createObjectURL(data);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
    }
  }

  // ----------------------------------------- Internal Item Drag & Spring-Loaded Drop

  const onItemDragStart = (e: React.DragEvent, entry: FinderEntry) => {
    if (entry.trashed || renamingUid === entry.uid) {
      e.preventDefault();
      return;
    }
    const dragged = selectedUids.has(entry.uid)
      ? Array.from(selectedUids)
      : [entry.uid];
    if (!selectedUids.has(entry.uid)) {
      setSelectedUids(new Set([entry.uid]));
      setAnchorUid(entry.uid);
    }
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(DND_MIME, JSON.stringify(dragged));
    e.dataTransfer.setData("text/plain", entry.path);
  };

  const clearSpringTimer = () => {
    if (springTimerRef.current !== null) {
      window.clearTimeout(springTimerRef.current);
      springTimerRef.current = null;
    }
  };

  const makeFolderDropHandlers = (
    targetKey: string,
    targetFolderPath: string,
    springOpen = true,
  ) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DND_MIME)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      if (dropTargetKey !== targetKey) {
        setDropTargetKey(targetKey);
        clearSpringTimer();
        if (springOpen && targetFolderPath !== currentNav.folderPath) {
          springTimerRef.current = window.setTimeout(() => {
            navigateTo({ scope: "all", folderPath: targetFolderPath });
            setDropTargetKey(null);
          }, 680);
        }
      }
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DND_MIME)) return;
      e.stopPropagation();
      if (dropTargetKey === targetKey) {
        setDropTargetKey(null);
        clearSpringTimer();
      }
    },
    onDrop: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DND_MIME)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropTargetKey(null);
      clearSpringTimer();
      try {
        const uids = JSON.parse(e.dataTransfer.getData(DND_MIME)) as string[];
        if (targetKey === "sidebar:trash") {
          void moveEntriesToTrash(uids);
        } else {
          void moveEntriesIntoFolder(uids, targetFolderPath);
        }
      } catch {
        // Ignore malformed payload.
      }
    },
  });

  // ----------------------------------------- Create Folder / Doc / Upload (incl. Folders)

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
      const rawInput = newKey.trim().replace(/^\/+|\/+$/g, "");
      const desiredFullPath = rawInput.includes("/")
        ? currentNav.folderPath.startsWith("default") && !rawInput.startsWith("default/")
          ? `default/${rawInput}`
          : rawInput
        : `${currentNav.folderPath || "default"}/${rawInput}`;
      // Build safe ASCII doc_key for backend while preserving Unicode virtual path if needed
      const asciiKey = rawInput
        .replace(/\.(md|markdown)$/i, "")
        .split("/")
        .map((seg) => {
          const s = seg.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[._-]+|[._-]+$/g, "");
          return s && /^[a-z0-9]/.test(s) ? s.slice(0, 63) : `doc-${Math.random().toString(36).slice(2, 7)}`;
        })
        .slice(0, 8)
        .join("/");

      const result = await request<{ document: DocumentDetail }>(
        `/v1/admin/workspaces/${workspaceId}/documents`,
        {
          method: "POST",
          body: JSON.stringify({
            doc_key: asciiKey,
            title: newTitle.trim() || rawInput.split("/").pop() || undefined,
            content: newContent,
            frontmatter: {},
            expected_version: 0,
          }),
        },
      );

      // If the user used Chinese/mixed-case folder or file names, bind exact Finder path
      const cleanRawSegs = cleanSegments(desiredFullPath.replace(/\.(md|markdown)$/i, ""));
      const needsVirtualPath = cleanRawSegs.some((s) => !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(s));
      if (needsVirtualPath) {
        const mv = await request<{ state: ServerFsState }>(
          `/v1/admin/workspaces/${workspaceId}/fs/move`,
          {
            method: "POST",
            body: JSON.stringify({
              moves: [{ uid: `doc:${result.document.id}`, dest_path: cleanRawSegs.join("/") }],
            }),
          },
        );
        applyServerState(mv.state);
      }

      setShowCreateDoc(false);
      onUpdated(result.document);
      onRefreshWorkspace?.();
      openFileInTab(
        {
          uid: `doc:${result.document.id}`,
          kind: "doc",
          name: `${result.document.title || asciiKey}.md`,
          path: cleanRawSegs.join("/"),
          parentPath: cleanRawSegs.slice(0, -1).join("/"),
          namespace: result.document.namespace,
          modifiedAt: result.document.updated_at,
          author: result.document.updated_by,
          version: result.document.version,
          colorTags: [],
          fileType: "markdown",
          doc: result.document,
        },
        true,
      );
      notify(t("Document {doc} created.", { doc: result.document.doc_key }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to create document"));
    } finally {
      setBusy(false);
    }
  }

  async function createServerFolder() {
    const clean = cleanSegments(newFolderName).join("/");
    if (!clean) return;
    const base = currentNav.folderPath || "default";
    const full = cleanSegments(newFolderName.startsWith("/") ? clean : `${base}/${clean}`).join("/");
    setBusy(true);
    setError(null);
    try {
      const res = await request<{ path: string; state: ServerFsState }>(
        `/v1/admin/workspaces/${workspaceId}/fs/mkdir`,
        {
          method: "POST",
          body: JSON.stringify({ path: full }),
        },
      );
      applyServerState(res.state);
      setNewFolderName("");
      setShowCreateFolder(false);
      setExpandedFolders((prev) => new Set([...Array.from(prev), base, full]));
      navigateTo({ scope: "all", folderPath: full });
      notify(t("Folder {name} ready.", { name: clean }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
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
      await loadFilesystemData();
      onRefreshWorkspace?.();
      navigateTo({ scope: "all", folderPath: slug });
      notify(t("Namespace {name} created.", { name: slug }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadEntries(
    entries: { file: File; relativePath: string }[],
    attachToSelectedDoc = false,
  ) {
    if (entries.length === 0) return;
    setBusy(true);
    setError(null);
    let uploaded = 0;
    const baseFolder = currentNav.folderPath || "uploads";

    try {
      // Collect any nested directory prefixes and persist them on server first
      const dirSet = new Set<string>();
      for (const item of entries) {
        const relSegs = cleanSegments(item.relativePath);
        if (!attachToSelectedDoc && relSegs.length > 1) {
          const dirPath = cleanSegments(
            `${currentNav.folderPath || "default"}/${relSegs.slice(0, -1).join("/")}`,
          ).join("/");
          if (dirPath) dirSet.add(dirPath);
        }
      }
      for (const dir of dirSet) {
        await request(`/v1/admin/workspaces/${workspaceId}/fs/mkdir`, {
          method: "POST",
          body: JSON.stringify({ path: dir }),
        });
      }

      for (const { file, relativePath } of entries) {
        const relClean = cleanSegments(relativePath).join("/") || file.name;
        const isMarkdownOrText = /\.(md|markdown|txt)$/i.test(file.name);

        if (!attachToSelectedDoc && importTextAsDoc && isMarkdownOrText && file.size <= 1024 * 1024) {
          const textBody = await file.text();
          const targetFull = cleanSegments(
            `${currentNav.folderPath || "default"}/${relClean.replace(/\.(md|markdown|txt)$/i, "")}`,
          ).join("/");
          const asciiKey = cleanSegments(targetFull)
            .slice(targetFull.startsWith("default/") ? 1 : 0)
            .map((seg) => {
              const s = seg.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[._-]+|[._-]+$/g, "");
              return s && /^[a-z0-9]/.test(s) ? s.slice(0, 63) : `f-${Math.random().toString(36).slice(2, 7)}`;
            })
            .slice(0, 8)
            .join("/");

          const leafTitle = file.name.replace(/\.(md|markdown|txt)$/i, "");
          const created = await request<{ document: DocumentDetail }>(
            `/v1/admin/workspaces/${workspaceId}/documents`,
            {
              method: "POST",
              body: JSON.stringify({
                doc_key: asciiKey || `doc-${Date.now().toString(36)}`,
                title: leafTitle,
                content: textBody || `# ${leafTitle}\n`,
                frontmatter: { imported_file: relClean },
                expected_version: 0,
              }),
            },
          );
          if (cleanSegments(targetFull).some((s) => !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(s))) {
            await request(`/v1/admin/workspaces/${workspaceId}/fs/move`, {
              method: "POST",
              body: JSON.stringify({
                moves: [{ uid: `doc:${created.document.id}`, dest_path: targetFull }],
              }),
            });
          }
          onUpdated(created.document);
          uploaded += 1;
          continue;
        }

        const targetName = attachToSelectedDoc
          ? file.name
          : cleanSegments(`${baseFolder}/${relClean}`).join("/");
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

      await loadFilesystemData();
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

  async function downloadSingleEntry(entry: FinderEntry) {
    if (entry.kind === "folder") {
      await downloadAsZip([entry.uid]);
      return;
    }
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
        anchor.download = entry.name.endsWith(".md") ? entry.name : `${entry.name}.md`;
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
        anchor.download = entry.name;
        anchor.click();
        URL.revokeObjectURL(url);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Unable to complete request."));
    }
  }

  // ----------------------------------------- Document Governance Mutations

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

  // ----------------------------------------- macOS Finder Keyboard Shortcuts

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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput =
        target &&
        (target.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

      const mod = event.metaKey || event.ctrlKey;

      // Cmd/Ctrl+S: Save document when editing
      if (mod && event.key.toLowerCase() === "s") {
        if ((docViewMode === "edit" || docViewMode === "split") && selected) {
          event.preventDefault();
          void saveDocument();
        }
        return;
      }

      // Cmd/Ctrl+Shift+G: Go to Folder…
      if (mod && event.shiftKey && event.key.toLowerCase() === "g") {
        event.preventDefault();
        setGoToPathDraft(currentNav.folderPath ? `/${currentNav.folderPath}` : "/");
        setShowGoToFolder(true);
        return;
      }

      if (inInput) return;

      // Cmd/Ctrl+T: New Finder Browser Tab
      if (mod && event.key.toLowerCase() === "t") {
        event.preventDefault();
        openFolderInNewTab(currentNav.folderPath, currentNav.scope);
        return;
      }

      // Cmd/Ctrl+I: Get Info
      if (mod && event.key.toLowerCase() === "i" && activeEntry) {
        event.preventDefault();
        setInfoEntry(activeEntry);
        return;
      }

      // Cmd/Ctrl+A: Select All
      if (mod && event.key.toLowerCase() === "a" && activeTab?.kind === "browser") {
        event.preventDefault();
        setSelectedUids(new Set(visibleOrder.map((e) => e.uid)));
        return;
      }

      // Cmd/Ctrl+C / X / V / D
      if (mod && event.key.toLowerCase() === "c" && selectedUids.size > 0) {
        event.preventDefault();
        const uids = Array.from(selectedUids);
        setClipboard({ mode: "copy", uids });
        notify(t("Copied {count} item(s).", { count: uids.length }));
        return;
      }
      if (mod && event.key.toLowerCase() === "x" && selectedUids.size > 0) {
        event.preventDefault();
        const uids = Array.from(selectedUids);
        setClipboard({ mode: "cut", uids });
        notify(t("Cut {count} item(s) — open a folder and paste to move.", { count: uids.length }));
        return;
      }
      if (mod && event.key.toLowerCase() === "v" && clipboard) {
        event.preventDefault();
        void pasteIntoFolder(currentNav.folderPath);
        return;
      }
      if (mod && event.key.toLowerCase() === "d" && selectedUids.size > 0) {
        event.preventDefault();
        void duplicateEntries(Array.from(selectedUids));
        return;
      }

      // Cmd+Backspace or Delete: Move to Trash
      if (((mod && event.key === "Backspace") || event.key === "Delete") && selectedUids.size > 0) {
        event.preventDefault();
        void moveEntriesToTrash(Array.from(selectedUids));
        return;
      }

      // Cmd+Down or Cmd+O: Open selected item
      if (mod && (event.key === "ArrowDown" || event.key.toLowerCase() === "o") && activeEntry) {
        event.preventDefault();
        activateEntry(activeEntry);
        return;
      }

      // Cmd+Up or Alt+Up: Enclosing folder
      if ((event.altKey || event.metaKey) && event.key === "ArrowUp" && currentNav.folderPath) {
        event.preventDefault();
        goUp();
        return;
      }

      // Space: Quick Look (works on BOTH files and folders!)
      if (event.code === "Space" && activeEntry && activeTab?.kind === "browser") {
        event.preventDefault();
        if (activeEntry.kind === "doc" && activeEntry.doc && !activeEntry.trashed) {
          onSelect(activeEntry.doc.doc_key);
        }
        setQuickLookEntry((cur) => (cur?.uid === activeEntry.uid ? null : activeEntry));
        return;
      }

      // Enter: Inline Rename in Finder (just like macOS!)
      if (event.key === "Enter" && activeEntry && !renamingUid && activeTab?.kind === "browser") {
        event.preventDefault();
        startInlineRename(activeEntry);
        return;
      }

      // Arrow keys: Move selection (and update Quick Look live if open!)
      if (
        (event.key === "ArrowDown" ||
          event.key === "ArrowUp" ||
          event.key === "ArrowRight" ||
          event.key === "ArrowLeft") &&
        visibleOrder.length > 0 &&
        activeTab?.kind === "browser"
      ) {
        event.preventDefault();
        const curIdx = visibleOrder.findIndex((e) => e.uid === primarySelectedUid);
        const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
        const nextIdx = forward
          ? Math.min(visibleOrder.length - 1, curIdx + 1)
          : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
        const next = visibleOrder[nextIdx];
        if (next) {
          setSelectedUids(new Set([next.uid]));
          setAnchorUid(next.uid);
          if (next.kind === "doc" && next.doc && !next.trashed) {
            onSelect(next.doc.doc_key);
          }
          if (quickLookEntry) {
            setQuickLookEntry(next);
          }
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeEntry,
    activeTab?.kind,
    clipboard,
    currentNav.folderPath,
    currentNav.scope,
    docViewMode,
    primarySelectedUid,
    quickLookEntry,
    renamingUid,
    selected,
    selectedUids,
    visibleOrder,
  ]);

  // ----------------------------------------- Counts, Breadcrumbs & External Drop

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

  const breadcrumbs = useMemo(() => {
    const scopeLabels: Record<string, string> = {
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
    for (const c of FINDER_TAG_COLORS) {
      scopeLabels[`color:${c.color}`] = t(c.labelKey);
    }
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

  // External OS file/folder drag-and-drop onto Finder shell
  const isExternalFileDrag = (e: React.DragEvent) =>
    e.dataTransfer.types.includes("Files") && !e.dataTransfer.types.includes(DND_MIME);

  const onShellDragEnter = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDraggingExternalFiles(true);
  };
  const onShellDragLeave = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingExternalFiles(false);
  };
  const onShellDragOver = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
  };
  const onShellDrop = async (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDraggingExternalFiles(false);
    const dropped = await readDroppedEntries(e.dataTransfer);
    if (dropped.length > 0) {
      await handleUploadEntries(dropped, false);
    }
  };

  const openContextMenu = (e: React.MouseEvent, entry: FinderEntry | null) => {
    e.preventDefault();
    e.stopPropagation();
    if (entry && !selectedUids.has(entry.uid)) {
      setSelectedUids(new Set([entry.uid]));
      setAnchorUid(entry.uid);
      if (entry.kind === "doc" && entry.doc && !entry.trashed) {
        onSelect(entry.doc.doc_key);
      }
    }
    const x = Math.min(e.clientX, window.innerWidth - 244);
    const y = Math.min(e.clientY, window.innerHeight - 360);
    setContextMenu({ x, y, entry });
  };

  const renderColorDots = (tags: FinderTagColor[]) => {
    if (!tags || tags.length === 0) return null;
    return (
      <span className="finder-color-dots">
        {tags.slice(0, 4).map((col) => {
          const def = FINDER_TAG_COLORS.find((c) => c.color === col);
          return (
            <span
              key={col}
              className="finder-color-dot"
              style={{ background: def?.hex ?? "#0a84ff" }}
              title={def ? t(def.labelKey) : col}
            />
          );
        })}
      </span>
    );
  };

  const renderEntryLabel = (entry: FinderEntry) => {
    if (renamingUid === entry.uid) {
      return (
        <input
          className="finder-inline-input"
          value={renamingDraft}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onChange={(e) => setRenamingDraft(e.target.value)}
          onBlur={() => void commitInlineRename(entry)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              void commitInlineRename(entry);
            } else if (e.key === "Escape") {
              e.preventDefault();
              setRenamingUid(null);
            }
          }}
        />
      );
    }
    return <span title={entry.path}>{entry.name}</span>;
  };

  const bodyClasses = [
    "finder-body",
    !sidebarOpen ? "sidebar-hidden" : "",
    !inspectorOpen || activeTab?.kind === "file" ? "no-inspector" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className="finder-shell"
      onDragEnter={onShellDragEnter}
      onDragLeave={onShellDragLeave}
      onDragOver={onShellDragOver}
      onDrop={(e) => void onShellDrop(e)}
    >
      {/* Hidden File & Directory Upload Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files) {
            const list = Array.from(e.target.files).map((file) => ({
              file,
              relativePath: file.name,
            }));
            void handleUploadEntries(list, false);
          }
          e.target.value = "";
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        // @ts-expect-error webkitdirectory is standard in all desktop browsers
        webkitdirectory=""
        directory=""
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files) {
            const list = Array.from(e.target.files).map((file) => ({
              file,
              relativePath: file.webkitRelativePath || file.name,
            }));
            void handleUploadEntries(list, false);
          }
          e.target.value = "";
        }}
      />
      <input
        ref={attachInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files) {
            const list = Array.from(e.target.files).map((file) => ({
              file,
              relativePath: file.name,
            }));
            void handleUploadEntries(list, true);
          }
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
              disabled={activeBrowserTab.index <= 0 && activeTab?.kind === "browser"}
              aria-label="Back"
            >
              ‹
            </button>
            <button
              type="button"
              className="finder-nav-btn"
              onClick={goForward}
              disabled={activeBrowserTab.index >= activeBrowserTab.stack.length - 1}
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
              const isLast = idx === breadcrumbs.length - 1 && activeTab?.kind === "browser";
              const dropKey = `crumb:${crumb.nav.folderPath || "root"}`;
              return (
                <span
                  key={`${crumb.label}-${idx}`}
                  style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                >
                  {idx > 0 && <span className="finder-crumb-sep">▸</span>}
                  <button
                    type="button"
                    className={`finder-crumb${isLast ? " current" : ""}${
                      dropTargetKey === dropKey ? " drop-target" : ""
                    }`}
                    onClick={() => navigateTo(crumb.nav)}
                    {...makeFolderDropHandlers(dropKey, crumb.nav.folderPath, false)}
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
                className={`finder-view-btn${viewMode === v && activeTab?.kind === "browser" ? " active" : ""}`}
                onClick={() => {
                  changeViewMode(v);
                  if (activeTab?.kind === "file") setActiveTabId(activeBrowserTab.id);
                }}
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
              onChange={(e) => {
                setQuery(e.target.value);
                if (activeTab?.kind === "file") setActiveTabId(activeBrowserTab.id);
              }}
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
            className="finder-tool-btn"
            onClick={() => folderInputRef.current?.click()}
            disabled={busy}
          >
            📁 {t("Upload Folder")}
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
            title={t("Preview Pane")}
          >
            {t("Inspector")}
          </button>
        </div>
      </div>

      {/* -------------------- macOS Finder Window Tab Bar -------------------- */}
      <div className="finder-tabbar" role="tablist">
        {tabs.map((tb) => {
          const isActive = tb.id === activeTab?.id;
          let label = "";
          let dropProps = {};
          let tabDropKey = "";
          if (tb.kind === "browser") {
            const loc =
              tb.stack[Math.min(Math.max(0, tb.index), tb.stack.length - 1)] ?? {
                scope: "all",
                folderPath: "",
              };
            label = loc.folderPath
              ? `📁 ${cleanSegments(loc.folderPath).pop()}`
              : `🏠 ${loc.scope === "trash" ? t("Trash") : t("All Files")}`;
            tabDropKey = `tab:${tb.id}`;
            dropProps = makeFolderDropHandlers(tabDropKey, loc.folderPath, false);
          } else {
            const ent = entryByUid.get(tb.entryUid);
            label = `📄 ${ent?.name ?? tb.title}`;
          }

          return (
            <div
              key={tb.id}
              role="tab"
              aria-selected={isActive}
              className={`finder-tab${isActive ? " active" : ""}${
                tabDropKey && dropTargetKey === tabDropKey ? " drop-target" : ""
              }`}
              onClick={() => {
                setActiveTabId(tb.id);
                if (tb.kind === "file") {
                  const ent = entryByUid.get(tb.entryUid);
                  if (ent?.kind === "doc" && ent.doc) onSelect(ent.doc.doc_key);
                }
              }}
              {...dropProps}
            >
              <span className="finder-tab-title">{label}</span>
              {(tabs.length > 1 || tb.kind === "file") && (
                <button
                  type="button"
                  className="finder-tab-close"
                  onClick={(e) => closeTab(tb.id, e)}
                  aria-label={t("Close")}
                >
                  ×
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="finder-tab-new"
          onClick={() => openFolderInNewTab(currentNav.folderPath, currentNav.scope)}
          title={`${t("New Tab")} (⌘T)`}
          aria-label={t("New Tab")}
        >
          +
        </button>
      </div>

      {/* -------------------- Main Finder Body -------------------- */}
      <div className={bodyClasses}>
        {/* 1. Left Sidebar (Favorites / Locations / Governance & Color Tags) */}
        {sidebarOpen && (
          <aside className="finder-sidebar" aria-label={t("Library")}>
            <div className="finder-side-group">
              <div className="finder-side-head">{t("Favorites")}</div>
              {(
                [
                  { scope: "recents" as const, label: t("Recents"), count: undefined, dropPath: null },
                  { scope: "all" as const, label: t("All Files"), count: index.fileEntries.length, dropPath: "" },
                  { scope: "docs" as const, label: t("Shared Docs"), count: documents.filter((d) => !d.archived_at).length, dropPath: null },
                  { scope: "media" as const, label: t("Media & Uploads"), count: blobs.filter((b) => !b.broken && b.available).length, dropPath: "uploads" },
                  { scope: "trash" as const, label: t("Trash"), count: index.trashEntries.length, dropPath: "__TRASH__" },
                ]
              ).map((item) => {
                const isActive =
                  activeTab?.kind === "browser" &&
                  currentNav.scope === item.scope &&
                  (item.scope !== "all" || currentNav.folderPath === "");
                const sideDropKey =
                  item.dropPath === "__TRASH__"
                    ? "sidebar:trash"
                    : item.dropPath !== null
                      ? `sidebar:${item.scope}`
                      : "";
                const dropBind =
                  item.dropPath === "__TRASH__"
                    ? makeFolderDropHandlers("sidebar:trash", "", false)
                    : item.dropPath !== null
                      ? makeFolderDropHandlers(sideDropKey, item.dropPath, true)
                      : {};
                return (
                  <button
                    key={item.scope}
                    type="button"
                    className={`finder-side-item${isActive ? " active" : ""}${
                      sideDropKey && dropTargetKey === sideDropKey ? " drop-target" : ""
                    }`}
                    onClick={() => navigateTo({ scope: item.scope, folderPath: "" })}
                    {...dropBind}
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
                  activeTab?.kind === "browser" &&
                  currentNav.scope === "all" &&
                  (currentNav.folderPath === ns || currentNav.folderPath.startsWith(`${ns}/`));
                const childCount = index.childrenOf(ns).length;
                const dropKey = `loc:${ns}`;
                return (
                  <button
                    key={ns}
                    type="button"
                    className={`finder-side-item${isActive ? " active" : ""}${
                      dropTargetKey === dropKey ? " drop-target" : ""
                    }`}
                    onClick={() => navigateTo({ scope: "all", folderPath: ns })}
                    {...makeFolderDropHandlers(dropKey, ns, true)}
                  >
                    <span className="finder-side-icon">
                      <IconLayers size={14} />
                    </span>
                    <span className="finder-side-label">{ns}</span>
                    <span className="finder-side-count">{childCount}</span>
                  </button>
                );
              })}
            </div>

            <div className="finder-side-group">
              <div className="finder-side-head">{t("Tags")}</div>
              {FINDER_TAG_COLORS.map((c) => {
                const scopeKey = `color:${c.color}` as FinderSmartScope;
                const taggedCount = [...index.folderEntries, ...index.fileEntries].filter((e) =>
                  e.colorTags.includes(c.color),
                ).length;
                return (
                  <button
                    key={c.color}
                    type="button"
                    className={`finder-side-item${
                      activeTab?.kind === "browser" && currentNav.scope === scopeKey ? " active" : ""
                    }`}
                    onClick={() => navigateTo({ scope: scopeKey, folderPath: "" })}
                  >
                    <span className="finder-tag-dot" style={{ background: c.hex }} />
                    <span className="finder-side-label">{t(c.labelKey)}</span>
                    {taggedCount > 0 && <span className="finder-side-count">{taggedCount}</span>}
                  </button>
                );
              })}

              <div className="finder-ctx-sep" style={{ margin: "6px 4px" }} />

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

        {/* 2. Main Stage: Either Full-Canvas File Tab OR Finder Browser Stage */}
        {activeTab?.kind === "file" ? (
          <section className="finder-file-canvas">
            {!activeFileTabEntry ? (
              <Empty title={t("Select a document")} detail="" />
            ) : activeFileTabEntry.kind === "doc" ? (
              <>
                <div className="finder-file-header">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <strong style={{ fontSize: 15 }}>{selected?.title || activeFileTabEntry.name}</strong>
                      {selected && (
                        <span
                          className={`doc-status-icon tone-${verificationTone(selected.verification_status)}`}
                        >
                          {selected.verification_status === "VERIFIED" ? <IconCheck size={11} /> : "?"}
                        </span>
                      )}
                      {renderColorDots(activeFileTabEntry.colorTags)}
                    </div>
                    <div className="finder-inspector-path">
                      /{activeFileTabEntry.path}
                      {selected ? ` · v${selected.version} · ${relativeTime(selected.updated_at)} · ${selected.updated_by}` : ""}
                    </div>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <div className="finder-view-switch">
                      <button
                        type="button"
                        className={`finder-view-btn${docViewMode === "preview" ? " active" : ""}`}
                        onClick={() => setDocViewMode("preview")}
                      >
                        {t("Reader")}
                      </button>
                      <button
                        type="button"
                        className={`finder-view-btn${docViewMode === "split" ? " active" : ""}`}
                        onClick={() => setDocViewMode("split")}
                      >
                        {t("Split Edit")}
                      </button>
                      <button
                        type="button"
                        className={`finder-view-btn${docViewMode === "edit" ? " active" : ""}`}
                        onClick={() => setDocViewMode("edit")}
                      >
                        {t("Edit")}
                      </button>
                    </div>

                    {(docViewMode === "edit" || docViewMode === "split") && selected && (
                      <button
                        type="button"
                        className="finder-tool-btn primary"
                        onClick={() => void saveDocument()}
                        disabled={busy}
                      >
                        {busy ? <Spinner /> : <IconCheck size={13} />} {t("Save human edit")}
                      </button>
                    )}

                    {selected && selected.verification_status !== "VERIFIED" && (
                      <button
                        type="button"
                        className="finder-tool-btn"
                        onClick={() => void verifyDocument(selected)}
                        disabled={busy}
                      >
                        <IconCheck size={13} /> {t("Verify")}
                      </button>
                    )}

                    {selected && (
                      <button
                        type="button"
                        className="finder-tool-btn"
                        onClick={() => void openHistory(selected.doc_key)}
                      >
                        {t("History")}
                      </button>
                    )}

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

                    {selected?.locked_by_human && (
                      <button
                        type="button"
                        className="finder-tool-btn"
                        onClick={() => void unlockDocument()}
                        disabled={busy}
                      >
                        <IconUnlock size={13} /> {t("Unlock")}
                      </button>
                    )}

                    <button
                      type="button"
                      className="finder-tool-btn"
                      onClick={() => void downloadSingleEntry(activeFileTabEntry)}
                    >
                      ↓ {t("Download")}
                    </button>
                  </div>
                </div>

                {error && (
                  <div className="inline-error" style={{ margin: "10px 18px 0" }}>
                    {error}
                  </div>
                )}

                <div className="finder-file-scroll">
                  {!selected || selected.doc_key !== activeFileTabEntry.doc?.doc_key ? (
                    <Spinner />
                  ) : docViewMode === "preview" ? (
                    <div className="finder-doc-paper">
                      {Object.keys(selected.frontmatter ?? {}).length > 0 && (
                        <div className="property-panel" style={{ marginBottom: 16 }}>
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

                      <div className="finder-attachments" style={{ marginBottom: 18 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <span style={{ fontSize: 11.5, color: "var(--ds-text-muted)", fontWeight: 600 }}>
                            {t("Attachments")} ({attachments.length})
                          </span>
                          <button
                            type="button"
                            className="finder-side-add"
                            style={{ width: "auto", padding: "2px 8px", fontSize: 11 }}
                            onClick={() => attachInputRef.current?.click()}
                          >
                            + {t("Attach file")}
                          </button>
                        </div>
                        {attachments.map((att) => (
                          <div key={att.blob_id} className="finder-attachment-chip">
                            <span>
                              {att.file_name} ({formatBytes(att.byte_size)})
                            </span>
                            <span style={{ display: "inline-flex", gap: 6 }}>
                              <button
                                type="button"
                                className="finder-side-add"
                                style={{ width: "auto", padding: "2px 6px", fontSize: 11 }}
                                onClick={() => void detachAttachment(att.blob_id)}
                              >
                                ×
                              </button>
                            </span>
                          </div>
                        ))}
                      </div>

                      <MarkdownContent content={selected.content} />
                    </div>
                  ) : docViewMode === "split" ? (
                    <div className="finder-split-editor">
                      <div className="doc-edit-grid">
                        <label className="field">
                          <span>{t("Title")}</span>
                          <input value={title} onChange={(e) => setTitle(e.target.value)} />
                        </label>
                        <label className="field">
                          <span>{t("Markdown body")}</span>
                          <textarea
                            rows={22}
                            className="mono-input content-input"
                            value={content}
                            onChange={(e) => setContent(e.target.value)}
                          />
                        </label>
                        <label className="field">
                          <span>{t("Frontmatter (JSON properties)")}</span>
                          <textarea
                            rows={4}
                            className="mono-input"
                            value={frontmatterText}
                            onChange={(e) => setFrontmatterText(e.target.value)}
                          />
                        </label>
                      </div>
                      <div
                        style={{
                          padding: "16px 20px",
                          borderRadius: 10,
                          background: "rgba(255,255,255,0.02)",
                          border: "1px solid rgba(255,255,255,0.07)",
                          overflow: "auto",
                        }}
                      >
                        <MarkdownContent content={content} />
                      </div>
                    </div>
                  ) : (
                    <div className="finder-doc-paper doc-edit-grid">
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
                          rows={22}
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
            ) : (
              /* Binary / Media / PDF / Code Full-Canvas Tab */
              <>
                <div className="finder-file-header">
                  <div>
                    <strong style={{ fontSize: 15 }}>{activeFileTabEntry.name}</strong>
                    <div className="finder-inspector-path">
                      /{activeFileTabEntry.path} · {formatBytes(activeFileTabEntry.sizeBytes)} ·{" "}
                      {activeFileTabEntry.blob?.media_type}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {activeFileTabEntry.fileType === "image" && (
                      <div className="finder-view-switch">
                        <button
                          type="button"
                          className="finder-view-btn"
                          onClick={() => setImageZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))}
                        >
                          −
                        </button>
                        <button
                          type="button"
                          className="finder-view-btn"
                          onClick={() => setImageZoom(1)}
                        >
                          {Math.round(imageZoom * 100)}%
                        </button>
                        <button
                          type="button"
                          className="finder-view-btn"
                          onClick={() => setImageZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)))}
                        >
                          +
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      className="finder-tool-btn primary"
                      onClick={() => void downloadSingleEntry(activeFileTabEntry)}
                    >
                      ↓ {t("Download")}
                    </button>
                  </div>
                </div>
                <div className="finder-file-scroll" style={{ display: "flex", flexDirection: "column" }}>
                  {blobPreviewBusy ? (
                    <Spinner />
                  ) : blobObjectUrl && activeFileTabEntry.fileType === "image" ? (
                    <div style={{ margin: "auto", overflow: "auto", textAlign: "center" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={blobObjectUrl}
                        alt={activeFileTabEntry.name}
                        style={{
                          transform: `scale(${imageZoom})`,
                          transformOrigin: "center center",
                          maxWidth: "100%",
                          maxHeight: "72vh",
                          borderRadius: 8,
                          transition: "transform 120ms ease",
                        }}
                      />
                    </div>
                  ) : blobObjectUrl && activeFileTabEntry.fileType === "pdf" ? (
                    <iframe
                      src={blobObjectUrl}
                      title={activeFileTabEntry.name}
                      style={{ width: "100%", flex: "1 1 auto", minHeight: "72vh", border: 0, borderRadius: 8 }}
                    />
                  ) : blobObjectUrl && activeFileTabEntry.fileType === "video" ? (
                    <video
                      src={blobObjectUrl}
                      controls
                      style={{ maxWidth: "100%", maxHeight: "72vh", margin: "auto", borderRadius: 8 }}
                    />
                  ) : blobObjectUrl && activeFileTabEntry.fileType === "audio" ? (
                    <div style={{ margin: "auto" }}>
                      <audio src={blobObjectUrl} controls />
                    </div>
                  ) : blobTextContent !== null ? (
                    <pre className="finder-code-preview" style={{ maxHeight: "none", flex: "1 1 auto" }}>
                      {blobTextContent}
                    </pre>
                  ) : (
                    <div style={{ margin: "auto", textAlign: "center" }}>
                      <p className="muted">{kindLabel(activeFileTabEntry, t)}</p>
                      <button
                        type="button"
                        className="button primary"
                        onClick={() => void downloadSingleEntry(activeFileTabEntry)}
                      >
                        ↓ {t("Download")}
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        ) : (
          <section
            className="finder-stage"
            onContextMenu={(e) => openContextMenu(e, null)}
          >
            {currentNav.scope === "trash" && (
              <div className="finder-trash-banner">
                <span>{t("Archived documents and deleted uploads appear here so you can put them back.")}</span>
                {index.trashEntries.length > 0 && (
                  <button
                    type="button"
                    className="finder-tool-btn"
                    onClick={() => void handleEmptyTrash()}
                    disabled={busy}
                  >
                    {t("Empty Trash…")}
                  </button>
                )}
              </div>
            )}

            {error && (
              <div className="inline-error" style={{ margin: "10px 14px 0" }}>
                {error}
              </div>
            )}

            {millerColumns ? (
              <div className="finder-columns">
                {millerColumns.map((col, colIdx) => {
                  const colDropKey = `col-bg:${col.parentPath || "root"}`;
                  return (
                    <div
                      key={`col-${col.parentPath || "root"}-${colIdx}`}
                      className={`finder-column${dropTargetKey === colDropKey ? " drop-target" : ""}`}
                      {...makeFolderDropHandlers(colDropKey, col.parentPath, false)}
                    >
                      {col.items.length === 0 ? (
                        <span className="muted" style={{ padding: 10, fontSize: 12 }}>
                          {t("Empty folder")}
                        </span>
                      ) : (
                        col.items.map((entry) => {
                          const isBranchActive =
                            entry.kind === "folder" && col.selectedPath === entry.path;
                          const isLeafSelected = selectedUids.has(entry.uid);
                          const isCut =
                            clipboard?.mode === "cut" && clipboard.uids.includes(entry.uid);
                          const rowDropKey = `col-item:${entry.path}`;
                          const folderDrop =
                            entry.kind === "folder"
                              ? makeFolderDropHandlers(rowDropKey, entry.path, true)
                              : {};

                          return (
                            <button
                              key={entry.uid}
                              type="button"
                              draggable={!entry.trashed && renamingUid !== entry.uid}
                              onDragStart={(e) => onItemDragStart(e, entry)}
                              className={`finder-col-item${
                                isBranchActive || isLeafSelected ? " active" : ""
                              }${isCut ? " cut-dimmed" : ""}${
                                dropTargetKey === rowDropKey ? " drop-target" : ""
                              }`}
                              onClick={(e) => {
                                if (entry.kind === "folder") {
                                  navigateTo({ scope: currentNav.scope, folderPath: entry.path });
                                } else {
                                  handleSelectClick(entry, e);
                                }
                              }}
                              onDoubleClick={() => activateEntry(entry)}
                              onContextMenu={(e) => openContextMenu(e, entry)}
                              {...folderDrop}
                            >
                              <span className={`finder-row-glyph ${entry.kind}`} />
                              <span className="finder-col-name">{renderEntryLabel(entry)}</span>
                              {renderColorDots(entry.colorTags)}
                              {entry.kind === "folder" && <IconChevron size={12} />}
                            </button>
                          );
                        })
                      )}
                    </div>
                  );
                })}

                {/* Authentic macOS Miller Rightmost Preview Column when a file is selected */}
                {activeEntry && activeEntry.kind !== "folder" && (
                  <div className="finder-miller-preview">
                    {activeEntry.kind === "blob" && blobObjectUrl && activeEntry.fileType === "image" ? (
                      <div className="finder-media-preview">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={blobObjectUrl} alt={activeEntry.name} />
                      </div>
                    ) : (
                      <div style={{ display: "flex", justifyContent: "center", padding: "14px 0" }}>
                        <span className="macos-doc-card" style={{ transform: "scale(1.3)" }}>
                          <span className="macos-doc-lines">
                            <i />
                            <i />
                            <i />
                            <i />
                          </span>
                          <span className={`macos-ext-pill ${extensionBadge(activeEntry).tone}`}>
                            {extensionBadge(activeEntry).label}
                          </span>
                        </span>
                      </div>
                    )}
                    <div style={{ textAlign: "center" }}>
                      <strong style={{ fontSize: 14, wordBreak: "break-word" }}>{activeEntry.name}</strong>
                      <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                        {kindLabel(activeEntry, t)} ·{" "}
                        {activeEntry.kind === "doc"
                          ? `v${activeEntry.version ?? 1}`
                          : formatBytes(activeEntry.sizeBytes)}
                      </div>
                    </div>
                    <div className="finder-tag-picker" style={{ justifyContent: "center" }}>
                      {FINDER_TAG_COLORS.map((c) => (
                        <button
                          key={c.color}
                          type="button"
                          className={`finder-tag-swatch${
                            activeEntry.colorTags.includes(c.color) ? " selected" : ""
                          }`}
                          style={{ background: c.hex }}
                          title={t(c.labelKey)}
                          onClick={() => void toggleTagColor(activeEntry, c.color)}
                        />
                      ))}
                    </div>
                    <dl className="finder-meta-grid">
                      <dt>{t("Author")}</dt>
                      <dd>{activeEntry.author || "—"}</dd>
                      <dt>{t("Modified")}</dt>
                      <dd>{activeEntry.modifiedAt ? relativeTime(activeEntry.modifiedAt) : "—"}</dd>
                    </dl>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        type="button"
                        className="finder-tool-btn primary"
                        style={{ flex: 1, justifyContent: "center" }}
                        onClick={() => openFileInTab(activeEntry, false)}
                      >
                        {t("Open")}
                      </button>
                      <button
                        type="button"
                        className="finder-tool-btn"
                        style={{ flex: 1, justifyContent: "center" }}
                        onClick={() => setQuickLookEntry(activeEntry)}
                      >
                        {t("Quick Look")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div
                ref={stageScrollRef}
                className="finder-stage-scroll"
                onMouseDown={onStageMouseDown}
              >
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
                            onClick={() => folderInputRef.current?.click()}
                          >
                            📁 {t("Upload Folder")}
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
                      {listTreeRows.map(({ entry, depth }) => {
                        const isSelected = selectedUids.has(entry.uid);
                        const isCut =
                          clipboard?.mode === "cut" && clipboard.uids.includes(entry.uid);
                        const isExpanded =
                          entry.kind === "folder" && expandedFolders.has(entry.path);
                        const rowDropKey = `list:${entry.path}`;
                        const folderDrop =
                          entry.kind === "folder" && !entry.trashed
                            ? makeFolderDropHandlers(rowDropKey, entry.path, true)
                            : {};

                        return (
                          <tr
                            key={`${entry.uid}-d${depth}`}
                            draggable={!entry.trashed && renamingUid !== entry.uid}
                            onDragStart={(e) => onItemDragStart(e, entry)}
                            className={`finder-list-row${isSelected ? " selected" : ""}${
                              isCut ? " cut-dimmed" : ""
                            }${dropTargetKey === rowDropKey ? " drop-target" : ""}`}
                            onClick={(e) => handleSelectClick(entry, e)}
                            onDoubleClick={() => activateEntry(entry)}
                            onContextMenu={(e) => openContextMenu(e, entry)}
                            {...folderDrop}
                          >
                            <td style={{ paddingLeft: 12 + depth * 20 }}>
                              <div className="finder-list-name-cell">
                                {entry.kind === "folder" && !entry.trashed ? (
                                  <button
                                    type="button"
                                    className={`finder-tree-caret${isExpanded ? " expanded" : ""}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setExpandedFolders((prev) => {
                                        const next = new Set(prev);
                                        if (next.has(entry.path)) next.delete(entry.path);
                                        else next.add(entry.path);
                                        return next;
                                      });
                                    }}
                                    aria-label="Toggle folder"
                                  >
                                    ▸
                                  </button>
                                ) : (
                                  <span className="finder-tree-spacer" />
                                )}
                                <span className={`finder-row-glyph ${entry.kind}`} />
                                {renderEntryLabel(entry)}
                                {renderColorDots(entry.colorTags)}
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
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <div className="finder-icon-grid">
                    {displayedEntries.map((entry) => {
                      const badge = extensionBadge(entry);
                      const isSelected = selectedUids.has(entry.uid);
                      const isCut =
                        clipboard?.mode === "cut" && clipboard.uids.includes(entry.uid);
                      const tileDropKey = `tile:${entry.path}`;
                      const folderDrop =
                        entry.kind === "folder" && !entry.trashed
                          ? makeFolderDropHandlers(tileDropKey, entry.path, true)
                          : {};

                      return (
                        <div
                          key={entry.uid}
                          ref={(el) => {
                            if (el) tileRefs.current.set(entry.uid, el);
                            else tileRefs.current.delete(entry.uid);
                          }}
                          role="button"
                          tabIndex={0}
                          draggable={!entry.trashed && renamingUid !== entry.uid}
                          onDragStart={(e) => onItemDragStart(e, entry)}
                          className={`finder-tile${isSelected ? " selected" : ""}${
                            isCut ? " cut-dimmed" : ""
                          }${dropTargetKey === tileDropKey ? " drop-target" : ""}`}
                          onClick={(e) => {
                            if (
                              entry.kind === "folder" &&
                              window.matchMedia("(pointer: coarse)").matches
                            ) {
                              activateEntry(entry);
                              return;
                            }
                            handleSelectClick(entry, e);
                          }}
                          onDoubleClick={() => activateEntry(entry)}
                          onContextMenu={(e) => openContextMenu(e, entry)}
                          {...folderDrop}
                        >
                          <span className="finder-tile-visual">
                            {entry.kind === "folder" ? (
                              <span
                                className={`macos-folder${
                                  entry.fileType === "namespace" ? " namespace" : ""
                                }`}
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

                          <span
                            className="finder-tile-name"
                            onClick={(e) => {
                              if (isSelected && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
                                e.stopPropagation();
                                startInlineRename(entry);
                              }
                            }}
                          >
                            {renderEntryLabel(entry)}
                          </span>

                          {renderColorDots(entry.colorTags)}

                          <span className="finder-tile-sub">
                            {entry.kind === "folder"
                              ? t("{count} items", { count: entry.childCount ?? 0 })
                              : entry.kind === "doc"
                                ? `v${entry.version ?? 1} · ${relativeTime(entry.modifiedAt)}`
                                : formatBytes(entry.sizeBytes)}
                          </span>

                          {entry.kind === "folder" && isSelected && !entry.trashed && (
                            <button
                              type="button"
                              className="finder-open-pill"
                              onClick={(e) => {
                                e.stopPropagation();
                                activateEntry(entry);
                              }}
                            >
                              {t("Open")} ▸
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Interactive macOS Bottom Path Bar (supports click & drag-to-move!) */}
            <div className="finder-pathbar">
              <div className="finder-pathbar-trail">
                {breadcrumbs.map((crumb, idx) => {
                  const pDropKey = `pathbar:${crumb.nav.folderPath || "root"}`;
                  return (
                    <span
                      key={`pb-${crumb.label}-${idx}`}
                      style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
                    >
                      {idx > 0 && <span className="finder-crumb-sep">▸</span>}
                      <button
                        type="button"
                        className={`finder-pathbar-crumb${
                          dropTargetKey === pDropKey ? " drop-target" : ""
                        }`}
                        onClick={() => navigateTo(crumb.nav)}
                        {...makeFolderDropHandlers(pDropKey, crumb.nav.folderPath, false)}
                      >
                        <span>{idx === 0 ? "🏠" : "📁"}</span>
                        <span>{crumb.label}</span>
                      </button>
                    </span>
                  );
                })}
                {activeEntry && activeEntry.path !== currentNav.folderPath && (
                  <>
                    <span className="finder-crumb-sep">▸</span>
                    <span className="finder-pathbar-crumb" style={{ color: "#ffffff", cursor: "default" }}>
                      <span>{activeEntry.kind === "folder" ? "📁" : "📄"}</span>
                      <span>{activeEntry.name}</span>
                    </span>
                  </>
                )}
              </div>

              <button
                type="button"
                className="finder-pathbar-crumb"
                onClick={() => {
                  setGoToPathDraft(currentNav.folderPath ? `/${currentNav.folderPath}` : "/");
                  setShowGoToFolder(true);
                }}
                title="⌘⇧G"
              >
                {t("Go to Folder…")}
              </button>
            </div>

            {/* Bottom macOS Status Bar */}
            <div className="finder-statusbar">
              <span>
                {t("{count} items", { count: displayedEntries.length })}
                {selectedUids.size > 0
                  ? ` · ${t("{count} selected", { count: selectedUids.size })}`
                  : ""}
                {clipboard
                  ? ` · ${clipboard.mode === "cut" ? t("Cut") : t("Copy")}: ${clipboard.uids.length}`
                  : ""}
                {activeEntry ? ` · ${t("Press Space for Quick Look")}` : ""}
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
        )}

        {/* 3. Optional Right macOS Finder Preview Pane */}
        {inspectorOpen && activeTab?.kind === "browser" && (
          <aside className="finder-inspector">
            {!activeEntry ? (
              <div className="doc-placeholder" style={{ padding: 28, textAlign: "center", margin: "auto" }}>
                <IconDocuments size={30} />
                <h2 style={{ marginTop: 12 }}>{t("Preview Pane")}</h2>
                <p style={{ maxWidth: 260, margin: "6px auto 0" }}>
                  {t("Press Space for Quick Look")}
                </p>
              </div>
            ) : (
              <>
                <div className="finder-inspector-head">
                  <div style={{ minWidth: 0 }}>
                    <h3 className="finder-inspector-title">{activeEntry.name}</h3>
                    <div className="finder-inspector-path">/{activeEntry.path}</div>
                  </div>
                </div>
                <div className="finder-inspector-body">
                  {activeEntry.kind === "folder" ? (
                    <div style={{ display: "flex", justifyContent: "center", padding: "14px 0" }}>
                      <span className="macos-folder" style={{ transform: "scale(1.3)" }} />
                    </div>
                  ) : activeEntry.kind === "blob" && blobObjectUrl && activeEntry.fileType === "image" ? (
                    <div className="finder-media-preview">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={blobObjectUrl} alt={activeEntry.name} />
                    </div>
                  ) : activeEntry.kind === "doc" && selected && selected.doc_key === activeEntry.doc?.doc_key ? (
                    <div
                      style={{
                        maxHeight: 240,
                        overflow: "auto",
                        padding: 12,
                        borderRadius: 9,
                        background: "rgba(255,255,255,0.025)",
                        border: "1px solid rgba(255,255,255,0.06)",
                        fontSize: 12.5,
                      }}
                    >
                      <MarkdownContent content={selected.content} />
                    </div>
                  ) : null}

                  <div className="finder-tag-picker">
                    {FINDER_TAG_COLORS.map((c) => (
                      <button
                        key={c.color}
                        type="button"
                        className={`finder-tag-swatch${
                          activeEntry.colorTags.includes(c.color) ? " selected" : ""
                        }`}
                        style={{ background: c.hex }}
                        title={t(c.labelKey)}
                        onClick={() => void toggleTagColor(activeEntry, c.color)}
                      />
                    ))}
                  </div>

                  <dl className="finder-meta-grid">
                    <dt>{t("Kind")}</dt>
                    <dd>{kindLabel(activeEntry, t)}</dd>
                    <dt>{t("Size / Version")}</dt>
                    <dd className="mono">
                      {activeEntry.kind === "folder"
                        ? `${t("{count} items", { count: activeEntry.childCount ?? 0 })}${
                            activeEntry.totalBytes ? ` (${formatBytes(activeEntry.totalBytes)})` : ""
                          }`
                        : activeEntry.kind === "doc"
                          ? `v${activeEntry.version ?? 1}`
                          : formatBytes(activeEntry.sizeBytes)}
                    </dd>
                    <dt>{t("Author")}</dt>
                    <dd>{activeEntry.author || "—"}</dd>
                    {activeEntry.modifiedAt && (
                      <>
                        <dt>{t("Modified")}</dt>
                        <dd>{relativeTime(activeEntry.modifiedAt)}</dd>
                      </>
                    )}
                  </dl>

                  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                    <button
                      type="button"
                      className="finder-tool-btn primary"
                      style={{ justifyContent: "center" }}
                      onClick={() => activateEntry(activeEntry)}
                    >
                      {activeEntry.kind === "folder" ? t("Open Folder") : t("Open")}
                    </button>
                    <button
                      type="button"
                      className="finder-tool-btn"
                      style={{ justifyContent: "center" }}
                      onClick={() => void downloadSingleEntry(activeEntry)}
                    >
                      ↓ {activeEntry.kind === "folder" ? t("Compress / Download .zip") : t("Download")}
                    </button>
                  </div>
                </div>
              </>
            )}
          </aside>
        )}
      </div>

      {/* Rubber-Band Marquee Overlay */}
      {marquee && (
        <div
          className="finder-marquee"
          style={{
            left: Math.min(marquee.startX, marquee.curX),
            top: Math.min(marquee.startY, marquee.curY),
            width: Math.abs(marquee.curX - marquee.startX),
            height: Math.abs(marquee.curY - marquee.startY),
          }}
        />
      )}

      {/* Full-Window External OS File/Folder Drag & Drop Overlay */}
      {draggingExternalFiles && (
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
                    const targetUids = selectedUids.has(contextMenu.entry!.uid)
                      ? Array.from(selectedUids)
                      : [contextMenu.entry!.uid];
                    setContextMenu(null);
                    void restoreEntriesFromTrash(targetUids);
                  }}
                >
                  <span>{t("Put Back")}</span>
                </button>
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    setInfoEntry(contextMenu.entry);
                    setContextMenu(null);
                  }}
                >
                  <span>{t("Get Info")}</span>
                  <span className="finder-ctx-kbd">⌘I</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    const target = contextMenu.entry!;
                    setContextMenu(null);
                    activateEntry(target);
                  }}
                >
                  <span>{contextMenu.entry.kind === "folder" ? t("Open Folder") : t("Open")}</span>
                  <span className="finder-ctx-kbd">⌘O</span>
                </button>
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    const target = contextMenu.entry!;
                    setContextMenu(null);
                    if (target.kind === "folder") {
                      openFolderInNewTab(target.path, "all");
                    } else {
                      openFileInTab(target, false);
                    }
                  }}
                >
                  <span>{t("Open in New Tab")}</span>
                  <span className="finder-ctx-kbd">⌘T</span>
                </button>
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    const target = contextMenu.entry!;
                    if (target.kind === "doc" && target.doc) onSelect(target.doc.doc_key);
                    setQuickLookEntry(target);
                    setContextMenu(null);
                  }}
                >
                  <span>{t("Quick Look")}</span>
                  <span className="finder-ctx-kbd">Space</span>
                </button>
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    setInfoEntry(contextMenu.entry);
                    setContextMenu(null);
                  }}
                >
                  <span>{t("Get Info")}</span>
                  <span className="finder-ctx-kbd">⌘I</span>
                </button>

                <div className="finder-ctx-sep" />

                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    const target = contextMenu.entry!;
                    setContextMenu(null);
                    startInlineRename(target);
                  }}
                >
                  <span>{t("Rename")}</span>
                  <span className="finder-ctx-kbd">↵</span>
                </button>
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    const uids = selectedUids.has(contextMenu.entry!.uid)
                      ? Array.from(selectedUids)
                      : [contextMenu.entry!.uid];
                    setClipboard({ mode: "copy", uids });
                    setContextMenu(null);
                    notify(t("Copied {count} item(s).", { count: uids.length }));
                  }}
                >
                  <span>{t("Copy")}</span>
                  <span className="finder-ctx-kbd">⌘C</span>
                </button>
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    const uids = selectedUids.has(contextMenu.entry!.uid)
                      ? Array.from(selectedUids)
                      : [contextMenu.entry!.uid];
                    setClipboard({ mode: "cut", uids });
                    setContextMenu(null);
                    notify(t("Cut {count} item(s) — open a folder and paste to move.", { count: uids.length }));
                  }}
                >
                  <span>{t("Cut")}</span>
                  <span className="finder-ctx-kbd">⌘X</span>
                </button>
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    const uids = selectedUids.has(contextMenu.entry!.uid)
                      ? Array.from(selectedUids)
                      : [contextMenu.entry!.uid];
                    setContextMenu(null);
                    void duplicateEntries(uids);
                  }}
                >
                  <span>{t("Duplicate")}</span>
                  <span className="finder-ctx-kbd">⌘D</span>
                </button>
                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    void navigator.clipboard?.writeText(`/${contextMenu.entry!.path}`);
                    setContextMenu(null);
                    notify(t("Path copied."));
                  }}
                >
                  <span>{t("Copy Path")}</span>
                </button>

                <div className="finder-ctx-sep" />

                <button
                  type="button"
                  className="finder-ctx-item"
                  onClick={() => {
                    const uids = selectedUids.has(contextMenu.entry!.uid)
                      ? Array.from(selectedUids)
                      : [contextMenu.entry!.uid];
                    setContextMenu(null);
                    if (uids.length === 1 && contextMenu.entry!.kind !== "folder") {
                      void downloadSingleEntry(contextMenu.entry!);
                    } else {
                      void downloadAsZip(uids);
                    }
                  }}
                >
                  <span>
                    {selectedUids.size > 1 || contextMenu.entry.kind === "folder"
                      ? t("Compress / Download .zip")
                      : t("Download")}
                  </span>
                </button>

                <div className="finder-ctx-sep" />

                {/* Authentic macOS 7-Color Tag Picker right inside Context Menu */}
                <div className="finder-tag-picker">
                  {FINDER_TAG_COLORS.map((c) => (
                    <button
                      key={c.color}
                      type="button"
                      className={`finder-tag-swatch${
                        contextMenu.entry!.colorTags.includes(c.color) ? " selected" : ""
                      }`}
                      style={{ background: c.hex }}
                      title={t(c.labelKey)}
                      onClick={() => void toggleTagColor(contextMenu.entry!, c.color)}
                    />
                  ))}
                </div>

                {contextMenu.entry.path !== "default" && (
                  <>
                    <div className="finder-ctx-sep" />
                    <button
                      type="button"
                      className="finder-ctx-item danger"
                      onClick={() => {
                        const uids = selectedUids.has(contextMenu.entry!.uid)
                          ? Array.from(selectedUids)
                          : [contextMenu.entry!.uid];
                        setContextMenu(null);
                        void moveEntriesToTrash(uids);
                      }}
                    >
                      <span>{t("Move to Trash")}</span>
                      <span className="finder-ctx-kbd">⌘⌫</span>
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
              <button
                type="button"
                className="finder-ctx-item"
                onClick={() => {
                  setContextMenu(null);
                  folderInputRef.current?.click();
                }}
              >
                <span>{t("Upload Folder")}</span>
              </button>
              {clipboard && (
                <>
                  <div className="finder-ctx-sep" />
                  <button
                    type="button"
                    className="finder-ctx-item"
                    onClick={() => {
                      setContextMenu(null);
                      void pasteIntoFolder(currentNav.folderPath);
                    }}
                  >
                    <span>{clipboard.mode === "cut" ? t("Move Here") : t("Paste Here")}</span>
                    <span className="finder-ctx-kbd">⌘V</span>
                  </button>
                </>
              )}
              <div className="finder-ctx-sep" />
              <button
                type="button"
                className="finder-ctx-item"
                onClick={() => {
                  setContextMenu(null);
                  setSelectedUids(new Set(visibleOrder.map((e) => e.uid)));
                }}
              >
                <span>{t("Select All")}</span>
                <span className="finder-ctx-kbd">⌘A</span>
              </button>
              <button
                type="button"
                className="finder-ctx-item"
                onClick={() => {
                  setContextMenu(null);
                  setGoToPathDraft(currentNav.folderPath ? `/${currentNav.folderPath}` : "/");
                  setShowGoToFolder(true);
                }}
              >
                <span>{t("Go to Folder…")}</span>
                <span className="finder-ctx-kbd">⌘⇧G</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* -------------------- macOS Quick Look Modal (Spacebar on Files & Folders) -------------------- */}
      {quickLookEntry && (
        <Modal
          title={`${t("Quick Look")} · ${quickLookEntry.name}`}
          subtitle={`/${quickLookEntry.path}`}
          onClose={() => setQuickLookEntry(null)}
          wide
          footer={
            <>
              <button
                type="button"
                className="button ghost"
                onClick={() => void downloadSingleEntry(quickLookEntry)}
              >
                ↓ {quickLookEntry.kind === "folder" ? t("Compress / Download .zip") : t("Download")}
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => {
                  const target = quickLookEntry;
                  setQuickLookEntry(null);
                  activateEntry(target);
                }}
              >
                {quickLookEntry.kind === "folder" ? t("Open Folder") : t("Open")}
              </button>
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
          {quickLookEntry.kind === "folder" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 16, alignItems: "center", padding: "12px 0" }}>
              <span className="macos-folder" style={{ transform: "scale(1.5)", margin: "8px 0" }} />
              <div style={{ textAlign: "center" }}>
                <strong style={{ fontSize: 16 }}>{quickLookEntry.name}</strong>
                <div className="muted" style={{ marginTop: 4 }}>
                  {t("{count} items", { count: quickLookEntry.childCount ?? 0 })}
                  {quickLookEntry.totalBytes ? ` · ${formatBytes(quickLookEntry.totalBytes)}` : ""}
                </div>
              </div>
              <div style={{ width: "100%", maxWidth: 460 }}>
                {index.childrenOf(quickLookEntry.path).slice(0, 12).map((child) => (
                  <div
                    key={child.uid}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      padding: "6px 10px",
                      borderBottom: "1px solid rgba(255,255,255,0.06)",
                      fontSize: 12.5,
                    }}
                  >
                    <span>
                      {child.kind === "folder" ? "📁" : "📄"} {child.name}
                    </span>
                    <span className="muted">
                      {child.kind === "folder"
                        ? t("{count} items", { count: child.childCount ?? 0 })
                        : child.kind === "doc"
                          ? `v${child.version ?? 1}`
                          : formatBytes(child.sizeBytes)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : quickLookEntry.kind === "doc" ? (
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
          ) : blobObjectUrl && quickLookEntry.fileType === "video" ? (
            <video src={blobObjectUrl} controls style={{ width: "100%", maxHeight: "62vh" }} />
          ) : blobObjectUrl && quickLookEntry.fileType === "audio" ? (
            <audio src={blobObjectUrl} controls style={{ width: "100%" }} />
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

      {/* -------------------- macOS Get Info Modal (⌘I) -------------------- */}
      {infoEntry && (
        <Modal
          title={`${t("Get Info")} · ${infoEntry.name}`}
          subtitle={`/${infoEntry.path}`}
          onClose={() => setInfoEntry(null)}
          footer={
            <button type="button" className="button primary" onClick={() => setInfoEntry(null)}>
              {t("Close")}
            </button>
          }
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="finder-tag-picker" style={{ justifyContent: "flex-start", gap: 10 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                {t("Tags")}:
              </span>
              {FINDER_TAG_COLORS.map((c) => (
                <button
                  key={c.color}
                  type="button"
                  className={`finder-tag-swatch${
                    infoEntry.colorTags.includes(c.color) ? " selected" : ""
                  }`}
                  style={{ background: c.hex }}
                  title={t(c.labelKey)}
                  onClick={() => void toggleTagColor(infoEntry, c.color)}
                />
              ))}
            </div>
            <dl className="finder-meta-grid">
              <dt>{t("Kind")}</dt>
              <dd>{kindLabel(infoEntry, t)}</dd>
              <dt>{t("Locations")}</dt>
              <dd>/{infoEntry.parentPath || ""}</dd>
              <dt>{t("Size / Version")}</dt>
              <dd className="mono">
                {infoEntry.kind === "folder"
                  ? `${t("{count} items", { count: infoEntry.childCount ?? 0 })} · ${formatBytes(
                      infoEntry.totalBytes ?? 0,
                    )}`
                  : infoEntry.kind === "doc"
                    ? `v${infoEntry.version ?? 1}`
                    : formatBytes(infoEntry.sizeBytes)}
              </dd>
              <dt>{t("Author")}</dt>
              <dd>{infoEntry.author || "—"}</dd>
              <dt>{t("Modified")}</dt>
              <dd>{infoEntry.modifiedAt || "—"}</dd>
              {infoEntry.blob?.sha256 && (
                <>
                  <dt>SHA-256</dt>
                  <dd className="mono">{infoEntry.blob.sha256}</dd>
                </>
              )}
              {infoEntry.doc && (
                <>
                  <dt>doc_key</dt>
                  <dd className="mono">{infoEntry.doc.doc_key}</dd>
                </>
              )}
            </dl>
          </div>
        </Modal>
      )}

      {/* -------------------- macOS Go to Folder Modal (⌘⇧G) -------------------- */}
      {showGoToFolder && (
        <Modal
          title={t("Go to Folder…")}
          subtitle="⌘⇧G"
          onClose={() => setShowGoToFolder(false)}
          footer={
            <>
              <button type="button" className="button ghost" onClick={() => setShowGoToFolder(false)}>
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => {
                  const target = cleanSegments(goToPathDraft).join("/");
                  setShowGoToFolder(false);
                  navigateTo({ scope: "all", folderPath: target });
                }}
              >
                {t("Go")}
              </button>
            </>
          }
        >
          <label className="field">
            <span>{t("Enter a folder path:")}</span>
            <input
              list="finder-known-folders"
              value={goToPathDraft}
              onChange={(e) => setGoToPathDraft(e.target.value)}
              placeholder="/default/specs"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const target = cleanSegments(goToPathDraft).join("/");
                  setShowGoToFolder(false);
                  navigateTo({ scope: "all", folderPath: target });
                }
              }}
            />
            <datalist id="finder-known-folders">
              <option value="/" />
              {index.allFolderPaths.map((fp) => (
                <option key={fp} value={`/${fp}`} />
              ))}
            </datalist>
          </label>
        </Modal>
      )}

      {/* -------------------- Create Document Modal -------------------- */}
      {showCreateDoc && (
        <Modal
          title={t("New shared document")}
          subtitle={currentNav.folderPath ? `/${currentNav.folderPath}/…` : "/default/…"}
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
              placeholder="roadmap"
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
                onClick={() => void createServerFolder()}
                disabled={busy || !newFolderName.trim()}
              >
                {busy ? <Spinner /> : <IconPlus />} {t("Create folder")}
              </button>
            </>
          }
        >
          <label className="field">
            <span>{t("Folder name")}</span>
            <input
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="产品设计 / 原型"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter" && newFolderName.trim()) void createServerFolder();
              }}
            />
          </label>
        </Modal>
      )}

      {/* -------------------- Create Namespace Modal -------------------- */}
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
