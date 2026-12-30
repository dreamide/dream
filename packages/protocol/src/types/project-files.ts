// A Project's files: listings, reads, writes and search.

export type ProjectDirectoryEntryKind = "directory" | "file" | "symlink";

export interface ProjectDirectoryEntry {
  kind: ProjectDirectoryEntryKind;
  path: string;
}

export interface ProjectDirectoryResponse {
  directory: string;
  entries: ProjectDirectoryEntry[];
}

export interface ProjectFilesResponse {
  count: number;
  files: string[];
}

export interface CollectionHistoryImage {
  /** Relative to the collection's folder. It may be gone. */
  file: string;
  /** The image it was made from, or null for one made from none. */
  parent: string | null;
  /** What was asked for, or null when it is not known. */
  prompt: string | null;
  /** Shared by the images made from one another. */
  stack: string;
}

export interface CollectionHistoryResponse {
  /** Oldest first. */
  images: CollectionHistoryImage[];
}

export type ProjectFileLineEnding = "crlf" | "lf";

export interface ProjectFileReadResponse {
  content: string;
  /** Set when a line range was asked for. */
  endLine?: number;
  filePath: string;
  lineEnding: ProjectFileLineEnding;
  readOnlyReason: string | null;
  startLine?: number;
  writable: boolean;
}

export interface ProjectFileWriteResponse {
  content: string;
  filePath: string;
  lineEnding: ProjectFileLineEnding;
}

export interface ProjectIconResponse {
  /** Normalized by the caller (`normalizeProjectIconResponse`). */
  icon: unknown;
}

/** One line of a file that matched a project search. */
export interface ProjectSearchLine {
  /** 1-based line number. */
  line: number;
  /** The first match on the line: its 0-based column and length. */
  column: number;
  length: number;
  /** Retained matches on the line; the result limit can cut this short. */
  matchCount: number;
  /** The line as shown: indentation dropped, long lines cut with "…". */
  preview: string;
  /** Each match as [start, end) offsets into `preview`. */
  ranges: [number, number][];
}

export interface ProjectSearchFile {
  /** Project-relative POSIX path. */
  path: string;
  lines: ProjectSearchLine[];
}

export interface ProjectSearchResponse {
  files: ProjectSearchFile[];
  matchCount: number;
  /** An additional match was found beyond the retained result limit. */
  truncated: boolean;
}
