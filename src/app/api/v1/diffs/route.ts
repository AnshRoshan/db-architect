import { NextResponse } from "next/server";
import { apiError, requireScan, requireUser } from "@/lib/auth";
import { diffModels } from "@/lib/diff-migrate";
import { getScanDetail } from "@/lib/scan";
import { buildMigrationImpact } from "@/lib/migration-impact";
import { SchemaModel } from "@/lib/schema-model";

export const dynamic = "force-dynamic";
const canonicalId=(value:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)?value.toLowerCase():value;

export async function POST(req: Request) {
  try {
    await requireUser();
    const body = await req.json();
    const rawSource=body?.sourceScanId,rawTarget=body?.targetScanId;
    if(typeof rawSource!=="string"||!rawSource||typeof rawTarget!=="string"||!rawTarget)return NextResponse.json({error:"Select two captured scan IDs"},{status:400});
    const sourceId=canonicalId(rawSource),targetId=canonicalId(rawTarget);
    const selectedProject=typeof body.projectId==="string"?canonicalId(body.projectId):body.projectId;
    const [sourceAccess, targetAccess] = await Promise.all([requireScan(sourceId, "read"), requireScan(targetId, "read")]);
    if (sourceAccess.project.id !== targetAccess.project.id || (selectedProject!==undefined&&selectedProject!==sourceAccess.project.id)) return NextResponse.json({ error: "Scans must belong to the selected project" }, { status: 400 });
    const projectId=sourceAccess.project.id;
    const [a, b] = await Promise.all([getScanDetail(sourceId), getScanDetail(targetId)]);
    if (!a?.version || !b?.version) return NextResponse.json({ error: "Both scans need schema versions" }, { status: 404 });
    // Verify the loaded immutable capture links against the already authorized
    // scan IDs and project before returning any comparison metadata.
    if(a.scan.id!==sourceId||b.scan.id!==targetId||a.scan.projectId!==projectId||b.scan.projectId!==projectId||
      a.version.projectId!==projectId||b.version.projectId!==projectId||a.version.scanId!==sourceId||b.version.scanId!==targetId)
      return NextResponse.json({error:"Captured schema scope does not match the selected scans"},{status:409});
    const sm=a.version.model as unknown as SchemaModel,tm=b.version.model as unknown as SchemaModel;
    const diff=diffModels(sm,tm);
    const impactReview=buildMigrationImpact({projectId,sourceScanId:sourceId,targetScanId:targetId},
      {...a,version:{...a.version,model:sm}},{...b,version:{...b.version,model:tm}},diff);
    return NextResponse.json({ diff, impactReview, source: { id: sourceId, label: a.version.label, version: a.version.version }, target: { id: targetId, label: b.version.label, version: b.version.version } },{headers:{"Cache-Control":"no-store, private"}});
  } catch (e) {
    return apiError(e);
  }
}
