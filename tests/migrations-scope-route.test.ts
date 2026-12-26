import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  requireUser: vi.fn(), requireProject: vi.fn(), requireScan: vi.fn(),
  detail: vi.fn(), diff: vi.fn(), generate: vi.fn(), validate: vi.fn(), hash: vi.fn(), audit: vi.fn(),
  select: vi.fn(), insert: vi.fn(), update: vi.fn(), values: vi.fn(), set: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  requireUser: mock.requireUser, requireProject: mock.requireProject, requireScan: mock.requireScan,
  apiError: () => Response.json({ error: "Fixture request rejected" }, { status: 403 }),
}));
vi.mock("@/lib/scan", () => ({ getScanDetail: mock.detail }));
vi.mock("@/lib/diff-migrate", () => ({
  diffModels: mock.diff, generateMigration: mock.generate, validateMigration: mock.validate, scriptHash: mock.hash,
}));
vi.mock("@/lib/server", () => ({ audit: mock.audit }));
vi.mock("@/db", () => ({ db: { select: mock.select, insert: mock.insert, update: mock.update } }));
import { GET, PATCH, POST } from "../src/app/api/v1/migrations/route";

const pidA = "aaaaaaaa-0000-4000-a000-000000000001";
const pidB = "bbbbbbbb-0000-4000-a000-000000000001";
const scanA1 = "aaaaaaaa-0000-4000-a000-000000000002";
const scanA2 = "aaaaaaaa-0000-4000-a000-000000000003";
const scanB1 = "bbbbbbbb-0000-4000-a000-000000000002";
const scanB2 = "bbbbbbbb-0000-4000-a000-000000000003";
const unknown = "cccccccc-0000-4000-a000-000000000002";
const actor = { id: "synthetic-actor", email: "fixture@invalid.test" };
const planId = "dddddddd-0000-4000-a000-000000000001";
const models = { a: { engine: "postgres", database: "Fixture A" }, b: { engine: "postgres", database: "Fixture B" } };
const access = (projectId: string, role = "developer") => ({ project: { id: projectId }, role });
const capture = (id: string, projectId: string) => ({
  scan: { id, projectId },
  version: { id: "synthetic-version", scanId: id, projectId, model: projectId === pidA ? models.a : models.b },
});
const history = (id: string, sourceScanId: string | null, targetScanId: string | null, projectId = pidB, content = "Synthetic script") => ({
  id, projectId, sourceScanId, targetScanId, engine: "postgres", upScript: content, downScript: content, diff: { content },
});
const query = (rows: ReturnType<typeof history>[]) => ({
  from: vi.fn().mockReturnValue({
    where: vi.fn().mockReturnValue({
      orderBy: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue(rows) }),
      limit: vi.fn().mockResolvedValue(rows),
    }),
  }),
});
const linked = (rows: { id: string; projectId: string }[]) => ({
  from: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(rows) }),
});
const req = (method: "POST" | "PATCH", body: Record<string, unknown>) => new Request("http://127.0.0.1/api/v1/migrations", {
  method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
const getReq = () => new Request("http://127.0.0.1/api/v1/migrations?projectId=" + pidB);
const sameProject = history(planId, scanB1, scanB2);
const readableLinks = [{ id: scanB1, projectId: pidB }, { id: scanB2, projectId: pidB }];
const fixtureDiff = { changes: [] };
const fixtureGen = { up: "Fixture up", down: "Fixture down", risks: [] };
const fixtureValidation = { ok: true };

beforeEach(() => {
  vi.resetAllMocks();
  mock.requireUser.mockResolvedValue(actor);
  // One actor may read project A but write only project B.
  mock.requireProject.mockImplementation(async (projectId: string, permission: string) => {
    if (projectId === pidB) return access(pidB);
    if (projectId === pidA && permission === "read") return access(pidA, "viewer");
    throw new Error("Fixture permission denied");
  });
  mock.requireScan.mockImplementation(async (id: string, permission: string) => {
    if (permission !== "read") throw new Error("Unexpected permission");
    if ([scanA1, scanA2].includes(id)) return access(pidA, "viewer");
    if ([scanB1, scanB2].includes(id)) return access(pidB);
    throw new Error("Fixture scan denied");
  });
  mock.detail.mockImplementation(async (id: string) => [scanA1, scanA2].includes(id) ? capture(id, pidA) : capture(id, pidB));
  mock.diff.mockReturnValue(fixtureDiff);
  mock.generate.mockReturnValue(fixtureGen);
  mock.validate.mockReturnValue(fixtureValidation);
  mock.hash.mockReturnValue("fixture-hash");
  mock.audit.mockResolvedValue(undefined);
  mock.values.mockReturnValue({ returning: vi.fn().mockResolvedValue([sameProject]) });
  mock.insert.mockReturnValue({ values: mock.values });
  mock.set.mockReturnValue({ where: vi.fn().mockReturnValue({ returning: vi.fn().mockResolvedValue([{ ...sameProject, scriptHash: "fixture-hash" }]) }) });
  mock.update.mockReturnValue({ set: mock.set });
});
function noCreation() {
  expect(mock.diff).not.toHaveBeenCalled();
  expect(mock.generate).not.toHaveBeenCalled();
  expect(mock.validate).not.toHaveBeenCalled();
  expect(mock.insert).not.toHaveBeenCalled();
  expect(mock.audit).not.toHaveBeenCalled();
}

describe("migration captured-project isolation", () => {
  it.each([[scanA1, scanA2], [scanA1, scanB2], [scanB1, scanA2]])("rejects independent readable scans outside the writable destination", async (sourceScanId, targetScanId) => {
    const response = await POST(req("POST", { projectId: pidB, sourceScanId, targetScanId }));
    expect(response.status).toBe(400);
    expect(mock.requireProject).toHaveBeenCalledWith(pidB, "write");
    expect(mock.requireScan).toHaveBeenCalledWith(sourceScanId, "read");
    expect(mock.requireScan).toHaveBeenCalledWith(targetScanId, "read");
    expect(await response.json()).toEqual({ error: "Migration scans must belong to the selected project" });
    expect(mock.detail).not.toHaveBeenCalled();
    noCreation();
  });
  it("still requires destination write permission", async () => {
    const response = await POST(req("POST", { projectId: pidA, sourceScanId: scanA1, targetScanId: scanA2 }));
    expect(response.status).toBe(403);
    expect(mock.requireScan).not.toHaveBeenCalled();
    expect(mock.detail).not.toHaveBeenCalled();
    noCreation();
  });
  it.each(["scan-id", "scan-project", "version-id", "version-scan", "version-project", "no-version"])("rejects stale or mismatched persisted capture identity (%s)", async kind => {
    const bad = capture(scanB2, pidB);
    const altered = kind === "scan-id" ? { ...bad, scan: { ...bad.scan, id: scanB1 } } :
      kind === "scan-project" ? { ...bad, scan: { ...bad.scan, projectId: pidA } } :
      kind === "version-id" ? { ...bad, version: { ...bad.version, id: "" } } :
      kind === "version-scan" ? { ...bad, version: { ...bad.version, scanId: scanB1 } } :
      kind === "version-project" ? { ...bad, version: { ...bad.version, projectId: pidA } } : { ...bad, version: null };
    mock.detail.mockImplementation(async (id: string) => id === scanB2 ? altered : capture(id, pidB));
    const response = await POST(req("POST", { projectId: pidB, sourceScanId: scanB1, targetScanId: scanB2 }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Both scans must have schema versions in the selected project" });
    noCreation();
  });
  it("allows both exact captures in the writable project with the same review-only workflow", async () => {
    const response = await POST(req("POST", { projectId: pidB, sourceScanId: scanB1.toUpperCase(), targetScanId: scanB2 }));
    expect(response.status).toBe(201);
    expect(mock.requireScan).toHaveBeenCalledWith(scanB1, "read");
    expect(mock.detail).toHaveBeenCalledWith(scanB1);
    expect(mock.diff).toHaveBeenCalledWith(models.b, models.b);
    expect(mock.generate).toHaveBeenCalledWith("postgres", fixtureDiff, models.b, models.b);
    expect(mock.validate).toHaveBeenCalledWith(fixtureGen.up, "postgres");
    expect(mock.values).toHaveBeenCalledWith(expect.objectContaining({ projectId: pidB, sourceScanId: scanB1, targetScanId: scanB2, upScript: fixtureGen.up, scriptHash: "fixture-hash" }));
    expect(mock.audit).toHaveBeenCalledWith(pidB, actor.email, "migration.generate", "migration", planId, expect.anything());
    expect(await response.json()).toEqual({ migration: sameProject, diff: fixtureDiff });
  });
});

describe("migration legacy history containment", () => {
  it("lists valid and null-linked history, withholding mismatched or unresolved non-null links", async () => {
    const nul = history("legacy", null, null);
    const half = history("half-legacy", null, scanB2);
    const unsafe = [
      history("bad-a", scanA1, scanA2, pidB, "SYNTHETIC_FOREIGN_HISTORY"),
      history("bad-mixed", scanB1, scanA2, pidB, "SYNTHETIC_FOREIGN_HISTORY"),
      history("bad-reversed", scanA1, scanB2, pidB, "SYNTHETIC_FOREIGN_HISTORY"),
      history("missing", scanB1, unknown, pidB, "SYNTHETIC_UNRESOLVED_HISTORY"),
      history("wrong-row", null, null, pidA, "SYNTHETIC_FOREIGN_HISTORY"),
    ];
    mock.select.mockReturnValueOnce(query([sameProject, ...unsafe, nul, half])).mockReturnValueOnce(linked([
      ...readableLinks,
      // Even an unexpectedly returned different project cannot satisfy the check.
      { id: scanA1, projectId: pidA }, { id: scanA2, projectId: pidA },
    ]));
    const response = await GET(getReq());
    expect(response.status).toBe(200);
    expect(mock.requireProject).toHaveBeenCalledWith(pidB, "read");
    const body = await response.json();
    expect(body.migrations).toEqual([sameProject, nul, half]);
    expect(JSON.stringify(body)).not.toMatch(/SYNTHETIC_(?:FOREIGN|UNRESOLVED)_HISTORY/);
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.audit).not.toHaveBeenCalled();
  });
  it.each([[scanA1, scanA2], [scanB1, scanA2], [scanA1, scanB2], [scanB1, unknown]])("refuses to edit unsafe historical scan links", async (sourceId, targetId) => {
    mock.select.mockReturnValueOnce(query([history(planId, sourceId, targetId, pidB, "SYNTHETIC_FOREIGN_HISTORY")]))
      .mockReturnValueOnce(linked(readableLinks));
    const response = await PATCH(req("PATCH", { migrationId: planId, upScript: "Fixture edited" }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Migration not found" });
    expect(mock.requireProject).toHaveBeenCalledWith(pidB, "write");
    expect(mock.validate).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.audit).not.toHaveBeenCalled();
  });
  it.each([sameProject, history(planId, null, null), history(planId, scanB1, null)])("preserves editable same-project and nullable historical rows", async row => {
    mock.select.mockReturnValueOnce(query([row])).mockReturnValueOnce(linked(readableLinks));
    const response = await PATCH(req("PATCH", { migrationId: planId, upScript: "Fixture edited" }));
    expect(response.status).toBe(200);
    expect(mock.validate).toHaveBeenCalledWith("Fixture edited", "postgres");
    expect(mock.set).toHaveBeenCalledWith(expect.objectContaining({ upScript: "Fixture edited", scriptHash: "fixture-hash" }));
    expect(mock.audit).toHaveBeenCalledWith(pidB, actor.email, "migration.edit_validate", "migration", planId, expect.anything());
    if (row.sourceScanId === null && row.targetScanId === null) expect(mock.select).toHaveBeenCalledTimes(1);
  });
});
