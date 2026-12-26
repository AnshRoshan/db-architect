// Run only via postgres-transport.e2e.mjs, which creates the disposable source.
import { describe, expect, it, vi } from "vitest";
import { getAdapter } from "../src/lib/connectors";

const fixture = {
  host: "127.0.0.1", port: Number(process.env.PG_TRANSPORT_FIXTURE_PORT),
  database: "fixture_transport", username: "fixture_reader",
  password: process.env.PG_TRANSPORT_FIXTURE_PASSWORD ?? "",
  schemaSelection: "public",
};
const mode = process.env.PG_TRANSPORT_FIXTURE_MODE;
if (!["trusted", "wrong-identity", "untrusted", "no-tls"].includes(mode ?? "") ||
    !Number.isInteger(fixture.port) || fixture.port < 1024 || fixture.port > 65535 ||
    !/^[A-Za-z0-9_-]{32}$/.test(fixture.password)) throw Error("Run the disposable fixture harness, not this file directly.");
const adapter = getAdapter("postgres");
const entity = { name: "public.items", shortName: "items", namespace: "public" };
const queryAll = async (config: typeof fixture & { sslMode?: string }, profile: "verified_tls" | "local_plaintext") => {
  await expect(adapter.test(config)).resolves.toMatchObject({ ok: true, transportProfile: profile });
  const discovered = await adapter.discover(config);
  expect(discovered.namespaces).toEqual(expect.arrayContaining([expect.objectContaining({ name: "public", tables: 1 })]));
  const captured = await adapter.introspect(config);
  expect(captured.entities).toEqual(expect.arrayContaining([expect.objectContaining({ namespace: "public", shortName: "items" })]));
  const rows = await adapter.sample(config, entity, 5);
  expect(rows).toHaveLength(2);
};
describe("actual PostgreSQL architecture adapter transport", () => {
  it("uses the selected policy with the real node-postgres driver", async () => {
    if (mode === "trusted") {
      await queryAll(fixture, "verified_tls");
      // DNS identity and IP SAN are independently accepted.
      await queryAll({ ...fixture, host: "localhost", sslMode: "require" }, "verified_tls");
      await expect(adapter.test({ ...fixture, sslMode: "prefer" })).resolves.toMatchObject({ ok: true, transportProfile: "verified_tls" });
    } else {
      const reason = mode === "no-tls" ? /does not support SSL/i : mode === "wrong-identity" ? /certificate|altnames|match/i : /certificate|issuer|verify/i;
      for (const sslMode of [undefined, "prefer", "require", "verify-full"]) {
        const rejected = await adapter.test({ ...fixture, sslMode });
        expect(rejected.ok).toBe(false);
        expect(rejected.error).toMatch(reason);
        expect(rejected).not.toHaveProperty("transportProfile");
      }
      const invalid = { ...fixture, sslMode: "prefer" };
      await expect(adapter.discover(invalid)).rejects.toThrow(reason);
      await expect(adapter.introspect(invalid)).rejects.toThrow(reason);
      await expect(adapter.sample(invalid, entity, 5)).rejects.toThrow(reason);
      // This server permits explicit plaintext, so success in any strict test
      // above would expose a false-positive or fallback regression.
      await queryAll({ ...fixture, sslMode: "disable" }, "local_plaintext");
    }
  });
  it("rejects plaintext before using an unapproved port or DNS identity", async () => {
    const plaintext = { ...fixture, sslMode: "disable" };
    vi.stubEnv("DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS", "");
    try {
      await expect(adapter.test(plaintext)).resolves.toMatchObject({ ok: false, error: expect.stringContaining("operator-approved") });
      await expect(adapter.discover(plaintext)).rejects.toThrow("operator-approved");
    } finally { vi.unstubAllEnvs(); }
    await expect(adapter.test({ ...plaintext, host: "localhost" })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("operator-approved") });
  });
});
