import { isIP } from "node:net";

type Config = { host: string; port: number; sslMode?: string };
type Deployment = Record<string, string | undefined>;
export type MysqlTransport =
  | { profile: "verified_tls"; ssl: { rejectUnauthorized: true; verifyIdentity: true } }
  | { profile: "local_plaintext"; ssl: undefined };

/** mysql2 supplies the DNS name to its TLS implementation on its existing
 * socket. Do not imply it checks an IP address when there is no DNS name. */
function validDnsName(host: string): boolean {
  if (host.length > 253 || !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return false;
  try {
    // The special-scheme parser also canonicalizes abbreviated/numeric IPs.
    const name = new URL("https://" + host).hostname;
    return name === host.toLowerCase() && isIP(name) === 0;
  } catch { return false; }
}

/** Resolve locally, before creating a source socket. No request-controlled
 * trust roots, fallback negotiation or reuse of PostgreSQL approvals. */
export function mysqlTransport(config: Config, env: Deployment = process.env): MysqlTransport {
  const { host, port } = config;
  if (!host || host !== host.trim() || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("MySQL requires a valid host and port.");
  const mode = config.sslMode ?? "verify-full";
  if (mode === "disable") {
    const hosts = (env.DB_ARCHITECT_HOST_ALLOWLIST ?? "").split(",").map(x => x.trim());
    const ports = (env.DB_ARCHITECT_MYSQL_LOCAL_PLAINTEXT_PORTS ?? "").split(",").map(x => x.trim());
    if (host !== "127.0.0.1" || !hosts.includes(host) ||
        !ports.every(p => /^[1-9][0-9]{0,4}$/.test(p) && Number(p) <= 65535) || !ports.includes(String(port)))
      throw new Error("MySQL plaintext requires an explicitly operator-approved 127.0.0.1 port.");
    return { profile: "local_plaintext", ssl: undefined };
  }
  if (!["verify-full", "prefer", "require"].includes(mode)) throw new Error("Unknown MySQL TLS mode.");
  if (!validDnsName(host)) throw new Error("Verified MySQL TLS requires a DNS name matching the certificate, not an IP address.");
  return { profile: "verified_tls", ssl: { rejectUnauthorized: true, verifyIdentity: true } };
}
