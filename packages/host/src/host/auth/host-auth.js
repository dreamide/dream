// Pairing and device sessions for a host's remote clients.
//
// The contract:
//
//   Pairing    A locally authorized operator (the desktop or a CLI holding
//              the host's launch token) or a device with `manage` mints a
//              pairing: the scopes it grants and a short code. It expires
//              after PAIRING_TTL_MS and works once.
//     code     8 characters (Crockford base32, 40 bits) typed on the other
//              computer with its name, which redeems it for a session at
//              once: whoever created the code is the one who approves it.
//              Attempts are rate limited host-wide, so a code cannot be
//              guessed in the minutes it lives.
//   Session    `dsess.<id>.<secret>`, held by the device: an HttpOnly cookie
//              for the same-origin web client, OS secure storage for native
//              ones. The host keeps only sha256(secret). A session expires
//              SESSION_IDLE_TTL_MS after it was last used; use and explicit
//              renewal extend it, and renewal never changes the credential,
//              so a healthy stream or socket is not replaced. Revocation is
//              immediate: its sockets and streams close, and nothing renews.
//   Tickets    A socket ticket is bound to the principal that asked for it,
//              and redeeming it checks again that the session is live.
//   App token  `dapp.<id>.<secret>`, an operator's credential for an app or
//              workflow, sent as a bearer token on either listener. It
//              carries a Grant (grants.js): scopes, a Project reach and a
//              permission ceiling, and optionally the browser origins it may
//              be used from. The host keeps only sha256(secret); it has no
//              idle expiry unless one was set, and revoking it closes its
//              streams and sockets at once. A pairing may carry a Grant
//              instead of making a device: its code redeems for a token.
//
// Pairings live in memory only (they last minutes; a restart
// forgets them). Sessions are kept in the host database through the save
// queue, and in memory for checking each request.
import {
  createHash,
  randomBytes as cryptoRandomBytes,
  timingSafeEqual,
} from "node:crypto";
import { hasScope, normalizeScopes } from "@dream/protocol/scopes.js";
import {
  DEFAULT_APP_GRANT,
  lowerCeiling,
  PERMISSION_MODES,
  parseCeiling,
  parseReach,
} from "./grants.js";

export const PAIRING_TTL_MS = 10 * 60_000;
export const SESSION_IDLE_TTL_MS = 30 * 24 * 60 * 60_000;
/** How stale `lastUsedAt` may get before a use is written down. */
const TOUCH_WRITE_MS = 60 * 60_000;
/** Revoked and expired sessions stay listed this long, then are dropped. */
const RETAIN_ENDED_MS = 30 * 24 * 60 * 60_000;
const CODE_ATTEMPTS_PER_MINUTE = 10;
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32
const MAX_DEVICE_NAME = 80;
const MAX_ORIGINS = 20;

/** Who is asking: this host's local operator, a paired device, or an app. */
/**
 * @typedef {{ kind: "local", scopes: string[] }
 *   | { kind: "session", sessionId: string, scopes: string[], deviceName: string }
 *   | { kind: "app", tokenId: string, name: string, scopes: string[], reach: any, ceiling: string, origins: string[] }} Principal
 */

export const LOCAL_PRINCIPAL = Object.freeze({
  kind: "local",
  scopes: Object.freeze(["view", "operate", "manage"]),
});

