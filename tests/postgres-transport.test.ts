import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeerCertificate } from "node:tls";

const pg = vi.hoisted(() => ({ config: vi.fn(), query: vi.fn(), connect: vi.fn(), end: vi.fn(), release: vi.fn(), probe: vi.fn() }));
vi.mock("pg", () => ({
  Pool: class {
    constructor(config: unknown) { pg.config(config); }
    query = pg.query;
    connect = pg.connect;
    end = pg.end;
  },
  Client: class { constructor() { pg.probe(); throw new Error("A TLS probe must never be created"); } },
}));
import { postgresTransport } from "../src/lib/postgres-transport";
import { getAdapter } from "../src/lib/connectors";

const fixture = { host: "db.fixture.test", port: 5433, database: "fixture", username: "fixture", password: "synthetic-fixture-password", schemaSelection: "*" };
const entity = { name: "public.items", shortName: "items", namespace: "public" };
const cert = (subjectaltname: string) => ({ subject: { CN: "unrelated.fixture.test" }, subjectaltname }) as PeerCertificate;
const approved = { DB_ARCHITECT_HOST_ALLOWLIST: "db.internal.fixture.test, 127.0.0.1,10.0.0.5", DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS: "5432, 5433" };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("DB_ARCHITECT_HOST_ALLOWLIST", "");
  vi.stubEnv("DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS", "");
  pg.query.mockResolvedValue({ rows: [] });
  pg.connect.mockResolvedValue({ query: pg.query, release: pg.release });
  pg.end.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("architecture PostgreSQL verified transport policy", () => {
  it.each([undefined, "verify-full", "prefer", "require"])("verifies chain and configured DNS identity for %s without probing or downgrade", (sslMode) => {
    const { profile, ssl } = postgresTransport({ ...fixture, sslMode });
    expect(profile).toBe("verified_tls");
    if (!ssl) throw Error("TLS was disabled");
    expect(ssl).toMatchObject({ rejectUnauthorized: true, servername: fixture.host });
    expect(ssl).not.toHaveProperty("ca");
    expect(ssl.checkServerIdentity?.("wrong-driver-identity.fixture.test", cert("DNS:db.fixture.test"))).toBeUndefined();
    expect(ssl.checkServerIdentity?.(fixture.host, cert("DNS:unrelated.fixture.test"))).toBeInstanceOf(Error);
    expect(pg.config).not.toHaveBeenCalled();
    expect(pg.probe).not.toHaveBeenCalled();
  });
  it("checks IP SAN against exact configured address and does not send IP SNI", () => {
    const { ssl } = postgresTransport({ ...fixture, host: "127.0.0.1" });
    if (!ssl) throw Error("TLS was disabled");
    expect(ssl).not.toHaveProperty("servername");
    expect(ssl.checkServerIdentity?.("localhost", cert("IP Address:127.0.0.1"))).toBeUndefined();
    expect(ssl.checkServerIdentity?.("localhost", cert("DNS:localhost"))).toBeInstanceOf(Error);
  });
  it("restricts local plaintext to an exact literal IP and explicit port, not the application's own host or implicit DNS/private targets", () => {
    const local = { ...fixture, host: "127.0.0.1", sslMode: "disable" };
    expect(postgresTransport(local, approved)).toEqual({ profile: "local_plaintext", ssl: false });
    expect(() => postgresTransport(local, { DATABASE_URL: "postgres://127.0.0.1:5433/fixture", DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS: "5433" })).toThrow("operator-approved");
    expect(() => postgresTransport(local, { DB_ARCHITECT_HOST_ALLOWLIST: "127.0.0.1" })).toThrow("operator-approved");
    for (const host of ["localhost", "127.0.0.2", "::1", "10.0.0.5", "db.internal.fixture.test", "127.000.000.001"]) expect(() => postgresTransport({ ...local, host }, approved)).toThrow();
    for (const ports of ["5432", "5433,", "*,5433", "5433.0", "05433", "65536,5433", "5e3,5433"]) expect(() => postgresTransport(local, { ...approved, DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS: ports })).toThrow();
    expect(() => postgresTransport({ ...local, port: 5432.5 }, approved)).toThrow("valid host and port");
    expect(() => postgresTransport({ ...local, port: 65536 }, approved)).toThrow("valid host and port");
  });
  it("rejects malformed/unsupported TLS modes rather than coercing them; other engine defaults remain unchanged", () => {
    const adapter = getAdapter("postgres");
    expect(adapter.credentials(fixture).sslMode).toBe("verify-full");
    for (const sslMode of ["unknown", "", "VERIFY-FULL", ["require"], { rejectUnauthorized: false }, false]) {
      expect(adapter.validate({ ...fixture, sslMode }).ok).toBe(false);
    }
    expect(getAdapter("mysql").credentials(fixture).sslMode).toBe("verify-full");
    expect(getAdapter("redis").credentials(fixture).sslMode).toBe("disable");
    expect(pg.config).not.toHaveBeenCalled();
  });
  it.each([undefined, "prefer", "require", "verify-full"])("shares strict TLS across test, discovery, scan and sampling for %s", async (sslMode) => {
    const adapter = getAdapter("postgres");
    const cfg = { ...fixture, sslMode };
    pg.query.mockResolvedValueOnce({ rows: [{ server_version: "fixture" }] });
    await expect(adapter.test(cfg)).resolves.toMatchObject({ ok: true, transportProfile: "verified_tls" });
    await expect(adapter.discover(cfg)).resolves.toMatchObject({ kind: "schema", namespaces: [] });
    await expect(adapter.introspect(cfg)).rejects.toThrow("None of the requested schemas");
    await expect(adapter.sample(cfg, entity, 1)).resolves.toEqual([]);
    expect(pg.config).toHaveBeenCalledTimes(4);
    for (const [options] of pg.config.mock.calls) {
      expect(options.host).toBe(fixture.host);
      expect(options.ssl).toMatchObject({ rejectUnauthorized: true, servername: fixture.host });
      expect(options.ssl.checkServerIdentity?.(fixture.host, cert("DNS:other.fixture.test"))).toBeInstanceOf(Error);
    }
    expect(pg.end).toHaveBeenCalledTimes(4);
    expect(pg.probe).not.toHaveBeenCalled();
  });
  it("never creates a pool for rejected saved configurations and closes the pool after TLS connect failure", async () => {
    const adapter = getAdapter("postgres");
    const denied = { ...fixture, sslMode: "disable" };
    await expect(adapter.test(denied)).resolves.toMatchObject({ ok: false, error: expect.stringContaining("operator-approved") });
    await expect(adapter.discover(denied)).rejects.toThrow("operator-approved");
    await expect(adapter.introspect(denied)).rejects.toThrow("operator-approved");
    await expect(adapter.sample(denied, entity, 1)).rejects.toThrow("operator-approved");
    expect(pg.config).not.toHaveBeenCalled();
    pg.query.mockRejectedValue(new Error("The server does not support SSL connections"));
    pg.connect.mockRejectedValue(new Error("TLS certificate verification failed"));
    const tested = await adapter.test({ ...fixture, sslMode: "prefer" });
    expect(tested).toMatchObject({ ok: false });
    expect(tested).not.toHaveProperty("transportProfile");
    await expect(adapter.discover(fixture)).rejects.toThrow("does not support SSL");
    await expect(adapter.introspect(fixture)).rejects.toThrow("does not support SSL");
    await expect(adapter.sample(fixture, entity, 1)).rejects.toThrow("TLS certificate verification failed");
    expect(pg.config).toHaveBeenCalledTimes(4);
    expect(pg.config.mock.calls.every(([options]) => options.ssl.rejectUnauthorized === true)).toBe(true);
    expect(pg.probe).not.toHaveBeenCalled();
    expect(pg.end).toHaveBeenCalledTimes(4);
  });
  it("uses the same approved local-plaintext gate for all architecture paths", async () => {
    vi.stubEnv("DB_ARCHITECT_HOST_ALLOWLIST", approved.DB_ARCHITECT_HOST_ALLOWLIST);
    vi.stubEnv("DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS", approved.DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS);
    const adapter = getAdapter("postgres");
    const local = { ...fixture, host: "127.0.0.1", sslMode: "disable" };
    pg.query.mockResolvedValueOnce({ rows: [{ server_version: "fixture" }] });
    await expect(adapter.test(local)).resolves.toMatchObject({ ok: true, transportProfile: "local_plaintext" });
    await expect(adapter.discover(local)).resolves.toMatchObject({ namespaces: [] });
    await expect(adapter.introspect(local)).rejects.toThrow("None of the requested schemas");
    await expect(adapter.sample(local, entity, 1)).resolves.toEqual([]);
    expect(pg.config).toHaveBeenCalledTimes(4);
    expect(pg.config.mock.calls.every(([options]) => options.ssl === false)).toBe(true);
  });
});
