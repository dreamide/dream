/**
 * One connection supervisor per client: the state of its connection to
 * each host, and the lifecycle signals (foregrounding, coming back online)
 * that tell the host sockets, catalogs and streams to check theirs.
 *
 * Connection state is about the transport and the credential only:
 *
 *   connecting     a first attempt is under way
 *   ready          requests reach the host and are authorized
 *   reconnecting   it was ready; the host is unreachable for now
 *   unauthorized   the host refused this client's credential (revoked,
 *                  expired, never paired): retrying will not help
 *   incompatible   the host is not one this client may use (another host,
 *                  a protocol it does not speak): retrying will not help
 *   offline        not reachable, and not known to have been ready
 *
 * Whether the host's catalog is loaded is separate (the store's catalog
 * lifecycle, store/catalog-actions.ts): a ready connection can still
 * be loading its catalog.
 *
 * Pure apart from the lifecycle port, which is injected.
 */

export type ConnectionStatus =
  | "connecting"
  | "ready"
  | "reconnecting"
  | "unauthorized"
  | "incompatible"
  | "offline";

export interface ConnectionState {
  status: ConnectionStatus;
  /** Why it is not ready, for the user. */
  error: string | null;
  /** When it entered this status. */
  since: number;
}

const OFFLINE_CONNECTION_STATE: ConnectionState = Object.freeze({
  error: null,
  since: 0,
  status: "offline",
});

/** What one request found out about its host. */
export type RequestOutcome = "ok" | "unauthorized" | "unreachable";

/** Lifecycle signals from the platform (a page, a native app). */
export interface LifecycleSignals {
  /** The client came back to the foreground after `hiddenMs` away. */
  onForeground(listener: (hiddenMs: number) => void): () => void;
  /** The device's network came back. */
  onOnline(listener: () => void): () => void;
}

export interface ResumeEvent {
  /** `foreground` after being hidden; `online` after a network change. */
  reason: "foreground" | "online";
  hiddenMs: number;
}

/** States a request outcome cannot change: retrying will not help. */
const TERMINAL: ReadonlySet<ConnectionStatus> = new Set([
  "unauthorized",
  "incompatible",
]);

export const createConnectionSupervisor = ({
  now = () => Date.now(),
}: {
  now?: () => number;
} = {}) => {
  let state = OFFLINE_CONNECTION_STATE;
  let judge = false;
  const listeners = new Set<(state: ConnectionState) => void>();
  const resumeListeners = new Set<(event: ResumeEvent) => void>();

  const set = (status: ConnectionStatus, error: string | null = null) => {
    const previous = state;
    if (previous?.status === status && previous.error === error) return;
    const next = { error, since: now(), status };
    state = next;
    for (const listener of listeners) listener(next);
  };

  const resume = (event: ResumeEvent) => {
    for (const listener of resumeListeners) listener(event);
  };

  return {
    /** The host's state; `offline` for one never seen. */
    get: (): ConnectionState => state,

    /** Calls `listener` with each change; returns its removal. */
    subscribe(listener: (state: ConnectionState) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Sets a host's state from its route's owner (a status event). */
    set,

    /**
     * Has the Host's state follow its own requests from now on, starting
     * at `connecting`.
     */
    judgeByRequests() {
      judge = true;
      if (state === OFFLINE_CONNECTION_STATE) set("connecting");
    },

    /** What a request to the Host found; ignored unless judged by requests. */
    report(outcome: RequestOutcome, error: string | null) {
      if (!judge) return;
      const current = state?.status ?? "connecting";
      if (outcome === "ok") {
        // A host that refused this client stays refused until a new
        // credential or route is in place (clear), however many of its
        // public requests succeed.
        if (!TERMINAL.has(current)) set("ready");
        return;
      }
      if (outcome === "unauthorized") {
        set("unauthorized", error);
        return;
      }
      if (TERMINAL.has(current)) return;
      set(
        current === "ready" || current === "reconnecting"
          ? "reconnecting"
          : "offline",
        error,
      );
    },

    /** A refused state no longer applies (re-paired, route changed). */
    clear() {
      const current = state?.status;
      if (current && TERMINAL.has(current)) set("connecting");
    },

    /**
     * Calls `listener` when the client should check its connections
     * (foregrounded, back online); returns its removal.
     */
    onResume(listener: (event: ResumeEvent) => void) {
      resumeListeners.add(listener);
      return () => {
        resumeListeners.delete(listener);
      };
    },

    /** Starts following the platform's lifecycle; returns the stop. */
    follow(signals: LifecycleSignals) {
      const stops = [
        signals.onForeground((hiddenMs) =>
          resume({ hiddenMs, reason: "foreground" }),
        ),
        signals.onOnline(() => resume({ hiddenMs: 0, reason: "online" })),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },

    /** Resumes now, as a lifecycle signal would (and for tools). */
    resume,
  };
};

export type ConnectionSupervisor = ReturnType<
  typeof createConnectionSupervisor
>;

/**
 * A page's lifecycle: visible again (or restored from the back/forward
 * cache) and back online. A desktop window has the same events (minimized
 * and restored), where the checks are cheap and harmless.
 */
export const createPageLifecycle = (
  target: {
    document: Pick<Document, "visibilityState" | "addEventListener"> &
      Pick<Document, "removeEventListener">;
    window: Pick<Window, "addEventListener" | "removeEventListener">;
  } = { document, window },
  now = () => Date.now(),
): LifecycleSignals => ({
  onForeground(listener) {
    let hiddenAt: number | null =
      target.document.visibilityState === "hidden" ? now() : null;
    const onVisibility = () => {
      if (target.document.visibilityState === "hidden") {
        hiddenAt ??= now();
        return;
      }
      if (hiddenAt === null) return;
      const hiddenMs = now() - hiddenAt;
      hiddenAt = null;
      listener(hiddenMs);
    };
    // Restored from the back/forward cache: everything was frozen.
    const onPageShow = (event: Event) => {
      if ((event as PageTransitionEvent).persisted) {
        listener(Number.POSITIVE_INFINITY);
      }
    };
    target.document.addEventListener("visibilitychange", onVisibility);
    target.window.addEventListener("pageshow", onPageShow);
    return () => {
      target.document.removeEventListener("visibilitychange", onVisibility);
      target.window.removeEventListener("pageshow", onPageShow);
    };
  },
  onOnline(listener) {
    target.window.addEventListener("online", listener);
    return () => target.window.removeEventListener("online", listener);
  },
});
