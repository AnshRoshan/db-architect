// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { isDeepStrictEqual } from "node:util";
import { decryptCredentials, encryptCredentials } from "../src/lib/secrets";

const payload = {
  host: "synthetic-source.invalid",
  username: "fixture-user",
  password: "fixture-password",
  database: "synthetic",
  port: 5432,
  sslMode: "verify-full",
};
const sourceDsn = "postgres://fixture-a.invalid/metadata-a";
const restoreDsn = "postgres://fixture-b.invalid/metadata-b";
const sealKey = "synthetic-only-seal-key-a";

function configure(dsn: string | undefined, key: string | undefined) {
  vi.stubEnv("DATABASE_URL", dsn);
  vi.stubEnv("DB_ARCHITECT_SECRET", key);
}

function archivedCiphertext(): string {
  // Simulate serialization of a saved envelope, not a database restore.
  return JSON.parse(JSON.stringify(encryptCredentials(payload))).secretCiphertext;
}

function matches(ciphertext: string): boolean {
  try {
    return isDeepStrictEqual(decryptCredentials(ciphertext), payload);
  } catch {
    return false;
  }
}

function rejected(ciphertext: string | null): boolean {
  try {
    decryptCredentials(ciphertext);
    return false;
  } catch {
    return true;
  }
}

afterEach(() => { vi.unstubAllEnvs(); });

describe("offline synthetic credential recovery", () => {
  it("requires the matching historical explicit key independently of metadata DSN", () => {
    configure(sourceDsn, sealKey);
    const ciphertext = archivedCiphertext();
    expect(matches(ciphertext)).toBe(true);
    configure(restoreDsn, sealKey);
    expect(matches(ciphertext)).toBe(true);
    configure(restoreDsn, "synthetic-only-seal-key-b");
    expect(rejected(ciphertext)).toBe(true);
    configure(restoreDsn, undefined);
    expect(rejected(ciphertext)).toBe(true);
    configure(undefined, undefined);
    expect(rejected(ciphertext)).toBe(true);
  });

  it("documents the legacy DSN fallback recovery limitation", () => {
    configure(sourceDsn, undefined);
    const ciphertext = archivedCiphertext();
    expect(matches(ciphertext)).toBe(true);
    configure(restoreDsn, undefined);
    expect(rejected(ciphertext)).toBe(true);
    configure(sourceDsn, sealKey);
    expect(rejected(ciphertext)).toBe(true);
  });

  it("rejects revoked, unsupported-version, empty-body and altered envelopes", () => {
    configure(sourceDsn, sealKey);
    const ciphertext = archivedCiphertext();
    configure(restoreDsn, sealKey);
    expect(rejected(null)).toBe(true);
    expect(rejected("v2.invalid.invalid.invalid")).toBe(true);
    const [version, iv, tag, body] = ciphertext.split(".");
    const bytes = Buffer.from(body, "base64url");
    bytes[0] ^= 1;
    expect(rejected([version, iv, tag, bytes.toString("base64url")].join("."))).toBe(true);
    expect(rejected([version, iv, tag, ""].join("."))).toBe(true);
  });
});
