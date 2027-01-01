import { getDesktopApi } from "./electron";

/**
 * The header a desktop client's requests to its local API carry the
 * per-attachment token in (connections/host-endpoint.ts attaches it, to that
 * host's `/api/` paths only).
 */
export const API_SESSION_TOKEN_HEADER = "x-dream-api-token";

let resumedToken: string | undefined;
let controller = new AbortController();

export function getApiSessionToken(): string | null {
  return resumedToken ?? getDesktopApi()?.apiSessionToken ?? null;
}

export function workspaceSignal() {
  return controller.signal;
}

export function suspendAttachment() {
  controller.abort();
}

export function resumeAttachment(token: string) {
  resumedToken = token;
  controller = new AbortController();
}
