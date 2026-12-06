// A chat's checkpoints: what changed since one, and restoring it.

export interface CheckpointChangesResponse {
  complete: boolean;
  files: CheckpointChangeEntry[];
}

/**
 * One file's change since a checkpoint. `parsedDiff` is the diff as
 * `@pierre/diffs` parses it (`FileDiffMetadata`), which a client names as
 * `ParsedDiff`.
 */
export interface CheckpointDiffResponse<ParsedDiff = unknown> {
  binary: boolean;
  diff: string;
  filePath: string;
  parsedDiff: ParsedDiff | null;
  previousPath: string | null;
  status: CheckpointChangeStatus;
}

export interface CheckpointRestoreResponse {
  results: CheckpointRestoreResult[];
}

export interface CheckpointChangeEntry {
  additions: number;
  binary: boolean;
  deletions: number;
  filePath: string;
  modifiedSince: boolean;
  previousPath: string | null;
  status: CheckpointChangeStatus;
}

export type CheckpointChangeStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed";

export interface CheckpointRestoreResult {
  filePath: string;
  message: string | null;
  status: "restored" | "conflict" | "error";
}
