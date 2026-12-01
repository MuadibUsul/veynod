import type { BlobItem, DocumentSummary } from "../types";

export type FinderItemKind = "folder" | "doc" | "blob";

export type FinderSmartScope =
  | "all"
  | "recents"
  | "docs"
  | "media"
  | "trash"
  | "tag:verified"
  | "tag:review"
  | "tag:tainted"
  | "tag:locked";

export type FinderViewMode = "icons" | "list" | "columns";
export type FinderSortKey = "name" | "modified" | "kind" | "size";

export interface FinderEntry {
  uid: string;
  kind: FinderItemKind;
  name: string;
  /** Full logical path from root, e.g. "default/specs/auth" or "media/logo.png". */
  path: string;
  parentPath: string;
  namespace: string;
  modifiedAt: string;
  author: string;
  sizeBytes?: number;
  version?: number;
  childCount?: number;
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
  trashed?: boolean;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;
const PDF_EXT = /\.pdf$/i;
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|py|rs|go|java|c|cpp|h|sh|sql|css|html|toml|ya?ml)$/i;
const DATA_EXT = /\.(json|jsonl|csv|tsv|parquet|xml)$/i;
const ARCHIVE_EXT = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|mkv|avi)$/i;
const TEXT_PREVIEW_EXT = /\.(md|markdown|txt|log|json|jsonl|csv|tsv|ya?ml|toml|xml|py|ts|tsx|js|mjs|sh|sql|css|html)$/i;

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
  return rawPath
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Normalize a document's logical path inside Finder:
 * Namespace forms the top-level volume/folder unless doc_key already starts with `<namespace>/`.
 */
export function docLogicalPath(doc: DocumentSummary): string {
  const ns = (doc.namespace || "default").trim() || "default";
  const keyParts = cleanSegments(doc.doc_key);
  if (keyParts.length === 0) return `${ns}/${doc.id}`;
  if (keyParts[0] === ns && keyParts.length > 1) {
    return keyParts.join("/");
  }
  return [ns, ...keyParts].join("/");
}

/**
 * Normalize a blob's logical path inside Finder:
 * If `file_name` contains slashes whose first segment matches a known namespace, place it there;
 * otherwise place it under `uploads/<file_name>` (or its own folder prefix under `uploads/`).
 */
