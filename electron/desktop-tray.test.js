// Keeping the desktop up in the tray while a Bot schedule will run.
import assert from "node:assert/strict";
import { test } from "vitest";
import { createTrayMode, homeHostKeepsSchedules } from "./desktop-tray.js";

const setup = ({ failTray = false, keep = async () => false } = {}) => {
  const trays = [];
  const asked = [];
  const window = {
    closed: false,
    destroyed: false,
    minimized: false,
    putAway: false,
    close: () => {
      // Electron emits `close` again; a window let through closes.
      const event = closeEvent();
      mode.handleClose(event);
      if (!event.prevented) window.closed = true;
    },
    focus: () => {},
    isDestroyed: () => window.destroyed,
    isMinimized: () => window.minimized,
    restore: () => {
      window.minimized = false;
    },
    show: () => {
      window.putAway = false;
    },
  };
  let current = window;
  let quits = 0;
  const closeEvent = () => {
    const event = { prevented: false, preventDefault: () => {} };
    event.preventDefault = () => {
      event.prevented = true;
    };
    return event;
  };
  const mode = createTrayMode({
    buildMenu: (items) => ({ items }),
    createTray: () => {
      if (failTray) throw new Error("No tray here.");
      const tray = {
        destroyed: false,
        listeners: new Map(),
        menu: null,
        tooltip: null,
        destroy: () => {
          tray.destroyed = true;
        },
        on: (event, listener) => tray.listeners.set(event, listener),
        setContextMenu: (menu) => {
          tray.menu = menu;
        },
        setToolTip: (text) => {
          tray.tooltip = text;
        },
      };
      trays.push(tray);
      return tray;
    },
    getWindow: () => current,
    keepsSchedules: () => {
      asked.push(true);
      return keep();
    },
    putAway: (target) => {
      target.putAway = true;
    },
    quit: () => {
      quits += 1;
    },
  });
  /** The user closes the window; settles once the host has answered. */
  const close = async () => {
    const event = closeEvent();
    mode.handleClose(event);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return event.prevented;
  };
  return {
    asked,
    close,
    mode,
    quits: () => quits,
    replaceWindow: (next) => {
      current = next;
    },
    trays,
    window,
  };
};

test("with no schedule that will run, closing the window closes it", async () => {
  const { asked, close, trays, window } = setup();
  await close();
  assert.equal(asked.length, 1);
  assert.equal(window.closed, true);
  assert.equal(trays.length, 0);
});

test("the host is asked at each close, so a schedule made a moment ago counts", async () => {
  let enabled = false;
  const { close, mode, trays, window } = setup({ keep: async () => enabled });
  enabled = true;
  mode.setLabels({ open: "Öffnen", quit: "Beenden", tooltip: "Läuft" });
  await close();
  assert.equal(window.closed, false);
  assert.equal(window.putAway, true);
  assert.equal(mode.inTray(), true);
  const [tray] = trays;
  assert.equal(tray.tooltip, "Läuft");
  assert.deepEqual(
    tray.menu.items.map((item) => item.label),
    ["Öffnen", "Beenden"],
  );

  window.minimized = true;
  tray.listeners.get("click")();
  assert.equal(window.putAway, false);
  assert.equal(window.minimized, false);
  assert.equal(tray.destroyed, true);
  assert.equal(mode.inTray(), false);

  // Disabled since: the next close closes.
  enabled = false;
  await close();
  assert.equal(window.closed, true);
});

test("a close while the host is being asked waits for the same answer", async () => {
  const answer = Promise.withResolvers();
  const { asked, close, mode, window } = setup({ keep: () => answer.promise });
  const first = close();
  const second = close();
  answer.resolve(true);
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.equal(asked.length, 1);
  assert.equal(window.putAway, true);
  assert.equal(mode.inTray(), true);
});

test("a host that cannot answer lets the window close", async () => {
  const { close, window } = setup({
    keep: async () => {
      throw new Error("Host gone.");
    },
  });
  await close();
  assert.equal(window.closed, true);
});

test("Quit in the tray quits, and a quitting app's window closes at once", async () => {
  const { asked, close, mode, quits, trays } = setup({
    keep: async () => true,
  });
  await close();
  trays[0].menu.items[1].click();
  assert.equal(quits(), 1);
  mode.markQuitting();
  assert.equal(trays[0].destroyed, true);
  assert.equal(await close(), false);
  assert.equal(asked.length, 1);
});

test("an answer for a window that was replaced meanwhile is dropped", async () => {
  const answer = Promise.withResolvers();
  const { close, replaceWindow, trays, window } = setup({
    keep: () => answer.promise,
  });
  const closing = close();
  replaceWindow({ ...window, isDestroyed: () => false });
  answer.resolve(true);
  await closing;
  assert.equal(window.putAway, false);
  assert.equal(window.closed, false);
  assert.equal(trays.length, 0);
});

test("the tray's words are checked; missing ones fall back", async () => {
  const { close, mode, trays } = setup({ keep: async () => true });
  mode.setLabels({ open: "", quit: 42, tooltip: "x".repeat(500) });
  await close();
  const [tray] = trays;
  assert.equal(tray.tooltip.length, 200);
  assert.deepEqual(
    tray.menu.items.map((item) => item.label),
    ["Open Dream", "Quit Dream"],
  );
  mode.setLabels(null);
  assert.equal(tray.tooltip, "Dream is keeping your bots' schedules running");
});

test("without a tray icon to come back from, the window closes", async () => {
  const { close, mode, window } = setup({
    failTray: true,
    keep: async () => true,
  });
  await close();
  assert.equal(window.closed, true);
  assert.equal(mode.inTray(), false);
});

test("the home host's summary decides, and anything but a count of schedules keeps nothing", async () => {
  const calls = [];
  const answering = (status, body) => async (url, init) => {
    calls.push({ init, url });
    return new Response(JSON.stringify(body), { status });
  };
  const ask = (request) =>
    homeHostKeepsSchedules({
      fetch: request,
      token: "t",
      url: "http://127.0.0.1:1/api/bots/schedules/summary",
    });
  assert.equal(await ask(answering(200, { enabled: 2 })), true);
  assert.equal(calls[0].init.headers["x-dream-api-token"], "t");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(await ask(answering(200, { enabled: 0 })), false);
  assert.equal(await ask(answering(200, {})), false);
  assert.equal(await ask(answering(404, { enabled: 1 })), false);
  assert.equal(
    await ask(async () => {
      throw new Error("Refused.");
    }),
    false,
  );
});
