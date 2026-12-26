import { NextResponse } from "next/server";
import { db } from "@/db";
import { and, desc, eq, inArray } from "drizzle-orm";
import { migrationPlans, schemaScans } from "@/db/schema";
import { getScanDetail } from "@/lib/scan";
import { diffModels, generateMigration, validateMigration, scriptHash } from "@/lib/diff-migrate";
import { SchemaModel, Engine } from "@/lib/schema-model";
import { audit } from "@/lib/server";
import { apiError, requireProject, requireScan, requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

type MigrationRow = typeof migrationPlans.$inferSelect;

/** Existing history may include plans created before the same-project guard.
 * Never expose or edit a row with a non-null scan link outside its project.
 * Null legacy links remain supported; no historical rows are mutated here.
 * At most 30 candidate plans (60 IDs) are checked by the list endpoint. */
async function scopedHistory(rows: MigrationRow[], projectId: string): Promise<MigrationRow[]> {
  const candidates = rows.filter(row => row.projectId === projectId);
  const ids = [...new Set(candidates.flatMap(row =>
    [row.sourceScanId, row.targetScanId].filter((id): id is string => id !== null)))];
  const linked = ids.length ? await db.select({ id: schemaScans.id, projectId: schemaScans.projectId })
    .from(schemaScans).where(and(eq(schemaScans.projectId, projectId), inArray(schemaScans.id, ids))) : [];
  const owned = new Set(linked.filter(scan => scan.projectId === projectId).map(scan => scan.id));
  return candidates.filter(row =>
    (row.sourceScanId === null || owned.has(row.sourceScanId)) &&
    (row.targetScanId === null || owned.has(row.targetScanId)));
}

function matchesCapture(detail: Awaited<ReturnType<typeof getScanDetail>>, scanId: string, projectId: string): boolean {
  return !!detail?.version?.id && detail.scan.id === scanId && detail.scan.projectId === projectId &&
    detail.version.scanId === scanId && detail.version.projectId === projectId;
}

export async function GET(req: Request) {
  try {
    await requireUser();
    const { searchParams } = new URL(req.url);
    const projectId = searchParams.get("projectId");
    if (!projectId) return NextResponse.json({ migrations: [] });
    const access = await requireProject(projectId, "read");
    const rows = await db.select().from(migrationPlans).where(eq(migrationPlans.projectId, access.project.id)).orderBy(desc(migrationPlans.createdAt)).limit(30);
    return NextResponse.json({ migrations: await scopedHistory(rows, access.project.id) });
  } catch (e) {
    return apiError(e);
  }
}

export async function PATCH(req: Request) {
  try {
    const user = await requireUser();
    const body = await req.json();
    const rows = await db.select().from(migrationPlans).where(eq(migrationPlans.id, String(body.migrationId ?? ""))).limit(1);
    if (!rows.length) return NextResponse.json({ error: "Migration not found" }, { status: 404 });
    const access = await requireProject(rows[0].projectId, "write");
    if (!(await scopedHistory(rows, access.project.id)).length) return NextResponse.json({ error: "Migration not found" }, { status: 404 });
    const upScript = String(body.upScript ?? rows[0].upScript).slice(0, 500000);
    const downScript = String(body.downScript ?? rows[0].downScript).slice(0, 500000);
    const validation = validateMigration(upScript, rows[0].engine);
    const [migration] = await db.update(migrationPlans).set({ upScript, downScript, validation: validation as unknown as Record<string, unknown>, scriptHash: scriptHash(upScript) }).where(and(eq(migrationPlans.id, rows[0].id), eq(migrationPlans.projectId, access.project.id))).returning();
    await audit(access.project.id, user.email, "migration.edit_validate", "migration", rows[0].id, { valid: validation.ok, hash: migration.scriptHash });
    return NextResponse.json({ migration });
  } catch (e) {
    return apiError(e);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await req.json();
    const access = await requireProject(String(body.projectId ?? ""), "write");
    const projectId = access.project.id;
    // UUIDs in persisted records use canonical lowercase representation.
    const sourceId = String(body.sourceScanId ?? "").toLowerCase();
    const targetId = String(body.targetScanId ?? "").toLowerCase();
    const [sourceAccess, targetAccess] = await Promise.all([requireScan(sourceId, "read"), requireScan(targetId, "read")]);
    if (sourceAccess.project.id !== projectId || targetAccess.project.id !== projectId) {
      return NextResponse.json({ error: "Migration scans must belong to the selected project" }, { status: 400 });
    }
    const [a, b] = await Promise.all([getScanDetail(sourceId), getScanDetail(targetId)]);
    if (!a?.version || !b?.version || !matchesCapture(a, sourceId, projectId) || !matchesCapture(b, targetId, projectId)) {
      return NextResponse.json({ error: "Both scans must have schema versions in the selected project" }, { status: 404 });
    }
    const sm = a.version.model as unknown as SchemaModel;
    const tm = b.version.model as unknown as SchemaModel;
    const engine: Engine = (body.engine as Engine) ?? tm.engine ?? sm.engine;
    if (sm.engine === "redis" || tm.engine === "redis" || engine === "redis") return NextResponse.json({ error: "Migrations are generated for relational and document schemas. Redis key models can be compared in the Explorer, but not migrated." }, { status: 400 });
    const diff = diffModels(sm, tm);
    const gen = generateMigration(engine, diff, sm, tm);
    const validation = validateMigration(gen.up, engine);
    const [row] = await db
      .insert(migrationPlans)
      .values({
        projectId,
        sourceScanId: sourceId,
        targetScanId: targetId,
        engine,
        diff: diff as unknown as Record<string, unknown>,
        upScript: gen.up,
        downScript: gen.down,
        risks: gen.risks,
        validation: validation as unknown as Record<string, unknown>,
        scriptHash: scriptHash(gen.up),
      })
      .returning();
    await audit(projectId, user.email, "migration.generate", "migration", row.id, { engine, changes: diff.changes.length });
    return NextResponse.json({ migration: row, diff }, { status: 201 });
  } catch (e) {
    return apiError(e);
  }
}
