import type { BlobItem, DocumentSummary } from "../types";

export type FinderItemKind = "folder" | "doc" | "blob";

export type FinderTagColor =
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "blue"
  | "purple"
  | "gray";

export const FINDER_TAG_COLORS: {
  color: FinderTagColor;
  hex: string;
  labelKey: string;
}[] = [
  { color: "red", hex: "#ff5f57", labelKey: "Red" },
  { color: "orange", hex: "#ff9f0a", labelKey: "Orange" },
  { color: "yellow", hex: "#ffd60a", labelKey: "Yellow" },
  { color: "green", hex: "#32d74b", labelKey: "Green" },
  { color: "blue", hex: "#0a84ff", labelKey: "Blue" },
  { color: "purple", hex: "#bf5af2", labelKey: "Purple" },
  { color: "gray", hex: "#8e8e93", labelKey: "Gray" },
];

export type FinderSmartScope =
  | "all"
  | "recents"
  | "docs"
  | "media"
  | "trash"
  | "tag:verified"
  | "tag:review"
  | "tag:tainted"
  | "tag:locked"
  | `color:${FinderTagColor}`;

export type FinderViewMode = "icons" | "list" | "columns";
export type FinderSortKey = "name" | "modified" | "kind" | "size";

export interface ServerFsState {
  folders: Record<string, { created_at?: string; created_by?: string }>;
  trashed_folders: Record<string, { trashed_at?: string; trashed_by?: string }>;
  doc_paths: Record<string, string>;
  blob_clones: Record<
    string,
    {
      blob_id: string;
      path: string;
      created_at?: string;
      uploader?: string;
      trashed?: boolean;
    }
  >;
  tags: Record<string, FinderTagColor[]>;
}

export const EMPTY_FS_STATE: ServerFsState = {
  folders: {},
  trashed_folders: {},
  doc_paths: {},
  blob_clones: {},
  tags: {},
};

export interface FinderEntry {
  uid: string;
  kind: FinderItemKind;
  name: string;
  /** Full logical path from root, e.g. "default/specs/auth" or "default/assets/logo.png". */
  path: string;
  parentPath: string;
  namespace: string;
  modifiedAt: string;
  author: string;
  sizeBytes?: number;
  version?: number;
  childCount?: number;
  totalBytes?: number;
  colorTags: FinderTagColor[];
  fileType:
    | "folder"
    | "namespace"
    | "markdown"
    | "image"
    | "pdf"
    | "code"
    | "data"
    | "archive"
    | "audio"
    | "video"
    | "binary";
  doc?: DocumentSummary;
  blob?: BlobItem;
  cloneId?: string;
  trashed?: boolean;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;
const PDF_EXT = /\.pdf$/i;
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|py|rs|go|java|c|cpp|h|sh|sql|css|html|toml|ya?ml)$/i;
const DATA_EXT = /\.(json|jsonl|csv|tsv|parquet|xml)$/i;
const ARCHIVE_EXT = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|mkv|avi)$/i;
const TEXT_PREVIEW_EXT =
  /\.(md|markdown|txt|log|json|jsonl|csv|tsv|ya?ml|toml|xml|py|ts|tsx|js|jsx|mjs|rs|go|java|c|cpp|h|sh|sql|css|html|env|ini|conf)$/i;

export function classifyBlobType(fileName: string, mediaType: string): FinderEntry["fileType"] {
  const lower = fileName.toLowerCase();
  const mime = (mediaType || "").toLowerCase();
  if (mime.startsWith("image/") || IMAGE_EXT.test(lower)) return "image";
  if (mime === "application/pdf" || PDF_EXT.test(lower)) return "pdf";
  if (ARCHIVE_EXT.test(lower) || mime.includes("zip") || mime.includes("tar") || mime.includes("gzip")) {
    return "archive";
  }
  if (AUDIO_EXT.test(lower) || mime.startsWith("audio/")) return "audio";
  if (VIDEO_EXT.test(lower) || mime.startsWith("video/")) return "video";
  if (DATA_EXT.test(lower) || mime.includes("json") || mime.includes("csv")) return "data";
  if (CODE_EXT.test(lower) || mime.startsWith("text/")) return "code";
  return "binary";
}

