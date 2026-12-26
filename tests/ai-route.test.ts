import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(), requireScan: vi.fn(), getScanDetail: vi.fn(), loadProjectContext: vi.fn(),
  normalizeFindingRow: vi.fn((finding) => finding),
}));
vi.mock("@/lib/auth", () => ({
  requireUser: mocks.requireUser, requireScan: mocks.requireScan,
  apiError: () => Response.json({ error: "Access denied" }, { status: 403 }),
}));
vi.mock("@/lib/scan", () => ({ getScanDetail: mocks.getScanDetail }));
vi.mock("@/lib/project-context", () => ({ loadProjectContext: mocks.loadProjectContext, normalizeFindingRow: mocks.normalizeFindingRow }));
import { POST } from "../src/app/api/v1/ai/route";
import { parseSqlDdl } from "../src/lib/dsl";
import { analyzeModel } from "../src/lib/analysis";

const scope = { projectId: "authorized-project", scanId: "captured-scan", versionId: "captured-version" };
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
    expect((await POST(request({ ...scope, projectId: "other" }))).status).toBe(404);
    expect(mocks.getScanDetail).not.toHaveBeenCalled();
    expect(mocks.loadProjectContext).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects stale requested version and mismatched scan/version records before provider", async () => {
    enableProvider();
    expect((await POST(request({ ...scope, versionId: "stale" }))).status).toBe(404);
    for (const mismatched of [
      { ...detail, scan: { ...detail.scan, id: "other" } },
      { ...detail, scan: { ...detail.scan, projectId: "other" } },
      { ...detail, version: { ...detail.version, scanId: "other" } },
      { ...detail, version: { ...detail.version, projectId: "other" } },
    ]) {
      mocks.getScanDetail.mockResolvedValueOnce(mismatched);
      expect((await POST(request())).status).toBe(404);
    }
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
