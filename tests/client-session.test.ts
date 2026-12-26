// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearToken, getToken, installFetchInterceptor, setToken, UNAUTHORIZED_EVENT } from "../src/lib/client-session";

const token = "a".repeat(43), supplied = "b".repeat(43);
const capture = vi.fn();
let undo: () => void;
beforeEach(() => {
  capture.mockReset().mockResolvedValue(new Response(null, { status: 200 }));
  window.fetch = capture;
  clearToken();
  setToken(token);
  undo = installFetchInterceptor();
});
afterEach(() => {
  undo();
  clearToken();
  document.querySelectorAll("base").forEach(el => el.remove());
  vi.restoreAllMocks();
});
function sent() { return capture.mock.calls.at(-1)?.[1] as RequestInit | undefined; }
function expectInjected() {
  const h = new Headers(sent()?.headers);
  expect(h.get("authorization")).toBe("Bearer " + token);
  expect(h.get("x-dba-session")).toBe(token);
  expect(sent()?.redirect).toBe("error");
}
function expectNotInjected() {
  const h = new Headers(sent()?.headers);
  expect(h.has("authorization")).toBe(false);
  expect(h.has("x-dba-session")).toBe(false);
}

describe("same-origin client token transport", () => {
  it("supports relative, absolute, URL and Request same-origin API inputs", async () => {
    for (const input of ["/api/v1/projects", "./api/v1/projects", window.location.origin + "/api/v1/projects",
      new URL("/api/v1/projects", window.location.href), new Request(window.location.origin + "/api/v1/projects")]) {
      await window.fetch(input);
      expectInjected();
    }
  });
  it("never injects app tokens into cross-origin, query-only, or non-API inputs", async () => {
    const remote = "https://external.fixture.invalid/api/v1/auth";
    for (const input of [remote, "//external.fixture.invalid/api/v1/auth", new URL(remote), new Request(remote), "/?next=/api/v1/auth", "/not/api/fixture", "/api"]) {
      await window.fetch(input);
      expectNotInjected();
    }
    const base = document.createElement("base");
    base.href = "https://external.fixture.invalid/";
    document.head.append(base);
    await window.fetch("/api/v1/projects");
    expectNotInjected();
  });
  it("preserves caller-supplied credentials rather than mixing identity headers", async () => {
    await window.fetch("/api/v1/projects", { headers: { authorization: "Bearer " + supplied } });
    expect(new Headers(sent()?.headers).get("authorization")).toBe("Bearer " + supplied);
    expect(new Headers(sent()?.headers).has("x-dba-session")).toBe(false);
    const original = new Request(window.location.origin + "/api/v1/projects", { headers: { "x-dba-session": supplied } });
    await window.fetch(original);
    expect(sent()).toBeUndefined(); // original Request retains its explicit header
    expect(original.headers.get("x-dba-session")).toBe(supplied);
  });
  it("only clears a session after a real own-origin auth GET 401", async () => {
    const event = vi.fn();
    window.addEventListener(UNAUTHORIZED_EVENT, event);
    capture.mockResolvedValue(new Response(null, { status: 401 }));
    await window.fetch("https://external.fixture.invalid/api/v1/auth");
    expect(getToken()).toBe(token);
    expect(event).not.toHaveBeenCalled();
    await window.fetch("/api/v1/auth", { method: "POST" });
    expect(getToken()).toBe(token);
    await window.fetch(new Request(window.location.origin + "/api/v1/auth", { method: "GET" }));
    expect(getToken()).toBeNull();
    expect(event).toHaveBeenCalledOnce();
    window.removeEventListener(UNAUTHORIZED_EVENT, event);
  });
  it("does not clear the current token for another credential, redirected response or stale in-flight auth result", async () => {
    const event = vi.fn();
    window.addEventListener(UNAUTHORIZED_EVENT, event);
    capture.mockResolvedValue(new Response(null, { status: 401 }));
    await window.fetch("/api/v1/auth", { headers: { authorization: "Bearer " + supplied } });
    expect(getToken()).toBe(token);
    const redirected = new Response(null, { status: 401 });
    Object.defineProperty(redirected, "redirected", { value: true });
    Object.defineProperty(redirected, "url", { value: "https://external.fixture.invalid/api/v1/auth" });
    capture.mockResolvedValue(redirected);
    await window.fetch("/api/v1/auth");
    expect(getToken()).toBe(token);
    let finish!: (r: Response) => void;
    capture.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
    const pending = window.fetch("/api/v1/auth");
    setToken(supplied);
    finish(new Response(null, { status: 401 }));
    await pending;
    expect(getToken()).toBe(supplied);
    expect(event).not.toHaveBeenCalled();
    window.removeEventListener(UNAUTHORIZED_EVENT, event);
  });

});
