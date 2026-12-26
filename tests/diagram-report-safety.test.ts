import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { analyzeModel, type Finding, type AnalysisSummary } from "../src/lib/analysis";
import { analyzeArchitecture } from "../src/lib/architecture";
import { layoutDiagram, renderSvg, safeRenderedDiagram, validateDiagramLayout, type DiagramLayout } from "../src/lib/diagram";
import { parseSqlDdl, parseMongoJson } from "../src/lib/dsl";
import { parseRedisDump } from "../src/lib/redis-model";
import { FIXTURE_MYSQL_SQL, FIXTURE_SQLITE_SQL } from "../src/lib/fixtures";
import { FIXTURE_MULTISCHEMA_SQL, FIXTURE_COMMERCE_MONGO_JSON, FIXTURE_REDIS_JSON } from "../src/lib/fixtures-polyglot";
import { buildHtmlReport } from "../src/lib/reports";
import type { SchemaModel } from "../src/lib/schema-model";

// Inert string/element markers only. Tests parse documents without running
// scripts or opening a network connection.
const marker = "DIAGRAM_INERT_CANARY";
const textCanary = `<mark data-canary="${marker}">sample</mark>`;
const attributeCanary = `100" data-canary="${marker}`;
const scanId = "00000000-0000-4000-a000-000000000001", projectId = "00000000-0000-4000-a000-000000000002";
const model = parseSqlDdl(FIXTURE_MULTISCHEMA_SQL, "commerce_core", "postgres").model;
const { findings, summary } = analyzeModel(model);
const scope = { id: scanId, createdAt: "2026-12-26T09:00:00.000Z", engine: model.engine };

function fixture(): DiagramLayout {
  return {
    width: 1800, height: 2200, engine: model.engine,
    nodes: model.entities.map((e, i) => ({ id: e.name, label: e.shortName, x: (i % 3) * 300 - 20, y: Math.floor(i / 3) * 300, width: 230, height: 220, kind: e.kind, fieldCount: e.fields.length })),
    edges: model.relationships.map(r => ({ id: r.id, from: r.fromEntity, to: r.toEntity, label: r.cardinality, cardinality: r.cardinality, provenance: r.provenance })),
    settings: { hidden: [model.entities[0].name], collapsed: [model.entities[1].name], showInferred: false },
  };
}
const invalidLayouts: [string, (data: DiagramLayout) => unknown][] = [
  ["string root", () => textCanary],
  ["null root", () => null],
  ["non-array nodes", d => ({ ...d, nodes: {} })],
  ["non-array edges", d => ({ ...d, edges: null })],
  ["too many nodes", d => ({ ...d, nodes: Array(2001).fill(d.nodes[0]) })],
  ["too many edges", d => ({ ...d, edges: Array(6001).fill(d.edges[0]) })],
  ["canvas width text", d => ({ ...d, width: attributeCanary })],
  ["canvas height text", d => ({ ...d, height: attributeCanary })],
  ["canvas numeric string", d => ({ ...d, width: "1800" })],
  ["canvas zero", d => ({ ...d, width: 0 })],
  ["canvas negative", d => ({ ...d, height: -1 })],
  ["canvas large", d => ({ ...d, height: 200001 })],
  ["canvas nonfinite", d => ({ ...d, width: Infinity })],
  ["node width text", d => ({ ...d, nodes: [{ ...d.nodes[0], width: attributeCanary }, ...d.nodes.slice(1)] })],
  ["node height text", d => ({ ...d, nodes: [{ ...d.nodes[0], height: attributeCanary }, ...d.nodes.slice(1)] })],
  ["node object geometry", d => ({ ...d, nodes: [{ ...d.nodes[0], width: { value: 230 } }, ...d.nodes.slice(1)] })],
  ["node zero height", d => ({ ...d, nodes: [{ ...d.nodes[0], height: 0 }, ...d.nodes.slice(1)] })],
  ["node large dimension", d => ({ ...d, nodes: [{ ...d.nodes[0], height: 10001 }, ...d.nodes.slice(1)] })],
  ["node numeric-string position", d => ({ ...d, nodes: [{ ...d.nodes[0], x: "0" }, ...d.nodes.slice(1)] })],
  ["node unbounded position", d => ({ ...d, nodes: [{ ...d.nodes[0], x: -100001 }, ...d.nodes.slice(1)] })],
  ["node nonfinite position", d => ({ ...d, nodes: [{ ...d.nodes[0], y: NaN }, ...d.nodes.slice(1)] })],
  ["unknown node", d => ({ ...d, nodes: [{ ...d.nodes[0], id: marker }, ...d.nodes.slice(1)] })],
  ["duplicate node", d => ({ ...d, nodes: [...d.nodes, d.nodes[0]] })],
  ["unknown edge", d => ({ ...d, edges: [{ ...d.edges[0], id: marker }, ...d.edges.slice(1)] })],
  ["wrong relationship endpoint", d => ({ ...d, edges: [{ ...d.edges[0], from: marker }, ...d.edges.slice(1)] })],
  ["duplicate edge", d => ({ ...d, edges: [...d.edges, d.edges[0]] })],
  ["missing displayed endpoint", d => ({ ...d, nodes: d.nodes.filter(n => n.id !== d.edges[0].from) })],
  ["invalid hidden id", d => ({ ...d, settings: { hidden: [marker] } })],
  ["invalid collapsed type", d => ({ ...d, settings: { collapsed: marker } })],
  ["invalid inferred toggle", d => ({ ...d, settings: { showInferred: "false" } })],
];
const htmlDoc = (html: string) => new DOMParser().parseFromString(html, "text/html");
const xmlDoc = (svg: string) => new DOMParser().parseFromString(svg, "image/svg+xml");

