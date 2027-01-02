// Connections gives every Host the same row: at most one button, for what the
// Host needs, and then its menu. Restart and Stop say what they interrupt.
import { flushSync } from "react-dom";
import { HostPickerContext } from "@/components/ide/connection/host-picker-context";
import { ConnectionSettings } from "@/components/ide/settings/connection-settings";
import {
  forgetHostCapabilities,
  rememberHostCapabilities,
} from "@/components/ide/store/host-capabilities";
import messages from "@/i18n/messages/en.json";
import { apiClient } from "@/lib/api-client";
import { connectionSupervisor } from "@/lib/connections/runtime";

const text = messages.settings;
const { reconnect } = messages.hostConnection;
const { delete: remove, edit, more } = messages.common;
const studio = {
  name: "studio",
  origin: "https://studio.example.com",
  enabled: true,
};
const attic = {
  name: "attic",
  origin: "https://attic.example.com",
  enabled: false,
};
const workload = { turns: 2, terminals: 1, clients: 3, schedules: 4 };
const running = {
  automatic: true,
  running: true,
  external: false,
  pid: 42,
  port: 4000,
  version: "1.2.3",
  bundledVersion: "1.2.3",
  stale: null,
  workload,
};
const remote = {
  instanceId: "first",
  version: "1.2.0",
  protocol: 5,
  workload,
  manager: true,
  controllable: true,
};

