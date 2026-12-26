import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { databaseConnections } from "@/db/schema";
import { apiError, requireProject, requireUser } from "@/lib/auth";
import { validateHost } from "@/lib/introspection";
import { getAdapter } from "@/lib/connectors";
import { parseEngine } from "@/lib/engines";
import { decryptCredentials, encryptCredentials } from "@/lib/secrets";
import { audit } from "@/lib/server";
import { hasExplicitLiveSession } from "@/lib/ask-data-live-policy";
import { mongoPublicMetadata, mongoPublicTestResult, mongoCredentials } from "@/lib/mongo-privacy";

export const dynamic = "force-dynamic";

function safeConnection(row: typeof databaseConnections.$inferSelect) {
  // Legacy Mongo rows may already contain URI-derived host/mask or old driver
  // error messages. Never expose these fields, even before any later test/rotate.
  const mongo = row.engine === "mongodb";
  const display = mongo ? mongoPublicMetadata() : row;
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    engine: row.engine,
    host: display.host,
    port: display.port,
    database: row.database,
    username: display.username,
    maskedConnection: display.maskedConnection,
    sslMode: row.sslMode,
    schemaSelection: row.schemaSelection,
    readOnly: row.readOnly,
    purpose: row.purpose,
    status: row.status,
    lastTestedAt: row.lastTestedAt,
    lastTestResult: mongo ? mongoPublicTestResult(row.lastTestResult) : row.lastTestResult,
    createdAt: row.createdAt,
    hasCredentials: Boolean(row.secretCiphertext),
  };
}

