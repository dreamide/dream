import {
  API_SESSION_TOKEN_HEADER,
  getApiSessionToken,
  workspaceSignal,
} from "../api-session";
import { CLIENT_ID, CLIENT_ID_HEADER } from "../client-id";
import { getClientPlatform } from "./platform";
import { connectionSupervisor } from "./runtime";

export interface HostEndpoint {
  /** `path` (an `/api/...` route) as this client sends it to the host. */
  url(path: string): string;
  /** Headers every request to the host carries (its credential, the client id). */
  headers: Record<string, string>;
  credentials: RequestCredentials;
}

export const resolveHostEndpoint = (): HostEndpoint => {
  const platform = getClientPlatform();
  const headers: Record<string, string> = { [CLIENT_ID_HEADER]: CLIENT_ID };
  if (platform.kind === "desktop") {
    const token = getApiSessionToken();
    if (token) headers[API_SESSION_TOKEN_HEADER] = token;
  }
  return {
    credentials: "same-origin",
    headers,
    url: (path) => path,
  };
};

const assertApiPath = (path: string) => {
  if (!path.startsWith("/api/")) {
    throw new Error(`Not a host API path: ${path}`);
  }
};

const mergeHeaders = (base: Record<string, string>, extra?: HeadersInit) => {
  const headers = new Headers(extra);
  for (const [name, value] of Object.entries(base)) headers.set(name, value);
  return headers;
};

const isAbort = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";

/** Tells the supervisor what a response says about the host. */
export const reportHostResponse = (response: Response, reason = "") => {
  if (
    response.status === 503 &&
    response.headers.get("X-Dream-Host-Offline") === "1"
  ) {
    connectionSupervisor.report("unreachable", reason || null);
    return;
  }
  const refusal = response.headers.get("X-Dream-Host-Refusal");
  if (refusal && refusal !== "unauthorized") {
    connectionSupervisor.set(
      "incompatible",
      "The Host identity or protocol changed. Restart Dream to verify it.",
    );
    return;
  }
  if (response.status === 401) {
    connectionSupervisor.report(
      "unauthorized",
      reason || "Pair this device with the host again.",
    );
    return;
  }
  // An SPA fallback serving index.html for an `/api/` route is not a live host.
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.toLowerCase().includes("text/html")) {
    return;
  }
  connectionSupervisor.report("ok", null);
};

/**
 * A status a host may answer differently soon (a server error, a timeout,
 * too many requests): worth asking again, not a refusal.
 */
export const isTransientHostStatus = (status: number) =>
  status >= 500 || status === 408 || status === 429;

/**
 * Sends one request to the Host the way every request to a host goes: it
 * never follows a redirect (it carries the host's credential), and the
 * connection supervisor hears what the host answered, or that it could not
 * be reached. A request its caller aborted says nothing about the host.
 * `input` is already the host's URL (`hostFetch`, or the chat transport's
 * `hostRequestOptions`).
 */
export const fetchFromHost = async (
  input: RequestInfo | URL,
  init: RequestInit = {},
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<Response> => {
  let response: Response;
  const workspace = workspaceSignal();
  workspace.throwIfAborted();
  const signal = init.signal
    ? AbortSignal.any([workspace, init.signal])
    : workspace;
  try {
    response = await fetchImpl(input, { ...init, signal, redirect: "error" });
    workspace.throwIfAborted();
  } catch (error) {
    if (!signal.aborted && !isAbort(error))
      connectionSupervisor.report(
        "unreachable",
        error instanceof Error ? error.message : String(error),
      );
    throw error;
  }
  if (!init.signal?.aborted) reportHostResponse(response);
  return response;
};

/**
 * `fetch` for one host's `/api/` path, with its credential. Reports the
 * outcome to the connection supervisor; a network failure rejects as
 * `fetch` does, after being reported.
 */
export const hostFetch = async (
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<Response> => {
  assertApiPath(path);
  const endpoint = resolveHostEndpoint();
  return fetchFromHost(
    endpoint.url(path),
    {
      ...init,
      credentials: endpoint.credentials,
      headers: mergeHeaders(endpoint.headers, init.headers),
    },
    fetchImpl,
  );
};

/**
 * What the AI SDK chat transport needs for one of the Host's paths: its
 * URL, headers and credentials mode (the transport sends the request).
 */
export const hostRequestOptions = (path: string) => {
  assertApiPath(path);
  const endpoint = resolveHostEndpoint();
  return {
    api: endpoint.url(path),
    credentials: endpoint.credentials,
    headers: endpoint.headers,
  };
};
