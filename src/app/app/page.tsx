"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, ArrowRightLeft, Workflow, Compass, ListChecks, Bot, Cable, CheckCircle2, ChevronDown, Database, FileDiff, FileText, FolderKanban, GitCompareArrows, Gauge, FlaskConical, History, LayoutDashboard, Loader2, LogOut, Menu, MessageSquare, Network, Plus, ScanSearch, Settings2, ShieldCheck, Sparkles, TableProperties, Wand2, X, XCircle } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import AuthScreen from "@/components/auth-screen";
import CatalogView from "@/components/views/catalog-view";
import { storePlans, type CatalogTarget } from "@/lib/project-catalog";
import ExplorerView from "@/components/views/explorer-view";
import AnalysisView from "@/components/views/analysis-view";
import AssistantView from "@/components/views/assistant-view";
import AskDataView from "@/components/views/ask-data-view";
import WorkloadView from "@/components/views/workload-view";
import QualityEvidenceView from "@/components/views/quality-evidence-view";
import type { QualityScope } from "@/lib/dbt-quality-evidence";
import MigrationImpactView from "@/components/views/migration-impact-view";
import { impactReviewMatchesSelection, type MigrationImpactReview } from "@/lib/migration-impact";
import { selectedWorkloadSnapshot } from "@/lib/workload-plan";
import RedesignView from "@/components/views/redesign-view";
import HandoffView from "@/components/views/handoff-view";
import { HistoryView, ReportsView } from "@/components/views/share-views";
import ThemeToggle from "@/components/theme-toggle";
import Sidebar, { type NavItem, type NavSection } from "@/components/app-shell/sidebar";
import TopBar from "@/components/app-shell/topbar";
import CommandPalette, { type PaletteItem } from "@/components/app-shell/command-palette";
import { clearToken, getToken, setToken, UNAUTHORIZED_EVENT } from "@/lib/client-session";
import { ViewFade } from "@/components/motion";
import { SEVERITY, SEVERITY_ORDER, SeverityBar } from "@/components/ui";
import DiagramStudio from "@/components/diagram-studio";
import WorkspaceSettings from "@/components/workspace-settings";
import ConnectPanel from "@/components/connect-panel";
import TransformStudio from "@/components/transform-studio";
import AdvisorPanel from "@/components/advisor-panel";
import ArchitectureView from "@/components/views/architecture-view";
import DashboardView from "@/components/views/dashboard-view";
import { useWorkspaceScope } from "@/components/app-shell/use-workspace-scope";
import type { ProjectItem } from "@/lib/workspace-scope";
import { acknowledgeReview, chooseReviewTarget, findingEntityLinks, reviewProgress, reviewTarget, uniqueEntityById, uniqueFinding, type GuidedReview, type ReviewAction } from "@/lib/review-navigation";
import RoadmapPanel from "@/components/roadmap-panel";
import { engineLabel } from "@/lib/engines";
import { selectedAskSnapshot } from "@/lib/ask-data";
import { analyzeDependencyImpact, impactScopeKey, selectedImpactSnapshot } from "@/lib/dependency-impact";
import { manifestMatchesSelection, type CaptureSelection } from "@/lib/capture-manifest-contract";
import { FIXTURE_ECOMMERCE_SQL, FIXTURE_SAAS_YAML, FIXTURE_MONGO_JSON, FIXTURE_MYSQL_SQL } from "@/lib/fixtures";

import { normFinding, type ModelT, type ScanRow } from "@/components/views/types";

const NAV = ["Dashboard", "Architecture", "Connect", "Catalog", "Explorer", "Diagram", "Analysis", "Workload Plans", "Quality Evidence", "Ask Data", "Redesign", "Transform", "Advisor", "Diff & Migrate", "AI Handoff", "Reports", "AI Assistant", "History", "Roadmap", "Settings"] as const;
type View = (typeof NAV)[number];
const viewSlug = (v: string) => v.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");
const NAV_ICONS: Record<View, typeof LayoutDashboard> = { Dashboard: LayoutDashboard, Architecture: Workflow, Connect: Cable, Catalog: FolderKanban, Explorer: TableProperties, Diagram: Network, Analysis: ScanSearch, "Workload Plans":Gauge, "Quality Evidence":FlaskConical, "Ask Data": MessageSquare, Redesign: Wand2, Transform: ArrowRightLeft, Advisor: Compass, "Diff & Migrate": FileDiff, "AI Handoff": Sparkles, Reports: FileText, "AI Assistant": Bot, History, Roadmap: ListChecks, Settings: Settings2 };
const SEV_COLOR: Record<string, string> = { critical: "bg-red-600", high: "bg-orange-500", medium: "bg-amber-500", low: "bg-sky-600", info: "bg-muted0" };

/* ── authenticated application shell ───────────────────── */
type Identity = { id: string; email: string; name: string };
type EvidenceIntent = ({ kind: "finding"; id: string } | { kind: "entity"; id: string; tab: "fields" | "impact" }) & { scope: string; serial: number };

