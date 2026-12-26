import { lookup } from "node:dns/promises";
import { setDefaultResultOrder } from "node:dns";
import { it, expect } from "vitest";
import { getAdapter } from "../../src/lib/connectors";

it("checks the selected trust case using the real MySQL architecture adapter", async () => {
  const { GITHUB_ACTIONS, MYSQL_CONFORMANCE, MYSQL_CONFORMANCE_PORT, MYSQL_CONFORMANCE_PASSWORD, MYSQL_TLS_CASE } = process.env;
  expect(GITHUB_ACTIONS).toBe("true");
  expect(MYSQL_CONFORMANCE).toBe("disposable-hosted");
  expect(/^[a-f0-9]{64}$/.test(MYSQL_CONFORMANCE_PASSWORD ?? "")).toBe(true);
  const port = Number(MYSQL_CONFORMANCE_PORT);
  expect(Number.isInteger(port) && port >= 1024 && port <= 65535).toBe(true);
  expect(["trusted", "untrusted", "wrong-name"]).toContain(MYSQL_TLS_CASE);
  // Explicit known hostname, never read a host or source URI from input.
  setDefaultResultOrder("ipv4first");
  const addresses = await lookup("localhost", { all: true });
  expect(addresses.some(a => a.address === "127.0.0.1")).toBe(true);
  expect(addresses.every(a => a.address === "127.0.0.1" || a.address === "::1")).toBe(true);
  const adapter = getAdapter("mysql");
  const cfg = { host: "localhost", port, username: "dba_conformance", password: MYSQL_CONFORMANCE_PASSWORD, database: "fixturecore" };
  for (const sslMode of [undefined, "prefer", "require", "verify-full"]) {
    const tested = await adapter.test({ ...cfg, sslMode });
    if (MYSQL_TLS_CASE === "trusted") {
      expect(tested.ok).toBe(true);
      expect(tested.transportProfile).toBe("verified_tls");
      expect(tested.version).toMatch(/^8\.4\.13(?:[.-]|$)/);
    } else {
      expect(tested.ok).toBe(false);
      expect(tested.transportProfile).toBeUndefined();
      expect(tested.error).toBe("MySQL connection failed. Check DNS, deployment trust, TLS support and credentials.");
    }
  }
  if (MYSQL_TLS_CASE === "trusted") {
    const discovery = await adapter.discover(cfg);
    expect(discovery.namespaces.some(n => n.name === "fixturecore")).toBe(true);
    const model = await adapter.introspect(cfg);
    expect(model.entities.some(e => e.name === "fixturecore.accounts")).toBe(true);
  }
}, 60000);
