import { listHostChoices } from "@dream/desktop-shared/host-connections.js";
import { describe, expect, test, vi } from "vitest";
import type {
  RelayMachineInfo,
  SavedHostConnection,
  SshHostConfig,
} from "@/types/ide";
import {
  createConnectionsSettingsController,
  projectSettingsHostRows,
} from "./connections-settings-controller";

const makeConnection = (
  overrides: Partial<SavedHostConnection> &
    Pick<SavedHostConnection, "id" | "hostId" | "routes">,
): SavedHostConnection => ({
  fingerprint: "SHA256:fp",
  verifiedAt: "2026-12-01T00:00:00.000Z",
  version: 1,
  ...overrides,
});

const makeMachine = (
  overrides: Partial<RelayMachineInfo> & Pick<RelayMachineInfo, "id" | "name">,
): RelayMachineInfo => ({
  createdAt: "2026-12-01T00:00:00.000Z",
  fingerprint: "SHA256:fp",
  lastSeenAt: "2026-12-01T00:00:00.000Z",
  online: true,
  platform: "linux",
  publicKey: "pub-key",
  version: null,
  ...overrides,
});

describe("projectSettingsHostRows", () => {
  test("includes legacy paired HTTPS connections immediately while withholding relay rows until loaded", () => {
    const httpsConn = makeConnection({
      hostId: "host-https",
      id: "paired-1",
      label: "https://caozilla.tail313.ts.net",
      routes: [
        {
          credentialId: "cred-1",
          id: "r-https",
          kind: "https",
          origin: "https://caozilla.tail313.ts.net",
        },
      ],
    });
    const relayConn = makeConnection({
      hostId: "m-1",
      id: "m-1",
      label: "relay-box",
      routes: [
        {
          id: "relay:m-1",
          kind: "relay",
          machineId: "m-1",
          relayUrl: "https://relay.example.com",
        },
      ],
    });
    const localConn = makeConnection({
      hostId: "host-local",
      id: "local",
      routes: [{ id: "local", kind: "local" }],
    });

    const whileLoading = projectSettingsHostRows({
      connections: [localConn, httpsConn, relayConn],
      loading: true,
      machines: [],
      relayUrl: null,
      sshHosts: [],
    });
    expect(whileLoading.map((r) => r.id)).toEqual(["paired-1"]);
    expect(whileLoading[0]?.canConnect).toBe(true);
    expect(whileLoading[0]?.hasHttps).toBe(true);

    const onceLoadedDisconnected = projectSettingsHostRows({
      connections: [localConn, httpsConn, relayConn],
      loading: false,
      machines: [],
      relayUrl: null,
      sshHosts: [],
    });
    expect(onceLoadedDisconnected.map((r) => r.id)).toEqual([
      "paired-1",
      "m-1",
    ]);
    expect(onceLoadedDisconnected[1]?.canConnect).toBe(false);
  });

  test("groups SSH, relay-discovered, and unlisted connections and covers every switcher choice", () => {
    const sshHosts: SshHostConfig[] = [
      { id: "ssh-1", label: "sushi", target: "root@sushi.example.com" },
      { id: "ssh-unverified", label: "devbox", target: "devbox" },
    ];
    const connections: SavedHostConnection[] = [
      makeConnection({
        hostId: "host-local",
        id: "local",
        routes: [{ id: "local", kind: "local" }],
      }),
      makeConnection({
        hostId: "host-https",
        id: "https-only",
        routes: [
          {
            credentialId: "cred-1",
            id: "r-https",
            kind: "https",
            origin: "https://caozilla.tail313.ts.net",
          },
        ],
      }),
      makeConnection({
        hostId: "host-ssh",
        id: "ssh-1",
        routes: [{ id: "ssh:ssh-1", kind: "ssh", sshHostId: "ssh-1" }],
      }),
      makeConnection({
        hostId: "relay-live",
        id: "relay-live",
        label: "caozilla · Dream desktop",
        routes: [
          {
            id: "relay:relay-live",
            kind: "relay",
            machineId: "relay-live",
            relayUrl: "https://relay.example.com",
          },
        ],
      }),
      makeConnection({
        hostId: "relay-stale",
        id: "relay-stale",
        label: "old-desktop",
        routes: [
          {
            id: "relay:relay-stale",
            kind: "relay",
            machineId: "relay-stale",
            relayUrl: "https://relay.example.com",
          },
        ],
      }),
    ];
    const machines = [
      makeMachine({ id: "host-local", name: "This PC" }),
      makeMachine({ id: "relay-live", name: "Workstation", online: true }),
    ];

    const rows = projectSettingsHostRows({
      connections,
      loading: false,
      machines,
      relayUrl: "https://relay.example.com",
      sshHosts,
    });

    // Local machine's own relay registration is excluded.
    expect(rows.map((r) => r.id)).not.toContain("host-local");
    expect(rows.map((r) => r.id)).not.toContain("local");

    const visibleIds = new Set(rows.map((r) => r.id));
    for (const choice of listHostChoices(connections, sshHosts)) {
      expect(visibleIds.has(choice.id)).toBe(true);
    }
    expect(rows.find((r) => r.id === "relay-live")?.canConnect).toBe(true);
    expect(rows.find((r) => r.id === "relay-stale")?.canConnect).toBe(true);
  });
});

