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
    const moving = request.editing && request.editing !== target.origin;
    const staged = paired.get(target.origin);
    // A replacement approved for a move belongs only to that same move.
    const from = moving ? request.editing : undefined;
    let selected = staged && staged.from === from ? staged.choice : target;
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
          paired.set(next.origin, { from, choice: next });
        },
      },
      routes:
        request.replace || moving ? { ...routes, matching: undefined } : routes,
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
        const hosts = profile.hosts();
        const saved = hosts.find((entry) => entry.origin === target.origin);
        if (request.editing && request.editing !== target.origin) {
          const prior = hosts.find((entry) => entry.origin === request.editing);
          if (!prior || saved)
            throw new Error("Choose an unused Host address.");
          // A new address needs its own grant, even for the same Host.
          target = { ...target, identity: prior.identity };
        } else if (saved && request.adding) {
          throw new Error("This Host is already saved.");
        } else if (saved) {
          target = saved;
        }
        const verified = await verifyExternal(target, request, signal);
        external = verified.external;
        target = verified.selected;
      }
      signal.throwIfAborted();
      if (previous?.host.mode === "in-process" && request.allowStop !== true) {
        await external?.host.close();
        external = null;
        const workload = await inProcessWorkload();
        signal.throwIfAborted();
        return { confirmStop: true, workload };
      }
      if (previous && !(await confirmDrafts())) {
        await external?.host.close();
        return { cancelled: true };
      }
      signal.throwIfAborted();
      // Retire the previous view's access before closing its writer and edge.
      controller = null;
      choice = target;
      active = null;
      if (previous) {
        onDetach(previous);
        await launch.disconnect();
      }
      const prepared = await launch.prepare(async () => {
        const connection = external;
        external = null;
        return connection;
      }, target);
      await launch.rendererServer().attach(prepared.host);
      if (closing) throw new Error("Dream is closing.");
      profile.save(target, request);
      if (
        request.editing &&
        request.editing !== target.origin &&
        target.kind === "external"
      ) {
        try {
          forgetPairing(request.editing);
        } catch (error) {
          console.warn("Could not remove the previous Host pairing", error);
        }
      }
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
      if (!active && !signal.aborted) {
        if (
          choice.kind === "external" &&
          !profile.hosts().some((host) => host.origin === choice.origin)
        ) {
          result.retry = {
            origin: choice.origin,
            name: request.name ?? "",
            editing: request.editing,
          };
        }
        setup = result;
      }
      return result;
    }
  }

  function forgetPairing(origin) {
    routes.forgetOrigin(origin);
    paired.delete(origin);
    for (const [address, staged] of paired) {
      if (staged.from === origin) paired.delete(address);
    }
    if (replacement?.origin === origin) replacement = null;
  }

  // Send only display data over IPC. Select pins and grants from the profile
  // again at connection time, even when the renderer knows the address.
  function list() {
    return {
      hosts: profile.hosts().map(({ name, origin, enabled }) => ({
        name,
        origin,
        enabled,
      })),
      cancellable: Boolean(controller),
    };
  }

  function select(request) {
    if (request.kind === "list") return list();
    if (request.kind === "startup") {
      return pending ?? (active ? { connected: true } : setup);
    }
    if (request.kind === "cancel") {
      controller?.abort();
      return { cancelled: true };
    }
    if (pending || closing)
      throw new Error("A connection is already in progress.");
    if (request.kind === "visibility") {
      profile.setEnabled(request.origin, request.enabled);
      return list();
    }
    if (request.kind === "rename") {
      profile.rename(request.origin, request.name);
      return list();
    }
    if (request.kind === "forget") {
      if (active?.externalOrigin === request.origin)
        throw new Error("Switch Hosts before forgetting the active Host.");
      if (!profile.hosts().some((host) => host.origin === request.origin))
        throw new Error("This Host is no longer saved.");
      forgetPairing(request.origin);
      profile.forget(request.origin);
      if (
        choice.origin === request.origin ||
        setup.retry?.editing === request.origin
      ) {
        choice = profile.read();
        setup = {};
      }
      return list();
    }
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