export default function DBArchitect() {
  const [auth, setAuth] = useState<"loading" | "anonymous" | "ready" | "error">("loading");
  const [user, setUser] = useState<Identity | null>(null);
  const [logoutState, setLogoutState] = useState<"idle" | "pending" | "error">("idle");
  const logoutAttempt = useRef<object | null>(null);
  const identityGeneration = useRef(0);
  const invalidateIdentity = useCallback(() => {
    identityGeneration.current++;
    logoutAttempt.current = null;
    setLogoutState("idle");
  }, []);
  useEffect(() => () => { identityGeneration.current++; logoutAttempt.current = null; }, []);
  const [view, setView] = useState<View>("Dashboard");
  const [intent,setIntent]=useState<EvidenceIntent|null>(null);
  const [review,setReview]=useState<GuidedReview|null>(null);
  const sequence=useRef(0);
  const cancelReview=useCallback(()=>{setReview(null);setIntent(null);},[]);
  // Deep links: /app#architecture opens that view, survives a refresh and can be shared.
  useEffect(() => {
    const fromHash = () => { const match = NAV.find((n) => viewSlug(n) === window.location.hash.slice(1)); if (match) { setView(match); setIntent(null); } };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);
  const [mobileNav, setMobileNav] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [projectDialog, setProjectDialog] = useState(false);
  const [transformTarget, setTransformTarget] = useState<string | undefined>(undefined);
  const [handoffDraft, setHandoffDraft] = useState<{ brief?: string; targetEngine?: string }>({});
  const { projects, project, projectId, dash, scans, choice, row, detail, scanId, captureState, captureKey, projectsPhase, dashboardPhase,
    selectProject, selectCapture, addProject, reload, loadProjects, reset: resetScope, isCurrentProject, isCurrentCapture, isCurrentDashboard } = useWorkspaceScope(auth === "ready" ? user?.id ?? null : null);
  const model = detail?.version?.model ?? null;
  const findings = useMemo(() => (detail?.findings ?? []).map(normFinding), [detail?.findings]);
  const links = useMemo(()=>findingEntityLinks(model,findings),[model,findings]);
  const activeFindings = useMemo(()=>findings.filter(f => f.status !== "dismissed" && f.status !== "fixed").sort((a,b)=>SEVERITY_ORDER.indexOf(a.severity as never)-SEVERITY_ORDER.indexOf(b.severity as never)),[findings]);
  const nextTarget = useMemo(()=>chooseReviewTarget(model,activeFindings,links),[model,activeFindings,links]);
  // Guide state exists only in memory for this exact verified capture. Any
  // scope change or unavailable evidence invalidates the target and progress.
  useEffect(()=>{
    const unavailable = !captureKey || ["failed","missing","error"].includes(captureState);
    setReview(old=>{
      if(!old || unavailable || old.scope !== captureKey) return null;
      const t=reviewTarget(findings,links,old.target.findingId);
      return t?.entityId===old.target.entityId?old:null;
    });
    setIntent(old=>old && !unavailable && old.scope===captureKey?old:null);
  },[captureKey,captureState,findings,links]);
  const [toast, setToast] = useState<{ text: string; kind: "success" | "error" } | null>(null);

  const notify = useCallback((text: string, kind: "success" | "error" = "success") => {
    setToast({ text, kind });
    window.setTimeout(() => setToast((current) => current?.text === text ? null : current), 5000);
  }, []);
  const setMsg = useCallback((text: string) => notify(text, /fail|error|✗|required|select|pick|first|blocked|incorrect/i.test(text) ? "error" : "success"), [notify]);

  // Identity resolution. Only a definitive answer from the identity endpoint
  // decides signed-in vs signed-out; network errors get one retry and then a
  // recovery screen (never a silent sign-out, never a fake user).
  const loadIdentity = useCallback(async () => {
    const generation = ++identityGeneration.current;
    const probe = async (): Promise<"error" | Identity | null> => {
      try {
        const r = await fetch("/api/v1/auth", { cache: "no-store" });
        if (!r.ok) return r.status === 401 ? null : "error";
        const j = await r.json();
        return j?.user ?? null;
      } catch { return "error"; }
    };
    let result = await probe();
    if (generation !== identityGeneration.current) return;
    if (result === "error") {
      await new Promise((r) => setTimeout(r, 1200));
      if (generation !== identityGeneration.current) return;
      result = await probe();
    }
    if (generation !== identityGeneration.current) return;
    if (result === "error") { setAuth("error"); return; }
    if (result) { setUser(result); setAuth("ready"); } else { clearToken(); setAuth("anonymous"); }
  }, []);
  useEffect(() => { if (auth === "loading") loadIdentity(); }, [auth, loadIdentity]);
  useEffect(() => {
    const onUnauthorized = () => { invalidateIdentity(); cancelReview(); resetScope(); clearToken(); setUser(null); setAuth("anonymous"); };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => { window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized); };
  }, [resetScope,cancelReview,invalidateIdentity]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPaletteOpen((v) => !v); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") { e.preventDefault(); setProjectDialog(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function logout() {
    if (logoutAttempt.current) return;
    const attempt = {};
    const generation = identityGeneration.current;
    const token = getToken();
    logoutAttempt.current = attempt;
    setLogoutState("pending");
    let confirmed = false;
    try {
      const response = await fetch("/api/v1/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "logout" }) });
      confirmed = response.ok && !response.redirected && (await response.json())?.ok === true;
    } catch { /* A failed or malformed reply cannot confirm revocation. */ }
    if (logoutAttempt.current !== attempt) return;
    logoutAttempt.current = null;
    // An obsolete response must never clear a replacement identity or token.
    if (generation !== identityGeneration.current || getToken() !== token) {
      setLogoutState("idle");
      return;
    }
    if (!confirmed) {
      setLogoutState("error");
      return;
    }
    invalidateIdentity();
    cancelReview(); resetScope(); clearToken();
    setUser(null); setAuth("anonymous");
  }
  function switchProject(id: string) {
    if (selectProject(id) && id !== projectId) { cancelReview(); setTransformTarget(undefined); setHandoffDraft({}); }
  }
  function changeCapture(nextChoice:string) {
    if (!selectCapture(nextChoice)) return false;
    if ((nextChoice || dash?.latestScanId) !== row?.id) cancelReview();
    return true;
  }
  function go(next: View, sid?: string) {
    if (!isCurrentProject() || (sid !== undefined && !changeCapture(sid))) return;
    setIntent(null); setView(next); window.history.replaceState(null, "", `#${viewSlug(next)}`); setMobileNav(false);
  }

  const logoutNotice = logoutState === "error" && (
    <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs leading-5">
      <span>Sign-out could not be confirmed. Retry.</span>
      <button type="button" onClick={logout} className="rounded-lg border border-current px-3 py-1.5 font-semibold">Retry sign-out</button>
    </div>
  );

  if (auth === "loading") return <div className="grid min-h-screen place-items-center bg-[#0b1120] text-white"><motion.div initial={{ opacity: 0, scale: .9 }} animate={{ opacity: 1, scale: 1 }} className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-indigo-500"><Database size={20} /></span><div><div className="text-sm font-semibold">DB Architect</div><div className="flex items-center gap-2 text-xs text-ink-muted"><Loader2 size={12} className="animate-spin" />Opening workspace…</div></div></motion.div></div>;
  if (auth === "error") return <div className="grid min-h-screen place-items-center bg-[#0b1120] px-6 text-center text-white"><div className="max-w-sm"><span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-white/10"><Database size={22} /></span><h1 className="mt-4 text-lg font-semibold">Can&apos;t reach the workspace</h1><p className="mt-2 text-sm leading-6 text-slate-400">The server isn&apos;t answering right now (a cold start or a dropped connection). You are still signed in.</p><div className="mt-5 flex justify-center gap-2"><button onClick={() => { invalidateIdentity(); setAuth("loading"); }} disabled={logoutState === "pending"} className="rounded-xl bg-indigo-500 px-4 py-2.5 text-sm font-bold hover:bg-indigo-400">Try again</button><button onClick={logout} disabled={logoutState === "pending"} className="rounded-xl border border-white/15 px-4 py-2.5 text-sm font-semibold text-slate-300 disabled:opacity-60">{logoutState === "pending" ? "Signing out…" : "Sign out"}</button></div><div className="mt-4">{logoutNotice}</div></div></div>;
  if (auth === "anonymous") return <AuthScreen onAuthenticated={(signedIn) => { if (signedIn) { invalidateIdentity(); if (signedIn.token) setToken(signedIn.token); setUser({ id: signedIn.id, email: signedIn.email, name: signedIn.name }); setAuth("ready"); } else { loadIdentity(); } }} />;

  // Scan details arrive asynchronously. The Ask Data planner may only see
  // the exact selected, authorized project/scan snapshot. A stale response
  // during a source switch must never become a query proposal.
  const askDetail = project ? selectedAskSnapshot(detail, projectId, scanId) : null;
  const assistantScope = askDetail?.version?.id && askDetail.version.scanId === scanId && askDetail.version.projectId === projectId
    ? { projectId, scanId, versionId: askDetail.version.id } : null;
  const askScope = askDetail && project ? {
    project: project.name, store: askDetail.store?.name ?? askDetail.scan.storeName ?? "Captured datastore",
    scanId: askDetail.scan.id, label: askDetail.version?.label ?? null, version: askDetail.version?.version ?? null,
    status: askDetail.scan.status, projectId, versionId: askDetail.version?.id,
    liveCountReady: !!askDetail.scan.liveCountReady && askDetail.store?.engine === askDetail.scan.engine && (project.role==="owner" || project.role==="admin") && user?.email!=="demo@dbarchitect.local",
  } : null;
  const workloadDetail=project?selectedWorkloadSnapshot(detail,projectId,scanId):null;
  const workloadScope=workloadDetail&&project&&workloadDetail.store&&workloadDetail.version?.id?{
    projectId,storeId:workloadDetail.store.id,scanId:workloadDetail.scan.id,versionId:workloadDetail.version.id,
    project:project.name,store:workloadDetail.store.name,label:workloadDetail.version.label,version:workloadDetail.version.version,status:workloadDetail.scan.status
  }:null;
  // The dependency lens must never receive a different capture while an
  // asynchronous project/scan switch is pending. The Explorer metadata
  // view also hides detail that belongs to a previous selected scan.
  const impactDetail=project?selectedImpactSnapshot(detail,projectId,scanId):null;
  const impactScope=impactDetail&&project&&impactDetail.version?.id?{
    projectId,storeId:impactDetail.scan.dataStoreId??null,scanId:impactDetail.scan.id,versionId:impactDetail.version.id,
    project:project.name,store:impactDetail.store?.name??"Unattached capture",
    label:impactDetail.version.label,version:impactDetail.version.version,status:impactDetail.scan.status
  }:null;
  // Workspace scope has already matched the exact catalogue tuple. The receipt
  // also verifies its own selected version/store/status before showing a download.
  const captureReceiptSelection:CaptureSelection|null=detail?.version&&detail.scan.engine==="postgres"&&
    (detail.scan.status==="completed"||detail.scan.status==="partial")&&detail.scan.dataStoreId!==undefined?{
      projectId,storeId:detail.scan.dataStoreId,scanId:detail.scan.id,versionId:detail.version.id,
      engine:"postgres",terminalStatus:detail.scan.status
    }:null;
  // Quality evidence uses the already matched current attached PG capture and
  // the receipt's app-recorded chronology only; not presumed source freshness.
  const chosenReceipt=detail?.captureManifest;
  const qualityReceipt=manifestMatchesSelection(chosenReceipt,captureReceiptSelection)?chosenReceipt:null;
  const qualityScope:QualityScope|null=workloadDetail?.version&&workloadScope&&
    (workloadDetail.scan.status==="completed"||workloadDetail.scan.status==="partial")?{
    projectId:workloadScope.projectId,storeId:workloadScope.storeId,scanId:workloadScope.scanId,versionId:workloadScope.versionId,
    versionOrdinal:workloadDetail.version.version,engine:"postgres",terminalStatus:workloadDetail.scan.status,
    captureRecordedAt:qualityReceipt?.scope.versionRecordedAt??qualityReceipt?.scope.scanFinishedAt??null,
    captureTimeKind:qualityReceipt?.scope.versionRecordedAt?"version_recorded":qualityReceipt?.scope.scanFinishedAt?"scan_finished":null,
    captureReceiptSha256:qualityReceipt?.sha256??null
  }:null;
  const explorerKey=impactScope?impactScopeKey(impactScope):JSON.stringify([projectId,scanId,askDetail?.version?.id??null]);
  const currentTarget=review && review.scope===captureKey && detail ? reviewTarget(findings,links,review.target.findingId) : null;
  const activeReview=review && currentTarget?.entityId===review.target.entityId ? review : null;
  const exactIntent=intent?.scope===captureKey && detail ? intent : null;
  function openFinding(id:string) {
    if(!captureKey || !isCurrentCapture(captureKey) || !uniqueFinding(findings,id)) { notify("The requested exact finding is unavailable in this capture.","error");return; }
    setIntent({scope:captureKey,kind:"finding",id,serial:++sequence.current});
    setView("Analysis");window.history.replaceState(null,"","#analysis");setMobileNav(false);
  }
  function openEntity(findingId:string,tab:"fields"|"impact") {
    const target=reviewTarget(findings,links,findingId);
    if(!captureKey || !isCurrentCapture(captureKey) || !target || (tab==="impact"&&!impactScope)) { notify("Exact captured entity or dependency scope is unavailable.","error");return; }
    setIntent({scope:captureKey,kind:"entity",id:target.entityId,tab,serial:++sequence.current});
    setView("Explorer");window.history.replaceState(null,"","#explorer");setMobileNav(false);
  }
  function openCatalogEntity(target: CatalogTarget) {
    if (!dash || !isCurrentDashboard(dash)) return;
    const plan = storePlans(projectId, dash).find(p => p.store.id === target.storeId);
    if (!target.entityId || !plan?.row || plan.key !== target.key || plan.row.id !== target.scanId ||
        plan.newerAttempt || plan.engineChanged || !changeCapture(target.scanId)) {
      notify("This catalog selection is no longer current. Refresh its scope.", "error");
      return;
    }
    setIntent({ scope: target.key, kind: "entity", id: target.entityId, tab: "fields", serial: ++sequence.current });
    setView("Explorer"); window.history.replaceState(null, "", "#explorer"); setMobileNav(false);
  }
  function startReview(id:string) {
    const target=reviewTarget(findings,links,id);
    if(!captureKey || !isCurrentCapture(captureKey) || !target || !impactScope) { notify("Select an exact capture with available dependency evidence to start a guide.","error");return; }
    const entity=uniqueEntityById(model,target.entityId);
    if(!model || !entity || analyzeDependencyImpact(model,entity).status!=="ready"){notify("Dependency evidence is unavailable or exceeds the captured-analysis bounds; no review was started.","error");return;}
    setReview({token:++sequence.current,scope:captureKey,target,findingRead:false,impactRead:false,artifactPrepared:false});
    openFinding(id);
  }
  function resumeReview() {
    if(!activeReview || !isCurrentCapture(activeReview.scope)) return;
    if(!activeReview.findingRead) openFinding(activeReview.target.findingId);
    else if(!activeReview.impactRead) openEntity(activeReview.target.findingId,"impact");
    else if(!activeReview.artifactPrepared) go("Reports");
  }
  function advanceReview(step:ReviewAction["step"],targetId?:string) {
    if(!activeReview || !isCurrentCapture(activeReview.scope)) return;
    // An export started before dependency acknowledgement must not complete a
    // later stage simply because the response arrived after navigation.
    if((step==="impact"&&!activeReview.findingRead)||(step==="artifact"&&(!activeReview.findingRead||!activeReview.impactRead))) return;
    setReview(old=>acknowledgeReview(old,{scope:activeReview.scope,token:activeReview.token,step,targetId}));
  }
  const canWrite = !!project && !!dash && ["owner", "admin", "architect", "developer"].includes(project.role ?? "");
  const selectedKey = captureKey ?? `${projectId}:no-capture`;
  const scopeNotice = projectsPhase === "error" ? "Could not load your projects. Try refreshing the workspace." :
    dashboardPhase === "error" ? "Could not load the selected project. No previous project evidence is shown." :
    captureState === "failed" ? "This scan failed or was cancelled. No captured schema is available for it." :
    captureState === "missing" ? "The selected capture is missing or has no unique schema version. Choose another version or Latest capture." :
    captureState === "error" ? "The selected capture could not be loaded or verified. No previous capture is being shown." :
    captureState === "stale" || dashboardPhase === "stale" ? "Refresh failed. Showing the last verified snapshot for this exact selection." :
    captureState === "partial" ? "This is a partial capture; its analysis is limited to the evidence actually captured." :
    row?.storeEngine && row.storeEngine !== row.engine && detail ? `Historical ${engineLabel(row.engine)} capture; the datastore is currently ${engineLabel(row.storeEngine)}. Features requiring the current datastore engine remain unavailable.` : null;
  const NAV_SECTIONS: NavSection[] = [
    { title: "Overview", ids: ["Dashboard", "Architecture", "Connect"] },
    { title: "Understand", ids: ["Catalog", "Explorer", "Diagram", "Analysis", "Workload Plans", "Quality Evidence", "Ask Data"] },
    { title: "Decide", ids: ["Redesign", "Transform", "Advisor", "Diff & Migrate"] },
    { title: "Share", ids: ["AI Handoff", "Reports", "AI Assistant", "History"] },
    { title: "Workspace", ids: ["Roadmap", "Settings"] },
  ];
  const navItems: NavItem[] = NAV.map((n) => ({
    id: n, label: n, icon: NAV_ICONS[n],
    badge: n === "Analysis" ? activeFindings.length || undefined : undefined,
    isNew: n === "Redesign" || n === "AI Handoff" || n === "Ask Data" || n === "Workload Plans" || n === "Quality Evidence",
  }));
  const paletteItems: PaletteItem[] = [
    ...NAV.map((n) => ({ id: `nav-${n}`, label: n, group: "Go to", icon: NAV_ICONS[n], run: () => go(n) })),
    { id: "new-project", label: "Create a new project", group: "Actions", hint: "⌘N", icon: Plus, run: () => setProjectDialog(true) },
    ...(canWrite ? [{ id: "add-schema", label: "Add a schema or database", group: "Actions", icon: Cable, run: () => go("Connect") }] : []),
    ...projects.filter((p) => p.id !== projectId).map((p) => ({ id: `project-${p.id}`, label: p.name, hint: "project", group: "Projects", icon: FolderKanban, run: () => switchProject(p.id) })),
    ...scans.map((s) => ({ id: `scan-${s.id}`, label: s.label ? `${s.storeName ? `${s.storeName} · ` : ""}${s.label}` : `${engineLabel(s.engine)} · ${s.id.slice(0, 8)}`, hint: s.version ? `v${s.version}` : s.status, group: "Schema versions", icon: Database, run: () => go("Explorer", s.id) })),
  ];

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <Sidebar
        items={navItems}
        sections={NAV_SECTIONS}
        active={view}
        onNavigate={(id) => go(id as View)}
        collapsed={navCollapsed}
        onCollapse={() => setNavCollapsed((v) => !v)}
        mobileOpen={mobileNav}
        onCloseMobile={() => setMobileNav(false)}
        projectName={project?.name}
        orgName={project?.organizationName}
        user={user}
        onSignOut={logout}
        signingOut={logoutState === "pending"}
        onNewProject={() => setProjectDialog(true)}
      />
      <AnimatePresence>{mobileNav && <motion.button initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} aria-label="Close navigation" onClick={() => setMobileNav(false)} className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-sm lg:hidden" />}</AnimatePresence>
      <div className={`transition-[padding] duration-300 ${navCollapsed ? "lg:pl-[76px]" : "lg:pl-[252px]"}`}>
        <TopBar
          project={project}
          projects={projects}
          onProjectChange={switchProject}
          scans={scans}
          choice={choice}
          selected={row}
          captureState={captureState}
          onScanChange={changeCapture}
          onMenu={() => setMobileNav(true)}
          onAddSchema={() => go("Connect")}
          onOpenPalette={() => setPaletteOpen(true)}
          onNewProject={() => setProjectDialog(true)}
          onRefresh={reload}
          view={view}
          canWrite={canWrite}
        />
        <main className="mx-auto max-w-[1500px] p-4 sm:p-6">
          {logoutNotice}
          <div className="mb-5 flex items-end justify-between gap-4"><div><div className="text-[10px] font-bold uppercase tracking-[0.16em] text-indigo-500">{project?.name ?? "Workspace"}</div><motion.h1 key={view} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .3 }} className="mt-1 text-2xl font-bold tracking-tight text-ink">{view}</motion.h1><p className="mt-1 text-xs text-ink-muted">{viewSubtitle(view, model, detail?.version?.label ?? undefined)}</p></div>{(captureState === "loading" || projectsPhase === "loading" || dashboardPhase === "loading" || captureState === "refreshing") && <div role="status" className="flex shrink-0 items-center gap-2 text-xs text-ink-muted"><Loader2 size={14} className="animate-spin" />{captureState === "refreshing" ? "Refreshing…" : "Loading scope…"}</div>}</div>
          {scopeNotice && <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs leading-5 text-ink"><span>{scopeNotice}</span>{(projectsPhase === "error" || dashboardPhase === "error" || captureState === "error" || captureState === "stale" || captureState === "missing") && <button className="rounded-lg border border-line bg-elevated px-3 py-1.5 font-semibold text-ink hover:bg-muted" onClick={projectsPhase === "error" ? loadProjects : reload}>Retry scope</button>}</div>}
          {activeReview && <section aria-label="Guided review progress" className="mb-4 rounded-xl border border-indigo-500/25 bg-indigo-500/[.05] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div className="min-w-0"><div className="text-xs font-bold text-ink">Guided capture review · {reviewProgress(activeReview)}/3</div><p className="mt-1 break-words text-[11px] text-ink-muted">{activeReview.target.title} · <code>{activeReview.target.entityName}</code></p></div><div className="flex flex-wrap gap-2">{!activeReview.artifactPrepared && <button type="button" onClick={resumeReview} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white focus-visible:outline-2 focus-visible:outline-indigo-500">{!activeReview.findingRead?"Review finding":!activeReview.impactRead?"Review dependency evidence":"Prepare report"}</button>}<button type="button" onClick={cancelReview} className="rounded-lg border border-line bg-elevated px-3 py-2 text-xs font-semibold text-ink focus-visible:outline-2 focus-visible:outline-indigo-500">{activeReview.artifactPrepared?"Finish guide":"Cancel guide"}</button></div></div><div aria-label="Explicit review steps" className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-muted"><span>{activeReview.findingRead?"✓":"1."} Finding evidence</span><span>{activeReview.impactRead?"✓":"2."} Dependency evidence</span><span>{activeReview.artifactPrepared?"✓":"3."} Report prepared</span></div><p className="mt-1 text-[11px] text-ink-muted">Local progress for this capture only; no automatic triage or database changes.</p></section>}
          <AnimatePresence mode="wait"><ViewFade k={view}>
          {view === "Dashboard" && <DashboardView key={projectId} dash={dash} scans={scans} findings={findings} model={model} selected={detail && row ? { ...row, stats: detail.scan.stats ?? row.stats } : null} captureState={captureState} dashboardPhase={dashboardPhase} go={go} projectId={projectId} reload={reload} setMsg={setMsg} canWrite={canWrite} onOpenFinding={openFinding} guideTarget={activeReview?.target??nextTarget} canGuide={!!impactScope} guidedReview={activeReview} demoAccount={user?.email==="demo@dbarchitect.local"} onStartReview={startReview} onResumeReview={resumeReview} />}
          {view === "Architecture" && <ArchitectureView key={projectId} projectId={projectId} canWrite={canWrite} canAdmin={project?.role === "owner" || project?.role === "admin"} onOpenScan={(sid, v) => go(v, sid)} onConnect={() => go("Connect")} onChanged={reload} notify={notify} />}
          {view === "Connect" && (!canWrite ? <EmptyState title="Read-only workspace role" hint="Viewers can explore schemas, diagrams and reports. Ask an admin for developer access to import or scan." /> : <ConnectPanel key={projectId} canProvisionLive={(project?.role==="owner"||project?.role==="admin")&&user?.email!=="demo@dbarchitect.local"} projectId={projectId} stores={dash?.stores ?? []} onImported={(sid) => { reload(); go("Explorer", sid); }} setMsg={setMsg} />)}
          {view === "Catalog" && (dash && projectsPhase === "ready" && dashboardPhase === "ready"
            ? <CatalogView key={JSON.stringify([user?.id,projectId,project?.role,choice])} projectId={projectId} dashboard={dash} initialStore={row?.dataStoreId??null} onOpen={openCatalogEntity} />
            : <EmptyState title="Catalog scope unavailable" hint="Refresh the project to load its current authorized captures. No previous inventory is shown." />)}
          {view === "Explorer" && <ExplorerView key={`${explorerKey}:${exactIntent?.kind==="entity"?exactIntent.serial:"default"}`} model={askDetail?.version?.model??null} findings={askDetail?findings:[]} impactScope={impactScope} captureManifest={askDetail?.captureManifest??null} captureSelection={captureReceiptSelection} onOpenDiagram={() => go("Diagram")} onOpenAnalysis={() => go("Analysis")} initialEntityId={exactIntent?.kind==="entity"?exactIntent.id:undefined} initialTab={exactIntent?.kind==="entity"?exactIntent.tab:undefined} onOpenFinding={openFinding} guideEntityId={activeReview?.findingRead?activeReview.target.entityId:undefined} impactAcknowledged={activeReview?.impactRead} onAcknowledgeImpact={id=>advanceReview("impact",id)} />}
          {view === "Redesign" && <RedesignView key={projectId} projectId={projectId} canWrite={canWrite} onOpenScan={(sid, v) => { reload(); go(v, sid); }} onOpenHandoff={(brief, targetEngine) => { setHandoffDraft({ brief, targetEngine }); go("AI Handoff"); }} onTransform={(target) => { setTransformTarget(target); go("Transform"); }} onChanged={reload} notify={notify} />}
          {view === "Transform" && <TransformStudio key={selectedKey} scanId={scanId} projectId={projectId} canWrite={canWrite} model={model} initialTarget={transformTarget} onOpenScan={(sid) => { reload(); go("Diagram", sid); }} onReviewSavedVersions={() => { go("History"); }} notify={notify} />}
          {view === "Advisor" && <AdvisorPanel key={selectedKey} model={model} onTransform={(target) => { setTransformTarget(target); go("Transform"); }} />}
          {view === "Roadmap" && <RoadmapPanel />}
          {view === "Workload Plans" && <WorkloadView key={`${projectId}:${scanId}:${workloadScope?.storeId??"pending"}:${workloadScope?.versionId??"pending"}`} model={workloadDetail?.version?.model??null} scope={workloadScope} onConnect={()=>go("Connect")} onAnalysis={()=>go("Analysis")} />}
          {view === "Quality Evidence" && <QualityEvidenceView key={selectedKey} model={workloadDetail?.version?.model??null} scope={qualityScope} display={workloadScope} />}
          {view === "Ask Data" && <AskDataView key={`${projectId}:${scanId}:${askDetail?.version?.id ?? "pending"}`} model={askDetail?.version?.model ?? null} scope={askScope} onConnect={() => go("Connect")} />}
          {view === "Diagram" && <DiagramStudio key={selectedKey} model={model} stored={detail?.layout?.layout ?? null} scanId={scanId} onToast={notify} />}
          {view === "Analysis" && <AnalysisView key={`${selectedKey}:${exactIntent?.kind==="finding"?exactIntent.serial:"default"}`} findings={findings} scanId={scanId} canReview={project?.role === "architect" || project?.role === "admin" || project?.role === "owner"} onStatusChanged={reload} onWorkload={()=>go("Workload Plans")} initialFindingId={exactIntent?.kind==="finding"?exactIntent.id:undefined} entityLinks={links} canInspectImpact={!!impactScope} onOpenEntity={openEntity} guideFindingId={activeReview?.target.findingId} findingAcknowledged={activeReview?.findingRead} onAcknowledgeFinding={id=>advanceReview("finding",id)} />}
          {view === "Diff & Migrate" && <DiffMigrate key={projectId} projectId={projectId} scans={scans} currentScanId={scanId} setMsg={setMsg} />}
          {view === "AI Handoff" && <HandoffView key={selectedKey} projectId={projectId} scanId={scanId} stores={dash?.stores ?? []} canWrite={canWrite} initialBrief={handoffDraft.brief} initialTargetEngine={handoffDraft.targetEngine} onOpenScan={(sid, v) => { reload(); go(v, sid); }} onChanged={reload} notify={notify} />}
          {view === "Reports" && <ReportsView key={selectedKey} projectId={projectId} scanId={scanId} model={model} findingsCount={findings.length} onOpenDiagram={() => go("Diagram")} onOpenHandoff={() => go("AI Handoff")} onReportPrepared={id=>{if(id===scanId)advanceReview("artifact");}} />}
          {view === "AI Assistant" && <AssistantView key={selectedKey} scope={assistantScope} model={assistantScope ? askDetail?.version?.model ?? null : null} onOpenHandoff={() => go("AI Handoff")} />}
          {view === "History" && <HistoryView key={projectId} projectId={projectId} scans={scans} currentScanId={scanId} onOpen={(id) => go("Explorer", id)} reload={reload} />}
          {view === "Settings" && <WorkspaceSettings key={projectId} projectId={projectId} user={user} onToast={notify} />}
          </ViewFade></AnimatePresence>
        </main>
        <footer className="mx-auto flex max-w-[1500px] flex-wrap gap-2 px-6 pb-8 text-[11px] text-ink-muted"><span>Deterministic rules first. Evidence over guesswork.</span><span className="ml-auto">DB Architect · schema model v1 · PostgreSQL · MySQL · SQLite · MongoDB · Redis</span></footer>
      </div>
      <AnimatePresence>{toast && <motion.div key={toast.text} role="status" initial={{ opacity: 0, y: 24, scale: .96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12, scale: .98 }} transition={{ type: "spring", stiffness: 380, damping: 30 }} className={`glass fixed bottom-5 right-5 z-[80] flex max-w-md items-start gap-3 rounded-2xl border p-4 text-sm shadow-2xl ${toast.kind === "error" ? "border-red-300/60 text-red-700 dark:text-red-300" : "border-emerald-300/60 text-emerald-700 dark:text-emerald-300"}`}>{toast.kind === "error" ? <XCircle size={19} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={19} className="mt-0.5 shrink-0" />}<span className="text-ink">{toast.text}</span><button onClick={() => setToast(null)} className="ml-2 text-ink-muted"><X size={15} /></button></motion.div>}</AnimatePresence>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} items={paletteItems} />
      <AnimatePresence>{projectDialog && <ProjectDialog onClose={() => setProjectDialog(false)} onCreated={(p) => { setProjectDialog(false); if (addProject(p)) { cancelReview(); setTransformTarget(undefined); setHandoffDraft({}); notify(`Project “${p.name}” created`); } }} onError={(e) => notify(e, "error")} />}</AnimatePresence>
    </div>
  );
}

