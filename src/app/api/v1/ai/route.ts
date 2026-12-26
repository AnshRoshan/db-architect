import { NextResponse } from "next/server";
import { getScanDetail } from "@/lib/scan";
import { askFrontierArchitect, AI_MODELS, AI_SUGGESTED_PROMPTS } from "@/lib/ai";
import { loadProjectContext, normalizeFindingRow } from "@/lib/project-context";
import { SchemaModel } from "@/lib/schema-model";
import { apiError, assertUuid, requireScan, requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    models: Object.values(AI_MODELS),
    suggested: AI_SUGGESTED_PROMPTS,
    defaultModel: "architect",
    provider: process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_MODEL ? process.env.ANTHROPIC_MODEL : process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL ? process.env.OPENAI_MODEL : "built-in",
  });
}

export async function POST(req: Request) {
  try {
    await requireUser();
    const body = await req.json();
    const question = String(body.question ?? "").slice(0, 3000);
    if (!question) return NextResponse.json({ error: "question required" }, { status: 400 });

    const modelType = String(body.modelType ?? "architect");
    // UUIDs are case-insensitive; PostgreSQL returns canonical lowercase IDs.
    // Preserve scanId-only clients, including valid uppercase UUIDs.
    const scanId = typeof body.scanId === "string" ? body.scanId.toLowerCase() : "";
    const expectedProject = typeof body.projectId === "string" ? body.projectId.toLowerCase() : body.projectId;
    const expectedVersion = typeof body.versionId === "string" ? body.versionId.toLowerCase() : body.versionId;
    for (const [id, label] of [[expectedProject, "Project id"], [expectedVersion, "Version id"]] as const) {
      if (id !== undefined) {
        if (typeof id !== "string") return NextResponse.json({ error: `${label} is missing or invalid` }, { status: 400 });
        assertUuid(id, label);
      }
    }
    assertUuid(scanId, "Scan id");
    const access = await requireScan(scanId, "read");
    const projectId = access.project.id;
    if (expectedProject !== undefined && expectedProject !== projectId) {
      return NextResponse.json({ error: "Selected capture is not available" }, { status: 404 });
    }
    const d = await getScanDetail(scanId);
    if (!d?.version?.id || d.scan.id !== scanId || d.scan.projectId !== projectId ||
        d.version.scanId !== scanId || d.version.projectId !== projectId ||
        (expectedVersion !== undefined && expectedVersion !== d.version.id)) {
      return NextResponse.json({ error: "scanId must reference the selected analyzed scan" }, { status: 404 });
    }

    const ctx = await loadProjectContext(projectId).catch(() => null);
    if (ctx && ctx.project.id !== projectId) {
      return NextResponse.json({ error: "Selected capture is not available" }, { status: 404 });
    }
    const model = d.version.model as unknown as SchemaModel;
    const findings = (d.findings as unknown as Record<string, unknown>[]).map(normalizeFindingRow);
    const system = ctx ? { architecture: ctx.architecture, flows: ctx.flows } : undefined;

    const result = await askFrontierArchitect(question, model, findings, modelType, system);
    return NextResponse.json({
      ...result,
      scope: { projectId, scanId, versionId: d.version.id },
    });
  } catch (e) {
    return apiError(e);
  }
}
