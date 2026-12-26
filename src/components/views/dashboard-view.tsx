"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { ArrowRight, Boxes, Cable, CheckCircle2, ChevronRight, FileText, FolderTree, GitBranch, GitCompareArrows, Loader2, Network, Plus, ScanSearch, Sparkles, TableProperties, Workflow, type LucideIcon } from "lucide-react";
import { EngineBadge } from "@/components/engine-icon";
import { SEVERITY, SEVERITY_ORDER, SeverityBar, StatusChip, sev } from "@/components/ui";
import { STORE_ROLES } from "@/lib/architecture";
import { engineLabel, namespaceLabel } from "@/lib/engines";
import { FIXTURE_ECOMMERCE_SQL, FIXTURE_MONGO_JSON, FIXTURE_MYSQL_SQL, FIXTURE_SAAS_YAML } from "@/lib/fixtures";
import type { Finding, ModelT, ScanRow } from "./types";
import type { CaptureState } from "@/lib/workspace-scope";
import { reviewProgress, type GuidedReview, type ReviewTarget } from "@/lib/review-navigation";

export type DashTarget = "Architecture" | "Connect" | "Explorer" | "Diagram" | "Analysis" | "Redesign" | "Transform" | "Advisor" | "Diff & Migrate" | "AI Handoff" | "Reports" | "AI Assistant" | "History";
export type StoreCard = { id: string; name: string; engine: string; role: string; scanId: string | null; captureEngine?: string | null; versions: number; entities: number; namespaces: number; findings: number; designScore: number | null };
export type DashData = { project?: {id: string}; stats?: Record<string, unknown>; recentScans?: ScanRow[]; latestScanId?: string | null; stores?: StoreCard[] };

const SAMPLES = [
  { id: "pg", label: "PostgreSQL e-commerce", engine: "postgres", payload: { filename: "ecommerce.sql", content: FIXTURE_ECOMMERCE_SQL, label: "E-commerce v1" } },
  { id: "mysql", label: "MySQL shop dump", engine: "mysql", payload: { filename: "shop.sql", content: FIXTURE_MYSQL_SQL, label: "MySQL shop" } },
  { id: "mongo", label: "MongoDB social app", engine: "mongodb", payload: { filename: "social.json", content: FIXTURE_MONGO_JSON, database: "social_demo", label: "MongoDB social" } },
  { id: "saas", label: "Multi-tenant SaaS (YAML)", engine: "postgres", payload: { filename: "saas.yaml", content: FIXTURE_SAAS_YAML, label: "Multi-tenant SaaS" } },
] as const;

const roleLabel = (role: string) => STORE_ROLES.find((r) => r.id === role)?.label ?? role;

