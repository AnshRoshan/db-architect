import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config, proxy } from "../src/proxy";
import { explicitSessionToken, requestAdmission } from "../src/lib/request-admission";

const own = "https://app.fixture.test";
const other = "https://other.fixture.test";
const cookie = "dba_session=synthetic-cookie";
const token = "a".repeat(43);
const json = { "content-type": "application/json" };
const same = { origin: own, "sec-fetch-site": "same-origin" };
const foreign = { origin: other, "sec-fetch-site": "same-site" };
const ordinary = (method: string, path: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(own + path, { method, headers }));
const passes = (response: Response) => expect(response.headers.get("x-middleware-next")).toBe("1");
const denied = (response: Response, status: number) => {
  expect(response.status).toBe(status);
  expect(response.headers.get("x-middleware-next")).toBeNull();
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("access-control-allow-origin")).toBeNull();
};
const authenticatedPaths = [
  ["POST", "/api/v1/ai"], ["POST", "/api/v1/architecture"], ["POST", "/api/v1/ask-data/live-count"],
  ["POST", "/api/v1/connections"], ["PATCH", "/api/v1/connections"], ["DELETE", "/api/v1/connections"],
  ["POST", "/api/v1/connections/schemas"], ["POST", "/api/v1/connections/test"],
  ["POST", "/api/v1/diagrams"], ["POST", "/api/v1/diffs"], ["PATCH", "/api/v1/findings"],
  ["POST", "/api/v1/handoff"], ["POST", "/api/v1/import"], ["POST", "/api/v1/migrations"], ["PATCH", "/api/v1/migrations"],
  ["POST", "/api/v1/organizations"], ["DELETE", "/api/v1/organizations"], ["POST", "/api/v1/projects"],
  ["PATCH", "/api/v1/projects"], ["DELETE", "/api/v1/projects"], ["POST", "/api/v1/redesign"],
  ["POST", "/api/v1/scans"], ["PATCH", "/api/v1/scans/00000000-0000-4000-a000-000000000001"], ["POST", "/api/v1/transform"],
] as const;