function viewSubtitle(view: View, model: ModelT | null, label?: string) {
  if (view === "Dashboard") return "Workspace health, recent scans and the next useful action.";
  if (view === "Catalog") return "Search captured metadata across selected project datastores. Each result retains its exact source version.";
  if (view === "Architecture") return "Every datastore in the system, the schemas inside each one, and what crosses between them.";
  if (view === "Workload Plans") return "Inspect a local PostgreSQL EXPLAIN JSON artifact, bind captured objects and review bounded plan signals.";
  if (view === "Quality Evidence") return "Review paired local dbt artifacts and reported test statuses against exact captured objects.";
  if (view === "Ask Data") return "Ask captured metadata, prepare review-only SQL, and practice on an isolated synthetic fixture.";
  if (view === "Connect") return "Import a dump or introspect read-only: PostgreSQL (every schema), MySQL, MongoDB or Redis.";
  if (view === "Redesign") return "Feed product requirements to get a deterministic gap analysis, target architecture, DDL/RLS/partitioning and cutover roadmap.";
  if (view === "AI Assistant") return "Review captured metadata and rule findings; optional provider explanations are unverified.";
  if (view === "AI Handoff") return "Export portable Agent Skills (SKILL.md, CLAUDE.md, Cursor .mdc) or ChatGPT prompts — and verify any AI reply deterministically.";
  if (view === "Transform") return "Convert a schema to another engine — decisions, field mapping, live data preview and an ETL runbook.";
  if (view === "Advisor") return "Which database fits the workload? Explainable scoring across ten widely used engines.";
  if (view === "Diff & Migrate") return "Compare two explicitly selected schema versions and prepare review-only migration artifacts.";
  if (view === "Roadmap") return "Specification status, the top-10 priorities and engine support.";
  if (model) return `${engineLabel(model.engine)} · ${model.database} · ${model.entities.length} entities${label ? ` · ${label}` : ""}`;
  return "Select a schema version to begin.";
}

