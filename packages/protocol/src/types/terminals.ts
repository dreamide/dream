// Terminals a Host runs.

export interface TerminalStartResponse {
  status: string;
  pid?: number;
  transport?: "pty" | "pipe";
  shell?: string;
}

export interface TerminalOutputDiagnostics {
  /** The terminal session (one project can have several). */
  sessionId: string;
  outstanding: number;
  queued: number;
  pendingBatches: number;
  paused: boolean;
  peakOutstanding: number;
  maxAcknowledgmentMs: number;
  pauseDurationMs: number;
}

export interface TerminalShellOption {
  id: string;
  label: string;
  shellPath: string;
}

export interface TerminalDataEvent {
  /** The terminal session (one project can have several). */
  sessionId: string;
  chunk: string;
  generation?: string;
  sequence?: number;
}

export interface TerminalOutputAcknowledgment {
  /** The terminal session (one project can have several). */
  sessionId: string;
  generation: string;
  sequence: number;
}

export interface TerminalStatusEvent {
  /** The terminal session (one project can have several). */
  sessionId: string;
  status: "running" | "stopped";
  transport?: "pty" | "pipe";
  shell?: string;
  pid?: number;
  code?: number | null;
  /** The signal that ended it, by name (`SIGTERM`). */
  signal?: string | null;
}