function expectReportPolicy(res: Response, doc: Document) {
  const header = res.headers.get("content-security-policy");
  expect(header).toContain("default-src 'none'");
  expect(header).toContain("script-src 'none'");
  expect(header).toContain("style-src 'unsafe-inline'");
  expect(header).toContain("form-action 'none'");
  expect(header).toContain("sandbox");
  expect(header).toContain("frame-ancestors 'none'");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("cache-control")).toContain("no-store");
  const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content");
  expect(meta).toContain("default-src 'none'");
  expect(meta).toContain("script-src 'none'");
  expect(meta).toContain("style-src 'unsafe-inline'");
  expect(meta).toContain("base-uri 'none'");
}

describe("diagram structured layout and report rendering", () => {
  it("retains valid moved geometry and editing preferences; canonicalizes all labels and relationship facts", () => {
    const d = fixture();
    const input = { ...d, engine: marker, nodes: d.nodes.map(n => ({ ...n, label: textCanary, kind: marker, fieldCount: 99, extra: marker })),
      edges: d.edges.map(e => ({ ...e, provenance: marker, label: textCanary, cardinality: marker, extra: marker })),
      settings: { ...d.settings, extra: marker }, extra: marker };
    const rendered = safeRenderedDiagram(model, input);
    expect(rendered?.layout).toEqual(d);
    expect(JSON.stringify(rendered)).not.toContain(marker);
    const doc = xmlDoc(rendered!.svg);
    expect(doc.querySelector("parsererror")).toBeNull();
    expect(doc.documentElement.localName).toBe("svg");
    expect(doc.documentElement.getAttribute("width")).toBe("1800");
    expect(doc.querySelector("g rect")?.getAttribute("x")).toBe("-20");
    expect(doc.querySelectorAll("g").length).toBe(d.nodes.length);
    expect(doc.querySelectorAll("svg > path").length).toBe(d.edges.length);
  });

  it.each(invalidLayouts)("refuses %s at projection and renderer boundaries", (_name, make) => {
    const input = make(fixture());
    expect(validateDiagramLayout(model, input)).toBeNull();
    expect(safeRenderedDiagram(model, input)).toBeNull();
    expect(() => renderSvg(model, input)).toThrow("Invalid diagram layout");
  });

  const engineModels: [string, () => SchemaModel][] = [
    ["PostgreSQL", () => model],
    ["MySQL", () => parseSqlDdl(FIXTURE_MYSQL_SQL, "sample", "mysql").model],
    ["SQLite", () => parseSqlDdl(FIXTURE_SQLITE_SQL, "sample", "sqlite").model],
    ["MongoDB", () => parseMongoJson(FIXTURE_COMMERCE_MONGO_JSON, "sample").model],
    ["Redis", () => parseRedisDump(FIXTURE_REDIS_JSON, "sample").model],
  ];
  it.each(engineModels)("accepts actual generated %s ELK/fallback layouts", async (_name, getModel) => {
    const m = getModel();
    const d = await layoutDiagram(m);
    const safe = validateDiagramLayout(m, d);
    expect(safe).toEqual(d);
    const doc = xmlDoc(renderSvg(m, d));
    expect(doc.querySelector("parsererror")).toBeNull();
    expect(doc.querySelectorAll("g").length).toBe(m.entities.length);
  });

  it("escapes captured text in SVG and HTML, retains inert readable evidence and strips arbitrary raw markup", () => {
    const m = structuredClone(model);
    m.entities[0].shortName = textCanary;
    m.entities[0].fields[0].name = textCanary;
    const f = { ...findings[0], title: textCanary, ruleId: textCanary, severity: textCanary, evidenceLevel: textCanary } as unknown as Finding;
    const s = { ...summary, designScore: textCanary } as unknown as AnalysisSummary;
    const d = fixture();
    const content = buildHtmlReport(textCanary, m, [f], s, scope, d);
    const doc = htmlDoc(content);
    expect(doc.querySelectorAll("svg").length).toBe(1);
    expect(doc.querySelector("[data-canary]")).toBeNull();
    expect(doc.body.textContent).toContain(textCanary);
    expect(doc.querySelector("svg")?.textContent).toContain(textCanary);
    expect(doc.querySelector("meta[http-equiv='Content-Security-Policy']")).not.toBeNull();
    const old = htmlDoc(buildHtmlReport("Fixture", model, findings, summary, scope, textCanary));
    expect(old.querySelector("[data-canary]")).toBeNull();
    expect(old.querySelector("svg")).toBeNull();
    expect(old.body.textContent).toContain("saved layout could not be verified");
    expect(old.body.textContent).toContain("Findings");
  });
});

