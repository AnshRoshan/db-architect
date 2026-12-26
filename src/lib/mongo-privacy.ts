// MongoDB driver errors and URI-derived data are not trusted display metadata.
// See GHSA-779g-w5r4-wr2x (fixed in MongoDB Node driver 7.9.1). A partial URI or
// malformed host can include a credential without the usual user:pass@ shape.
import { MongoClient, type MongoClientOptions } from "mongodb";
import { decryptCredentials } from "./secrets";

const messages = {
  scheme: "URI must start with mongodb:// or mongodb+srv://",
  length: "MongoDB URI is too long.",
  control: "MongoDB URI contains an unsupported control character.",
  invalid: "Invalid MongoDB connection URI or options. Check the URI format and authentication settings.",
  operation: "MongoDB operation failed. Check the connection settings, network/TLS, credentials and read permissions.",
} as const;
type Failure = keyof typeof messages;
class MongoPrivateFailure extends Error {
  constructor(readonly code: Failure) { super(messages[code]); this.name = "MongoConnectionError"; }
}
// Never read a driver message, cause, stack, input, client.options or a
// stringified driver object. Only our own fixed messages may cross a boundary.
export function mongoPublicError(error: unknown): string {
  return error instanceof MongoPrivateFailure ? messages[error.code] : messages.operation;
}
/** A malformed legacy envelope/JSON can throw credential-bearing text too. */
export function mongoCredentials(ciphertext: string | null): Record<string, unknown> {
  try {
    const value = decryptCredentials<Record<string, unknown>>(ciphertext);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new MongoPrivateFailure("operation");
    return value;
  } catch { throw new MongoPrivateFailure("operation"); }
}

// Explicitly disable driver logging/command monitoring for credential-bearing
// requests even if deployment environment logging is enabled.
const privateOptions: MongoClientOptions = {
  monitorCommands: false,
  mongodbLogComponentSeverities: { default: "off", command: "off", topology: "off", serverSelection: "off", connection: "off", client: "off" },
};
function uriFailure(uri: string): Failure | null {
  if (typeof uri !== "string" || !(uri.startsWith("mongodb://") || uri.startsWith("mongodb+srv://"))) return "scheme";
  if (uri.length > 2000) return "length";
  // Reject literal NUL and its encoded form (CVE-2026-129929); don't echo or
  // decode credentials. Other ASCII control characters are not valid URI input.
  if (Array.from(uri).some(c => c.charCodeAt(0) <= 31 || c.charCodeAt(0) === 127) || /%00/i.test(uri)) return "control";
  return null;
}

/**
 * Driver-supported syntax/options validation only. Constructing MongoClient
 * parses the URI synchronously; it does not resolve SRV, connect or query.
 * Use the patched driver parser rather than an ad-hoc host/URI regex.
 */
export function validateMongoUri(uri: string): { ok: boolean; reason?: string } {
  const failed = uriFailure(uri);
  if (failed) return { ok: false, reason: messages[failed] };
  try {
    new MongoClient(uri, privateOptions);
    return { ok: true };
  } catch {
    return { ok: false, reason: messages.invalid };
  }
}

/** One private boundary for constructor, connect, operation and cleanup. */
export async function withMongoClient<T>(uri: string, options: MongoClientOptions, operation: (client: MongoClient) => Promise<T>): Promise<T> {
  const failed = uriFailure(uri);
  if (failed) throw new MongoPrivateFailure(failed);
  let client: MongoClient;
  try { client = new MongoClient(uri, { ...options, ...privateOptions }); }
  catch { throw new MongoPrivateFailure("invalid"); }
  try {
    await client.connect();
    return await operation(client);
  } catch {
    throw new MongoPrivateFailure("operation");
  } finally {
    // Close even if connect or the operation fails. Never log cleanup errors.
    try { await client.close(); } catch { /* best-effort cleanup */ }
  }
}

/** No input URI or URI-derived fields ever enter public connection metadata. */
export function mongoPublicMetadata() {
  return { host: "MongoDB endpoint (hidden)", port: null, username: null, maskedConnection: "mongodb://***@configured-endpoint" } as const;
}
export type MongoPublicTestResult = {
  ok: boolean;
  latencyMs?: number;
  collections?: number;
  error?: string;
  note?: "Credentials revoked";
};
/** Allowlist safe numeric/boolean status, including old stored results. */
export function mongoPublicTestResult(value: unknown): MongoPublicTestResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.ok !== "boolean") return null;
  const safe: MongoPublicTestResult = { ok: r.ok };
  if (typeof r.latencyMs === "number" && Number.isFinite(r.latencyMs) && r.latencyMs >= 0 && r.latencyMs <= Number.MAX_SAFE_INTEGER) safe.latencyMs = r.latencyMs;
  if (typeof r.collections === "number" && Number.isSafeInteger(r.collections) && r.collections >= 0) safe.collections = r.collections;
  if (!r.ok) {
    if (r.note === "Credentials revoked") safe.note = "Credentials revoked";
    else safe.error = Object.values(messages).find(message => message === r.error) ?? messages.operation;
  }
  return safe;
}
