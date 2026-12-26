import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { databaseConnections, dataStores, schemaScans } from "@/db/schema";
import { apiError, requireProject, requireUser } from "@/lib/auth";
import { getAdapter } from "@/lib/connectors";
import { Engine, engineLabel, namespaceLabel, parseEngine } from "@/lib/engines";
import { sanitizeDbError } from "@/lib/introspection";
import { persistScan } from "@/lib/scan";
import { decryptCredentials } from "@/lib/secrets";
import { mongoCredentials, mongoPublicError } from "@/lib/mongo-privacy";
import { audit } from "@/lib/server";
import { readLiveConfig, approvedCredentials, scanBinding, LiveCountError, denied, hasExplicitLiveSession } from "@/lib/ask-data-live-policy";
import { approvedScanPool } from "@/lib/ask-data-live-postgres";
import { introspectPostgres } from "@/lib/pg-introspection";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: Request) {
  try {
    await requireUser();
    const { searchParams } = new URL(req.url);
    const access = await requireProject(searchParams.get("projectId") ?? "", "read");
    const rows = await db.select().from(schemaScans).where(eq(schemaScans.projectId, access.project.id)).orderBy(desc(schemaScans.createdAt)).limit(100);
    return NextResponse.json({ scans: rows.map(({liveAnalysisBinding: _binding,...scan})=>{void _binding;return scan;}) });
  } catch (e) {
    if(e instanceof LiveCountError) return NextResponse.json({error:e.message},{status:e.status});
    return apiError(e);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await req.json();
    const access = await requireProject(String(body.projectId ?? ""), "write");
    let engine: Engine = parseEngine(body.engine);
    let creds: Record<string, unknown>;
    let connectionId: string | null = null;
    let binding: string | null = null;
    let approved: { target: NonNullable<ReturnType<typeof readLiveConfig>>["target"]; creds: ReturnType<typeof approvedCredentials> } | null = null;
    if (body.connectionId) {
      const id = String(body.connectionId);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Connection id is missing or invalid" }, { status: 400 });
      const rows = await db.select().from(databaseConnections).where(eq(databaseConnections.id, id)).limit(1);
      if (!rows.length || rows[0].projectId !== access.project.id) return NextResponse.json({ error: "Connection not found in this project" }, { status: 404 });
      if (rows[0].status === "revoked") return NextResponse.json({ error: "Connection is revoked; rotate credentials first" }, { status: 400 });
      engine = parseEngine(rows[0].engine);
      connectionId = rows[0].id;
      // A configured target MUST use strict pinned TLS; a legacy scan cannot
      // acquire a live-analysis binding. Admin selects the exact approved store.
      const config=readLiveConfig();
      if(rows[0].purpose!=="architecture") {
        if(rows[0].purpose!=="ask_data_count"||config?.target.connectionId!==connectionId) throw denied();
        const target=config.target;
        if(!hasExplicitLiveSession(req.headers)||!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type")??"")||!["owner","admin"].includes(access.role)||user.email==="demo@dbarchitect.local"||access.organization.slug.startsWith("demo-")||
          access.project.id!==target.projectId||body.dataStoreId!==target.storeId) throw denied();
        const stores=await db.select().from(dataStores).where(and(eq(dataStores.id,target.storeId),eq(dataStores.projectId,target.projectId))).limit(1);
        const store=stores[0];
        if(!store||(store.connectionId!==null&&store.connectionId!==connectionId)||store.engine!=="postgres"||(store.databaseName!==null&&store.databaseName!==target.database)) throw denied();
        creds=decryptCredentials<Record<string,unknown>>(rows[0].secretCiphertext);
        approved={target,creds:approvedCredentials(target,rows[0],creds)};
        binding=scanBinding(target,rows[0]);
      } else creds=engine==="mongodb"?mongoCredentials(rows[0].secretCiphertext):decryptCredentials<Record<string,unknown>>(rows[0].secretCiphertext);
      // Which schemas to scan can be changed per scan without re-entering credentials.
      if (typeof body.schemaSelection === "string") {
        creds.schemaSelection = body.schemaSelection;
        await db.update(databaseConnections).set({ schemaSelection: body.schemaSelection.slice(0, 2000) || "*" }).where(eq(databaseConnections.id, rows[0].id));
      } else if (creds.schemaSelection === undefined) creds.schemaSelection = rows[0].schemaSelection;
    } else {
      const adapter = getAdapter(engine);
      const valid = adapter.validate(body);
      if (!valid.ok) return NextResponse.json({ error: valid.reason }, { status: 400 });
      creds = adapter.credentials(body);
    }
    let model;
    try {
      model = approved
        ? await introspectPostgres({...approved.creds,schemaSelection:typeof creds.schemaSelection==="string"?creds.schemaSelection:approved.creds.schemaSelection},undefined,approvedScanPool(approved.target,approved.creds))
        : await getAdapter(engine).introspect(creds, { sampleSize: Number(body.sampleSize ?? 200) });
    } catch (e) {
      // connection / permission problems are the caller's to fix — report them plainly
      return NextResponse.json({ error: approved ? "Approved source metadata scan failed." : engine === "mongodb" ? mongoPublicError(e) : sanitizeDbError(e) }, { status: 502 });
    }
    const ns = model.namespaces.length;
    const label = `Live ${engineLabel(engine)} scan${ns > 1 ? ` · ${ns} ${namespaceLabel(engine, true)}` : ""}`;
    const { scanId, analysisId, dataStoreId } = await persistScan({
      projectId: access.project.id, engine, source: "introspection", connectionId, liveAnalysisBinding: binding, label, model, importWarnings: [],
      store: {
        dataStoreId: typeof body.dataStoreId === "string" && /^[0-9a-f-]{36}$/i.test(body.dataStoreId) ? body.dataStoreId : null,
        name: body.storeName ? String(body.storeName).slice(0, 200) : null,
        role: body.storeRole ? String(body.storeRole) : null,
      },
    });
    await audit(access.project.id, user.email, "scan.introspect", "scan", scanId, { engine, connectionId, namespaces: model.namespaces });
    return NextResponse.json({ scanId, analysisId, dataStoreId, engine, namespaces: model.namespaces, entities: model.entities.length, warnings: model.warnings }, { status: 201 });
  } catch (e) {
    if(e instanceof LiveCountError) return NextResponse.json({error:e.message},{status:e.status});
    return apiError(e);
  }
}