const state = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], detail: vi.fn(), requireScan: vi.fn(), requireProject: vi.fn(), insert: vi.fn(), update: vi.fn(), audit: vi.fn(), context: vi.fn() }));
vi.mock("@/db", () => ({ db: {
  select: () => ({ from: () => ({ where: () => ({ limit: async () => state.rows }) }) }),
  insert: () => ({ values: (v: Record<string, unknown>) => { state.insert(v); return { returning: async () => [{ id: "new", ...v }] }; } }),
  update: () => ({ set: (v: Record<string, unknown>) => { state.update(v); return { where: () => ({ returning: async () => [{ ...state.rows[0], ...v }] }) }; } }),
} }));
vi.mock("@/lib/auth", () => ({
  requireUser: async () => ({ id: "synthetic", email: "fixture@example.invalid" }),
  requireProject: state.requireProject, requireScan: state.requireScan,
  apiError: (e: Error & { status?: number }) => NextResponse.json({ error: e.message }, { status: e.status ?? 500 }),
}));
vi.mock("@/lib/scan", () => ({ getScanDetail: state.detail, backfillStores: vi.fn() }));
vi.mock("@/lib/server", () => ({ audit: state.audit }));
vi.mock("@/lib/project-context", async (original) => ({ ...await original<typeof import("../src/lib/project-context")>(), loadProjectContext: state.context }));
import { POST as saveDiagram } from "../src/app/api/v1/diagrams/route";
import { GET as report } from "../src/app/api/v1/reports/route";
import { GET as readScan } from "../src/app/api/v1/scans/[id]/route";

const reqSave = (layout: unknown) => new Request("http://127.0.0.1/api/v1/diagrams", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scanId, layout }) });
const reqReport = (query = `scanId=${scanId}&format=html`) => new Request(`http://127.0.0.1/api/v1/reports?${query}`);
const reqRead = () => readScan(new Request(`http://127.0.0.1/api/v1/scans/${scanId}`), { params: Promise.resolve({ id: scanId }) });
function detail(layout: unknown, svg = textCanary) {
  return { scan: { id: scanId, projectId, dataStoreId:null, source:"upload", createdAt: scope.createdAt, engine: model.engine, status: "completed", liveAnalysisBinding: null },
    version: { model, id:"00000000-0000-4000-a000-000000000003",scanId,projectId,engine:model.engine,version:1 },versionCount:1,store:null, run: { summary }, findings, project: { id: projectId, name: "Fixture" }, layout: { id: "existing", layout, svg, name: "default" } };
}
beforeEach(() => {
  vi.clearAllMocks();
  state.rows = [];
  state.detail.mockResolvedValue(detail(fixture()));
  state.requireScan.mockResolvedValue({ project: { id: projectId }, role: "owner", organization: { slug: "fixture" } });
  state.requireProject.mockResolvedValue({ project: { id: projectId } });
  state.context.mockResolvedValue({ project: { id: projectId, name: textCanary }, architecture: analyzeArchitecture([], []), flows: [], stores: [] });
});