describe("API proxy request admission", () => {
  it("matches every reviewed API route, public auth, and dynamic scan path without matching static pages", () => {
    for (const [, path] of authenticatedPaths) expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, url: "/api/v1/auth" })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, url: "/api/v1/future" })).toBe(true);
    for (const path of ["/", "/app", "/api/health", "/_next/static/test.js", "/architecture.html"]) {
      expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(false);
    }
  });

  it("leaves reads and preflight unchanged; does not add permissive CORS", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      const response = ordinary(method, "/api/v1/projects", { cookie, ...foreign });
      passes(response);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it.each(["POST", "PATCH", "PUT"])("requires precise JSON media type on %s", method => {
    for (const type of ["", "text/plain", "application/x-www-form-urlencoded", "multipart/form-data", "application/jsonp", "application/json,text/plain"]) {
      denied(ordinary(method, "/api/v1/projects", { ...same, cookie, "content-type": type }), 415);
    }
    for (const type of ["application/json", "Application/JSON; charset=utf-8"]) {
      passes(ordinary(method, "/api/v1/projects", { ...same, cookie, "content-type": type }));
    }
  });

  it("preserves bodyless DELETE, own-origin cookies and an own-origin iframe's relative requests", () => {
    passes(ordinary("DELETE", "/api/v1/projects", { ...same, cookie }));
    passes(ordinary("POST", "/api/v1/projects", { ...json, ...same, cookie }));
    passes(ordinary("POST", "/api/v1/auth", { ...json, ...same }));
    passes(ordinary("POST", "/api/v1/projects", { ...json, origin: own, cookie }));
    passes(ordinary("POST", "/api/v1/projects", { ...json, "sec-fetch-site": "same-origin", cookie }));
    // Browser's forbidden same-origin Fetch Metadata survives a reverse proxy
    // whose internal Next URL differs; do not consult untrusted forwarded hosts.
    const result = requestAdmission({ method: "POST", pathname: "/api/v1/auth",
      requestOrigin: "http://internal.fixture.test:3000", ambientSession: true,
      headers: new Headers({ ...json, ...same, cookie, "x-forwarded-host": "untrusted.invalid" }) });
    expect(result).toBeNull();
  });

  it("rejects foreign, null, invalid and contradictory browser context for ambient cookies", () => {
    const contexts: Record<string, string>[] = [
      foreign, { origin: other, "sec-fetch-site": "cross-site" }, { origin: other },
      { origin: "null" }, { origin: "null", "sec-fetch-site": "same-origin" },
      { origin: own + "/path" }, { origin: own + ", " + other },
      { origin: own, "sec-fetch-site": "cross-site" }, { origin: own, "sec-fetch-site": "same-site" },
      { "sec-fetch-site": "none" }, { "sec-fetch-site": "invalid" }, { "sec-fetch-site": "same-site" },
    ];
    for (const headers of contexts) {
      denied(ordinary("POST", "/api/v1/projects", { ...json, cookie, ...headers }), 403);
    }
    denied(ordinary("DELETE", "/api/v1/projects", { ...foreign, cookie }), 403);
    denied(ordinary("POST", "/api/v1/projects", { ...json, cookie, origin: other, "x-forwarded-host": "other.fixture.test", "x-forwarded-proto": "https" }), 403);
  });

  it("preserves non-browser JSON clients without ambient session authority; cookie-only clients need origin proof", () => {
    passes(ordinary("POST", "/api/v1/auth", json));
    passes(ordinary("POST", "/api/v1/projects", json)); // handler must still authenticate
    denied(ordinary("POST", "/api/v1/auth", { ...json, cookie }), 403);
    denied(ordinary("DELETE", "/api/v1/projects", { cookie }), 403);
    denied(ordinary("POST", "/api/v1/projects", { ...json, cookie: "other=x; dba_session=" }), 403);
    passes(ordinary("POST", "/api/v1/projects", { ...json, cookie: "unrelated=fixture" }));
  });

  it.each(authenticatedPaths)("%s %s requires JSON for body methods and allows explicit-token transport only on reviewed protected paths", (method, path) => {
    const bodyType = method === "DELETE" ? {} : json;
    denied(ordinary(method, path, { ...bodyType, ...foreign, cookie }), 403);
    passes(ordinary(method, path, { ...bodyType, ...foreign, authorization: "Bearer " + token, cookie }));
    passes(ordinary(method, path, { ...bodyType, "x-dba-session": token }));
    if (method !== "DELETE") denied(ordinary(method, path, { "content-type": "text/plain", authorization: "Bearer " + token }), 415);
  });

  it("never admits public auth cookie operations or an unknown route on an unverified token-shaped header", () => {
    const credentialHeaders: Record<string, string>[] = [{ authorization: "Bearer " + token }, { "x-dba-session": token }];
    for (const path of ["/api/v1/auth", "/api/v1/future", "/api/v1/scans/invalid"]) {
      for (const header of credentialHeaders) {
        denied(ordinary("POST", path, { ...json, ...foreign, cookie, ...header }), 403);
        denied(ordinary("POST", path, { ...json, cookie, ...header }), 403);
        denied(ordinary("POST", path, { ...json, ...foreign, ...header }), 403);
      }
    }
    passes(ordinary("POST", "/api/v1/auth", { ...json, ...same, cookie, authorization: "Bearer " + token }));
    passes(ordinary("POST", "/api/v1/auth", { ...json, authorization: "Bearer " + token }));
  });

  it("uses the actual explicit credential precedence; invalid custom input cannot borrow a bearer or cookie", () => {
    const invalid = { ...json, ...foreign, cookie, "x-dba-session": "invalid", authorization: "Bearer " + token };
    expect(explicitSessionToken(new Headers(invalid))).toBe("invalid");
    denied(ordinary("POST", "/api/v1/projects", invalid), 403);
    denied(ordinary("POST", "/api/v1/projects", { ...json, ...foreign, cookie, authorization: "Basic fixture" }), 403);
    expect(explicitSessionToken(new Headers({ "x-dba-session": "   ", authorization: "Bearer " + token }))).toBe(token);
    passes(ordinary("POST", "/api/v1/projects", { ...json, ...foreign, cookie, "x-dba-session": "   ", authorization: "Bearer " + token }));
    expect(explicitSessionToken(new Headers({ "x-dba-session": token, authorization: "Bearer " + "b".repeat(43) }))).toBe(token);
    denied(ordinary("POST", "/api/v1/projects", { ...json, origin: "null", authorization: "Bearer " + token }), 403);
  });
});
