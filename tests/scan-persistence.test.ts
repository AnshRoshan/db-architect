import { beforeEach, describe, expect, it, vi } from "vitest";
import { analysisFindings, analysisRuns, dataStores, diagramLayouts, projects, schemaScans, schemaVersions } from "@/db/schema";
import { parseSqlDdl } from "@/lib/dsl";
import { backfillStores, persistScan } from "@/lib/scan";

const mocks = vi.hoisted(() => ({ transaction: vi.fn(), select: vi.fn(), validate: vi.fn(), analyze: vi.fn(), layout: vi.fn(), svg: vi.fn() }));
vi.mock("@/db", () => ({ db: { transaction: mocks.transaction, select: mocks.select } }));
vi.mock("@/lib/dsl", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/dsl")>(), validateModel: mocks.validate }));
vi.mock("@/lib/analysis", () => ({ analyzeModel: mocks.analyze }));
vi.mock("@/lib/diagram", () => ({ layoutDiagram: mocks.layout, renderSvg: mocks.svg }));

type Row = Record<string, unknown>;
type FakeSavepoint = { insert(table: unknown): { values(value: Row | Row[]): { returning(): Promise<Row[]> } } };
const names = new Map<unknown, string>([[projects,"project"],[dataStores,"store"],[schemaScans,"scan"],[schemaVersions,"version"],[analysisRuns,"run"],[analysisFindings,"finding"],[diagramLayouts,"diagram"]]);
const tables = ["store","scan","version","run","finding","diagram"];
let committed: Record<string, Row[]>, events: string[], fail: string, sequence: number, tail: Promise<void>, projectExists: boolean;
const fixture = () => ({
  projectId: "fixture-project",
  engine: "postgres" as const,
  source: "upload",
  model: parseSqlDdl("CREATE TABLE orders (id integer);", "fixture_db", "postgres").model,
  importWarnings: ["import warning"],
});
function dbTransaction() {
  let release!: () => void;
  const predecessor = tail;
  tail = new Promise<void>((resolve) => { release = resolve; });
  let local: typeof committed, poisoned = false;
  const assertLocked = () => { if (!local || poisoned) throw Error("transaction not usable"); };
  const select = (fields?: { v?: unknown }) => ({
    from(table: unknown) {
      const name = names.get(table)!;
      const read = () => {
        assertLocked();
        events.push("read-" + name);
        return name === "version" && fields?.v ? local.version.map((row) => ({ v: row.version })).sort((a,b) => Number(b.v)-Number(a.v)) : local[name];
      };
      const chain = {
        where: () => chain, orderBy: () => chain, leftJoin: () => chain,
        limit: async (n: number) => read().slice(0,n),
        for: async (mode: string) => {
          expect(name).toBe("project");
          expect(mode).toBe("no key update");
          await predecessor;
          events.push("lock");
          local = structuredClone(committed);
          return projectExists ? [{ id: "fixture-project" }] : [];
        },
        then: (resolve: (rows: Row[]) => unknown, reject: (error: unknown) => unknown) => Promise.resolve().then(read).then(resolve,reject),
      };
      return chain;
    },
  });
  const write = (name: string, apply: () => void) => {
    assertLocked();
    events.push(name);
    if (name === fail) { poisoned = true; throw Error("fixture write failed: " + name); }
    apply();
  };
  const tx = {
    select,
    insert(table: unknown) {
      const name = names.get(table)!;
      return { values(value: Row | Row[]) {
        const rows = (Array.isArray(value) ? value : [value]).map((row) => ({ id: ++sequence, ...row }));
        write("insert-" + name, () => local[name].push(...structuredClone(rows)));
        return { returning: async () => rows };
      } };
    },
    update(table: unknown) {
      const name = names.get(table)!;
      return { set(value: Row) { return { where: async () => write("update-" + name, () => Object.assign(local[name].at(-1)!, value)) }; } };
    },
    async transaction(fn: (savepoint: FakeSavepoint) => Promise<void>) {
      assertLocked();
      events.push("savepoint");
      const snapshot = structuredClone(local);
      try { await fn(tx); }
      catch (error) { local = snapshot; poisoned = false; events.push("rollback-savepoint"); throw error; }
    },
  };
  return { tx, commit: () => { assertLocked(); committed = local; }, release };
}

beforeEach(() => {
  committed = Object.fromEntries(tables.map((key) => [key, []]));
  events = []; fail = ""; sequence = 0; tail = Promise.resolve(); projectExists = true;
  mocks.validate.mockReturnValue({ errors: [], warnings: ["validation warning"] });
  mocks.analyze.mockImplementation(() => ({ findings: [{ ruleId: "fixture-rule" }], summary: { designScore: 80 } }));
  mocks.layout.mockResolvedValue({ nodes: [] }); mocks.svg.mockReturnValue("<svg/>");
  mocks.select.mockImplementation(() => ({ from: () => ({ where: () => ({ limit: async () => committed.store.slice(0,1) }) }) }));
  mocks.transaction.mockImplementation(async (fn, config) => {
    expect(config).toEqual({ isolationLevel: "read committed" });
    const tr = dbTransaction();
    try { const result = await fn(tr.tx); tr.commit(); return result; }
    finally { tr.release(); }
  });
});

describe("synchronous capture persistence", () => {
  it("allocates sequential versions and reuses the datastore under the project lock", async () => {
    const [first,second] = await Promise.all([persistScan(fixture()),persistScan(fixture())]);
    expect(first.dataStoreId).toEqual(second.dataStoreId);
    expect(committed.store).toHaveLength(1);
    expect(committed.version.map((v) => [v.version,v.label])).toEqual([[1,"upload v1"],[2,"upload v2"]]);
    expect(committed.scan.map((s) => s.status)).toEqual(["completed","completed"]);
    expect(events.slice(0,3)).toEqual(["lock","read-store","insert-store"]);
    expect(events.filter((e) => e==="lock")).toHaveLength(2);
  });
  it.each(["insert-store","insert-scan","insert-version","insert-run","insert-finding","update-scan"])("rolls back every required write after %s fails", async (stage) => {
    fail = stage;
    await expect(persistScan(fixture())).rejects.toThrow("fixture write failed");
    expect(Object.values(committed).every((rows) => rows.length===0)).toBe(true);
    fail = "";
    await persistScan(fixture());
    expect(committed.version[0].version).toBe(1);
  });
  it("undoes an existing datastore patch when downstream persistence fails", async () => {
    await persistScan(fixture());
    fail = "insert-version";
    const snapshot = structuredClone(committed);
    const opts = fixture();
    await expect(persistScan({ ...opts, store: { name: "fixture_db", role: "cache" } })).rejects.toThrow();
    expect(committed).toEqual(snapshot);
    expect(events).toContain("update-store");
  });
  it("recovers from a diagram insert failure but not required-write failures", async () => {
    fail = "insert-diagram";
    const result = await persistScan(fixture());
    expect(committed.scan[0]).toMatchObject({ id: result.scanId, status: "completed", progress: 100 });
    expect(committed.run[0].id).toBe(result.analysisId);
    expect(committed.finding).toHaveLength(1);
    expect(committed.diagram).toHaveLength(0);
    expect(events).toContain("rollback-savepoint");
  });
  it("maintains partial warnings and keeps transform scans unattached", async () => {
    mocks.validate.mockReturnValueOnce({ errors: ["bad model"], warnings: ["validation warning"] });
    mocks.layout.mockRejectedValueOnce(Error("layout unavailable"));
    const result = await persistScan({ ...fixture(), store: false, source: "transform", label: "Custom label" });
    expect(result.dataStoreId).toBeNull();
    expect(committed.store).toHaveLength(0);
    expect(committed.diagram).toHaveLength(0);
    expect(committed.version[0]).toMatchObject({ label: "Custom label", warnings: ["import warning","validation warning","ERROR: bad model"] });
    expect(committed.scan[0]).toMatchObject({ status: "partial", currentStage: "partial", error: "bad model", progress: 100 });
    expect(events).not.toContain("savepoint");
  });
  it("does not begin any persistence after analysis fails", async () => {
    mocks.analyze.mockImplementationOnce(() => { throw Error("analysis failed"); });
    await expect(persistScan(fixture())).rejects.toThrow("analysis failed");
    expect(events).toEqual([]);
  });
  it("rejects capture of a vanished project without writes", async () => {
    projectExists = false;
    await expect(persistScan(fixture())).rejects.toThrow("Project not found");
    expect(events).toEqual(["lock"]);
    expect(await backfillStores("fixture-project")).toBe(0);
  });
  it("serializes an empty-project legacy backfill with a concurrent capture", async () => {
    committed.scan.push({ id: "legacy", engine: "postgres", source: "upload", database: "fixture_db", connectionId: null, dataStoreId: null });
    const [attached, capture] = await Promise.all([backfillStores("fixture-project"), persistScan(fixture())]);
    expect(attached).toBe(1);
    expect(committed.store).toHaveLength(1);
    expect(committed.scan[0].dataStoreId).toBe(capture.dataStoreId);
  });
  it("rolls back datastore creation if legacy scan attachment fails", async () => {
    committed.scan.push({ id: "legacy", engine: "postgres", source: "upload", database: "fixture_db", connectionId: null, dataStoreId: null });
    const snapshot = structuredClone(committed);
    fail = "update-scan";
    await expect(backfillStores("fixture-project")).rejects.toThrow("fixture write failed");
    expect(committed).toEqual(snapshot);
  });
  it("avoids a write lock for legacy backfill reads of a populated project", async () => {
    await persistScan(fixture()); events = [];
    expect(await backfillStores("fixture-project")).toBe(0);
    expect(events).toEqual([]);
  });
});