describe("diagram and report route boundaries (inert mocked persistence)", () => {
  it("requires write permission then rejects invalid geometry before persistence and audit", async () => {
    for (const [, make] of invalidLayouts) {
      const res = await saveDiagram(reqSave(make(fixture())));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Invalid diagram layout" });
    }
    expect(state.requireScan).toHaveBeenCalledWith(scanId, "write");
    expect(state.insert).not.toHaveBeenCalled(); expect(state.update).not.toHaveBeenCalled(); expect(state.audit).not.toHaveBeenCalled();
  });
  it("inserts then updates a normal moved/personalized layout and returns generated SVG", async () => {
    const d = fixture();
    const res = await saveDiagram(reqSave({ ...d, nodes: d.nodes.map(n => ({ ...n, label: textCanary, extra: marker })), extra: marker }));
    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result.layout.layout).toEqual(d);
    expect(result.layout.svg).toBe(renderSvg(model, d));
    expect(JSON.stringify(state.insert.mock.calls)).not.toContain(marker);
    expect(state.audit).toHaveBeenCalled();
    state.rows = [result.layout];
    const moved = { ...d, nodes: d.nodes.map((n, i) => i === 0 ? { ...n, x: -100, y: 42 } : n) };
    const next = await saveDiagram(reqSave(moved));
    expect(next.status).toBe(200);
    expect((await next.json()).layout.layout).toEqual(moved);
    expect(state.update.mock.calls[0][0].svg).toBe(renderSvg(model, moved));
  });
  it("ignores stored SVG on scan/report reads even for valid historical coordinates and keeps legitimate diagram settings", async () => {
    const read = await reqRead(); expect(read.status).toBe(200);
    const json = await read.json();
    expect(json.layout.layout).toEqual(fixture());
    expect(json.layout.svg).toBe(renderSvg(model, fixture()));
    expect(JSON.stringify(json)).not.toContain(marker);
    const res = await report(reqReport()); expect(res.status).toBe(200);
    const doc = htmlDoc(await res.text()); expectReportPolicy(res, doc);
    expect(doc.querySelector("svg")?.getAttribute("width")).toBe("1800");
    expect(doc.querySelector("[data-canary]")).toBeNull();
    expect(doc.body.textContent).toContain("Findings");
    expect(state.requireScan).toHaveBeenCalledWith(scanId, "read");
    expect(state.insert).not.toHaveBeenCalled(); expect(state.update).not.toHaveBeenCalled(); expect(state.audit).not.toHaveBeenCalled();
  });
  it("contains invalid historical geometry, preserving evidence and not rewriting old records", async () => {
    state.detail.mockResolvedValue(detail({ ...fixture(), width: attributeCanary }));
    const read = await reqRead(); const json = await read.json(); expect(json.layout).toBeNull(); expect(JSON.stringify(json)).not.toContain(marker);
    const res = await report(reqReport()); expect(res.status).toBe(200);
    const doc = htmlDoc(await res.text()); expectReportPolicy(res, doc);
    expect(doc.querySelector("svg")).toBeNull(); expect(doc.querySelector("[data-canary]")).toBeNull();
    expect(doc.body.textContent).toContain("saved layout could not be verified");
    expect(doc.body.textContent).toContain("Entities");
    expect(state.insert).not.toHaveBeenCalled(); expect(state.update).not.toHaveBeenCalled();
  });
  it("retains report formats and protects system HTML without adding a DB/provider call", async () => {
    const system = await report(reqReport(`scope=system&projectId=${projectId}&format=html`)); expect(system.status).toBe(200);
    const doc = htmlDoc(await system.text()); expectReportPolicy(system, doc);
    expect(doc.querySelector("[data-canary]")).toBeNull(); expect(doc.body.textContent).toContain(textCanary);
    const md = await report(reqReport(`scanId=${scanId}&format=markdown`)); expect(md.headers.get("content-type")).toContain("text/markdown"); expect(await md.text()).toContain("# DB Architect Report");
    const json = await report(reqReport(`scanId=${scanId}&format=json`)); expect((await json.json()).model.database).toBe(model.database);
    expect(state.requireProject).toHaveBeenCalledWith(projectId, "read");
    expect(state.insert).not.toHaveBeenCalled(); expect(state.update).not.toHaveBeenCalled();
  });
  it("preserves authorization failure before layout/report access", async () => {
    state.requireScan.mockRejectedValue(Object.assign(new Error("Not authorized"), { status: 403 }));
    expect((await saveDiagram(reqSave(fixture()))).status).toBe(403);
    expect((await report(reqReport())).status).toBe(403);
    expect((await reqRead()).status).toBe(403);
    expect(state.detail).not.toHaveBeenCalled(); expect(state.insert).not.toHaveBeenCalled();
  });
});
