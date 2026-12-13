import { listHostChoices } from "@dream/desktop-shared/host-connections.js";
import { describe, expect, test } from "vitest";
import type { SavedHostConnection, SshHostConfig } from "@/types/ide";
import {
  INITIAL_RELAY_SNAPSHOT,
  listUnlistedHostConnections,
} from "./unlisted-host-connections";

const makeConnection = (
  overrides: Partial<SavedHostConnection> &
    Pick<SavedHostConnection, "id" | "hostId" | "routes">,
): SavedHostConnection => ({
  version: 1,
  fingerprint: "SHA256:fp",
  verifiedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});

describe("listUnlistedHostConnections", () => {
  test("includes legacy paired HTTPS connections immediately even before relay finishes loading", () => {
    const httpsConn = makeConnection({
      id: "paired-1",
      hostId: "host-https",
      label: "https://caozilla.tail313.ts.net",
      routes: [
        {
          id: "r-https",
          kind: "https",
          origin: "https://caozilla.tail313.ts.net",
          credentialId: "cred-1",
        },
      ],
    });
    const localConn = makeConnection({
      id: "local",
      hostId: "host-local",
      routes: [{ id: "local", kind: "local" }],
    });

    const unlisted = listUnlistedHostConnections(
      [localConn, httpsConn],
      [],
      INITIAL_RELAY_SNAPSHOT,
    );

    expect(unlisted).toEqual([
      {
        id: "paired-1",
        label: "https://caozilla.tail313.ts.net",
        detail: "https://caozilla.tail313.ts.net",
        connection: httpsConn,
      },
    ]);
  });

  test("excludes connections represented in SSH hosts, but includes orphaned SSH-only connections", () => {
    const sshHosts: SshHostConfig[] = [
      { id: "ssh-1", label: "sushi", target: "root@sushi.example.com" },
    ];
    const activeSsh = makeConnection({
      id: "ssh-1",
      hostId: "host-ssh",
      routes: [{ id: "ssh:ssh-1", kind: "ssh", sshHostId: "ssh-1" }],
    });
    const orphanedSsh = makeConnection({
      id: "ssh-gone",
      hostId: "host-orphaned",
      label: "old-box",
      routes: [{ id: "ssh:ssh-gone", kind: "ssh", sshHostId: "ssh-gone" }],
    });

    const unlisted = listUnlistedHostConnections(
      [activeSsh, orphanedSsh],
      sshHosts,
      { loaded: true, relayUrl: null, machineIds: [] },
    );

    expect(unlisted.map((item) => item.id)).toEqual(["ssh-gone"]);
    expect(unlisted[0]?.label).toBe("old-box");
    expect(unlisted[0]?.detail).toBe("");
  });

  test("handles active, loading, disconnected, switched, and deleted relay connections", () => {
    const activeRelay = makeConnection({
      id: "m-active",
      hostId: "m-active",
      label: "caozilla · Dream desktop",
      routes: [
        {
          id: "relay:m-active",
          kind: "relay",
          relayUrl: "https://relay.example.com",
          machineId: "m-active",
        },
      ],
    });
    const removedRelay = makeConnection({
      id: "m-removed",
      hostId: "m-removed",
      label: "old-laptop",
      routes: [
        {
          id: "relay:m-removed",
          kind: "relay",
          relayUrl: "https://relay.example.com",
          machineId: "m-removed",
        },
      ],
    });
    const otherServerRelay = makeConnection({
      id: "m-other-relay",
      hostId: "m-other-relay",
      label: "staging-box",
      routes: [
        {
          id: "relay:m-other-relay",
          kind: "relay",
          relayUrl: "https://other-relay.example.com",
          machineId: "m-other-relay",
        },
      ],
    });

    // While relay is still loading, relay connections are withheld to prevent flicker.
    expect(
      listUnlistedHostConnections(
        [activeRelay, removedRelay, otherServerRelay],
        [],
        INITIAL_RELAY_SNAPSHOT,
      ),
    ).toEqual([]);

    // Connected to https://relay.example.com with only m-active still registered.
    const connectedResult = listUnlistedHostConnections(
      [activeRelay, removedRelay, otherServerRelay],
      [],
      {
        loaded: true,
        relayUrl: "https://relay.example.com",
        machineIds: ["m-active"],
      },
    );
    expect(connectedResult.map((item) => item.id)).toEqual([
      "m-removed",
      "m-other-relay",
    ]);
    expect(connectedResult[0]?.detail).toBe("https://relay.example.com");
    expect(connectedResult[1]?.detail).toBe("https://other-relay.example.com");

    // Disconnected from relay: all saved relay connections become removable.
    const disconnectedResult = listUnlistedHostConnections(
      [activeRelay, removedRelay],
      [],
      { loaded: true, relayUrl: null, machineIds: [] },
    );
    expect(disconnectedResult.map((item) => item.id)).toEqual([
      "m-active",
      "m-removed",
    ]);
  });

  test("accounts for every host choice shown in the switcher once relay state is loaded", () => {
    const sshHosts: SshHostConfig[] = [
      { id: "ssh-1", label: "sushi", target: "root@sushi.example.com" },
      { id: "ssh-unverified", label: "devbox", target: "devbox" },
    ];
    const connections: SavedHostConnection[] = [
      makeConnection({
        id: "local",
        hostId: "host-local",
        routes: [{ id: "local", kind: "local" }],
      }),
      makeConnection({
        id: "https-only",
        hostId: "host-https",
        routes: [
          {
            id: "r-https",
            kind: "https",
            origin: "https://caozilla.tail313.ts.net",
            credentialId: "cred-1",
          },
        ],
      }),
      makeConnection({
        id: "ssh-1",
        hostId: "host-ssh",
        routes: [{ id: "ssh:ssh-1", kind: "ssh", sshHostId: "ssh-1" }],
      }),
      makeConnection({
        id: "relay-live",
        hostId: "relay-live",
        label: "caozilla · Dream desktop",
        routes: [
          {
            id: "relay:relay-live",
            kind: "relay",
            relayUrl: "https://relay.example.com",
            machineId: "relay-live",
          },
        ],
      }),
      makeConnection({
        id: "relay-stale",
        hostId: "relay-stale",
        label: "old-desktop",
        routes: [
          {
            id: "relay:relay-stale",
            kind: "relay",
            relayUrl: "https://relay.example.com",
            machineId: "relay-stale",
          },
        ],
      }),
    ];
    const relaySnapshot = {
      loaded: true,
      relayUrl: "https://relay.example.com",
      machineIds: ["relay-live"],
    };

    const dropdownChoices = listHostChoices(connections, sshHosts);
    const unlisted = listUnlistedHostConnections(
      connections,
      sshHosts,
      relaySnapshot,
    );

    const visibleInSettings = new Set<string>([
      ...sshHosts.map((host) => host.id),
      ...relaySnapshot.machineIds,
      ...unlisted.map((host) => host.id),
    ]);

    for (const choice of dropdownChoices) {
      expect(visibleInSettings.has(choice.id)).toBe(true);
    }
    expect(unlisted.map((item) => item.id)).toEqual([
      "https-only",
      "relay-stale",
    ]);
  });
});
