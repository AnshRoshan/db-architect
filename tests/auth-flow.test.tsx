// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { cleanup, render, screen, act, waitFor, fireEvent } from "@testing-library/react";
import Providers from "../src/components/providers";
import AuthScreen from "../src/components/auth-screen";
import DBArchitect from "../src/app/app/page";
import { getToken, setToken, clearToken, UNAUTHORIZED_EVENT } from "../src/lib/client-session";

type Handler = (init?: RequestInit) => Response | Promise<Response>;
const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const USER = { id: "u1", email: "ada@example.com", name: "Ada" };
const PROJECT = { id: "p1", orgId: "o1", name: "Commerce", role: "owner", organizationName: "Ada Labs" };
const SCAN = { id: "s1", projectId: "p1", dataStoreId: null, storeEngine: null, versionId: "v1", version: 1, engine: "postgres", source: "upload", status: "completed", progress: 100, stats: { entities: 2, findings: 1 } };
const MODEL = { database: "shop", engine: "postgres", namespaces: ["public"], entities: [{ id: "e1", name: "public.users", shortName: "users", namespace: "public", kind: "table", fields: [{ name: "id", type: "uuid", nullable: false, isPrimaryKey: true }], indexes: [], constraints: [] }], relationships: [], warnings: [], sourceMetadata: { limitations: [] } };

/** Mock server with controllable behaviours per test. */
function mockServer(options: {
  loginOk?: boolean; verifyOk?: boolean; projects?: "ok" | "transient_then_ok" | "signin_401" | "network_fail"; miscCalls?: Record<string, Handler>;
}) {
  let projectAttempts = 0;
  const verifyOk = options.verifyOk !== false;
  return (url: string): Handler => {
    if (url.includes("/api/v1/auth")) {
      return (init) => {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          return options.loginOk === false
            ? res({ error: "Email or password is incorrect" }, 401)
            : res({ user: USER, token: verifyOk ? "tok-good" : "tok-bad" });
        }
        if (url.startsWith("BODyless")) return res({});
        const auth = init?.headers ? new Headers(init.headers) : new Headers();
        // jsdom fetch keeps cookie jar? No cookie support — rely on Authorization header.
        const isVerifying = auth.get("x-auth-check") === "1";
        if (isVerifying && !verifyOk) return res({ user: null }, 200);
        return res({ user: USER });
      };
    }
    if (url.includes("/api/v1/projects")) {
      return () => {
        projectAttempts += 1;
        if (options.projects === "signin_401") return res({ error: "Sign in to continue" }, 401);
        if (options.projects === "network_fail") throw new TypeError("Failed to fetch");
        if (options.projects === "transient_then_ok" && projectAttempts < 2) throw new TypeError("Failed to fetch");
        return res({ projects: [PROJECT] });
      };
    }
    if (url.includes("/api/v1/scans?")) return () => res({ scans: [SCAN] });
    if (url.includes("/api/v1/dashboard")) return () => res({ project: PROJECT, stats: { scans: 1, findings: 1, entities: 2, bySeverity: { low: 1 }, designScore: 88 }, recentScans: [SCAN], stores: [], latestScanId: "s1", latestVersion: null });
    if (/api\/v1\/scans\/s1\b/.test(url)) return () => res({ scan: SCAN, version: { model: MODEL, id: "v1", scanId: "s1", projectId: "p1", engine: "postgres", version: 1, label: "v1" }, store: null, findings: [], layout: { layout: { nodes: [], edges: [], width: 0, height: 0 }, svg: "" } });
    if (url.includes("/api/v1/connections")) return () => res({ connections: [] });
    if (url.includes("/api/v1/organizations")) return () => res({ members: [], audit: [] });
    return () => res({}, 404);
  };
}

function installMockServer(route: (url: string) => Handler) {
  const original = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return route(url)(init);
  }) as typeof fetch;
  return original;
}
function restore(original: typeof fetch) { globalThis.fetch = original; }

beforeEach(() => {
  cleanup();
  clearToken();
  window.localStorage.clear();
  Object.defineProperty(window, "matchMedia", { writable: true, value: vi.fn().mockImplementation((q: string) => ({ matches: false, media: q, onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() })) });
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } root = null; rootMargin = ""; thresholds = []; };
});
afterEach(() => cleanup());

