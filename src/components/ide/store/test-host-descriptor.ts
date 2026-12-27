import { HOST_PROTOCOL_VERSION } from "@dream/protocol/host-protocol.js";
import type { HostDescriptor } from "@dream/protocol/types/host.js";

export const testHost: HostDescriptor = {
  hostId: "test-host",
  publicKey: "test-key",
  fingerprint: "test-fingerprint",
  capabilities: [],
  version: null,
  hostProtocolVersion: HOST_PROTOCOL_VERSION,
};