export async function checkSettingsConnections({ check, render, waitFor }) {
  const home = connectionSupervisor.get();
  const { controlHost, hostStatus } = apiClient;
  const bridge = Object.getOwnPropertyDescriptor(window, "dream");
  let calls = [];
  const all = (selector) => Array.from(document.querySelectorAll(selector));
  const menus = () => all(`button[aria-label^="${more} · "]`);
  const menu = (name) =>
    menus().find((item) => item.ariaLabel === `${more} · ${name}`);
  // What each row offers, without its menu button.
  const actions = () =>
    menus()
      .map((item) =>
        Array.from(item.parentElement.querySelectorAll("button"))
          .filter((button) => button !== item)
          .map((button) => button.innerText.trim())
          .join("+"),
      )
      .join(",");
  const items = () =>
    all("[role=menuitem]")
      .map((item) => item.innerText.trim())
      .join(",");
  const openMenu = async (name, expected) => {
    menu(name).click();
    await waitFor(
      () => items() === expected.join(","),
      `The menu of ${name} should offer ${expected.join(", ")}`,
    );
  };
  const choose = async (label) => {
    all("[role=menuitem]")
      .find((item) => item.innerText.trim() === label)
      .click();
    await waitFor(() => !items(), "The menu stayed open");
  };
  const dialog = () => document.querySelector("[role=alertdialog]");
  const confirm = async (label) => {
    await waitFor(
      () =>
        dialog()?.innerText.includes("2 active turns · 1 terminal · 3 clients"),
      `${label} should say what it interrupts`,
    );
    Array.from(dialog().querySelectorAll("button"))
      .find((item) => item.innerText.trim() === label)
      .click();
    await waitFor(() => !dialog(), "The confirmation stayed open");
  };
  const mount = ({ local = running, origin = null, setup = false } = {}) => {
    render(null);
    calls = [];
    Object.defineProperty(window, "dream", {
      configurable: true,
      value: {
        isElectron: true,
        hostMode: setup ? "setup" : "detached",
        externalOrigin: origin,
        getLocalHostStatus: async () => local,
        controlLocalHost: async (...args) => {
          calls.push(["local", ...args]);
          return running;
        },
      },
    });
    const note =
      (kind) =>
      (host, ...rest) =>
        calls.push([kind, host?.name ?? null, ...rest]);
    render(
      <HostPickerContext
        value={{
          hosts: [studio, attic],
          hostsReady: true,
          setupOrigin: origin,
          starting: false,
          connect: note("connect"),
          edit: note("edit"),
          forget: note("forget"),
          setEnabled: note("enabled"),
        }}
      >
        <div className="@container w-[900px]">
          <ConnectionSettings />
        </div>
      </HostPickerContext>,
    );
  };
  const called = (expected, message) =>
    waitFor(
      () => JSON.stringify(calls) === JSON.stringify(expected),
      `${message}: ${JSON.stringify(expected)}`,
    );
  const shows = (expected, message) =>
    waitFor(() => actions() === expected, `${message}: ${expected}`);
  const {
    disableHost,
    enableHost,
    restartHost,
    showHostLog,
    startHost,
    stopHost,
  } = text;

  try {
    connectionSupervisor.set("ready");
    rememberHostCapabilities(["host-controls"]);
    apiClient.hostStatus = async () => remote;
    apiClient.controlHost = async (request) => {
      calls.push(["remote", request.action, request.instanceId]);
    };

    mount();
    await waitFor(
      () => document.body.innerText.includes(`${text.hostRunning} · v1.2.3`),
      "This computer's status never loaded",
    );
    await shows(
      `,${text.switchHost},`,
      "On this computer, only enabled Hosts should offer a switch",
    );
    check(
      document.body.innerText.split(text.hostDisabled).length === 2,
      "Only the disabled Host should say so",
    );
    const edges = menus().map((item) => item.getBoundingClientRect().right);
    check(
      edges.length === 3 && edges.every((edge) => edge === edges[0]),
      "Every Host's menu should be last and line up",
    );
    await openMenu(text.thisComputer, [restartHost, stopHost, showHostLog]);
    await choose(stopHost);
    await confirm(stopHost);
    await called([["local", "stop", 42]], "Stop should use the shown process");

    mount({ local: { ...running, stale: "version" } });
    await shows(
      `${restartHost},${text.switchHost},`,
      "An outdated Host should offer a restart",
    );
    check(
      document.body.innerText.includes(text.hostRestartNeeded),
      "An outdated Host should say why",
    );

    mount({ local: { ...running, external: true } });
    await waitFor(
      () => document.body.innerText.includes("v1.2.3"),
      "This computer's status never loaded",
    );
    await openMenu(text.thisComputer, [showHostLog]);
    check(
      document.body.innerText.includes(text.hostManagedElsewhere),
      "A Host started elsewhere should say where to stop it",
    );

    mount({ origin: studio.origin });
    await shows(
      `${text.switchHost},,`,
      "On a remote Host, only this computer should offer a switch",
    );
    await waitFor(
      () => document.body.innerText.includes(`${studio.origin} · v1.2.0`),
      "The remote Host's status never loaded",
    );
    await openMenu(studio.name, [restartHost, stopHost, edit]);
    await choose(restartHost);
    await confirm(restartHost);
    await called(
      [["remote", "restart", "first"]],
      "Restart should use the shown process",
    );
    await waitFor(
      () => document.body.innerText.includes("Reconnecting to studio"),
      "A restarting Host should say so",
    );
    calls = [];
    await openMenu(attic.name, [edit, enableHost, remove]);
    await choose(enableHost);
    await called([["enabled", "attic", true]], "Enable should save the Host");

    mount();
    await openMenu(studio.name, [edit, disableHost, remove]);
    await choose(disableHost);
    await called(
      [["enabled", "studio", false]],
      "Disable should save the Host",
    );

    apiClient.hostStatus = async () => ({ ...remote, manager: false });
    mount({ origin: studio.origin });
    await waitFor(
      () => document.body.innerText.includes("v1.2.0"),
      "The remote Host's status never loaded",
    );
    await openMenu(studio.name, [edit]);

    flushSync(() => connectionSupervisor.set("offline"));
    mount({ origin: studio.origin });
    await shows(
      `${text.switchHost},${reconnect},`,
      "A lost Host should offer to reconnect",
    );

    mount({ local: { automatic: false, running: false }, setup: true });
    await shows(
      `${startHost},${text.hostConnect},`,
      "A stopped Host should offer to start",
    );
    menu(text.thisComputer).parentElement.querySelector("button").click();
    await called(
      [
        ["local", "start", null],
        ["connect", null],
      ],
      "Starting from the startup screen should open the workspace",
    );
  } finally {
    render(null);
    if (bridge) Object.defineProperty(window, "dream", bridge);
    else Reflect.deleteProperty(window, "dream");
    Object.assign(apiClient, { controlHost, hostStatus });
    forgetHostCapabilities();
    connectionSupervisor.set(home.status, home.error);
  }
}