export default function DashboardView({ dash, scans, findings, model, selected, captureState, dashboardPhase, go, projectId, reload, setMsg, canWrite, onOpenFinding, guideTarget, canGuide, guidedReview, demoAccount, onStartReview, onResumeReview }: {
  dash: DashData | null; scans: ScanRow[]; findings: Finding[]; model: ModelT | null; selected: ScanRow | null; captureState: CaptureState; dashboardPhase: string;
  go: (v: DashTarget, sid?: string) => void; projectId: string; reload: () => void; setMsg: (s: string) => void; canWrite: boolean;
  onOpenFinding?: (id:string)=>void; guideTarget?: ReviewTarget|null; canGuide?: boolean; guidedReview?: GuidedReview|null; demoAccount?: boolean; onStartReview?: (id:string)=>void; onResumeReview?: ()=>void;
}) {
  const stats = (dash?.stats ?? {}) as Record<string, number>;
  // Project-level dashboard stats intentionally do not represent the chosen
  // capture. Derive evidence and active findings from its exact, verified detail.
  const ready = !!selected && !!model;
  const active = ready ? findings.filter(f => f.status !== "dismissed" && f.status !== "fixed").sort((a,b) => SEVERITY_ORDER.indexOf(a.severity as never) - SEVERITY_ORDER.indexOf(b.severity as never)) : [];
  const findingIds = new Map<string,number>();for(const f of findings)findingIds.set(f.id,(findingIds.get(f.id)??0)+1);
  const bySeverity: Record<string, number> = {};
  for (const f of active) bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
  const stores = dash?.stores ?? [];
  const [seeding, setSeeding] = useState<string | null>(null);
  const totalFindings = active.length;
  const score = ready && typeof selected?.stats?.designScore === "number" && Number.isFinite(selected.stats.designScore) ? selected.stats.designScore : null;
  const multi = stores.length > 1;

  async function seedSample(id: (typeof SAMPLES)[number]["id"]) {
    if (!projectId) return setMsg("Create or select a project first");
    const sample = SAMPLES.find((s) => s.id === id)!;
    setSeeding(id);
    const r = await fetch("/api/v1/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, ...sample.payload }) }).then((x) => x.json()).catch(() => ({ error: "Could not reach the server" }));
    setSeeding(null);
    if (r.scanId) { setMsg(`${sample.label} analyzed`); reload(); go("Explorer", r.scanId); } else setMsg(`Seed failed: ${r.error ?? "unknown"}`);
  }
  async function seedSystem() {
    if (!projectId) return setMsg("Create or select a project first");
    setSeeding("system");
    const r = await fetch("/api/v1/architecture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, action: "seed_demo" }) }).then((x) => x.json()).catch(() => ({ error: "Could not reach the server" }));
    setSeeding(null);
    if (r.error) return setMsg(`Seed failed: ${r.error}`);
    setMsg("Sample system loaded: PostgreSQL (8 schemas) + MongoDB + Redis");
    reload();
    go("Architecture");
  }

  const projectCards: { label: string; value: number | string; note: string; icon: LucideIcon }[] = [
    { label: "Datastores", value: stats.stores ?? stores.length, note: `${stats.engines ?? 0} engine${stats.engines === 1 ? "" : "s"}`, icon: Boxes },
    { label: "Declared flows", value: stats.flows ?? 0, note: "Across the project", icon: Workflow },
    { label: "Captured versions", value: stats.capturedVersions ?? "—", note: "Usable completed / partial captures", icon: FolderTree },
    { label: "Connections", value: stats.connections ?? 0, note: `${stats.healthyConnections ?? 0} healthy`, icon: Cable },
  ];
  const captureCards = ready && model ? [
    { label: namespaceLabel(model.engine, true), value: model.namespaces.length, note: "In this capture", icon: FolderTree },
    { label: "Entities", value: model.entities.length, note: `${model.entities.reduce((n,e) => n+e.fields.length,0)} fields · ${model.entities.reduce((n,e) => n+e.indexes.length,0)} indexes`, icon: TableProperties },
    { label: "Relationships", value: model.relationships.length, note: "Explicit + inferred", icon: GitCompareArrows },
    { label: "Active findings", value: totalFindings, note: "Not fixed or dismissed", icon: ScanSearch },
  ] : [];
  const captureLabel = selected && model ? `${selected.storeName ?? model.database} · captured ${engineLabel(model.engine)}${selected.storeEngine && selected.storeEngine !== model.engine ? ` (store now ${engineLabel(selected.storeEngine)})` : ""} · ${selected.label ?? model.database}${selected.version ? ` · v${selected.version}` : ""} · ${selected.status}` : "No verified capture selected";
  const metricGrid = (cards: typeof projectCards) => <motion.div initial="hidden" animate="show" variants={{ hidden: {}, show: { transition: { staggerChildren: .05 } } }} className="grid grid-cols-2 gap-3 xl:grid-cols-4">
    {cards.map(c => <motion.div variants={{ hidden: { opacity: 0, y: 14 }, show: { opacity: 1, y: 0 } }} key={c.label} className="surface p-4"><div className="flex min-w-0 items-center gap-2 justify-between"><span className="min-w-0 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">{c.label}</span><span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-indigo-500/10 text-indigo-500"><c.icon size={14} /></span></div><div className="mt-2 text-2xl font-bold tabular-nums tracking-tight text-ink" data-metric={c.label}>{c.value}</div><div className="mt-1 text-[11px] text-ink-muted">{c.note}</div></motion.div>)}
  </motion.div>;
  if (!dash) return <section className="surface p-6"><h2 className="text-lg font-semibold text-ink">{dashboardPhase === "error" ? "Project overview unavailable" : projectId ? "Loading project overview" : "Select or create a project"}</h2><p className="mt-2 text-sm text-ink-muted">No previous project&apos;s metrics or captured evidence are shown.</p></section>;

  return (
    <div className="space-y-5">
      {/* hero */}
      <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .5 }} className="relative overflow-hidden rounded-2xl bg-[#0d1424] text-white shadow-sm ring-1 ring-white/5">
        <div className="pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-indigo-600/30 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 left-1/3 h-56 w-56 rounded-full bg-violet-600/20 blur-3xl" />
        <div className="grid-lines pointer-events-none absolute inset-0 opacity-40" />
        <div className="relative flex flex-col gap-6 p-6 md:flex-row md:items-center md:p-8">
          <div className="flex-1">
            <div className="text-[11px] font-bold uppercase tracking-[.16em] text-indigo-300">{multi ? `${stores.length} datastores · ${stats.engines ?? 1} engine${stats.engines === 1 ? "" : "s"}` : ready ? "Selected capture health" : "Project overview"}</div>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-[28px]">{multi ? "Your system, store by store." : ready ? `${model?.database ?? "Your database"} is mapped and analyzed.` : "Turn your databases into engineering knowledge."}</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">{ready ? `${totalFindings} active finding${totalFindings === 1 ? "" : "s"} in this selected capture. Review the evidence before changing indexes, constraints or ownership.` : "Select a verified capture, connect read-only or upload a dump. No capture metrics are claimed before the selected version is available."}</p>
            <div className="mt-5 flex flex-wrap gap-2">
              {stores.length > 0 || ready ? <>
                <button onClick={() => go("Architecture")} className="flex items-center gap-2 rounded-xl bg-indigo-500 px-4 py-2.5 text-sm font-bold transition hover:bg-indigo-400"><Workflow size={15} />Open architecture</button>
                {ready && <button onClick={() => go("Diagram")} className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-white/10"><Network size={15} />Diagram</button>}
                {ready && <button onClick={() => go("Analysis")} className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-white/10"><ScanSearch size={15} />{totalFindings ? `Review ${totalFindings} findings` : "View findings"}</button>}
              </> : canWrite ? <>
                <button disabled={seeding !== null} onClick={seedSystem} className="flex items-center gap-2 rounded-xl bg-indigo-500 px-4 py-2.5 text-sm font-bold transition hover:bg-indigo-400 disabled:opacity-60">{seeding === "system" ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}Load a sample system</button>
                <button onClick={() => go("Connect")} className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-white/10"><Plus size={15} />Add a database</button>
              </> : <span className="text-sm text-slate-400">Ask an admin to add the first schema.</span>}
            </div>
          </div>
          {ready && score !== null && <div className="flex items-center gap-4 rounded-2xl border border-white/10 bg-white/[.04] px-5 py-4"><ScoreRing value={score} /><div><div className="text-sm font-semibold">Design score</div><div className="mt-0.5 max-w-[150px] text-[11px] leading-4 text-slate-400">Selected capture · heuristic from rule severity</div></div></div>}
        </div>
      </motion.section>

      <Guide ready={ready} captureLabel={captureLabel} captureState={captureState} target={guideTarget??null} canGuide={!!canGuide} review={guidedReview??null} demoAccount={!!demoAccount} totalFindings={totalFindings} bySeverity={bySeverity} onStart={onStartReview} onResume={onResumeReview} onOpenFinding={onOpenFinding} go={go} />

      {/* the system */}
      {stores.length > 0 && <section>
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2"><h3 className="flex min-w-0 items-center gap-2 text-sm font-bold text-ink"><Workflow size={15} className="text-indigo-500" />Your system · latest capture per datastore</h3><button onClick={() => go("Architecture")} className="flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-300">Architecture &amp; cross-store findings <ArrowRight size={13} /></button></div>
        <motion.div initial="hidden" animate="show" variants={{ hidden: {}, show: { transition: { staggerChildren: .06 } } }} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {stores.map((s) => (
            <motion.button key={s.id} variants={{ hidden: { opacity: 0, y: 14 }, show: { opacity: 1, y: 0 } }} onClick={() => (s.scanId ? go("Explorer", s.scanId) : go("Connect"))} className="surface card-hover group min-w-0 p-4 text-left">
              <div className="flex items-center gap-3"><EngineBadge engine={s.engine} size={38} /><div className="min-w-0 flex-1"><div className="truncate text-sm font-bold text-ink" title={`${s.name} · ${s.id}`}>{s.name}</div><div className="truncate text-[10px] font-semibold uppercase tracking-wider text-ink-muted">{roleLabel(s.role)}</div></div>{s.designScore !== null && <span className={`rounded-lg px-1.5 py-0.5 text-xs font-bold tabular-nums ${s.designScore >= 80 ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300" : "bg-amber-500/12 text-amber-600 dark:text-amber-300"}`}>{s.designScore}</span>}</div>
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-muted">{s.scanId ? <><span><b className="text-ink">{s.namespaces}</b> {namespaceLabel(s.captureEngine ?? s.engine, s.namespaces !== 1)}</span><span><b className="text-ink">{s.entities}</b> entities</span><span><b className="text-ink">{s.findings}</b> recorded findings</span></> : <span>No verified capture available — add one</span>}<ChevronRight size={14} className="ml-auto text-ink-muted/40 transition group-hover:translate-x-0.5 group-hover:text-indigo-500" /></div>
              <div className="mt-2 text-[10px] text-ink-muted/80">{engineLabel(s.engine)}{s.captureEngine && s.captureEngine !== s.engine ? ` · latest capture ${engineLabel(s.captureEngine)}` : ""}{stores.some(other => other.id !== s.id && other.name === s.name) ? ` · store ${s.id.slice(0,8)}` : ""} · {s.versions} version{s.versions === 1 ? "" : "s"}</div>
            </motion.button>
          ))}
          {canWrite && <motion.button variants={{ hidden: { opacity: 0, y: 14 }, show: { opacity: 1, y: 0 } }} onClick={() => go("Connect")} className="flex min-h-[112px] flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-line p-4 text-ink-muted transition hover:border-indigo-400/60 hover:bg-indigo-500/5 hover:text-ink"><Plus size={18} /><span className="text-xs font-semibold">Add another datastore</span><span className="text-[10px]">second database, replica, Redis…</span></motion.button>}
        </motion.div>
      </section>}

      <section aria-label="Project-wide metrics" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-bold text-ink">Project-wide metrics</h3><span className="text-xs text-ink-muted">Across all datastores · {dashboardPhase === "stale" ? "last loaded" : dashboardPhase === "refreshing" ? "refreshing" : "current overview"}</span></div>
        {metricGrid(projectCards)}
      </section>
      <section aria-label="Selected capture evidence" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-bold text-ink">Selected capture evidence</h3><p className="mt-1 break-words text-xs text-ink-muted">{captureLabel}{captureState === "stale" ? " · last loaded" : captureState === "refreshing" ? " · refreshing" : ""}</p></div>{ready && <span className="font-mono text-[11px] text-ink-muted">scan {selected!.id.slice(0,8)}</span>}</div>
        {ready ? metricGrid(captureCards) : <div className="surface p-4 text-sm text-ink-muted">{captureState === "loading" ? "Loading the selected capture…" : "No verified capture data. Select a completed or partial version to review its evidence."}</div>}
      </section>

      <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
        <section className="surface overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-5 py-4"><div><h3 className="text-sm font-bold text-ink">Priority findings</h3><p className="mt-1 text-xs text-ink-muted">Selected version, ordered by severity, with evidence and limitations.</p></div>{ready && <button onClick={() => go("Analysis")} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-300">View all</button>}</div>
          <div className="divide-y divide-line/70">
            {active.slice(0, 6).map((f,i) => <button key={`${f.id}:${i}`} disabled={!f.id||findingIds.get(f.id)!==1} onClick={() => onOpenFinding ? onOpenFinding(f.id) : go("Analysis")} className="flex w-full items-start gap-3 px-5 py-3.5 text-left transition hover:bg-muted focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:opacity-50"><span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${sev(f.severity).dot}`} /><div className="min-w-0"><div className="text-sm font-semibold text-ink">{f.title}{findingIds.get(f.id)!==1?" · ambiguous ID":""}</div><div className="mt-1 break-words font-mono text-[11px] text-ink-muted">{f.object} · {f.ruleId}</div></div><span className="ml-auto shrink-0 rounded-full bg-muted px-2 py-1 text-[10px] text-ink-muted">{f.evidenceLevel}</span></button>)}
            {active.length === 0 && <div className="p-8 text-center text-sm text-ink-muted">{ready ? "No active findings recorded in this capture." : "Findings are unavailable until a capture is verified."}</div>}
          </div>
        </section>
        <section className="surface overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-5 py-4"><h3 className="text-sm font-bold text-ink">Recent captures and attempts</h3><button onClick={() => go("History")} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-300">History</button></div>
          <div className="divide-y divide-line/70">
            {scans.slice(0, 6).map((s) => <button key={s.id} onClick={() => go("Explorer", s.id)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition hover:bg-muted"><EngineBadge engine={s.engine} size={30} /><div className="min-w-0 flex-1"><div className="truncate text-xs font-semibold text-ink">{s.label ?? `${engineLabel(s.engine)} · ${s.source}`}</div><div className="mt-0.5 truncate text-[10px] text-ink-muted">{s.storeName ?? "unattached"}{s.version ? ` · v${s.version}` : ""} · {s.stats?.entities ?? 0} entities · {s.stats?.findings ?? 0} findings</div></div><StatusChip status={s.status} /></button>)}
            {scans.length === 0 && <div className="space-y-2 p-5"><p className="text-xs text-ink-muted">Or explore one complete single-database sample:</p>{SAMPLES.map((s) => <button key={s.id} disabled={seeding !== null || !canWrite} onClick={() => seedSample(s.id)} className="flex w-full items-center gap-2.5 rounded-xl border border-line px-3 py-2 text-left text-xs font-semibold text-ink transition hover:border-indigo-400/60 hover:bg-muted disabled:opacity-50"><EngineBadge engine={s.engine} size={26} />{s.label}{seeding === s.id && <Loader2 size={13} className="ml-auto animate-spin" />}</button>)}</div>}
          </div>
        </section>
      </div>
    </div>
  );
}

function Guide({ready,captureLabel,captureState,target,canGuide,review,demoAccount,totalFindings,bySeverity,onStart,onResume,onOpenFinding,go}: {
  ready:boolean;captureLabel:string;captureState:CaptureState;target:ReviewTarget|null;canGuide:boolean;review:GuidedReview|null;demoAccount:boolean;
  totalFindings:number;bySeverity:Record<string,number>;onStart?:(id:string)=>void;onResume?:()=>void;onOpenFinding?:(id:string)=>void;go:(v:DashTarget)=>void;
}) {
  const steps=[{label:"Read finding evidence",done:!!review?.findingRead,icon:ScanSearch},{label:"Acknowledge dependency evidence",done:!!review?.impactRead,icon:GitBranch},{label:"Prepare a capture report",done:!!review?.artifactPrepared,icon:FileText}];
  return <section aria-label="Guided architecture review" className="surface p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3"><div className="flex min-w-0 items-start gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"><Workflow size={20}/></span><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="font-bold text-ink">Review one captured finding</h3>{demoAccount&&<span className="rounded-full bg-violet-500/10 px-2 py-0.5 text-[11px] font-semibold text-violet-700 dark:text-violet-300">Demo workspace</span>}</div><p className="mt-1 text-xs leading-5 text-ink-muted">{ready?captureLabel:"Choose a captured schema or load a sample system to start."}</p></div></div>{review&&<span className="rounded-full border border-line bg-muted px-3 py-1 text-xs font-semibold text-ink tabular-nums">{reviewProgress(review)}/3 explicit steps</span>}</div>
    <p className="mt-3 text-sm leading-6 text-ink-muted">Inspect a finding, check its captured dependency evidence, and prepare an existing report for human review. No queries execute and no finding status changes through this guide.</p>
    {ready&&captureState==="stale"&&<p className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-300">Last verified snapshot: refresh failed. No current database state is asserted.</p>}
    {ready&&captureState==="partial"&&<p className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-300">Partial capture: review only the evidence present; paths are not complete or observed runtime lineage.</p>}
    {ready&&target?<div className="mt-4 rounded-xl border border-line bg-muted/30 p-3"><div className="text-[10px] font-bold uppercase tracking-wider text-ink-muted">Exact review target</div><p className="mt-1 break-words text-sm font-semibold text-ink">{target.title}</p><p className="mt-1 break-all font-mono text-xs text-ink">{target.entityName}</p><div className="mt-3 flex flex-wrap items-center gap-2">{canGuide&&onStart&&!review?<button type="button" onClick={()=>onStart(target.findingId)} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white focus-visible:outline-2 focus-visible:outline-indigo-500">Start guided review</button>:review&&!review.artifactPrepared&&onResume?<button type="button" onClick={onResume} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white focus-visible:outline-2 focus-visible:outline-indigo-500">Resume guided review</button>:review?.artifactPrepared?<span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">Report prepared for review</span>:<span className="text-xs text-ink-muted">Dependency evidence is unavailable for this capture scope. Guide is not started.</span>}{onOpenFinding&&<button type="button" onClick={()=>onOpenFinding(target.findingId)} className="rounded-lg border border-line bg-elevated px-3 py-2 text-xs font-semibold text-ink focus-visible:outline-2 focus-visible:outline-indigo-500">Open exact finding</button>}</div></div>:ready?<div className="mt-4 rounded-xl border border-dashed border-line p-3 text-xs leading-5 text-ink-muted">No active finding identifies one unique captured entity. No target or completion is inferred. <button type="button" onClick={()=>go("Analysis")} className="ml-1 font-semibold text-indigo-700 hover:underline dark:text-indigo-300">View all findings</button></div>:null}
    <ol className="mt-4 grid gap-2 sm:grid-cols-3" aria-label="Review workflow">{steps.map((step,i)=><li key={step.label} className="flex min-w-0 items-center gap-2 rounded-lg border border-line bg-elevated p-2.5"><span className={`grid size-7 shrink-0 place-items-center rounded-lg ${step.done?"bg-emerald-500/10 text-emerald-700 dark:text-emerald-300":"bg-muted text-ink-muted"}`}>{step.done?<CheckCircle2 size={15}/>:<step.icon size={15}/>}</span><div className="min-w-0"><span className="block text-xs font-semibold text-ink">{i+1}. {step.label}</span><span className="block text-[11px] text-ink-muted">{step.done?"Acknowledged / prepared":"Not completed"}</span></div></li>)}</ol>
    {totalFindings>0&&<div className="mt-4 border-t border-line pt-3"><div className="mb-2 flex items-center justify-between text-xs"><span className="font-semibold text-ink">Active findings by severity · selected capture</span><span className="tabular-nums text-ink-muted">{totalFindings}</span></div><SeverityBar counts={bySeverity}/><div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-muted">{SEVERITY_ORDER.filter(k=>bySeverity[k]).map(k=><span key={k} className="flex items-center gap-1"><span className={`size-1.5 rounded-full ${SEVERITY[k].dot}`}/>{SEVERITY[k].label} {bySeverity[k]}</span>)}</div></div>}
  </section>;
}

function ScoreRing({ value }: { value: number }) {
  const r = 26, c = 2 * Math.PI * r;
  const good = value >= 80;
  return (
    <div className="relative grid h-16 w-16 place-items-center">
      <svg viewBox="0 0 64 64" className="absolute inset-0 -rotate-90"><circle cx="32" cy="32" r={r} fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="5" /><motion.circle cx="32" cy="32" r={r} fill="none" stroke={good ? "#34d399" : "#fbbf24"} strokeWidth="5" strokeLinecap="round" strokeDasharray={c} initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c - (c * Math.max(0, Math.min(100, value))) / 100 }} transition={{ duration: 1.2, ease: [.2, .8, .2, 1], delay: .3 }} /></svg>
      <span className={`text-xl font-bold tabular-nums ${good ? "text-emerald-300" : "text-amber-300"}`}>{value}</span>
    </div>
  );
}
