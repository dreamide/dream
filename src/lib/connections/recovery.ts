/** Connection recovery owns lifecycle policy; sockets and catalogs own their state. */
import type {
  ConnectionSupervisor,
  LifecycleSignals,
  ResumeEvent,
} from "./supervisor";

export const STALE_AFTER_HIDDEN_MS = 15_000;

interface RecoverySocket {
  connect(): void;
  suspend(): void;
}

export interface RecoveryWorkspace {
  /** Eligible hosts, empty until the workspace is hydrated. */
  hydrated(): boolean;
  isLoaded(): boolean;
  /** Whether an explicit connect flow is currently loading this host. */
  isConnecting?: () => boolean;
  catalogs: {
    suspend(): void;
    resume(): void;
    refresh(): Promise<void>;
  };
  reattach(): void;
}

export const createConnectionRecovery = (supervisor: ConnectionSupervisor) => {
  let socket: RecoverySocket | undefined;
  let attempt: symbol | undefined;
  let stale = false;
  let paused = false;
  let workspace: RecoveryWorkspace | null = null;
  let stopLifecycle: (() => void) | undefined;

  const canConnect = () => {
    const { status } = supervisor.get();
    return !paused && status !== "unauthorized" && status !== "incompatible";
  };
  const suspend = () => {
    stale = true;
    attempt = undefined;
    socket?.suspend();
    workspace?.catalogs.suspend();
  };

  const recover = async (replace: boolean) => {
    if (!canConnect()) return;
    const target = workspace;
    if (replace) suspend();
    const token = Symbol();
    attempt = token;
    const current = () => attempt === token && canConnect();
    try {
      if (!current()) return;
      socket?.connect();
      if (target && target === workspace && target.hydrated()) {
        target.catalogs.resume();
        await target.catalogs.refresh();
        if (current() && target === workspace && target.hydrated()) {
          stale = false;
          target.reattach();
        }
      }
    } catch {
      // Request outcomes and catalog readiness retain the visible error.
    } finally {
      if (attempt === token) attempt = undefined;
    }
  };

  const resume = async ({ hiddenMs, reason }: ResumeEvent) => {
    if (reason === "online" || hiddenMs >= STALE_AFTER_HIDDEN_MS)
      await recover(true);
    else if (canConnect()) socket?.connect();
  };
  const stopResume = supervisor.onResume((event) => {
    void resume(event);
  });
  const stopState = supervisor.subscribe((state) => {
    if (!canConnect()) {
      suspend();
    } else if (state.status === "reconnecting" || state.status === "offline") {
      stale = true;
      attempt = undefined;
      workspace?.catalogs.suspend();
      socket?.connect();
    } else if (state.status === "ready" && !attempt) {
      socket?.connect();
      if (
        !workspace?.isConnecting?.() &&
        workspace?.hydrated() &&
        (stale || !workspace.isLoaded())
      )
        void recover(false);
    }
  });

  return {
    canConnect,
    pause() {
      paused = true;
      suspend();
    },
    reactivate() {
      paused = false;
      supervisor.clear();
      return recover(false);
    },
    /** Whether a workspace is bound to handle automatic catalog recovery. */
    hasWorkspace: () => workspace !== null,
    /** Records that the Host's catalog was just loaded outside recovery. */
    markFresh: () => {
      stale = false;
    },
    /** A verified replacement route invalidates observers of the old route. */
    replace: () => recover(true),
    resume,
    start({ lifecycle }: { lifecycle: LifecycleSignals }) {
      stopLifecycle?.();
      stopLifecycle = supervisor.follow(lifecycle);
    },
    registerSocket(next: RecoverySocket) {
      socket = next;
      return () => {
        if (socket === next) {
          suspend();
          socket = undefined;
        }
      };
    },
    bindWorkspace(next: RecoveryWorkspace) {
      workspace = next;
      return () => {
        if (workspace !== next) return;
        if (attempt) next.catalogs.suspend();
        attempt = undefined;
        workspace = null;
      };
    },
    dispose() {
      stopLifecycle?.();
      stopResume();
      stopState();
      suspend();
      socket = undefined;
      workspace = null;
    },
  };
};

export type ConnectionRecovery = ReturnType<typeof createConnectionRecovery>;
