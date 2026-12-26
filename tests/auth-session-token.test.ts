import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";

const mock = vi.hoisted(() => ({ headers: vi.fn(), cookies: vi.fn(), where: vi.fn(), ensure: vi.fn() }));
vi.mock("next/headers", () => ({ headers: mock.headers, cookies: mock.cookies }));
vi.mock("@/lib/bootstrap", () => ({ ensureSchema: mock.ensure }));
vi.mock("@/db", () => ({ db: { select: () => ({ from: () => ({ innerJoin: () => ({ where: mock.where }) }) }) } }));
import { requireUser, sessionToken } from "../src/lib/auth";
import { proxy } from "../src/proxy";
import { NextRequest } from "next/server";
import type { SQL } from "drizzle-orm";

const valid = "v".repeat(43), fake = "f".repeat(43);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const fixtureUser = { id: "fixture", email: "fixture@invalid.test", name: "Fixture" };
const testHeaders = (headers: Record<string, string>) => {
  const h = new Headers(headers);
  mock.headers.mockResolvedValue(h);
  mock.cookies.mockResolvedValue({ get: () => ({ value: valid }) });
  return h;
};
beforeEach(() => {
  vi.resetAllMocks();
  mock.ensure.mockResolvedValue(undefined);
  mock.where.mockImplementation((where: SQL) => {
    const parameters = new PgDialect().sqlToQuery(where).params;
    return { limit: async () => parameters.includes(hash(valid)) ? [fixtureUser] : [] };
  });
});
describe("proxy and real session verification share credential precedence", () => {
  it("verifies a protected explicit token and never falls back to the cookie on an invalid token", async () => {
    const headers = testHeaders({ "content-type": "application/json", origin: "https://other.fixture.test",
      "sec-fetch-site": "cross-site", cookie: "dba_session=" + valid, authorization: "Bearer " + fake });
    const request = new NextRequest("https://app.fixture.test/api/v1/projects", { method: "POST", headers });
    // A token-shaped header admits transport, not authentication. Actual
    // requireUser queries only the explicit token hash, not the valid cookie.
    expect(proxy(request).headers.get("x-middleware-next")).toBe("1");
    expect(await sessionToken()).toBe(fake);
    await expect(requireUser()).rejects.toMatchObject({ status: 401 });
    expect(mock.cookies).not.toHaveBeenCalled();
    testHeaders({ authorization: "Bearer " + valid });
    await expect(requireUser()).resolves.toEqual(fixtureUser);
  });

  it("never replaces a supplied custom token with a different bearer or a cookie", async () => {
    testHeaders({ "x-dba-session": fake, authorization: "Bearer " + valid });
    expect(await sessionToken()).toBe(fake);
    await expect(requireUser()).rejects.toMatchObject({ status: 401 });
    expect(mock.cookies).not.toHaveBeenCalled();
    testHeaders({ "x-dba-session": "malformed", authorization: "Bearer " + valid });
    expect(await sessionToken()).toBe("malformed");
    await expect(requireUser()).rejects.toMatchObject({ status: 401 });
    expect(mock.cookies).not.toHaveBeenCalled();
  });

  it("still supports same-origin cookie sessions and the existing empty custom-header bearer fallback", async () => {
    testHeaders({});
    await expect(requireUser()).resolves.toEqual(fixtureUser);
    expect(mock.cookies).toHaveBeenCalled();
    testHeaders({ "x-dba-session": "  ", authorization: "Bearer " + valid });
    expect(await sessionToken()).toBe(valid);
    await expect(requireUser()).resolves.toEqual(fixtureUser);
  });
});
