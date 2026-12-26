import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { databaseConnections } from "@/db/schema";
import { apiError, requireProject, requireUser } from "@/lib/auth";
import { getAdapter } from "@/lib/connectors";
import { parseEngine } from "@/lib/engines";
import { sanitizeDbError } from "@/lib/introspection";
import { decryptCredentials } from "@/lib/secrets";
import { audit } from "@/lib/server";
import { mongoPublicMetadata, mongoPublicTestResult, mongoPublicError, mongoCredentials } from "@/lib/mongo-privacy";

export const dynamic = "force-dynamic";

async function runTest(engine: ReturnType<typeof parseEngine>, credentials: () => Record<string, unknown>) {
  const adapter = getAdapter(engine);
  try { return await adapter.test(credentials()); }
  catch (e) {
    if (engine !== "mongodb") throw e;
    return { ok: false, latencyMs: 0, error: mongoPublicError(e) };
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await req.json();
    if (body.connectionId) {
      const id = String(body.connectionId);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Connection id is missing or invalid" }, { status: 400 });
      const rows = await db.select().from(databaseConnections).where(eq(databaseConnections.id, id)).limit(1);
      if (!rows.length) return NextResponse.json({ error: "Connection not found" }, { status: 404 });
      const row = rows[0];
      const access = await requireProject(row.projectId, "admin");
      if(row.purpose!=="architecture") return NextResponse.json({error:"Live-count-only credentials cannot be used by legacy connection tests. Use an approved strict scan."},{status:403});
      const engine = parseEngine(row.engine);
      if ((engine === "mongodb" || engine === "postgres" || engine === "mysql") && (row.status === "revoked" || !row.secretCiphertext)) return NextResponse.json({ ok: false, latencyMs: 0, error: engine !== "mongodb" ? "Connection credentials have been revoked; create a new connection" : "Connection credentials have been revoked; rotate them to reconnect" }, { status: 400 });
      const tested = await runTest(engine, () => engine === "mongodb" ? mongoCredentials(row.secretCiphertext) : decryptCredentials<Record<string, unknown>>(row.secretCiphertext));
      // Whitelist before persistence as well as on response, including any
      // unexpected future fields added by the Mongo driver/adapter.
      const result = row.engine === "mongodb" ? mongoPublicTestResult(tested) ?? mongoPublicTestResult({ ok: false, latencyMs: 0 })! : tested;
      const change = db.update(databaseConnections).set({ status: result.ok ? "healthy" : "error", lastTestedAt: new Date(), lastTestResult: result, ...(row.engine === "mongodb" ? mongoPublicMetadata() : {}) });
      if (engine === "postgres" || engine === "mysql") {
        // Do not attribute an in-flight test of the old transport credentials to
        // a newly rotated or revoked connection. Encryption rotates the envelope.
        const current = await change.where(and(eq(databaseConnections.id, row.id), eq(databaseConnections.projectId, access.project.id), eq(databaseConnections.secretCiphertext, row.secretCiphertext!))).returning({ id: databaseConnections.id });
        if (!current.length) return NextResponse.json({ ok: false, latencyMs: result.latencyMs, error: "Connection changed during test; refresh and retest" }, { status: 409 });
      } else await change.where(eq(databaseConnections.id, row.id));
      await audit(access.project.id, user.email, "connection.test", "connection", row.id, { ok: result.ok, latencyMs: result.latencyMs });
      return NextResponse.json({ ...result, error: result.error ? sanitizeDbError(result.error) : undefined });
    }
    const engine = parseEngine(body.engine);
    const adapter = getAdapter(engine);
    const valid = adapter.validate(body);
    if (!valid.ok) return NextResponse.json({ ok: false, error: valid.reason, latencyMs: 0 }, { status: 400 });
    const tested = await runTest(engine, () => adapter.credentials(body));
    const result = engine === "mongodb" ? mongoPublicTestResult(tested) ?? mongoPublicTestResult({ ok: false, latencyMs: 0 })! : tested;
    return NextResponse.json({ ...result, error: result.error ? sanitizeDbError(result.error) : undefined });
  } catch (e) {
    return apiError(e);
  }
}