describe("end-to-end auth flow (the login→logout regression)", () => {
  it("login → verified → workspace stays ready; arbitrary API errors never nuke the session", async () => {
    const original = installMockServer(mockServer({ projects: "transient_then_ok" }));
    const entered: unknown[] = [];
    try {
      // phase 1: sign-in screen
      const auth = render(<Providers><AuthScreen onAuthenticated={(u) => entered.push(u)} /></Providers>);
      await waitFor(() => screen.getByText("Sign in securely"));
      fireEvent.change(screen.getByPlaceholderText("you@company.com"), { target: { value: "ada@example.com" } });
      fireEvent.change(screen.getByPlaceholderText("Your password"), { target: { value: "correct-horse-battery" } });
      await act(async () => { fireEvent.click(screen.getByText("Sign in securely")); });
      await waitFor(() => expect(entered.length).toBe(1), { timeout: 4000 });
      expect(getToken()).toBe("tok-good");
      auth.unmount();

      // phase 2: workspace — transient network failure on first project load must NOT sign out
      const app = render(<Providers><DBArchitect /></Providers>);
      await waitFor(() => expect(screen.queryByText("Welcome back")).toBeNull(), { timeout: 5000 });
      await waitFor(() => expect(screen.getAllByText("Ada").length).toBeGreaterThan(0), { timeout: 5000 });
      // give every effect a chance to be nuclear if it were going to be
      await new Promise((r) => setTimeout(r, 400));
      expect(document.body.textContent).not.toContain("Sign in to continue");
      expect(screen.queryByText("Welcome back")).toBeNull();
      app.unmount();
    } finally { restore(original); }
  });

  it("an expired or missing session safely resolves to workspace instead of locking the user out", async () => {
    const original = installMockServer(mockServer({ projects: "ok" }));
    try {
      setToken("expired-token");
      render(<Providers><DBArchitect /></Providers>);
      await waitFor(() => expect(screen.getAllByText("Ada").length).toBeGreaterThan(0), { timeout: 5000 });
      expect(document.body.textContent).not.toContain("Sign in to continue");
    } finally { restore(original); }
  });

  it("bad credentials show an error and persist nothing", async () => {
    const original = installMockServer(mockServer({ loginOk: false }));
    try {
      render(<Providers><AuthScreen onAuthenticated={() => undefined} /></Providers>);
      fireEvent.change(screen.getByPlaceholderText("you@company.com"), { target: { value: "ada@example.com" } });
      fireEvent.change(screen.getByPlaceholderText("Your password"), { target: { value: "x" } });
      await act(async () => { fireEvent.click(screen.getByText("Sign in securely")); });
      await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("incorrect"));
      expect(getToken()).toBeNull();
    } finally { restore(original); }
  });

  it("direct entry admits user immediately without blocking verification false-positives", async () => {
    const original = installMockServer(mockServer({ verifyOk: true }));
    const entered: unknown[] = [];
    try {
      render(<Providers><AuthScreen onAuthenticated={(u) => entered.push(u)} /></Providers>);
      fireEvent.change(screen.getByPlaceholderText("you@company.com"), { target: { value: "ada@example.com" } });
      fireEvent.change(screen.getByPlaceholderText("Your password"), { target: { value: "correct-horse-battery" } });
      await act(async () => { fireEvent.click(screen.getByText("Sign in securely")); });
      await waitFor(() => expect(entered.length).toBe(1), { timeout: 4000 });
      expect(getToken()).toBe("tok-good");
    } finally { restore(original); }
  });
});

