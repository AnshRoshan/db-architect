import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";

const mock = vi.hoisted(() => ({ headers: vi.fn(), cookies: vi.fn(), where: vi.fn(), ensure: vi.fn(), delete: vi.fn(), deleteWhere: vi.fn(), setCookie: vi.fn() }));
vi.mock("next/headers", () => ({ headers: mock.headers, cookies: mock.cookies }));
vi.mock("@/lib/bootstrap", () => ({ ensureSchema: mock.ensure }));
vi.mock("@/db", () => ({ db: { select: () => ({ from: () => ({ innerJoin: () => ({ where: mock.where }) }) }), delete: mock.delete } }));
vi.mock("@/lib/server", () => ({ audit: vi.fn() }));
vi.mock("@/lib/demo", () => ({ ensureDemoWorkspace: vi.fn() }));
import { POST } from "../src/app/api/v1/auth/route";
import { sessions } from "../src/db/schema";
import { requireUser, SESSION_COOKIE, sessionToken } from "../src/lib/auth";
import { proxy } from "../src/proxy";
import { NextRequest } from "next/server";
import type { SQL } from "drizzle-orm";

const valid = "v".repeat(43), fake = "f".repeat(43);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const fixtureUser = { id: "fixture", email: "fixture@invalid.test", name: "Fixture" };
const testHeaders = (headers: Record<string, string>) => {
  const h = new Headers(headers);
  mock.headers.mockResolvedValue(h);
  mock.cookies.mockResolvedValue({ get: () => ({ value: valid }), set: mock.setCookie });
  return h;
};
beforeEach(() => {
  vi.resetAllMocks();
  mock.ensure.mockResolvedValue(undefined);
  mock.delete.mockReturnValue({ where: mock.deleteWhere });
  mock.deleteWhere.mockResolvedValue(undefined);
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


const logout = () => POST(new Request("https://app.fixture.test/api/v1/auth", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ action: "logout" }),
}));

afterEach(() => vi.unstubAllEnvs());

describe("actual logout handler revokes exactly the selected token before expiring cookies", () => {
  it.each([
    [{ "x-dba-session": fake, authorization: "Bearer " + valid }, fake],
    [{ authorization: "Bearer " + fake }, fake],
    [{ "x-dba-session": "malformed", authorization: "Bearer " + valid }, "malformed"],
    [{ "x-dba-session": "  ", authorization: "Bearer " + fake }, fake],
    [{}, valid],
  ] as [Record<string, string>, string][])("uses credential precedence %j", async (headers, selected) => {
    testHeaders(headers);
    const response = await logout();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(mock.delete).toHaveBeenCalledExactlyOnceWith(sessions);
    const query = new PgDialect().sqlToQuery(mock.deleteWhere.mock.calls[0][0]);
    expect(query.params).toEqual([hash(selected)]);
    expect(query.sql).toMatch(/"sessions"\."token_hash" = \$1/);
    expect(mock.setCookie).toHaveBeenCalledOnce();
  });

  it("awaits confirmed deletion before applying production expiry; already absent is success", async () => {
    vi.stubEnv("NODE_ENV", "production");
    testHeaders({});
    let finish!: () => void;
    const started = new Promise<void>((resolve) => {
      mock.deleteWhere.mockImplementation(() => {
        resolve();
        return new Promise<void>((done) => { finish = done; });
      });
    });
    const pending = logout();
    await started;
    expect(mock.setCookie).not.toHaveBeenCalled();
    finish();
    expect((await pending).status).toBe(200);
    expect(mock.setCookie).toHaveBeenCalledExactlyOnceWith(SESSION_COOKIE, "", {
      httpOnly: true, sameSite: "none", secure: true, path: "/", maxAge: 0,
    });
  });

  it.each(["bootstrap", "delete"])("reports %s failure generically and allows retry without clearing credentials", async (failure) => {
    testHeaders({});
    const error = new Error("private fixture database error");
    if (failure === "bootstrap") mock.ensure.mockRejectedValueOnce(error);
    else mock.deleteWhere.mockRejectedValueOnce(error);
    const response = await logout();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Unable to revoke session; retry sign-out" });
    expect(mock.setCookie).not.toHaveBeenCalled();
    if (failure === "bootstrap") expect(mock.delete).not.toHaveBeenCalled();
    expect((await logout()).status).toBe(200);
    expect(mock.setCookie).toHaveBeenCalledOnce();
  });

  it("tokenless logout remains idempotent even while the database is unavailable", async () => {
    vi.stubEnv("NODE_ENV", "development");
    testHeaders({});
    mock.cookies.mockResolvedValue({ get: () => undefined, set: mock.setCookie });
    mock.ensure.mockRejectedValue(new Error("private fixture database error"));
    expect((await logout()).status).toBe(200);
    expect(mock.ensure).not.toHaveBeenCalled();
    expect(mock.delete).not.toHaveBeenCalled();
    expect(mock.setCookie).toHaveBeenCalledExactlyOnceWith(SESSION_COOKIE, "", {
      httpOnly: true, sameSite: "lax", secure: false, path: "/", maxAge: 0,
    });
  });
});