/** A refused pairing or session request, with its HTTP status. */
export class AuthError extends Error {
  /** @param {string} message @param {number} [status] */
  constructor(message, status = 401) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

const sha256 = (value) => createHash("sha256").update(value).digest();

const sameDigest = (expectedHex, value) => {
  const expected = Buffer.from(expectedHex, "hex");
  const actual = sha256(value);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
};

/** What an unknown App token's secret is compared with. */
const UNKNOWN_VERIFIER = "0".repeat(64);

/** A cap of `limit` events per `windowMs`, host-wide. */
const createRateLimiter = ({ limit, windowMs, now }) => {
  let times = [];
  return {
    /** Records an event; false when over the cap (the event is refused). */
    take() {
      const time = now();
      times = times.filter((at) => time - at < windowMs);
      if (times.length >= limit) return false;
      times.push(time);
      return true;
    },
  };
};

const normalizeDeviceName = (value, fallback = "Unnamed device") => {
  const name =
    typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return name.slice(0, MAX_DEVICE_NAME) || fallback;
};

/** Codes are read aloud and typed: case, dashes and look-alikes forgiven. */
export const normalizePairingCode = (value) =>
  typeof value === "string"
    ? value
        .toUpperCase()
        .replace(/[\s-]/g, "")
        .replace(/O/g, "0")
        .replace(/[IL]/g, "1")
    : "";

/**
 * Browser origins an App token may be used from: `scheme://host[:port]`,
 * cleaned; null when one is not an origin.
 * @param {unknown} value
 * @returns {string[] | null}
 */
export const parseOrigins = (value) => {
  const list =
    value === undefined || value === null
      ? []
      : Array.isArray(value)
        ? value
        : String(value).split(",");
  const origins = [];
  for (const item of list) {
    const text = typeof item === "string" ? item.trim() : "";
    if (!text) continue;
    let url;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.origin !== text.replace(/\/$/, "")
    )
      return null;
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  return origins.length <= MAX_ORIGINS ? origins : null;
};

/** What an App token looks like outside the host's own memory. */
const publicAppToken = (token) => ({
  ceiling: token.ceiling,
  createdAt: token.createdAt,
  expiresAt: token.expiresAt,
  grantedBy: token.grantedBy,
  id: token.id,
  lastUsedAt: token.lastUsedAt,
  name: token.name,
  origins: token.origins,
  reach: token.reach,
  revokedAt: token.revokedAt,
  scopes: token.scopes,
});

/** The principal's id among things it holds open: a session's or a token's. */
const holderOf = (principal) =>
  principal.kind === "session"
    ? principal.sessionId
    : principal.kind === "app"
      ? `app:${principal.tokenId}`
      : null;

/** What a session looks like outside the host's own memory. */
const publicSession = (session) => ({
  clientKind: session.clientKind,
  createdAt: session.createdAt,
  deviceName: session.deviceName,
  expiresAt: session.expiresAt,
  grantedBy: session.grantedBy,
  id: session.id,
  lastUsedAt: session.lastUsedAt,
  revokedAt: session.revokedAt,
  scopes: session.scopes,
});

/**
 * @param {{
 *   getWriter: () => import("../../storage/save-queue.js").StateWriter,
 *   getReader: () => { read: (type: string, payload?: object) => Promise<any> },
 *   now?: () => number,
 *   randomBytes?: (size: number) => Buffer,
 * }} options
 */
export function createHostAuth({
  getWriter,
  getReader,
  now = () => Date.now(),
  randomBytes = cryptoRandomBytes,
}) {
  /** @type {Map<string, import("./session-store.js").DeviceSessionRecord>} */
  const sessions = new Map();
  /** @type {Map<string, import("./app-token-store.js").AppTokenRecord>} */
  const appTokens = new Map();
  /** Last timestamp (ms) written to SQLite per session, to throttle touches. */
  /** @type {Map<string, number>} */
  const persistedTouchAt = new Map();
  /** Open sockets and streams per session, by how to close each. */
  /** @type {Map<string, Set<() => void>>} */
  const live = new Map();
  /** @type {Map<string, any>} */
  const pairings = new Map();
  const codeAttempts = createRateLimiter({
    limit: CODE_ATTEMPTS_PER_MINUTE,
    now,
    windowMs: 60_000,
  });
  let loaded = null;

  const iso = (time) => new Date(time).toISOString();
  const token = (bytes) => randomBytes(bytes).toString("base64url");
  const write = (operation) => getWriter().write("device-session", operation);
  const writeToken = (operation) => getWriter().write("app-token", operation);

  const prune = () => {
    const time = now();
    for (const [id, pairing] of pairings) {
      if (pairing.expiresAt <= time) pairings.delete(id);
    }
  };

  const createCode = () => {
    for (;;) {
      const bytes = randomBytes(8);
      const code = [...bytes]
        .map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length])
        .join("");
      if (![...pairings.values()].some((pairing) => pairing.code === code)) {
        return code;
      }
    }
  };

  /** Starts a session for a device; resolves with its credential. */
  const startSession = async ({
    scopes,
    deviceName,
    clientKind,
    grantedBy,
  }) => {
    const id = randomBytes(16).toString("hex");
    const secret = token(32);
    const time = now();
    const session = {
      clientKind: clientKind === "native" ? "native" : "web",
      createdAt: iso(time),
      deviceName: normalizeDeviceName(deviceName),
      expiresAt: iso(time + SESSION_IDLE_TTL_MS),
      grantedBy,
      id,
      lastUsedAt: iso(time),
      revokedAt: null,
      scopes,
      verifier: sha256(secret).toString("hex"),
    };
    // Written before it is handed out: a credential the host would forget
    // on a restart is worse than a slower pairing.
    await write({ session, type: "save" });
    sessions.set(id, session);
    return { session: publicSession(session), token: `dsess.${id}.${secret}` };
  };

  const isLive = (session) =>
    Boolean(session) &&
    session.revokedAt === null &&
    Date.parse(session.expiresAt) > now();

  const isLiveToken = (token) =>
    Boolean(token) &&
    token.revokedAt === null &&
    (token.expiresAt === null || Date.parse(token.expiresAt) > now());

  /** Closes everything `holder` keeps open. */
  const closeHeld = (holder) => {
    for (const close of live.get(holder) ?? []) {
      try {
        close();
      } catch {
        // Already closing.
      }
    }
    live.delete(holder);
  };

  /**
   * The Grant an App token made by `principal` gets from `request`: what
   * it asks for, never more than `principal` holds. Throws on a bad one.
   */
  const appGrant = (principal, request = {}) => {
    const scopes = normalizeScopes(
      request.scopes ?? DEFAULT_APP_GRANT.scopes,
    ).filter((scope) => principal.scopes.includes(scope));
    if (scopes.length === 0) {
      throw new AuthError("A token needs at least one scope.", 400);
    }
    const reach =
      request.reach === undefined
        ? DEFAULT_APP_GRANT.reach
        : parseReach(request.reach);
    if (!reach) {
      throw new AuthError(
        "Reach must be all, own, or a list of Project ids.",
        400,
      );
    }
    const ceiling =
      request.ceiling === undefined
        ? DEFAULT_APP_GRANT.ceiling
        : parseCeiling(request.ceiling);
    if (!ceiling) {
      throw new AuthError(
        `The ceiling must be one of ${PERMISSION_MODES.join(", ")}.`,
        400,
      );
    }
    const origins = parseOrigins(request.origins);
    if (!origins) {
      throw new AuthError(
        "Origins must be web origins such as https://app.example.com.",
        400,
      );
    }
    // A token made by another token reaches no further than it does.
    if (principal.kind === "app") {
      const own = parseReach(principal.reach);
      const narrower =
        own?.mode === "all" ||
        (own?.mode === "own" && reach.mode === "own") ||
        (own?.mode === "projects" &&
          reach.mode === "projects" &&
          reach.projectIds.every((id) => own.projectIds.includes(id)));
      if (!narrower) {
        throw new AuthError(
          "A token cannot reach further than its maker.",
          403,
        );
      }
    }
    let expiresAt = null;
    if (request.expiresAt !== undefined && request.expiresAt !== null) {
      const time = Date.parse(String(request.expiresAt));
      if (!Number.isFinite(time) || time <= now()) {
        throw new AuthError("A token must expire in the future.", 400);
      }
      expiresAt = iso(time);
    }
    // Nor outlives it.
    const makerExpires =
      principal.kind === "app"
        ? appTokens.get(principal.tokenId)?.expiresAt
        : null;
    if (
      makerExpires &&
      (!expiresAt || Date.parse(expiresAt) > Date.parse(makerExpires))
    ) {
      expiresAt = makerExpires;
    }
    return {
      // Nor lets its runs do more.
      ceiling:
        principal.kind === "app"
          ? lowerCeiling(ceiling, principal.ceiling)
          : ceiling,
      expiresAt,
      origins,
      reach,
      scopes,
    };
  };

  /** Makes an App token; resolves with it and its credential. */
  const startAppToken = async ({ name, grant, grantedBy }) => {
    const id = randomBytes(12).toString("hex");
    const secret = token(32);
    const record = {
      ...grant,
      createdAt: iso(now()),
      grantedBy,
      id,
      lastUsedAt: null,
      name: normalizeDeviceName(name, "Unnamed app"),
      revokedAt: null,
      verifier: sha256(secret).toString("hex"),
    };
    // Written before it is handed out, as a session is.
    await writeToken({ token: record, type: "save" });
    appTokens.set(id, record);
    return { appToken: publicAppToken(record), token: `dapp.${id}.${secret}` };
  };

  const authenticateAppToken = (id, secret) => {
    const record = appTokens.get(id);
    // Compared whether or not the id is known, so the time taken does not
    // tell.
    const matches = sameDigest(record?.verifier ?? UNKNOWN_VERIFIER, secret);
    if (!isLiveToken(record) || !matches) return null;
    const time = now();
    const lastPersisted =
      persistedTouchAt.get(`app:${id}`) ??
      (record.lastUsedAt ? Date.parse(record.lastUsedAt) : 0);
    record.lastUsedAt = iso(time);
    if (time - lastPersisted >= TOUCH_WRITE_MS) {
      persistedTouchAt.set(`app:${id}`, time);
      void writeToken({
        id,
        lastUsedAt: record.lastUsedAt,
        type: "touch",
      }).catch(() => undefined);
    }
    return {
      ceiling: record.ceiling,
      kind: "app",
      name: record.name,
      origins: record.origins,
      reach: record.reach,
      scopes: record.scopes,
      tokenId: id,
    };
  };

  /** Reads the stored sessions; every check waits for it. */
  const load = () => {
    loaded ??= (async () => {
      for (const session of await getReader().read("device-sessions")) {
        sessions.set(session.id, session);
      }
      for (const record of await getReader().read("app-tokens")) {
        appTokens.set(record.id, record);
      }
      await write({ before: iso(now() - RETAIN_ENDED_MS), type: "prune" });
      await writeToken({ before: iso(now() - RETAIN_ENDED_MS), type: "prune" });
    })().catch((error) => {
      loaded = null;
      throw error;
    });
    return loaded;
  };

  return {
    load,

    /**
     * Mints a pairing granting `scopes`. Only the local operator or a
     * manager may; a pairing never grants more than its creator holds.
     * @param {Principal} principal
     * @param {{ scopes?: unknown, deviceName?: unknown }} request
     */
    createPairing(principal, { scopes, deviceName, app } = {}) {
      if (!hasScope(principal.scopes, "manage")) {
        throw new AuthError("Only a manager can pair devices.", 403);
      }
      // A device's session has no Grant to narrow, so a token, bound by
      // its own, pairs only apps.
      if (principal.kind === "app" && !app) {
        throw new AuthError("An App token can pair only apps.", 403);
      }
      // A pairing for an app: its code redeems for an App token.
      const appPairing = app
        ? {
            grant: appGrant(principal, {
              ...app,
              scopes: scopes ?? app.scopes,
            }),
            name: app.name,
          }
        : null;
      const granted = normalizeScopes(scopes ?? "operate").filter((scope) =>
        principal.scopes.includes(scope),
      );
      if (granted.length === 0) {
        throw new AuthError("A pairing needs at least one scope.", 400);
      }
      prune();
      const id = randomBytes(12).toString("hex");
      const expiresAt = now() + PAIRING_TTL_MS;
      const code = createCode();
      pairings.set(id, {
        app: appPairing,
        code,
        createdBy:
          principal.kind === "local"
            ? "local"
            : (principal.sessionId ?? `app:${principal.tokenId}`),
        deviceName:
          typeof deviceName === "string" && deviceName.trim()
            ? normalizeDeviceName(deviceName)
            : null,
        expiresAt,
        id,
        scopes: appPairing ? appPairing.grant.scopes : granted,
      });
      return {
        ...(appPairing ? { app: true } : {}),
        code: `${code.slice(0, 4)}-${code.slice(4)}`,
        expiresAt: iso(expiresAt),
        pairingId: id,
        scopes: appPairing ? appPairing.grant.scopes : granted,
      };
    },

    /**
     * Redeems a pairing code for a session, at once. Works once; attempts
     * are rate limited host-wide.
     * @param {{ code: unknown, deviceName?: unknown, clientKind?: unknown }} request
     */
    async redeemPairingCode({ code, deviceName, clientKind }) {
      if (!codeAttempts.take()) {
        throw new AuthError(
          "Too many pairing attempts. Try again in a minute.",
          429,
        );
      }
      await load();
      prune();
      const normalized = normalizePairingCode(code);
      const pairing = [...pairings.values()].find(
        (candidate) => normalized && candidate.code === normalized,
      );
      if (!pairing) {
        throw new AuthError(
          "This pairing code is invalid, used or expired. Create a new one on the host.",
        );
      }
      pairings.delete(pairing.id);
      if (pairing.app) {
        return {
          ...(await startAppToken({
            grant: pairing.app.grant,
            grantedBy: `pairing:${pairing.createdBy}`,
            name: pairing.app.name ?? deviceName,
          })),
          kind: "app",
        };
      }
      return startSession({
        clientKind,
        deviceName: deviceName ?? pairing.deviceName,
        grantedBy: pairing.createdBy,
        scopes: pairing.scopes,
      });
    },

    /**
     * The principal a session credential stands for, or null. A use more
     * than an hour after the last recorded one extends the session.
     * @param {unknown} credential
     * @returns {Promise<Principal | null>}
     */
    async authenticate(credential) {
      if (typeof credential !== "string") return null;
      const [prefix, id, secret, ...rest] = credential.split(".");
      if (!id || !secret || rest.length > 0) return null;
      if (prefix === "dapp") {
        await load();
        return authenticateAppToken(id, secret);
      }
      if (prefix !== "dsess") return null;
      await load();
      const session = sessions.get(id);
      if (!isLive(session) || !sameDigest(session.verifier, secret))
        return null;
      const time = now();
      const lastPersisted =
        persistedTouchAt.get(id) ?? Date.parse(session.lastUsedAt);
      if (time - lastPersisted >= TOUCH_WRITE_MS) {
        session.lastUsedAt = iso(time);
        session.expiresAt = iso(time + SESSION_IDLE_TTL_MS);
        persistedTouchAt.set(id, time);
        void write({
          expiresAt: session.expiresAt,
          id,
          lastUsedAt: session.lastUsedAt,
          type: "touch",
        }).catch(() => undefined);
      }
      return {
        deviceName: session.deviceName,
        kind: "session",
        scopes: session.scopes,
        sessionId: id,
      };
    },

    /** Whether a principal may still act (its session not revoked or expired). */
    isActive: (/** @type {Principal} */ principal) =>
      principal.kind === "local" ||
      (principal.kind === "app"
        ? isLiveToken(appTokens.get(principal.tokenId))
        : isLive(sessions.get(principal.sessionId))),

    /**
     * Extends a live session from now. The credential stays the same.
     * Persists the updated timestamps at most once per TOUCH_WRITE_MS so
     * frequent client liveness polls do not issue constant SQLite writes.
     * @param {Principal} principal
     */
    async renew(principal) {
      const session =
        principal.kind === "session" ? sessions.get(principal.sessionId) : null;
      if (!isLive(session)) throw new AuthError("This session has ended.");
      const time = now();
      const lastPersisted =
        persistedTouchAt.get(session.id) ?? Date.parse(session.lastUsedAt);
      session.lastUsedAt = iso(time);
      session.expiresAt = iso(time + SESSION_IDLE_TTL_MS);
      if (time - lastPersisted >= TOUCH_WRITE_MS) {
        persistedTouchAt.set(session.id, time);
        await write({
          expiresAt: session.expiresAt,
          id: session.id,
          lastUsedAt: session.lastUsedAt,
          type: "touch",
        });
      }
      return publicSession(session);
    },

    /** One session, as its device may see it. */
    describe(/** @type {Principal} */ principal) {
      if (principal.kind === "app") {
        return {
          kind: "app",
          ...publicAppToken(appTokens.get(principal.tokenId)),
        };
      }
      return principal.kind === "session"
        ? publicSession(sessions.get(principal.sessionId))
        : { kind: "local", scopes: principal.scopes };
    },

    /**
     * Makes an App token with the Grant `request` asks for, never more than
     * `principal` holds. Only the local operator or a manager may.
     * @param {Principal} principal
     * @param {{ name?: unknown, scopes?: unknown, reach?: unknown, ceiling?: unknown, origins?: unknown, expiresAt?: unknown }} request
     */
    async createAppToken(principal, request = {}) {
      if (!hasScope(principal.scopes, "manage")) {
        throw new AuthError("Only a manager can make App tokens.", 403);
      }
      await load();
      return startAppToken({
        grant: appGrant(principal, request),
        grantedBy:
          principal.kind === "local"
            ? "local"
            : (principal.sessionId ?? `app:${principal.tokenId}`),
        name: request.name,
      });
    },

    /** Every App token, live or recently ended, for a manager. */
    async listAppTokens(/** @type {Principal} */ principal) {
      if (!hasScope(principal.scopes, "manage")) {
        throw new AuthError("Only a manager can list App tokens.", 403);
      }
      await load();
      return [...appTokens.values()].map(publicAppToken);
    },

    /**
     * Ends an App token at once: its streams and sockets close. A token may
     * end itself; only a manager may end another.
     * @param {Principal} principal
     * @param {string} tokenId
     */
    async revokeAppToken(principal, tokenId) {
      const own = principal.kind === "app" && principal.tokenId === tokenId;
      if (!own && !hasScope(principal.scopes, "manage")) {
        throw new AuthError("Only a manager can revoke App tokens.", 403);
      }
      await load();
      const record = appTokens.get(tokenId);
      if (!record) throw new AuthError("No such App token.", 404);
      if (record.revokedAt !== null) return publicAppToken(record);
      record.revokedAt = iso(now());
      closeHeld(`app:${tokenId}`);
      persistedTouchAt.delete(`app:${tokenId}`);
      await writeToken({
        id: tokenId,
        revokedAt: record.revokedAt,
        type: "revoke",
      });
      return publicAppToken(record);
    },

    /**
     * Whether a live App token names `origin`: a browser preflight, which
     * carries no credential, is answered for those.
     * @param {string} origin
     */
    async allowsOrigin(origin) {
      await load();
      return [...appTokens.values()].some(
        (record) => isLiveToken(record) && record.origins.includes(origin),
      );
    },

    /** Every session, live or recently ended, for a manager. */
    async listSessions(/** @type {Principal} */ principal) {
      if (!hasScope(principal.scopes, "manage")) {
        throw new AuthError("Only a manager can list devices.", 403);
      }
      await load();
      return [...sessions.values()].map(publicSession);
    },

    /**
     * Ends a session at once: its sockets and streams close, and it can
     * neither be used nor renewed again. A device may end its own session;
     * only a manager may end another's.
     * @param {Principal} principal
     * @param {string} sessionId
     */
    async revoke(principal, sessionId) {
      const own =
        principal.kind === "session" && principal.sessionId === sessionId;
      if (!own && !hasScope(principal.scopes, "manage")) {
        throw new AuthError("Only a manager can revoke other devices.", 403);
      }
      await load();
      const session = sessions.get(sessionId);
      if (!session) throw new AuthError("No such device session.", 404);
      if (session.revokedAt !== null) return publicSession(session);
      session.revokedAt = iso(now());
      closeHeld(sessionId);
      persistedTouchAt.delete(sessionId);
      await write({
        id: sessionId,
        revokedAt: session.revokedAt,
        type: "revoke",
      });
      return publicSession(session);
    },

    /**
     * Registers how to close something a session holds open (a socket, a
     * streamed response), so revoking it closes them. Returns the undo.
     * @param {Principal} principal
     * @param {() => void} close
     */
    track(principal, close) {
      const holder = holderOf(principal);
      if (!holder) return () => {};
      let set = live.get(holder);
      if (!set) {
        set = new Set();
        live.set(holder, set);
      }
      set.add(close);
      return () => {
        set.delete(close);
        if (set.size === 0 && live.get(holder) === set) {
          live.delete(holder);
        }
      };
    },
  };
}
