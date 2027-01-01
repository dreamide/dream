import os from "node:os";
import { nextChoice, openExternal } from "./external-host.js";

// The profile stays locked even with no workspace. Only the main process
// selects a credential, a verified identity or a database for a new page.
export function createDesktopSession({
  launch,
  profile,
  routes,
  confirmDrafts,
  inProcessWorkload,
  onDetach,
  onAttach,
  reload,
}) {
  let active = null;
  let pending = null;
  let controller = null;
  let replacement = null;
  // A redeemed code remains usable if the drafts prompt is cancelled or
  // opening its workspace fails. Never send this credential to another origin.
  const paired = new Map();
  let choice = profile.read();
  let setup = {};
  let closing = false;

  async function verifyExternal(target, request, signal) {
    const candidate = replacement;
    if (candidate?.origin !== target.origin || !request.replace)
      replacement = null;
    let selected = paired.get(target.origin) ?? target;
    let code = typeof request.code === "string" ? request.code.trim() : "";
    if (request.replace) {
      if (
        !code ||
        !candidate ||
        candidate.origin !== target.origin ||
        candidate.identity.fingerprint !== request.replace
      )
        throw new Error("Check the Host identity again.");
      selected = {
        ...target,
        identity: candidate.identity,
        credentialId: null,
      };
    }
    // Stage preference changes until the verified workspace can open. A
    // replacement code must be redeemed against exactly the key just shown.
    const external = await openExternal({
      profile: {
        read: () => selected,
        save: (next) => {
          selected = next;
          paired.set(next.origin, next);
        },
      },
      routes: request.replace ? { ...routes, matching: undefined } : routes,
      signal,
      deviceName: os.hostname(),
      requestCode: async (_origin, notice) => {
        if (!code) throw Object.assign(new Error(notice), { needsCode: true });
        const value = code;
        code = "";
        return value;
      },
      recover: (error, _choice, needsCode) => {
        if (
          request.replace &&
          needsCode &&
          !error.replacement &&
          !signal.aborted
        ) {
          error.replacement = candidate.identity;
        }
        if (error.replacement) {
          replacement = { origin: target.origin, identity: error.replacement };
        }
        throw Object.assign(error, { needsCode: needsCode || error.needsCode });
      },
    });
    replacement = null;
    return { external, selected };
  }

  async function connect(request, signal) {
    let external;
    const previous = active;
    try {
      let target = nextChoice(profile.read(), request);
      if (target.kind === "external") {
        const verified = await verifyExternal(target, request, signal);
        external = verified.external;
        target = verified.selected;
      }
      signal.throwIfAborted();
      if (previous?.host.mode === "in-process" && request.allowStop !== true) {
        await external?.host.close();
        return { confirmStop: true, workload: await inProcessWorkload() };
      }
      if (previous && !(await confirmDrafts())) {
        await external?.host.close();
        return { cancelled: true };
      }
      signal.throwIfAborted();
      // Verification and draft approval can be cancelled. From here on the
      // old page must be gone before any slow teardown or new Host startup.
      controller = null;
      choice = target;
      active = null;
      if (previous) {
        onDetach();
        reload();
        await launch.disconnect();
      }
      const connection = external;
      external = null;
      const prepared = await launch.prepare(async () => connection, target);
      await launch.rendererServer().attach(prepared.host);
      if (closing) throw new Error("Dream is closing.");
      profile.save(target);
      paired.delete(target.origin);
      onAttach(prepared);
      active = prepared;
      void prepared.host
        .startRemoteAccess()
        .catch((error) => console.warn("Remote access did not start:", error));
      return { connected: true };
    } catch (error) {
      await external?.host.close();
      if (!active) await launch.disconnect();
      const result = signal.aborted
        ? { cancelled: true }
        : {
            message: error.message,
            needsCode: Boolean(error.needsCode),
            replacement: error.replacement,
          };
      if (!active && !signal.aborted) setup = result;
      return result;
    }
  }

  function select(request) {
    if (request.kind === "startup") {
      return pending ?? (active ? { connected: true } : setup);
    }
    if (request.kind === "cancel") {
      controller?.abort();
      return { cancelled: true };
    }
    if (pending || closing)
      throw new Error("A connection is already in progress.");
    controller = new AbortController();
    pending = connect(request, controller.signal).finally(() => {
      pending = null;
      controller = null;
    });
    return pending;
  }

  return {
    get active() {
      return active;
    },
    get origin() {
      return active ? active.externalOrigin : choice.origin;
    },
    select,
    start: () => select(choice),
    async quit() {
      closing = true;
      controller?.abort();
      try {
        await pending;
      } finally {
        await launch.quit();
      }
    },
  };
}
