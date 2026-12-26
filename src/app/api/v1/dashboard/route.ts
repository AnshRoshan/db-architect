import { NextResponse } from "next/server";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { analysisFindings, analysisRuns, databaseConnections, dataFlows, dataStores, schemaScans, schemaVersions } from "@/db/schema";
import { apiError, requireProject, requireUser } from "@/lib/auth";
import { backfillStores } from "@/lib/scan";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireUser();
    const { searchParams } = new URL(req.url);
    const access = await requireProject(searchParams.get("projectId") ?? "", "read");
    const projectId = access.project.id;
    await backfillStores(projectId);
    // Latest means the newest usable, uniquely versioned capture, including
    // stores whose last valid capture is outside the 60 recent attempts.
    // A failed attempt or ambiguous version must not become evidence.
    const uniqueVersions = db.select({ scanId: schemaVersions.scanId }).from(schemaVersions)
      .where(eq(schemaVersions.projectId, projectId)).groupBy(schemaVersions.scanId)
      .having(sql`count(*) = 1`).as("unique_capture_versions");
    const [connections, recent, stores, flows, versions, currentRows] = await Promise.all([
      db.select({ id: databaseConnections.id, status: databaseConnections.status }).from(databaseConnections).where(eq(databaseConnections.projectId, projectId)),
      db.select().from(schemaScans).where(eq(schemaScans.projectId, projectId)).orderBy(desc(schemaScans.createdAt), desc(schemaScans.id)).limit(60),
      db.select().from(dataStores).where(eq(dataStores.projectId, projectId)).orderBy(asc(dataStores.createdAt)),
      db.select({ id: dataFlows.id }).from(dataFlows).where(eq(dataFlows.projectId, projectId)),
      db.select({ id: schemaVersions.id, scanId: schemaVersions.scanId, version: schemaVersions.version, label: schemaVersions.label, engine: schemaVersions.engine,
        storeId: schemaScans.dataStoreId, scanEngine: schemaScans.engine, scanStatus: schemaScans.status })
        .from(schemaVersions).innerJoin(schemaScans, and(eq(schemaScans.id, schemaVersions.scanId), eq(schemaScans.projectId, projectId)))
        .where(eq(schemaVersions.projectId, projectId)),
      db.selectDistinctOn([schemaScans.dataStoreId], { scan: schemaScans }).from(schemaScans)
        .innerJoin(uniqueVersions, eq(uniqueVersions.scanId, schemaScans.id))
        .innerJoin(schemaVersions, and(eq(schemaVersions.scanId, schemaScans.id), eq(schemaVersions.projectId, projectId), eq(schemaVersions.engine, schemaScans.engine)))
        .where(and(eq(schemaScans.projectId, projectId), inArray(schemaScans.status, ["completed", "partial"]), sql`${schemaVersions.version} > 0`))
        .orderBy(asc(schemaScans.dataStoreId), desc(schemaScans.createdAt), desc(schemaScans.id)),
    ]);
    const versionByScan = new Map<string, (typeof versions)[number] | null>();
    for (const v of versions) versionByScan.set(v.scanId, versionByScan.has(v.scanId) ? null : v);
    const scanById = new Map([...recent, ...currentRows.map(r => r.scan)].map(s => [s.id, s]));
    const scans = [...scanById.values()].sort((a,b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    const usable = (s: Pick<(typeof scans)[number], "id" | "status" | "engine">) => {
      const v = versionByScan.get(s.id);
      return !!v && v.version > 0 && v.engine === s.engine && ["completed", "partial"].includes(s.status);
    };
    const latest = scans.find(usable) ?? null;
    const findingsBySeverity: Record<string, number> = {};
    let latestVersion: { version: number; label: string | null } | null = null;
    let analysisDurationMs = 0;
    if (latest) {
      const version = versionByScan.get(latest.id);
      latestVersion = version ? { version: version.version, label: version.label } : null;
      const [run] = await db.select().from(analysisRuns).where(eq(analysisRuns.scanId, latest.id)).limit(1);
      analysisDurationMs = run?.durationMs ?? 0;
      if (run) {
        const findings = await db.select({ severity: analysisFindings.severity, status: analysisFindings.status }).from(analysisFindings).where(eq(analysisFindings.analysisId, run.id));
        for (const finding of findings) {
          if (finding.status === "dismissed" || finding.status === "fixed") continue;
          findingsBySeverity[finding.severity] = (findingsBySeverity[finding.severity] ?? 0) + 1;
        }
      }
    }
    const stats = (latest?.stats ?? {}) as Record<string, number>;
    const storeById = new Map(stores.map((s) => [s.id, s]));
    const validVersions = [...versionByScan.values()].filter(v => v && v.version > 0 && v.engine === v.scanEngine && ["completed", "partial"].includes(v.scanStatus));
    const perStoreVersions = new Map<string | null, number>();
    for (const v of validVersions) if (v) perStoreVersions.set(v.storeId, (perStoreVersions.get(v.storeId) ?? 0) + 1);
    // every datastore with the health of its most recent version
    const storeCards = stores.map((s) => {
      const own = scans.filter((x) => x.dataStoreId === s.id);
      const current = own.find(usable) ?? null;
      const st = (current?.stats ?? {}) as Record<string, number>;
      const versionCount = perStoreVersions.get(s.id) ?? 0;
      return { id: s.id, name: s.name, engine: s.engine, role: s.role, scanId: current?.id ?? null, captureEngine: current?.engine ?? null, versions: versionCount, entities: st.entities ?? 0, namespaces: st.namespaces ?? 0, findings: st.findings ?? 0, designScore: st.designScore ?? null };
    });
    return NextResponse.json({
      project: { ...access.project, role: access.role },
      organization: access.organization,
      stats: {
        connections: connections.length,
        healthyConnections: connections.filter((c) => c.status === "healthy").length,
        scans: recent.length,
        capturedVersions: validVersions.length,
        stores: stores.length,
        flows: flows.length,
        engines: new Set(stores.map((s) => s.engine)).size,
        entities: stats.entities ?? 0,
        fields: stats.fields ?? 0,
        indexes: stats.indexes ?? 0,
        relationships: stats.relationships ?? 0,
        namespaces: stats.namespaces ?? 0,
        findings: Object.values(findingsBySeverity).reduce((a, b) => a + b, 0),
        designScore: stats.designScore ?? null,
        analysisDurationMs,
        bySeverity: findingsBySeverity,
      },
      stores: storeCards,
      recentScans: scans.map(({liveAnalysisBinding:_binding,...s}) => {void _binding;return ({
        ...s,
        label: usable(s) ? versionByScan.get(s.id)?.label ?? null : null,
        version: usable(s) ? versionByScan.get(s.id)?.version ?? null : null,
        versionId: usable(s) ? versionByScan.get(s.id)?.id ?? null : null,
        storeName: s.dataStoreId ? storeById.get(s.dataStoreId)?.name ?? null : null,
        storeEngine: s.dataStoreId ? storeById.get(s.dataStoreId)?.engine ?? null : null,
        storeRole: s.dataStoreId ? storeById.get(s.dataStoreId)?.role ?? null : null,
      });}),
      latestScanId: latest?.id ?? null,
      latestVersion,
    });
  } catch (e) {
    return apiError(e);
  }
}
