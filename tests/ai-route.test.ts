import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(), requireScan: vi.fn(), getScanDetail: vi.fn(), loadProjectContext: vi.fn(),
  normalizeFindingRow: vi.fn((finding) => finding),
}));
vi.mock("@/lib/auth", () => ({
  requireUser: mocks.requireUser, requireScan: mocks.requireScan,
  assertUuid: (value: string) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      throw Object.assign(new Error("Invalid fixture UUID"), { status: 400 });
    }
  },
  apiError: (error: { status?: number }) => Response.json({ error: "Request rejected" }, { status: error.status ?? 403 }),
}));
vi.mock("@/lib/scan", () => ({ getScanDetail: mocks.getScanDetail }));
vi.mock("@/lib/project-context", () => ({ loadProjectContext: mocks.loadProjectContext, normalizeFindingRow: mocks.normalizeFindingRow }));
import { POST } from "../src/app/api/v1/ai/route";
import { parseSqlDdl } from "../src/lib/dsl";
import { analyzeModel } from "../src/lib/analysis";

const scope = {
  projectId: "abcdef01-0000-4000-a000-000000000001",
  scanId: "abcdef02-0000-4000-a000-000000000002",
  versionId: "abcdef03-0000-4000-a000-000000000003",
};
const otherId = "abcdef04-0000-4000-a000-000000000004";
const model = parseSqlDdl("CREATE TABLE scope_fixture (id integer PRIMARY KEY);", "authorized_capture").model;
const findings = analyzeModel(model).findings;
const detail = { scan: { id: scope.scanId, projectId: scope.projectId }, version: { id: scope.versionId, scanId: scope.scanId, projectId: scope.projectId, model }, findings };
const fetchMock = vi.fn();
const request = (body: Record<string, unknown> = scope) => new Request("http://localhost/api/v1/ai", {
  method: "POST", body: JSON.stringify({ question: "Review this schema", modelType: "architect", ...body }),
});
beforeEach(() => {
  vi.resetAllMocks();
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "OPENAI_API_KEY", "OPENAI_MODEL"]) vi.stubEnv(name, "");
  fetchMock.mockRejectedValue(new Error("Unexpected provider request"));
  vi.stubGlobal("fetch", fetchMock);
  mocks.requireUser.mockResolvedValue({ id: "fixture-user" });
  mocks.requireScan.mockResolvedValue({ project: { id: scope.projectId } });
  mocks.getScanDetail.mockResolvedValue(detail);
  mocks.loadProjectContext.mockResolvedValue(null);
  mocks.normalizeFindingRow.mockImplementation(finding => finding);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function enableProvider() {
  vi.stubEnv("OPENAI_API_KEY", "fixture-not-a-real-key");
  vi.stubEnv("OPENAI_MODEL", "fixture-provider");
}

describe("AI route evidence and capture scope", () => {
  it("reports exact authorized capture, actual builtin references, and no network", async () => {
    const r = await POST(request());
    expect(r.status).toBe(200);
    const result = await r.json();
    expect(result).toMatchObject({ scope, grounded: true, evidenceStatus: "rule-grounded", providerFallback: false, model: { engine: "built-in" } });
    expect(result.citations.length).toBeGreaterThan(0);
    expect(mocks.requireScan).toHaveBeenCalledWith(scope.scanId, "read");
    expect(mocks.loadProjectContext).toHaveBeenCalledWith(scope.projectId);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps scanId-only clients compatible without overstating provider evidence", async () => {
    enableProvider();
    fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "Unverified answer" } }] }));
    const r = await POST(request({ scanId: scope.scanId }));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ scope, answer: "Unverified answer", citations: [], grounded: false, evidenceStatus: "provider-unverified", providerFallback: false, model: { engine: "fixture-provider" } });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).messages[0].content).toContain("scope_fixture");
  });

  it("canonicalizes uppercase valid UUIDs for both scanId-only and explicit capture clients", async () => {
    for (const body of [
      { scanId: scope.scanId.toUpperCase() },
      { projectId: scope.projectId.toUpperCase(), scanId: scope.scanId.toUpperCase(), versionId: scope.versionId.toUpperCase() },
    ]) {
      const r = await POST(request(body));
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ scope, evidenceStatus: "rule-grounded", grounded: true });
    }
    expect(mocks.requireScan).toHaveBeenNthCalledWith(1, scope.scanId, "read");
    expect(mocks.requireScan).toHaveBeenNthCalledWith(2, scope.scanId, "read");
    expect(mocks.getScanDetail).toHaveBeenNthCalledWith(1, scope.scanId);
    expect(mocks.getScanDetail).toHaveBeenNthCalledWith(2, scope.scanId);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects malformed optional IDs and scan IDs without invoking provider or capture reads", async () => {
    enableProvider();
    for (const bad of [
      { scanId: "not-a-uuid" }, { scanId: "" }, { scanId: null }, { scanId: [scope.scanId] },
      { projectId: "not-a-uuid" }, { projectId: null }, { projectId: { id: scope.projectId } },
      { versionId: "not-a-uuid" }, { versionId: null }, { versionId: [scope.versionId] },
    ]) {
      expect((await POST(request({ ...scope, ...bad }))).status).toBe(400);
    }
    expect(mocks.requireScan).not.toHaveBeenCalled();
    expect(mocks.getScanDetail).not.toHaveBeenCalled();
    expect(mocks.loadProjectContext).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports the actual builtin fallback if the configured provider fails", async () => {
    enableProvider();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fetchMock.mockResolvedValueOnce(new Response("Unavailable", { status: 503 }));
    const r = await POST(request());
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ scope, providerFallback: true, grounded: true, evidenceStatus: "rule-grounded", model: { engine: "built-in" } });
  });

  it("rejects a mismatched requested project before reading the capture", async () => {
    enableProvider();
    expect((await POST(request({ ...scope, projectId: otherId }))).status).toBe(404);
    expect(mocks.getScanDetail).not.toHaveBeenCalled();
    expect(mocks.loadProjectContext).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects stale requested version and mismatched scan/version records before provider", async () => {
    enableProvider();
    expect((await POST(request({ ...scope, versionId: otherId }))).status).toBe(404);
    for (const mismatched of [
      { ...detail, scan: { ...detail.scan, id: otherId } },
      { ...detail, scan: { ...detail.scan, projectId: otherId } },
      { ...detail, version: { ...detail.version, scanId: otherId } },
      { ...detail, version: { ...detail.version, projectId: otherId } },
      { ...detail, version: { ...detail.version, id: "" } },
    ]) {
      mocks.getScanDetail.mockResolvedValueOnce(mismatched);
      expect((await POST(request())).status).toBe(404);
    }
    // Legacy scanId-only callers must also receive a real version identity.
    mocks.getScanDetail.mockResolvedValueOnce({ ...detail, version: { ...detail.version, id: "" } });
    expect((await POST(request({ scanId: scope.scanId }))).status).toBe(404);
    expect(mocks.loadProjectContext).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects authorization failure and cross-project architecture context", async () => {
    enableProvider();
    mocks.requireScan.mockRejectedValueOnce(new Error("Not allowed"));
    expect((await POST(request())).status).toBe(403);
    expect(mocks.getScanDetail).not.toHaveBeenCalled();
    mocks.loadProjectContext.mockResolvedValueOnce({ project: { id: "unrelated" } });
    expect((await POST(request())).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