export function blobLogicalPath(blob: BlobItem, knownNamespaces: Set<string>): string {
  const parts = cleanSegments(blob.file_name);
  if (parts.length === 0) return `uploads/${blob.id}`;
  if (parts.length > 1 && knownNamespaces.has(parts[0])) {
    return parts.join("/");
  }
  if (parts[0] === "uploads") return parts.join("/");
  return ["uploads", ...parts].join("/");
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
  virtualFolders,
}: {
  documents: DocumentSummary[];
  archivedDocuments: DocumentSummary[];
  blobs: BlobItem[];
  namespaces: string[];
  virtualFolders: string[];
}) {
  const nsSet = new Set<string>(namespaces.length > 0 ? namespaces : ["default"]);
  for (const doc of documents) {
    if (doc.namespace) nsSet.add(doc.namespace);
  }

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

  const liveBlobs = blobs.filter((b) => !b.broken && b.available);
  const trashedBlobs = blobs.filter((b) => b.broken || !b.available);

  const fileEntries: FinderEntry[] = [];

  for (const doc of liveDocs) {
    const fullPath = docLogicalPath(doc);
    const segs = cleanSegments(fullPath);
    const leaf = segs[segs.length - 1] ?? doc.doc_key;
    const parentPath = segs.slice(0, -1).join("/");
    fileEntries.push({
      uid: `doc:${doc.id}`,
      kind: "doc",
      name: doc.title?.trim() || leaf,
      path: fullPath,
      parentPath,
      namespace: doc.namespace || "default",
      modifiedAt: doc.updated_at,
      author: doc.updated_by,
      version: doc.version,
      fileType: "markdown",
      doc,
    });
  }

  for (const blob of liveBlobs) {
    const fullPath = blobLogicalPath(blob, nsSet);
    const segs = cleanSegments(fullPath);
    const leaf = segs[segs.length - 1] ?? blob.file_name;
    const parentPath = segs.slice(0, -1).join("/");
    const topNs = segs[0] ?? "uploads";
    fileEntries.push({
      uid: `blob:${blob.id}`,
      kind: "blob",
      name: leaf,
      path: fullPath,
      parentPath,
      namespace: topNs,
      modifiedAt: blob.created_at,
      author: blob.uploader,
      sizeBytes: blob.byte_size,
      fileType: classifyBlobType(leaf, blob.media_type),
      blob,
    });
  }

  // Synthesize every ancestor folder from live files, registered namespaces, and user-created empty folders.
  const folderMeta = new Map<
    string,
    { modifiedAt: string; count: number; isNamespace: boolean }
  >();

  const ensureFolder = (folderPath: string, modifiedAt = "", isNs = false) => {
    const segs = cleanSegments(folderPath);
    for (let i = 1; i <= segs.length; i += 1) {
      const sub = segs.slice(0, i).join("/");
      const current = folderMeta.get(sub);
      if (!current) {
        folderMeta.set(sub, {
          modifiedAt,
          count: 0,
          isNamespace: i === 1 && (isNs || nsSet.has(segs[0])),
        });
      } else if (modifiedAt && (!current.modifiedAt || modifiedAt > current.modifiedAt)) {
        current.modifiedAt = modifiedAt;
      }
    }
  };

  for (const ns of nsSet) {
    ensureFolder(ns, "", true);
  }
  if (liveBlobs.length > 0) {
    ensureFolder("uploads", "", false);
  }
  for (const vf of virtualFolders) {
    ensureFolder(vf, new Date().toISOString(), false);
  }
  for (const entry of fileEntries) {
    if (entry.parentPath) {
      ensureFolder(entry.parentPath, entry.modifiedAt, false);
    }
  }

  // Compute direct child counts for each folder.
  const directChildrenCount = new Map<string, number>();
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
  }

  const folderEntries: FinderEntry[] = Array.from(folderMeta.entries()).map(
    ([folderPath, info]) => {
      const segs = cleanSegments(folderPath);
      const name = segs[segs.length - 1] ?? folderPath;
      const parentPath = segs.slice(0, -1).join("/");
      return {
        uid: `folder:${folderPath}`,
        kind: "folder",
        name,
        path: folderPath,
        parentPath,
        namespace: segs[0] ?? "default",
        modifiedAt: info.modifiedAt,
        author: "—",
        childCount: directChildrenCount.get(folderPath) ?? 0,
        fileType: info.isNamespace ? "namespace" : "folder",
      };
    },
  );

  const trashEntries: FinderEntry[] = [
    ...uniqueTrashedDocs.map((doc): FinderEntry => {
      const fullPath = docLogicalPath(doc);
      const segs = cleanSegments(fullPath);
      return {
        uid: `trash-doc:${doc.id}`,
        kind: "doc",
        name: doc.title?.trim() || segs[segs.length - 1] || doc.doc_key,
        path: fullPath,
        parentPath: segs.slice(0, -1).join("/"),
        namespace: doc.namespace || "default",
        modifiedAt: doc.archived_at || doc.updated_at,
        author: doc.archived_by || doc.updated_by,
        version: doc.version,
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
        parentPath: "",
        namespace: "uploads",
        modifiedAt: blob.created_at,
        author: blob.uploader,
        sizeBytes: blob.byte_size,
        fileType: classifyBlobType(leaf, blob.media_type),
        blob,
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
    // Folders always group first in Finder unless sorting by modified date in Recents.
    if (a.kind === "folder" && b.kind !== "folder") return -1;
    if (a.kind !== "folder" && b.kind === "folder") return 1;

    if (sortBy === "modified") {
      const cmp = (a.modifiedAt || "").localeCompare(b.modifiedAt || "");
      if (cmp !== 0) return cmp * factor;
    } else if (sortBy === "kind") {
      const cmp = a.fileType.localeCompare(b.fileType);
      if (cmp !== 0) return cmp * factor;
    } else if (sortBy === "size") {
      const sa = a.sizeBytes ?? (a.childCount ?? a.version ?? 0);
      const sb = b.sizeBytes ?? (b.childCount ?? b.version ?? 0);
      if (sa !== sb) return (sa - sb) * factor;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) *
      (sortBy === "name" ? factor : 1);
  });
}
