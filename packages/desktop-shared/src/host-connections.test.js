import assert from "node:assert/strict";
import { test } from "vitest";
import { acceptHostDescriptor } from "./host-connections.js";

const PINNED = { hostId: "host_a", fingerprint: "SHA256:a" };

// Saved host connections use the strict predicate too: a host that names
// the saved ID but drops the saved fingerprint is not loaded.
test("a saved connection refuses a host that reports no fingerprint", () => {
  const saved = {
    version: 1,
    id: "box",
    hostId: "host_a",
    fingerprint: "SHA256:a",
    verifiedAt: null,
    routes: [{ id: "ssh:box", kind: "ssh", sshHostId: "box" }],
  };
  const accept = (descriptor) =>
    acceptHostDescriptor([saved], {
      connectionId: "box",
      descriptor: { hostProtocolVersion: 1, ...descriptor },
      labelOf: () => "box",
    });
  assert.equal(accept(PINNED).error, null);
  assert.match(
    accept({ hostId: "host_a" }).error ?? "",
    /different Dream host/,
  );
});
