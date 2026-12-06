// A Host as it describes itself.

/**
 * Who a host is and what it speaks, as it describes itself (listed with
 * its catalog): its persistent identity and protocol. No paths, no
 * credentials. Hosts older than identities list none.
 */
export interface HostDescriptor {
  /** The host's persistent id, the same through any route and restart. */
  hostId: string;
  /** `SHA256:` and the digest of `publicKey`, as ssh prints keys. */
  fingerprint: string;
  /** The host's Ed25519 public key (SPKI DER, base64). */
  publicKey: string;
  hostProtocolVersion: number;
  capabilities: string[];
  /** The app version the host was built from. */
  version: string | null;
}