export function isTextPreviewable(fileName: string, mediaType: string): boolean {
  const mime = (mediaType || "").toLowerCase();
  return (
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("xml") ||
    mime.includes("yaml") ||
    mime.includes("javascript") ||
    TEXT_PREVIEW_EXT.test(fileName)
  );
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function cleanSegments(rawPath: string): string[] {
  return (rawPath || "")
    .replace(/\\/g, "/")
    .split("/")
    .map((part) => part.trim())
    .filter((part) => Boolean(part) && part !== "." && part !== "..");
}

export function docLogicalPath(
  doc: DocumentSummary,
  docPathOverrides?: Record<string, string>,
): string {
  const override = docPathOverrides?.[doc.id];
  if (override) {
    const clean = cleanSegments(override).join("/");
    if (clean) return clean;
  }
  const ns = (doc.namespace || "default").trim() || "default";
  const keyParts = cleanSegments(doc.doc_key);
  if (keyParts.length === 0) return `${ns}/${doc.id}`;
  if (keyParts[0] === ns && keyParts.length > 1) {
    return keyParts.join("/");
  }
  return [ns, ...keyParts].join("/");
}

export function blobLogicalPath(blob: BlobItem): string {
  const parts = cleanSegments(blob.file_name);
  if (parts.length === 0) return `uploads/${blob.id}`;
  if (parts.length > 1) {
    return parts.join("/");
  }
  return `uploads/${parts[0]}`;
}

export function awaitsDocumentReview(doc: DocumentSummary): boolean {
  return (
    doc.verification_status !== "VERIFIED" &&
    doc.verification_status !== "DEPRECATED" &&
    !doc.archived_at
  );
}

export function buildFinderIndex({
  documents,
  archivedDocuments,
  blobs,
  namespaces,
  fsState = EMPTY_FS_STATE,
  localFolders = [],
}: {
  documents: DocumentSummary[];
  archivedDocuments: DocumentSummary[];
  blobs: BlobItem[];
  namespaces: string[];
  fsState?: ServerFsState;
  localFolders?: string[];
}) {
  const nsSet = new Set<string>(namespaces.length > 0 ? namespaces : ["default"]);
  for (const doc of documents) {
    if (doc.namespace) nsSet.add(doc.namespace);
  }

  const tagsMap = fsState.tags ?? {};
  const getTags = (uid: string): FinderTagColor[] => {
    const raw = tagsMap[uid];
    return Array.isArray(raw) ? raw : [];
  };

  const liveDocs = documents.filter((d) => !d.archived_at);
  const trashedDocs = [
    ...archivedDocuments,
    ...documents.filter((d) => Boolean(d.archived_at)),
  ];
  const seenTrashDoc = new Set<string>();
  const uniqueTrashedDocs = trashedDocs.filter((doc) => {
    if (seenTrashDoc.has(doc.id)) return false;
    seenTrashDoc.add(doc.id);
    return true;
  });

  const blobsById = new Map<string, BlobItem>();
  for (const b of blobs) blobsById.set(b.id, b);

  const liveBlobs = blobs.filter((b) => !b.broken && b.available);
  const trashedBlobs = blobs.filter((b) => b.broken || !b.available);

  const fileEntries: FinderEntry[] = [];

  for (const doc of liveDocs) {
    const fullPath = docLogicalPath(doc, fsState.doc_paths);
    const segs = cleanSegments(fullPath);
    const leaf = segs[segs.length - 1] ?? doc.doc_key;
    const parentPath = segs.slice(0, -1).join("/");
    const uid = `doc:${doc.id}`;
    fileEntries.push({
      uid,
      kind: "doc",
      name: leaf.endsWith(".md") ? leaf : `${leaf}.md`,
      path: fullPath,
      parentPath,
      namespace: segs[0] || doc.namespace || "default",
      modifiedAt: doc.updated_at,
      author: doc.updated_by,
      version: doc.version,
      colorTags: getTags(uid),
      fileType: "markdown",
      doc,
    });
  }

  for (const blob of liveBlobs) {
    const fullPath = blobLogicalPath(blob);
    const segs = cleanSegments(fullPath);
    const leaf = segs[segs.length - 1] ?? blob.file_name;
    const parentPath = segs.slice(0, -1).join("/");
    const uid = `blob:${blob.id}`;
    fileEntries.push({
      uid,
      kind: "blob",
      name: leaf,
      path: fullPath,
      parentPath,
      namespace: segs[0] ?? "uploads",
      modifiedAt: blob.created_at,
      author: blob.uploader,
      sizeBytes: blob.byte_size,
      colorTags: getTags(uid),
      fileType: classifyBlobType(leaf, blob.media_type),
      blob,
    });
  }

  // APFS-style zero-copy blob clones
  for (const [cloneId, clone] of Object.entries(fsState.blob_clones ?? {})) {
    if (clone.trashed) continue;
    const backing = blobsById.get(clone.blob_id);
    if (!backing || backing.broken || !backing.available) continue;
    const fullPath = cleanSegments(clone.path).join("/");
    if (!fullPath) continue;
    const segs = cleanSegments(fullPath);
    const leaf = segs[segs.length - 1] ?? backing.file_name;
    const parentPath = segs.slice(0, -1).join("/");
    const uid = `clone:${cloneId}`;
    fileEntries.push({
      uid,
      kind: "blob",
      name: leaf,
      path: fullPath,
      parentPath,
      namespace: segs[0] ?? "uploads",
      modifiedAt: clone.created_at || backing.created_at,
      author: clone.uploader || backing.uploader,
      sizeBytes: backing.byte_size,
      colorTags: getTags(uid),
      fileType: classifyBlobType(leaf, backing.media_type),
      blob: backing,
      cloneId,
    });
  }

  // Synthesize every ancestor folder from live files, registered namespaces, and server-persisted folders.
  const folderMeta = new Map<
    string,
    { modifiedAt: string; author: string; isNamespace: boolean }
  >();

  const ensureFolder = (folderPath: string, modifiedAt = "", author = "—", isNs = false) => {
    const segs = cleanSegments(folderPath);
    for (let i = 1; i <= segs.length; i += 1) {
      const sub = segs.slice(0, i).join("/");
      const current = folderMeta.get(sub);
      if (!current) {
        folderMeta.set(sub, {
          modifiedAt,
          author: i === segs.length ? author : "—",
          isNamespace: i === 1 && (isNs || nsSet.has(segs[0])),
        });
      } else {
        if (modifiedAt && (!current.modifiedAt || modifiedAt > current.modifiedAt)) {
          current.modifiedAt = modifiedAt;
        }
        if (i === segs.length && author && author !== "—" && current.author === "—") {
          current.author = author;
        }
      }
    }
  };

  for (const ns of nsSet) {
    ensureFolder(ns, "", "system", true);
  }
  if (liveBlobs.length > 0) {
    ensureFolder("uploads", "", "system", false);
  }
  for (const [fPath, meta] of Object.entries(fsState.folders ?? {})) {
    ensureFolder(fPath, meta?.created_at || "", meta?.created_by || "—", false);
  }
  for (const lf of localFolders) {
    ensureFolder(lf, "", "—", false);
  }
  for (const entry of fileEntries) {
    if (entry.parentPath) {
      ensureFolder(entry.parentPath, entry.modifiedAt, "—", false);
    }
  }

  // Compute direct child counts and recursive byte sizes for folders
  const directChildrenCount = new Map<string, number>();
  const folderBytes = new Map<string, number>();
  const bumpParent = (parent: string) => {
    directChildrenCount.set(parent, (directChildrenCount.get(parent) ?? 0) + 1);
  };

  for (const folderPath of folderMeta.keys()) {
    const segs = cleanSegments(folderPath);
    const parent = segs.slice(0, -1).join("/");
    bumpParent(parent);
  }
  for (const entry of fileEntries) {
    bumpParent(entry.parentPath);
    if (entry.sizeBytes) {
      const segs = cleanSegments(entry.parentPath);
      for (let i = 1; i <= segs.length; i += 1) {
        const anc = segs.slice(0, i).join("/");
        folderBytes.set(anc, (folderBytes.get(anc) ?? 0) + entry.sizeBytes);
      }
    }
  }

  const folderEntries: FinderEntry[] = Array.from(folderMeta.entries()).map(
    ([folderPath, info]) => {
      const segs = cleanSegments(folderPath);
      const name = segs[segs.length - 1] ?? folderPath;
      const parentPath = segs.slice(0, -1).join("/");
      const uid = `folder:${folderPath}`;
      return {
        uid,
        kind: "folder",
        name,
        path: folderPath,
        parentPath,
        namespace: segs[0] ?? "default",
        modifiedAt: info.modifiedAt,
        author: info.author,
        childCount: directChildrenCount.get(folderPath) ?? 0,
        totalBytes: folderBytes.get(folderPath) ?? 0,
        colorTags: getTags(uid),
        fileType: info.isNamespace ? "namespace" : "folder",
      };
    },
  );

  // Build Trash entries (trashed top-level folders, archived docs, deleted blobs, trashed clones)
  const trashedFolderPaths = Object.keys(fsState.trashed_folders ?? {}).sort();
  const topTrashedFolders = trashedFolderPaths.filter(
    (p) => !trashedFolderPaths.some((other) => other !== p && p.startsWith(`${other}/`)),
  );

  const trashEntries: FinderEntry[] = [
    ...topTrashedFolders.map((fPath): FinderEntry => {
      const segs = cleanSegments(fPath);
      const meta = fsState.trashed_folders[fPath];
      return {
        uid: `trash-folder:${fPath}`,
        kind: "folder",
        name: segs[segs.length - 1] ?? fPath,
        path: fPath,
        parentPath: segs.slice(0, -1).join("/"),
        namespace: segs[0] ?? "default",
        modifiedAt: meta?.trashed_at || "",
        author: meta?.trashed_by || "—",
        childCount: 0,
        colorTags: getTags(`folder:${fPath}`),
        fileType: "folder",
        trashed: true,
      };
    }),
    ...uniqueTrashedDocs.map((doc): FinderEntry => {
      const fullPath = docLogicalPath(doc, fsState.doc_paths);
      const segs = cleanSegments(fullPath);
      const leaf = segs[segs.length - 1] || doc.doc_key;
      return {
        uid: `trash-doc:${doc.id}`,
        kind: "doc",
        name: leaf.endsWith(".md") ? leaf : `${leaf}.md`,
        path: fullPath,
        parentPath: segs.slice(0, -1).join("/"),
        namespace: doc.namespace || "default",
        modifiedAt: doc.archived_at || doc.updated_at,
        author: doc.archived_by || doc.updated_by,
        version: doc.version,
        colorTags: getTags(`doc:${doc.id}`),
        fileType: "markdown",
        doc,
        trashed: true,
      };
    }),
    ...trashedBlobs.map((blob): FinderEntry => {
      const segs = cleanSegments(blob.file_name);
      const leaf = segs[segs.length - 1] ?? blob.file_name;
      return {
        uid: `trash-blob:${blob.id}`,
        kind: "blob",
        name: leaf,
        path: blob.file_name,
        parentPath: segs.slice(0, -1).join("/"),
        namespace: segs[0] ?? "uploads",
        modifiedAt: blob.created_at,
        author: blob.uploader,
        sizeBytes: blob.byte_size,
        colorTags: getTags(`blob:${blob.id}`),
        fileType: classifyBlobType(leaf, blob.media_type),
        blob,
        trashed: true,
      };
    }),
    ...Object.entries(fsState.blob_clones ?? {})
      .filter(([, c]) => Boolean(c.trashed) && blobsById.has(c.blob_id))
      .map(([cloneId, c]): FinderEntry => {
        const backing = blobsById.get(c.blob_id)!;
        const segs = cleanSegments(c.path);
        const leaf = segs[segs.length - 1] ?? backing.file_name;
        return {
          uid: `trash-clone:${cloneId}`,
          kind: "blob",
          name: leaf,
          path: c.path,
          parentPath: segs.slice(0, -1).join("/"),
          namespace: segs[0] ?? "uploads",
          modifiedAt: c.created_at || backing.created_at,
          author: c.uploader || backing.uploader,
          sizeBytes: backing.byte_size,
          colorTags: getTags(`clone:${cloneId}`),
          fileType: classifyBlobType(leaf, backing.media_type),
          blob: backing,
          cloneId,
          trashed: true,
        };
      }),
  ];

  const allEntries = [...folderEntries, ...fileEntries];

  function childrenOf(folderPath: string): FinderEntry[] {
    const clean = cleanSegments(folderPath).join("/");
    return allEntries.filter((entry) => entry.parentPath === clean);
  }

  return {
    namespaces: Array.from(nsSet).sort((a, b) => a.localeCompare(b)),
    allFolderPaths: folderEntries.map((f) => f.path).sort((a, b) => a.localeCompare(b)),
    folderEntries,
    fileEntries,
    trashEntries,
    childrenOf,
  };
}

export function sortFinderEntries(
  items: FinderEntry[],
  sortBy: FinderSortKey,
  direction: "asc" | "desc",
): FinderEntry[] {
  const factor = direction === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    if (a.kind === "folder" && b.kind !== "folder") return -1;
    if (a.kind !== "folder" && b.kind === "folder") return 1;

    if (sortBy === "modified") {
      const cmp = (a.modifiedAt || "").localeCompare(b.modifiedAt || "");
      if (cmp !== 0) return cmp * factor;
    } else if (sortBy === "kind") {
      const cmp = a.fileType.localeCompare(b.fileType);
      if (cmp !== 0) return cmp * factor;
    } else if (sortBy === "size") {
      const sa = a.sizeBytes ?? a.totalBytes ?? a.childCount ?? a.version ?? 0;
      const sb = b.sizeBytes ?? b.totalBytes ?? b.childCount ?? b.version ?? 0;
      if (sa !== sb) return (sa - sb) * factor;
    }
    return (
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) *
      (sortBy === "name" ? factor : 1)
    );
  });
}