describe("createConnectionsSettingsController", () => {
  test("overlapping refreshes never pair an older relay URL with newer machines", async () => {
    const resolvers: Array<() => void> = [];
    let call = 0;
    const desktop = {
      relayGetConfig: vi.fn(async () =>
        ++call === 1
          ? { configured: true, relayUrl: "https://old.example.com" }
          : { configured: true, relayUrl: "https://new.example.com" },
      ),
      relayListMachines: vi.fn(() => {
        const currentCall = call;
        return new Promise<{
          machines: RelayMachineInfo[];
          relayUrl: string;
        }>((resolve) => {
          resolvers.push(() =>
            resolve({
              machines: [
                makeMachine({
                  id: currentCall === 1 ? "old-m" : "new-m",
                  name: currentCall === 1 ? "Old" : "New",
                }),
              ],
              relayUrl:
                currentCall === 1
                  ? "https://old.example.com"
                  : "https://new.example.com",
            }),
          );
        });
      }),
    };
    const controller = createConnectionsSettingsController({
      getDesktop: () => desktop,
      store: { getState: () => ({}) as never },
    });

    const first = controller.refresh();
    await Promise.resolve();
    const second = controller.refresh();
    await Promise.resolve();

    // Newer finishes first, then older resolves late.
    resolvers[1]();
    await second;
    resolvers[0]();
    await first;

    expect(controller.getSnapshot().config?.relayUrl).toBe(
      "https://new.example.com",
    );
    expect(controller.getSnapshot().machines.map((m) => m.id)).toEqual([
      "new-m",
    ]);
  });

  test("toggleConnection honors fingerprint guard, switches active host on relay-only connect, and disconnects live hosts", async () => {
    const connectHost = vi.fn(async () => true);
    const disconnectHost = vi.fn(async () => {});
    const upsertRelayHost = vi.fn((m: { id: string }) => `upserted:${m.id}`);
    const setActiveHostId = vi.fn();
    const setSettingsOpen = vi.fn();

    const desktop = {
      relayGetConfig: vi.fn(async () => ({
        configured: true,
        relayUrl: "https://relay.example.com",
      })),
      relayListMachines: vi.fn(async () => ({
        machines: [],
        relayUrl: "https://relay.example.com",
      })),
    };
    const controller = createConnectionsSettingsController({
      getDesktop: () => desktop,
      store: {
        getState: () =>
          ({
            connectHost,
            disconnectHost,
            hostConnections: [],
            hosts: {},
            setActiveHostId,
            setSettingsOpen,
            settings: { sshHosts: [] },
            upsertRelayHost,
          }) as never,
      },
    });
    await controller.refresh();

    // Relay-only machine upserts relay host, connects, focuses host, and closes settings.
    const [relayOnlyRow] = projectSettingsHostRows({
      connections: [],
      loading: false,
      machines: [makeMachine({ id: "m1", name: "Box" })],
      relayUrl: "https://relay.example.com",
      sshHosts: [],
    });
    await controller.toggleConnection(relayOnlyRow);
    expect(upsertRelayHost).toHaveBeenCalledTimes(1);
    expect(connectHost).toHaveBeenCalledWith("upserted:m1");
    expect(setActiveHostId).toHaveBeenCalledWith("upserted:m1");
    expect(setSettingsOpen).toHaveBeenCalledWith(false);

    // Direct SSH connection whose fingerprint does NOT match machine dials direct id instead of upserting relay.
    upsertRelayHost.mockClear();
    connectHost.mockClear();
    setActiveHostId.mockClear();
    const [mismatchRow] = projectSettingsHostRows({
      connections: [
        makeConnection({
          fingerprint: "SHA256:different",
          hostId: "m2",
          id: "ssh-m2",
          routes: [{ id: "ssh:ssh-m2", kind: "ssh", sshHostId: "ssh-m2" }],
        }),
      ],
      loading: false,
      machines: [
        makeMachine({ fingerprint: "SHA256:relay-fp", id: "m2", name: "Box2" }),
      ],
      relayUrl: "https://relay.example.com",
      sshHosts: [{ id: "ssh-m2", label: "Box2", target: "box2" }],
    });
    await controller.toggleConnection(mismatchRow);
    expect(upsertRelayHost).not.toHaveBeenCalled();
    expect(connectHost).toHaveBeenCalledWith("ssh-m2");
    expect(setActiveHostId).not.toHaveBeenCalled();

    // Live row disconnects.
    await controller.toggleConnection({ ...relayOnlyRow, live: true });
    expect(disconnectHost).toHaveBeenCalledWith("m1");
  });

  test("renameRelayMachine uses canonical matching and only syncs saved label when unchanged", async () => {
    const renameHostConnection = vi.fn();
    const machine = makeMachine({ id: "m1", name: "Old Name" });
    const desktop = {
      relayGetConfig: vi.fn(async () => ({
        configured: true,
        relayUrl: "https://relay.example.com",
      })),
      relayListMachines: vi.fn(async () => ({
        machines: [machine],
        relayUrl: "https://relay.example.com",
      })),
      relayRenameMachine: vi.fn(async (id: string, name: string) => ({
        ...machine,
        id,
        name,
      })),
    };
    const controller = createConnectionsSettingsController({
      getDesktop: () => desktop,
      store: {
        getState: () =>
          ({
            hostConnections: [
              makeConnection({
                hostId: "m1",
                id: "conn-1",
                label: "Old Name",
                routes: [{ id: "ssh:s1", kind: "ssh", sshHostId: "s1" }],
              }),
            ],
            renameHostConnection,
          }) as never,
      },
    });
    await controller.refresh();

    const ok = await controller.renameRelayMachine(machine, "New Name");
    expect(ok).toBe(true);
    expect(renameHostConnection).toHaveBeenCalledWith("conn-1", "New Name");
    expect(controller.getSnapshot().machines[0]?.name).toBe("New Name");
  });

  test("removeRouteOrHost strips one route when others remain and deletes host when last route", async () => {
    const setHostRoutes = vi.fn(async () => {});
    const removeSshHost = vi.fn(async () => {});
    const controller = createConnectionsSettingsController({
      getDesktop: () => ({}),
      store: {
        getState: () =>
          ({
            hostConnections: [
              makeConnection({
                hostId: "h1",
                id: "multi",
                routes: [
                  { id: "r1", kind: "ssh", sshHostId: "s1" },
                  {
                    id: "r2",
                    kind: "relay",
                    machineId: "h1",
                    relayUrl: "https://relay.example.com",
                  },
                ],
              }),
            ],
            removeSshHost,
            setHostRoutes,
          }) as never,
      },
    });

    await controller.removeRouteOrHost({
      id: "multi",
      label: "r2",
      routeId: "r2",
      routeOnly: true,
    });
    expect(setHostRoutes).toHaveBeenCalledWith("multi", [
      { id: "r1", kind: "ssh", sshHostId: "s1" },
    ]);
    expect(removeSshHost).not.toHaveBeenCalled();

    await controller.removeRouteOrHost({
      id: "ssh-only",
      label: "ssh-only",
      routeId: "ssh:ssh-only",
      routeOnly: false,
    });
    expect(removeSshHost).toHaveBeenCalledWith("ssh-only");
  });
});