function ProjectDialog({ onClose, onCreated, onError }: { onClose: () => void; onCreated: (p: ProjectItem) => void; onError: (e: string) => void }) {
  const [form, setForm] = useState({ name: "", description: "", engine: "postgres" });
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) { e.preventDefault(); setBusy(true); const r = await fetch("/api/v1/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) }).then((x) => x.json()); setBusy(false); if (r.project) onCreated(r.project); else onError(r.error ?? "Could not create project"); }
  return <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[70] grid place-items-center bg-slate-950/50 p-4 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><motion.form initial={{ opacity: 0, y: 24, scale: .96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12, scale: .98 }} transition={{ type: "spring", stiffness: 360, damping: 30 }} onSubmit={submit} className="surface w-full max-w-md p-6 shadow-2xl"><div className="flex items-center justify-between"><div><h2 className="text-lg font-bold">Create project</h2><p className="mt-1 text-xs text-ink-muted">Group connections, scans, findings and migrations.</p></div><button type="button" onClick={onClose}><X size={18} /></button></div><label className="mt-5 block text-xs font-semibold text-ink-muted">Project name<input autoFocus required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="mt-1.5 w-full rounded-xl border border-line px-3 py-2.5 text-sm outline-none focus:border-indigo-500" placeholder="Billing platform" /></label><label className="mt-4 block text-xs font-semibold text-ink-muted">Description<textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="mt-1.5 w-full rounded-xl border border-line px-3 py-2.5 text-sm outline-none focus:border-indigo-500" rows={3} placeholder="What does this database support?" /></label><label className="mt-4 block text-xs font-semibold text-ink-muted">Primary engine<select value={form.engine} onChange={(e) => setForm({ ...form, engine: e.target.value })} className="mt-1.5 w-full rounded-xl border border-line bg-elevated px-3 py-2.5 text-sm"><option value="postgres">PostgreSQL</option><option value="mysql">MySQL</option><option value="sqlite">SQLite</option><option value="mongodb">MongoDB</option><option value="redis">Redis</option></select></label><div className="mt-6 flex justify-end gap-2"><button type="button" onClick={onClose} className="rounded-xl px-4 py-2.5 text-sm font-semibold text-ink-muted">Cancel</button><button disabled={busy} className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{busy ? "Creating…" : "Create project"}</button></div></motion.form></motion.div>;
}

/* ── shared downloads ──────────────────────────────────── */
function download(name: string, content: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
}
/* ── Diff & Migrate ────────────────────────────────────── */
type MigrationItem = { id: string; engine: string; upScript: string; downScript: string; risks: string[]; validation: { ok?: boolean; checks: string[] }; scriptHash?: string; createdAt?: string; sourceScanId?: string; targetScanId?: string };
type DiffItem = { changes: { kind: string; entity: string; detail: string; destructive: boolean; risk: string; riskReason: string }[]; added: number; removed: number; modified: number; renames: { detail: string }[] };

function DiffMigrate({ projectId, scans, currentScanId, setMsg }: { projectId: string; scans: ScanRow[]; currentScanId: string; setMsg: (s: string) => void }) {
  const [src, setSrc] = useState(currentScanId);
  const [dst, setDst] = useState("");
  const selectedVersions=useRef({src:currentScanId,dst:""});
  const [diff, setDiff] = useState<DiffItem | null>(null);
  const [impactReview,setImpactReview]=useState<MigrationImpactReview|null>(null);
  const request=useRef(0);
  const [mig, setMig] = useState<MigrationItem | null>(null);
  const [history, setHistory] = useState<MigrationItem[]>([]);
  const [busy, setBusy] = useState(false);
  const loadHistory = useCallback(async () => { if (!projectId) return; const r = await fetch(`/api/v1/migrations?projectId=${projectId}`).then((x) => x.json()).catch(() => ({ migrations: [] })); setHistory(r.migrations ?? []); }, [projectId]);
  useEffect(() => { loadHistory(); }, [loadHistory]);
  useEffect(()=>{
    // A dashboard refresh may race an explicit selector choice. Read the
    // current choice, not a previous render's state, before defaulting it.
    const current=selectedVersions.current;
    const available=(id:string)=>!!id&&scans.some(s=>s.id===id&&(!s.projectId||s.projectId===projectId));
    const nextSource=available(current.src)?current.src:available(currentScanId)?currentScanId:"";
    const nextTarget=available(current.dst)?current.dst:"";
    if(nextSource!==current.src||nextTarget!==current.dst){
      request.current++;selectedVersions.current={src:nextSource,dst:nextTarget};
      setDiff(null);setImpactReview(null);setMig(null);setBusy(false);
      setSrc(nextSource);setDst(nextTarget);
    }
  },[currentScanId,scans,projectId]);
  // Capture comparisons are tied to the selection that initiated the request.
  // Changing either selector or leaving the project invalidates pending
  // responses. A generated/historical migration is not an impact review.
  useEffect(()=>()=>{request.current++;},[]);
  const selection={projectId,sourceScanId:src,targetScanId:dst};
  const selectableScans=scans.filter(s=>!s.projectId||s.projectId===projectId);
  const visibleImpact=validPair()&&impactReviewMatchesSelection(impactReview,selection,scans)?impactReview:null;
  useEffect(()=>{
    if(impactReview&&!impactReviewMatchesSelection(impactReview,{projectId,sourceScanId:src,targetScanId:dst},scans))setImpactReview(null);
  },[impactReview,projectId,src,dst,scans]);
  function changeSelection(side:"source"|"target",value:string){
    request.current++;
    if(side==="source"){selectedVersions.current.src=value;setSrc(value);}else{selectedVersions.current.dst=value;setDst(value);}
    setDiff(null);setImpactReview(null);setMig(null);setBusy(false);
  }
  function validPair(){return !!projectId&&!!src&&!!dst&&src!==dst&&selectableScans.some(s=>s.id===src)&&selectableScans.some(s=>s.id===dst);}
  async function runDiff() {
    if (!validPair()) { setMsg("Pick two different schema versions in this project"); return; }
    const seq=++request.current;
    setBusy(true);setDiff(null);setImpactReview(null);
    if(mig&&(mig.sourceScanId!==src||mig.targetScanId!==dst))setMig(null);
    try{
      const r=await fetch("/api/v1/diffs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(selection)}).then(x=>x.json());
      if(request.current!==seq)return;
      if(r.diff&&r.source?.id===src&&r.target?.id===dst){
        setDiff(r.diff);
        if(impactReviewMatchesSelection(r.impactReview,selection,scans))setImpactReview(r.impactReview);
      }else setMsg(r.error??"Diff response did not match the selected versions");
    }catch{if(request.current===seq)setMsg("Could not compare the selected versions");}
    finally{if(request.current===seq)setBusy(false);}
  }
  async function gen() {
    if (!validPair()) { setMsg("Pick two different schema versions first"); return; }
    const seq=++request.current;
    setBusy(true);
    // Generation remains the existing editable proposal workflow. Do not
    // present Compare evidence as validation of generated or edited scripts.
    setImpactReview(null);
    try{
      const r=await fetch("/api/v1/migrations",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(selection)}).then(x=>x.json());
      if(request.current!==seq)return;
      if(r.migration){setMig(r.migration);setDiff(r.diff??null);setHistory(h=>[r.migration,...h]);setMsg(`Migration ${r.migration.id.slice(0,8)} generated · hash ${r.migration.scriptHash}`);}
      else setMsg(r.error??"Migration failed");
    }catch{if(request.current===seq)setMsg("Could not generate migration");}
    finally{if(request.current===seq)setBusy(false);}
  }
  async function saveEdited() {
    if (!mig) return;
    const seq=++request.current;
    setBusy(true);
    try{
      const r=await fetch("/api/v1/migrations",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({migrationId:mig.id,upScript:mig.upScript,downScript:mig.downScript})}).then(x=>x.json());
      if(request.current!==seq)return;
      if(r.migration){setMig(r.migration);setHistory(h=>h.map(m=>m.id===r.migration.id?r.migration:m));setMsg(`Scripts saved and statically validated · ${r.migration.scriptHash}`);}
      else setMsg(r.error??"Could not save migration");
    }catch{if(request.current===seq)setMsg("Could not save migration");}
    finally{if(request.current===seq)setBusy(false);}
  }
  function openHistory(m:MigrationItem){request.current++;setBusy(false);setDiff(null);setImpactReview(null);setMig(m);}
  const sel = "mt-1.5 w-full rounded-xl border border-line bg-elevated px-3 py-2.5 text-sm outline-none focus:border-indigo-500";
  return <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
    <div className="space-y-4">
      <section className="surface p-5"><h3 className="text-sm font-bold">Compare schema versions</h3><p className="mt-1 text-xs text-ink-muted">Source is your current model; target is the proposed design. Compare includes bounded captured dependency review for matching versions.</p><label className="mt-4 block text-xs font-semibold text-ink-muted">Source<select aria-label="Source" value={src} onChange={(e) => changeSelection("source",e.target.value)} className={sel}><option value="">Select source…</option>{selectableScans.map((s) => <option key={s.id} value={s.id}>{s.storeName??s.engine} · {s.label??s.id.slice(0,8)}{s.version!=null?` · v${s.version}`:""} · {s.status}</option>)}</select></label><label className="mt-3 block text-xs font-semibold text-ink-muted">Target<select aria-label="Target" value={dst} onChange={(e) => changeSelection("target",e.target.value)} className={sel}><option value="">Select target…</option>{selectableScans.map((s) => <option key={s.id} value={s.id}>{s.storeName??s.engine} · {s.label??s.id.slice(0,8)}{s.version!=null?` · v${s.version}`:""} · {s.status}</option>)}</select></label><div className="mt-4 grid grid-cols-2 gap-2"><button disabled={busy} onClick={runDiff} className="rounded-xl border border-line px-3 py-2.5 text-sm font-bold disabled:opacity-40">Compare</button><button disabled={busy} onClick={gen} className="rounded-xl bg-indigo-600 px-3 py-2.5 text-sm font-bold text-white disabled:opacity-40">Generate</button></div>{diff && <div className="mt-4 flex gap-2 text-xs font-bold"><span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-emerald-700 dark:text-emerald-300">+{diff.added} added</span><span className="rounded-full bg-red-500/10 px-2.5 py-1 text-red-700 dark:text-red-300">−{diff.removed}</span><span className="rounded-full bg-amber-500/10 px-2.5 py-1 text-amber-700 dark:text-amber-300">~{diff.modified}</span></div>}</section>
      <section className="surface p-5"><h3 className="text-sm font-bold">Migration history</h3><div className="mt-3 space-y-2">{history.map((m) => <button key={m.id} onClick={() => openHistory(m)} className={`w-full rounded-xl border p-3 text-left ${mig?.id === m.id ? "border-indigo-500/30 bg-indigo-500/10" : "border-line/60 bg-muted"}`}><div className="flex items-center gap-2"><code className="text-xs font-bold">{m.id.slice(0, 8)}</code><span className="text-[10px] uppercase text-ink-muted">{m.engine}</span><span className={`ml-auto h-2 w-2 rounded-full ${m.validation?.ok ? "bg-emerald-500" : "bg-amber-500"}`} /></div><div className="mt-1 font-mono text-[10px] text-ink-muted">{m.scriptHash} · {m.risks.length} risks</div></button>)}{history.length === 0 && <p className="text-xs text-ink-muted">Generated migrations will appear here.</p>}</div></section>
    </div>
    <section className="min-w-0 surface p-5">
      {!diff && !mig ? <EmptyState title="Nothing to compare yet" hint="Import two schema versions, select them on the left, then compare or generate a reviewed migration." /> : <>
        {diff && <div className="max-h-[360px] space-y-2 overflow-auto pr-1">{diff.renames.map((r, i) => <div key={i} className="rounded-xl border border-purple-500/30 bg-purple-500/10 p-3 text-xs text-purple-700 dark:text-purple-300"><b>Rename candidate:</b> {r.detail}</div>)}{diff.changes.map((c, i) => <div key={i} className={`rounded-xl border p-3 text-xs ${c.destructive ? "border-red-500/30 bg-red-500/10" : "border-line/60 bg-muted"}`}><span className={`mr-2 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${c.destructive ? "bg-red-600 text-white" : "bg-slate-700 text-white"}`}>{c.kind.replaceAll("_", " ")}</span><code>{c.detail}</code><div className="mt-1.5 text-[11px] text-ink-muted"><b className="capitalize">{c.risk} risk</b> · {c.riskReason}</div></div>)}{diff.changes.length === 0 && diff.renames.length === 0 && <p className="text-sm text-emerald-700 dark:text-emerald-300">Schemas are identical.</p>}</div>}
        {visibleImpact?<MigrationImpactView key={`${projectId}:${src}:${dst}`} review={visibleImpact}/>:diff&&<p className="mt-4 rounded-xl border border-line bg-muted/30 p-3 text-xs leading-5 text-ink-muted">Use Compare to review captured dependencies separately from migration generation and static script validation.</p>}
        {mig && <div className="mt-5 border-t border-line/60 pt-5"><div className="flex flex-wrap items-center gap-2"><h4 className="text-sm font-bold">Migration <code className="text-xs text-ink-muted">{mig.id.slice(0, 8)}</code></h4><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${mig.validation?.ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/10 text-amber-700 dark:text-amber-300"}`}>{mig.validation?.ok ? "Static checks passed" : "Review validation"}</span><button disabled={busy} onClick={saveEdited} className="ml-auto rounded-lg bg-ink px-3 py-1.5 text-xs font-bold text-canvas disabled:opacity-40">Save & revalidate</button></div>{mig.risks.length > 0 && <details className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300"><summary className="cursor-pointer font-bold">{mig.risks.length} risk warnings</summary><ul className="mt-2 list-disc space-y-1 pl-4">{mig.risks.map((r, i) => <li key={i}>{r}</li>)}</ul></details>}<div className="mt-3 grid gap-1.5">{(mig.validation?.checks ?? []).map((c) => <div key={c} className="flex items-center gap-2 text-[11px] text-ink-muted"><span className={`h-1.5 w-1.5 rounded-full ${c.startsWith("ERROR") ? "bg-red-500" : "bg-emerald-500"}`} />{c}</div>)}</div><ScriptBlock title="UP migration" code={mig.upScript} name={`${mig.engine}-migration-up.${mig.engine === "mongodb" ? "js" : "sql"}`} onChange={(code) => setMig({ ...mig, upScript: code })} /><ScriptBlock title="DOWN / rollback" code={mig.downScript} name={`${mig.engine}-migration-down.${mig.engine === "mongodb" ? "js" : "sql"}`} onChange={(code) => setMig({ ...mig, downScript: code })} /><p className="mt-3 rounded-xl bg-amber-500/10 p-3 text-[11px] leading-5 text-amber-700 dark:text-amber-300"><b>Human approval required.</b> Scripts are editable proposals. Static validation does not execute SQL; run against a disposable staging copy and verify data preservation before production.</p></div>}
      </>}
    </section>
  </div>;
}
function ScriptBlock({ title, code, name, onChange }: { title: string; code: string; name: string; onChange: (code: string) => void }) {
  return <div className="mt-4"><div className="flex items-center gap-2"><b className="text-xs">{title}</b><button onClick={() => download(name, code, "text/plain")} className="rounded-md bg-muted px-2 py-1 text-[10px] font-bold">Download</button><button onClick={() => navigator.clipboard?.writeText(code)} className="rounded-md bg-muted px-2 py-1 text-[10px] font-bold">Copy</button><span className="ml-auto text-[10px] text-ink-muted">Editable</span></div><textarea value={code} onChange={(e) => onChange(e.target.value)} spellCheck={false} className="scroll-thin mt-2 h-[300px] w-full resize-y rounded-xl bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-emerald-200 outline-none" /></div>;
}

function EmptyState({ title, hint }: { title: string; hint: string }) {
  return <div className="surface p-10 text-center ring-1 ring-line"><h3 className="text-lg font-bold">{title}</h3><p className="mx-auto mt-1 max-w-md text-sm text-ink-muted">{hint}</p></div>;
}