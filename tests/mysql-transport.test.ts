import { afterEach, expect, it, vi } from "vitest";
import { mysqlTransport } from "../src/lib/mysql-transport";
const driver = vi.hoisted(() => ({ create: vi.fn(), query: vi.fn(), end: vi.fn() }));
vi.mock("mysql2/promise", () => ({ createConnection: driver.create }));
import { getAdapter } from "../src/lib/connectors";

const adapter = getAdapter("mysql");
const cfg = { host: "db.fixture.test", port: 3307, database: "fixtures", username: "reader", password: "fixture-only" };
const entity = { name: "fixtures.orders", shortName: "orders", namespace: "fixtures" };
const approved = { DB_ARCHITECT_HOST_ALLOWLIST: "127.0.0.1", DB_ARCHITECT_MYSQL_LOCAL_PLAINTEXT_PORTS: "3306, 3307" };
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

it.each([undefined, "prefer", "require", "verify-full"])("sets strict chain and identity options for %s on every real driver entry point", async sslMode => {
  driver.create.mockResolvedValue({ query: driver.query, end: driver.end });
  driver.query.mockResolvedValue([[]]); driver.end.mockResolvedValue(undefined);
  const c = { ...cfg, sslMode };
  await expect(adapter.test(c)).resolves.toMatchObject({ ok: true, transportProfile: "verified_tls" });
  await adapter.discover(c); await adapter.introspect(c); await adapter.sample(c, entity, 1);
  expect(driver.create).toHaveBeenCalledTimes(4);
  for (const [options] of driver.create.mock.calls) {
    expect(options.host).toBe(cfg.host);
    expect(options.ssl).toEqual({ rejectUnauthorized: true, verifyIdentity: true });
  }
  expect(driver.end).toHaveBeenCalledTimes(4);
});
it("accepts operator-approved literal loopback+port only; TLS never accepts literal or abbreviated IPs", () => {
  const local = { ...cfg, host: "127.0.0.1", sslMode: "disable" };
  expect(mysqlTransport(local, approved)).toEqual({ profile: "local_plaintext", ssl: undefined });
  for (const host of ["localhost", "db.fixture.test", "::1", "[::1]", "127.1", "127.0.0.2", "2130706433"])
    expect(() => mysqlTransport({ ...local, host }, approved)).toThrow();
  for (const ports of ["", "*,3307", "3306", "3307,", "65536,3307", "03307", "3307.0"])
    expect(() => mysqlTransport(local, { ...approved, DB_ARCHITECT_MYSQL_LOCAL_PLAINTEXT_PORTS: ports })).toThrow();
  for (const host of ["127.0.0.1", "::1", "127.1", "2130706433", "0x7f000001", "example.test.", "*.example.test", "test:3307", "a_b.test", "-db.example"])
    expect(() => mysqlTransport({ ...cfg, host }, approved)).toThrow();
  expect(() => mysqlTransport(local, { DATABASE_URL: "postgres://127.0.0.1:3307/demo", DB_ARCHITECT_MYSQL_LOCAL_PLAINTEXT_PORTS: "3307" })).toThrow();
  expect(() => mysqlTransport(local, { DB_ARCHITECT_HOST_ALLOWLIST: "127.0.0.1", DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS: "3307" })).toThrow();
  for (const port of [0, -2, 65536, 3.5]) expect(() => mysqlTransport({ ...cfg, port })).toThrow();
  for (const port of ["0xceb", "3307.0", "03307", [3307], null, true]) expect(adapter.validate({ ...cfg, port }).ok).toBe(false);
  for (const host of [["db.fixture.test"], " db.fixture.test ", 123]) expect(adapter.validate({ ...cfg, host }).ok).toBe(false);
  for (const sslMode of [null, false, { ca: "fixture" }, ["require"], "", "allow"]) expect(adapter.validate({ ...cfg, sslMode }).ok).toBe(false);
});
it("refuses denied saved configs before opening any socket and never retries or leaks handshake diagnostics", async () => {
  vi.stubEnv("DB_ARCHITECT_HOST_ALLOWLIST", "127.0.0.1");
  vi.stubEnv("DB_ARCHITECT_MYSQL_LOCAL_PLAINTEXT_PORTS", "");
  const c = { ...cfg, host: "127.0.0.1", sslMode: "disable" };
  const result = await adapter.test(c); expect(result.ok).toBe(false); expect(result).not.toHaveProperty("transportProfile");
  await expect(adapter.discover(c)).rejects.toThrow("operator-approved");
  await expect(adapter.introspect(c)).rejects.toThrow("operator-approved");
  await expect(adapter.sample(c,entity,1)).rejects.toThrow("operator-approved");
  expect(driver.create).not.toHaveBeenCalled();
  driver.create.mockRejectedValue(new Error("fictional-host fictional-issuer fictional-login"));
  const failed = await adapter.test({ ...cfg, sslMode: "prefer" });
  expect(failed.ok).toBe(false); expect(failed).not.toHaveProperty("transportProfile");
  expect(JSON.stringify(failed)).not.toContain("fictional-");
  await expect(adapter.discover(cfg)).rejects.toThrow(/^MySQL connection failed/);
  expect(driver.create).toHaveBeenCalledTimes(2);
  for (const [options] of driver.create.mock.calls) expect(options.ssl).toEqual({ rejectUnauthorized:true, verifyIdentity:true });
});

it("samples the captured MySQL database, not the connection's default", async () => {
  driver.create.mockResolvedValue({ query: driver.query, end: driver.end });
  driver.end.mockResolvedValue(undefined);
  driver.query.mockImplementation(async (sql: string) => {
    if (sql.startsWith("SET ")) return [[]];
    if (sql.includes("`fixtures`.`orders`")) return [[{ marker: "default" }]];
    if (sql.includes("`secondary`.`orders`")) return [[{ marker: "captured" }]];
    return [[{ marker: "escaped" }]];
  });
  await expect(adapter.sample(cfg, entity, 1)).resolves.toEqual([{ marker: "default" }]);
  await expect(adapter.sample(cfg, { ...entity, name: "secondary.orders", namespace: "secondary" }, 1)).resolves.toEqual([{ marker: "captured" }]);
  const filtered = await adapter.sample(cfg, { name: "odd`db.order`s", namespace: "odd`db", shortName: "order`s" }, 100, { column: "fk`id", values: ["fixture'row"] });
  expect(filtered).toEqual([{ marker: "escaped" }]);
  const selects = driver.query.mock.calls.filter(([sql]) => String(sql).startsWith("SELECT "));
  expect(selects).toEqual([
    ["SELECT * FROM `fixtures`.`orders` LIMIT 1", []],
    ["SELECT * FROM `secondary`.`orders` LIMIT 1", []],
    ["SELECT * FROM `odd``db`.`order``s` WHERE `fk``id` IN (?) LIMIT 50", [["fixture'row"]]],
  ]);
  expect(driver.create).toHaveBeenCalledTimes(3);
  expect(driver.end).toHaveBeenCalledTimes(3);
});

it("refuses missing or empty MySQL entity namespace before opening a source connection", async () => {
  for (const namespace of ["", undefined]) {
    await expect(adapter.sample(cfg, { ...entity, namespace } as typeof entity, 1)).rejects.toThrow("exact entity database namespace");
  }
  expect(driver.create).not.toHaveBeenCalled();
});
