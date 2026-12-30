import { ensureSchema } from "@/lib/bootstrap";
import { withMetadataProbe } from "@/lib/metadata-probe";

export const dynamic = "force-dynamic";

let pending: Promise<number> | null = null;

function readiness(): Promise<number> {
  if (!pending) {
    pending = (async () => {
      await ensureSchema();
      return withMetadataProbe(async (query) => {
        const tables = await query(
          "select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name in ('users','sessions','projects','schema_scans','analysis_findings')"
        );
        return Number((tables.rows[0] as { n: number } | undefined)?.n ?? 0);
      });
    })().finally(() => {
      pending = null;
    });
  }
  return pending;
}

export async function GET() {
  try {
    const ready = await readiness();
    return Response.json({ ok: true, schemaReady: ready === 5, tables: ready });
  } catch {
    return Response.json({ ok: false, error: "Metadata unavailable" }, { status: 500 });
  }
}
