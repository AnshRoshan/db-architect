/** Transport admission for unsafe API methods. This does not authenticate a
 * session or authorize a route. Protected handlers still verify credentials
 * and project access before doing work. Keep this file free of server/DB imports. */
export const SESSION_COOKIE = "dba_session";

// Keep precedence identical for the proxy and actual authentication. In
// particular, an invalid nonempty custom token must NOT fall through to a
// valid bearer or the ambient cookie.
export function explicitSessionToken(headers: Pick<Headers, "get">): string | null {
  const custom = headers.get("x-dba-session")?.trim();
  if (custom) return custom;
  const auth = headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) {
    const bearer = auth.slice(7).trim();
    if (bearer) return bearer;
  }
  return null;
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SCAN_PATCH = /^\/api\/v1\/scans\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only these methods/routes require and verify a session, with the above
// explicit token winning over the cookie. /auth is deliberately excluded:
// sign-in, signup, demo and logout can set/clear ambient cookies themselves.
// New routes must be reviewed before adding an explicit-origin bypass.
const PROTECTED = new Set([
  "POST /api/v1/ai", "POST /api/v1/architecture", "POST /api/v1/ask-data/live-count",
  "POST /api/v1/connections", "PATCH /api/v1/connections", "DELETE /api/v1/connections",
  "POST /api/v1/connections/schemas", "POST /api/v1/connections/test",
  "POST /api/v1/diagrams", "POST /api/v1/diffs", "PATCH /api/v1/findings",
  "POST /api/v1/handoff", "POST /api/v1/import",
  "POST /api/v1/migrations", "PATCH /api/v1/migrations",
  "POST /api/v1/organizations", "DELETE /api/v1/organizations",
  "POST /api/v1/projects", "PATCH /api/v1/projects", "DELETE /api/v1/projects",
  "POST /api/v1/redesign", "POST /api/v1/scans", "POST /api/v1/transform",
]);

export type AdmissionInput = {
  method: string;
  pathname: string;
  requestOrigin: string;
  headers: Headers;
  ambientSession: boolean;
};
export type AdmissionFailure = { status: 403 | 405 | 415; error: string };
const originRefused = (): AdmissionFailure => ({ status: 403, error: "Same-origin request or an explicit signed-in session is required." });

function canonicalHttpOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin === value;
  } catch { return false; }
}

/** Browser origin and Fetch Metadata are forbidden headers for ordinary web
 * scripts; they describe browser context, not proof of identity. Same-origin
 * Fetch Metadata also works behind a reverse proxy where Next's internal URL
 * differs from the browser's public origin. Do not trust forwarded headers. */
export function requestAdmission(input: AdmissionInput): AdmissionFailure | null {
  const { method, pathname, requestOrigin, headers, ambientSession } = input;
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return null;
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(method)) return { status: 405, error: "Unsupported request method." };
  if (method !== "DELETE" && (headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== "application/json") {
    return { status: 415, error: "An application/json request is required." };
  }

  const origin = headers.get("origin");
  const site = headers.get("sec-fetch-site");
  if (origin !== null && !canonicalHttpOrigin(origin)) return originRefused();
  if (site !== null && !["same-origin", "same-site", "cross-site", "none"].includes(site)) return originRefused();

  const exactOrigin = origin !== null && origin === requestOrigin;
  // An explicit cross-site signal must not contradict a same-origin claim.
  if (exactOrigin && site !== null && site !== "same-origin") return originRefused();

  const token = explicitSessionToken(headers);
  const protectedRoute = PROTECTED.has(method + " " + pathname) || (method === "PATCH" && SCAN_PATCH.test(pathname));
  // Admission is not credential verification. These reviewed protected
  // handlers still authenticate this exact token; they cannot fall back to
  // the cookie. Merely choosing a token-shaped string grants no identity.
  if (protectedRoute && token !== null && TOKEN.test(token)) return null;

  if (site !== null) return site === "same-origin" ? null : originRefused();
  if (origin !== null) return exactOrigin ? null : originRefused();

  // Non-browser JSON API callers without ambient session authority (including
  // unauthenticated login/signup/demo) may continue as before. A cookie-only
  // call with no same-origin proof is refused; use the bearer API alternative.
  return ambientSession ? originRefused() : null;
}
