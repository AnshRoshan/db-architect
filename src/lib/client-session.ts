"use client";

// Dual-layer session transport: in-memory + localStorage fallback.
// In iframe previews where cookies and/or localStorage might be partitioned or blocked,
// the in-memory token guarantees the session persists throughout all API calls.

export const TOKEN_KEY = "dba_session_token";
export const UNAUTHORIZED_EVENT = "dba:unauthorized";

let inMemoryToken: string | null = null;

export function getToken(): string | null {
  if (inMemoryToken) return inMemoryToken;
  try {
    const stored = window.localStorage.getItem(TOKEN_KEY);
    if (stored) {
      inMemoryToken = stored;
      return stored;
    }
  } catch {
    /* private/partitioned storage blocked */
  }
  return null;
}

export function setToken(token: string | null) {
  inMemoryToken = token;
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    /* storage blocked */
  }
}

export function clearToken() {
  inMemoryToken = null;
  try {
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage blocked */
  }
}

let originalFetch: typeof window.fetch | null = null;

export function installFetchInterceptor() {
  if (typeof window === "undefined") return () => {};
  if (originalFetch) window.fetch = originalFetch;
  originalFetch = window.fetch.bind(window);
  const original = originalFetch;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    // Resolve relative inputs as the browser does (including a document base
    // URL). Only send this application's token to its own API origin/path.
    let target: URL | null = null;
    try { target = new URL(url, document.baseURI); } catch { /* invalid input is handled by fetch */ }
    const isApi = target !== null && target.origin === window.location.origin && target.pathname.startsWith("/api/");
    const token = isApi ? getToken() : null;
    let nextInit = init;
    const headers = isApi ? new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)) : null;
    const callerCredential = !!headers && (headers.has("authorization") || headers.has("x-dba-session"));
    // Respect a caller's explicit credential; never mix two principals.
    if (headers && token && !callerCredential) {
      headers.set("authorization", `Bearer ${token}`);
      headers.set("x-dba-session", token);
      // Fetch can forward custom headers on a redirect. App API calls do
      // not need redirects; keep an auto-injected token on its origin.
      nextInit = { ...(init ?? {}), headers, redirect: "error" };
    }

    const response = await original(input, nextInit);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const isAuthGet = isApi && target?.pathname === "/api/v1/auth" && method === "GET";
    if (isAuthGet && response.status === 401 && !callerCredential && !response.redirected && getToken() === token) {
      // A late response for an older session, a caller's different token, or
      // a redirected auth request must not clear the current app session.
      let authResponse = !response.url;
      if (response.url) {
        try {
          const received = new URL(response.url);
          authResponse = received.origin === window.location.origin && received.pathname === "/api/v1/auth";
        } catch { /* unknown destination, keep the session */ }
      }
      if (authResponse) {
        clearToken();
        window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      }
    }
    return response;
  };

  return () => {
    if (originalFetch) {
      window.fetch = originalFetch;
      originalFetch = null;
    }
  };
}
