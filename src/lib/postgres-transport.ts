import { isIP } from "node:net";
import { checkServerIdentity, type ConnectionOptions } from "node:tls";

/** PostgreSQL architecture connections only. The dedicated live COUNT path
 * independently pins its approved TLS destination and never calls this. */
export type PgTransportProfile = "verified_tls" | "local_plaintext";
type PgTransportConfig = { host: string; port: number; sslMode?: string };
export type PgTransport = { profile: PgTransportProfile; ssl: false | ConnectionOptions };

/** Plaintext is an explicit, operator-controlled exception for a literal
 * loopback endpoint, separate from the existing host admission policy. No
 * DNS, wildcard, implicit metadata-host trust or automatic TLS fallback. */
function localPlaintextAllowed(config: PgTransportConfig, env: Record<string, string | undefined>): boolean {
  if (config.host !== "127.0.0.1") return false;
  const hosts = (env.DB_ARCHITECT_HOST_ALLOWLIST ?? "").split(",").map(host => host.trim().toLowerCase());
  if (!hosts.includes("127.0.0.1")) return false;
  const ports = (env.DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS ?? "").split(",").map(port => port.trim());
  if (!ports.every(port => /^[1-9][0-9]{0,4}$/.test(port) && Number(port) <= 65535)) return false;
  return ports.includes(String(config.port));
}

/** Pure policy resolution: no TLS probe, DNS lookup, source socket or
 * request-provided CA. Legacy prefer/require aliases now mean verified TLS;
 * their stored values need no rewrite. Operator trust roots can be installed
 * at process startup (e.g. NODE_EXTRA_CA_CERTS). */
export function postgresTransport(config: PgTransportConfig, env: Record<string, string | undefined> = process.env): PgTransport {
  if (!config.host || config.host !== config.host.trim() || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error("PostgreSQL requires a valid host and port.");
  }
  const mode = config.sslMode ?? "verify-full";
  if (mode === "disable") {
    if (!localPlaintextAllowed(config, env)) throw new Error("PostgreSQL plaintext is restricted to an explicitly operator-approved 127.0.0.1 port.");
    return { profile: "local_plaintext", ssl: false };
  }
  if (!["verify-full", "prefer", "require"].includes(mode)) throw new Error("Unknown PostgreSQL TLS mode.");
  const host = config.host;
  return {
    profile: "verified_tls",
    ssl: {
      rejectUnauthorized: true,
      // The pg driver connects to this configured host. Explicitly verify
      // that identity even for IP SANs; SNI is DNS-name only.
      ...(isIP(host) ? {} : { servername: host }),
      checkServerIdentity: (_servername, cert) => checkServerIdentity(host, cert),
    },
  };
}