export async function GET(req: Request) {
  try {
    await requireUser();
    const { searchParams } = new URL(req.url);
    const access = await requireProject(searchParams.get("projectId") ?? "", "read");
    const rows = await db.select().from(databaseConnections).where(eq(databaseConnections.projectId, access.project.id)).orderBy(desc(databaseConnections.createdAt)).limit(100);
    return NextResponse.json({ connections: rows.map(safeConnection) });
  } catch (e) {
    return apiError(e);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await req.json();
    const access = await requireProject(String(body.projectId ?? ""), "admin");
    const engine = parseEngine(body.engine);
    const purpose=body.purpose??"architecture";
    if(purpose!=="architecture"&&purpose!=="ask_data_count") return NextResponse.json({error:"Unknown connection purpose"},{status:400});
    if(purpose==="ask_data_count"&&(!hasExplicitLiveSession(req.headers)||!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type")??"")||body.engine!=="postgres"||body.sslMode!=="require"||user.email==="demo@dbarchitect.local"||access.organization.slug.startsWith("demo-")))
      return NextResponse.json({error:"Live-count-only connections require PostgreSQL, Require TLS and a non-demo admin."},{status:400});
    const adapter = getAdapter(engine);
    const valid = adapter.validate(body);
    if (!valid.ok) return NextResponse.json({ error: valid.reason }, { status: 400 });
    const credentials = adapter.credentials(body);
    const shown = adapter.display(body);
    const encrypted = encryptCredentials(credentials);
    const [row] = await db.insert(databaseConnections).values({
      projectId: access.project.id,
      name: String(body.name ?? `${engine} connection`).slice(0, 200),
      engine,
      host: shown.host,
      port: shown.port,
      database: shown.database,
      username: shown.username,
      ...encrypted,
      maskedConnection: shown.masked,
      sslMode: engine === "postgres" || engine === "mysql" ? String(credentials.sslMode) : String(body.sslMode ?? "prefer"),
      schemaSelection: String(body.schemaSelection ?? body.schema ?? (engine === "postgres" ? "*" : "")).slice(0, 2000),
      readOnly: true,
      purpose,
      status: "created",
    }).returning();
    await audit(access.project.id, user.email, "connection.create", "connection", row.id, { engine, database: row.database });
    return NextResponse.json({ connection: safeConnection(row) }, { status: 201 });
  } catch (e) {
    return apiError(e);
  }
}

export async function PATCH(req: Request) {
  try {
    const user = await requireUser();
    const body = await req.json();
    const connectionId = String(body.connectionId ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return NextResponse.json({ error: "Connection id is missing or invalid" }, { status: 400 });
    const rows = await db.select().from(databaseConnections).where(eq(databaseConnections.id, connectionId)).limit(1);
    if (!rows.length) return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    const access = await requireProject(rows[0].projectId, "admin");
    const action = String(body.action ?? "rotate");
    if(body.purpose!==undefined&&body.purpose!==rows[0].purpose) return NextResponse.json({error:"Connection purpose is immutable. Create a separate dedicated connection."},{status:400});
    if(rows[0].purpose!=="architecture"&&(!hasExplicitLiveSession(req.headers)||!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type")??""))) return NextResponse.json({error:"Explicit signed-in JSON request required."},{status:403});
    if (action === "revoke") {
      const [row] = await db.update(databaseConnections).set({ secretCiphertext: null, status: "revoked", lastTestResult: { ok: false, note: "Credentials revoked" }, ...(rows[0].engine === "mongodb" ? mongoPublicMetadata() : {}) }).where(eq(databaseConnections.id, rows[0].id)).returning();
      await audit(access.project.id, user.email, "connection.revoke", "connection", row.id, {});
      return NextResponse.json({ connection: safeConnection(row) });
    }
    const sqlArchitecture = (rows[0].engine === "postgres" || rows[0].engine === "mysql") && rows[0].purpose === "architecture";
    if (sqlArchitecture && !rows[0].secretCiphertext) return NextResponse.json({ error: "Connection credentials have been revoked; create a new connection" }, { status: 400 });
    const existing = rows[0].engine === "mongodb" ? mongoCredentials(rows[0].secretCiphertext) : decryptCredentials<Record<string, unknown>>(rows[0].secretCiphertext);
    const next = { ...existing };
    if (rows[0].engine === "mongodb") {
      if (body.uri !== undefined) next.uri = typeof body.uri === "string" ? body.uri : "";
      const valid = getAdapter("mongodb").validate(next);
      if (!valid.ok) return NextResponse.json({ error: valid.reason }, { status: 400 });
    } else {
      if (body.password) next.password = String(body.password);
      if (body.username) next.username = String(body.username);
      if (body.host) {
        if (rows[0].engine === "mysql" && typeof body.host !== "string") return NextResponse.json({ error: "MySQL requires a DNS host name or explicit local endpoint" }, { status: 400 });
        const valid = validateHost(String(body.host));
        if (!valid.ok) return NextResponse.json({ error: rows[0].engine === "mysql" ? "MySQL host denied by the deployment host policy." : valid.reason }, { status: 400 });
        next.host = String(body.host);
      }
    }
    let sqlDisplay: { host: string; port: number | null; database: string; username: string | null; maskedConnection: string; sslMode: string; lastTestedAt: null; lastTestResult: null } | undefined;
    if (sqlArchitecture) {
      if (body.sslMode !== undefined) {
        if (body.sslMode !== "verify-full" && body.sslMode !== "disable") return NextResponse.json({ error: "Choose verified TLS or an operator-approved local plaintext port" }, { status: 400 });
        next.sslMode = body.sslMode;
      }
      const adapter = getAdapter(parseEngine(rows[0].engine));
      const valid = adapter.validate(next);
      if (!valid.ok) return NextResponse.json({ error: valid.reason }, { status: 400 });
      const shown = adapter.display(next);
      sqlDisplay = { host: shown.host, port: shown.port, database: shown.database, username: shown.username, maskedConnection: shown.masked, sslMode: String(next.sslMode ?? "verify-full"), lastTestedAt: null, lastTestResult: null };
    }
    const encrypted = encryptCredentials(next);
    const [row] = await db.update(databaseConnections).set({ ...encrypted, name: String(body.name ?? rows[0].name).slice(0, 200), status: "created", ...(rows[0].engine === "mongodb" ? { ...mongoPublicMetadata(), lastTestedAt: null, lastTestResult: null } : {}), ...sqlDisplay }).where(and(eq(databaseConnections.id, rows[0].id), eq(databaseConnections.projectId, access.project.id), ...(sqlArchitecture ? [eq(databaseConnections.secretCiphertext, rows[0].secretCiphertext!)] : []))).returning();
    if (!row && sqlArchitecture) return NextResponse.json({ error: "Connection changed; refresh and try again" }, { status: 409 });
    await audit(access.project.id, user.email, "connection.rotate", "connection", row.id, {});
    return NextResponse.json({ connection: safeConnection(row) });
  } catch (e) {
    return apiError(e);
  }
}

export async function DELETE(req: Request) {
  try {
    const user = await requireUser();
    const { searchParams } = new URL(req.url);
    const connectionId = searchParams.get("connectionId") ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return NextResponse.json({ error: "Connection id is missing or invalid" }, { status: 400 });
    const rows = await db.select().from(databaseConnections).where(eq(databaseConnections.id, connectionId)).limit(1);
    if (!rows.length) return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    const access = await requireProject(rows[0].projectId, "admin");
    if(rows[0].purpose!=="architecture"&&!hasExplicitLiveSession(req.headers)) return NextResponse.json({error:"Explicit signed-in request required."},{status:403});
    await db.delete(databaseConnections).where(and(eq(databaseConnections.id, rows[0].id), eq(databaseConnections.projectId, access.project.id)));
    await audit(access.project.id, user.email, "connection.delete", "connection", rows[0].id, {});
    return NextResponse.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
