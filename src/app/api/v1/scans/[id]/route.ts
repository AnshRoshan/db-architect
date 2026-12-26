import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { databaseConnections, schemaScans } from "@/db/schema";
import { apiError, requireScan } from "@/lib/auth";
import { readLiveConfig, scanBinding, MAX_SCAN_AGE_MS } from "@/lib/ask-data-live-policy";
import { getScanDetail } from "@/lib/scan";
import { safeRenderedDiagram } from "@/lib/diagram";
import { deriveCaptureManifest } from "@/lib/capture-manifest";
import { manifestUuid } from "@/lib/capture-manifest-contract";
import type { SchemaModel } from "@/lib/schema-model";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const access=await requireScan(id, "read");
    const detail = await getScanDetail(id);
    if (!detail) return NextResponse.json({ error: "Scan not found" }, { status: 404 });
    // Recheck concrete loaded identity against the authorized selection.
    // Never choose an arbitrary duplicate version for the visible detail.
    const projectId=access.project.id;
    if(detail.scan.id!==manifestUuid(id)||detail.scan.projectId!==projectId||detail.project?.id!==projectId||
      detail.versionCount>1||detail.version&&(detail.version.scanId!==detail.scan.id||detail.version.projectId!==projectId||
        detail.version.engine!==detail.scan.engine))
      return NextResponse.json({error:"Capture linkage is inconsistent or ambiguous."},{status:409,headers:{"Cache-Control":"private, no-store"}});
    const captureManifest=deriveCaptureManifest(detail,projectId,id);
    // Expose only a coarse eligibility hint, never credential generation or
    // binding digest. Actual review/run independently authorize every request.
    const {liveAnalysisBinding,...scan}=detail.scan;
    const config=liveAnalysisBinding?readLiveConfig():null;
    let liveCountReady=false;
    if(config&&["owner","admin"].includes(access.role)&&!access.organization.slug.startsWith("demo-")&&scan.status==="completed"&&scan.source==="introspection"&&
      scan.projectId===config.target.projectId&&scan.connectionId===config.target.connectionId&&scan.dataStoreId===config.target.storeId&&
      scan.finishedAt&&Date.now()-scan.finishedAt.getTime()<=MAX_SCAN_AGE_MS) {
      const [conn]=await db.select().from(databaseConnections).where(eq(databaseConnections.id,config.target.connectionId)).limit(1);
      liveCountReady=!!conn&&conn.purpose==="ask_data_count"&&conn.projectId===scan.projectId&&conn.secretRef===config.target.credentialRef&&
        conn.status!=="revoked"&&scanBinding(config.target,conn)===liveAnalysisBinding;
    }
    // Historical persisted SVG is never returned as trusted export content.
    // Project only a validated layout and fresh SVG; leave stored rows intact.
    const diagram = detail.version && detail.layout
      ? safeRenderedDiagram(detail.version.model as unknown as SchemaModel, detail.layout.layout) : null;
    const layout = diagram && detail.layout ? { ...detail.layout, ...diagram } : null;
    // Internal duplicate-version check is not part of the public model.
    const {versionCount:_versionCount,...publicDetail}=detail;
    void _versionCount;
    return NextResponse.json({...publicDetail,layout,scan:{...scan,liveCountReady},captureManifest},{headers:{"Cache-Control":"private, no-store"}});
  } catch (e) {
    return apiError(e);
  }
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    await requireScan(id, "write");
    const body = await req.json();
    if (body.action !== "cancel") return NextResponse.json({ error: "Supported action: cancel" }, { status: 400 });
    const rows = await db.select({ status: schemaScans.status }).from(schemaScans).where(eq(schemaScans.id, id)).limit(1);
    if (!rows.length) return NextResponse.json({ error: "Scan not found" }, { status: 404 });
    if (["completed", "failed", "cancelled"].includes(rows[0].status)) return NextResponse.json({ error: `Cannot cancel a ${rows[0].status} scan` }, { status: 409 });
    await db.update(schemaScans).set({ status: "cancelled", currentStage: "cancelled", error: "Cancelled by user", finishedAt: new Date() }).where(eq(schemaScans.id, id));
    return NextResponse.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