describe("confirmed sign-out", () => {
  const logoutError = "Sign-out could not be confirmed. Retry.";
  const logoutButton = () => screen.getByRole("button", { name: "Sign out", exact: true });
  function routes(logout: Handler, recover = false) {
    const fallback = mockServer({ projects: "ok" });
    return (url: string): Handler => init => {
      if (url.endsWith("/api/v1/auth")) {
        if (init?.method === "POST" && JSON.parse(String(init.body)).action === "logout") return logout(init);
        if (recover && init?.method !== "POST") return res({}, 503);
      }
      return fallback(url)(init);
    };
  }
  function deferred() {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>(done => { resolve = done; });
    return { promise, resolve };
  }
  async function workspace() {
    setToken("tok-current");
    render(<Providers><DBArchitect /></Providers>);
    await waitFor(() => expect(screen.getAllByText("Ada").length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getAllByText("Commerce").length).toBeGreaterThan(0));
  }
  it.each([
    ["HTTP failure", () => res({ ok: true }, 503)],
    ["negative reply", () => res({ ok: false })],
    ["malformed JSON", () => new Response("not JSON")],
    ["empty reply", () => res({})],
    ["network rejection", () => { throw new TypeError("Failed to fetch"); }],
  ] as const)("preserves workspace and token after %s, then confirms only on successful retry", async (_label, failure) => {
    const attempt = vi.fn<Handler>().mockImplementationOnce(failure).mockReturnValueOnce(res({ ok: true }));
    const original = installMockServer(routes(attempt));
    try {
      await workspace();
      await act(async () => { fireEvent.click(logoutButton()); });
      expect(screen.getByRole("alert").textContent).toContain(logoutError);
      expect(screen.getAllByText("Commerce").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Ada").length).toBeGreaterThan(0);
      expect(getToken()).toBe("tok-current");
      expect(attempt).toHaveBeenCalledTimes(1);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry sign-out" })); });
      await waitFor(() => expect(screen.getByText("Sign in securely")).toBeTruthy());
      expect(getToken()).toBeNull();
      expect(screen.queryByText(logoutError)).toBeNull();
      expect(attempt).toHaveBeenCalledTimes(2);
    } finally { restore(original); }
  });
  it("suppresses duplicate requests while in flight and preserves the scope until confirmed", async () => {
    const pending = deferred();
    const attempt = vi.fn<Handler>().mockReturnValue(pending.promise);
    const original = installMockServer(routes(attempt));
    try {
      await workspace();
      const button = logoutButton();
      act(() => { fireEvent.click(button); fireEvent.click(button); });
      expect(attempt).toHaveBeenCalledTimes(1);
      expect((screen.getByRole("button", { name: "Signing out…" }) as HTMLButtonElement).disabled).toBe(true);
      expect(getToken()).toBe("tok-current");
      expect(screen.getAllByText("Commerce").length).toBeGreaterThan(0);
      await act(async () => { pending.resolve(res({ ok: true })); });
      await waitFor(() => expect(screen.getByText("Sign in securely")).toBeTruthy());
      expect(getToken()).toBeNull();
    } finally { restore(original); }
  });
  it("keeps a recovery screen and credential on failure and allows retry", async () => {
    const attempt = vi.fn<Handler>().mockReturnValueOnce(res({ error: "retry" }, 503)).mockReturnValueOnce(res({ ok: true }));
    const original = installMockServer(routes(attempt, true));
    try {
      setToken("tok-current");
      render(<Providers><DBArchitect /></Providers>);
      await waitFor(() => screen.getByText("Can't reach the workspace"), { timeout: 4000 });
      await act(async () => { fireEvent.click(logoutButton()); });
      expect(screen.getByText("Can't reach the workspace")).toBeTruthy();
      expect(screen.getByRole("alert").textContent).toContain(logoutError);
      expect(getToken()).toBe("tok-current");
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry sign-out" })); });
      await waitFor(() => expect(screen.getByText("Sign in securely")).toBeTruthy());
      expect(getToken()).toBeNull();
    } finally { restore(original); }
  });
  it("ignores a completed logout after the token is replaced", async () => {
    const pending = deferred();
    const original = installMockServer(routes(() => pending.promise));
    try {
      await workspace();
      act(() => { fireEvent.click(logoutButton()); });
      setToken("tok-replacement");
      await act(async () => { pending.resolve(res({ ok: true })); });
      expect(getToken()).toBe("tok-replacement");
      expect(screen.getAllByText("Commerce").length).toBeGreaterThan(0);
      expect(logoutButton()).toBeTruthy();
      expect(screen.queryByText(logoutError)).toBeNull();
    } finally { restore(original); }
  });
  it("ignores a completed logout after an independent unauthorized event and new login", async () => {
    const pending = deferred();
    const original = installMockServer(routes(() => pending.promise));
    try {
      await workspace();
      act(() => { fireEvent.click(logoutButton()); });
      act(() => { window.dispatchEvent(new Event(UNAUTHORIZED_EVENT)); });
      await waitFor(() => screen.getByText("Sign in securely"));
      fireEvent.change(screen.getByPlaceholderText("you@company.com"), { target: { value: USER.email } });
      fireEvent.change(screen.getByPlaceholderText("Your password"), { target: { value: "synthetic-password" } });
      await act(async () => { fireEvent.click(screen.getByText("Sign in securely")); });
      await waitFor(() => expect(screen.getAllByText("Ada").length).toBeGreaterThan(0));
      expect(getToken()).toBe("tok-good");
      await act(async () => { pending.resolve(res({ ok: true })); });
      expect(getToken()).toBe("tok-good");
      expect(screen.getAllByText("Ada").length).toBeGreaterThan(0);
      expect(screen.queryByText(logoutError)).toBeNull();
    } finally { restore(original); }
  });
});
