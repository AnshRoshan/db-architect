"use client";

import { motion } from "framer-motion";
import { ChevronDown, ChevronRight, Command, Database, Menu, Plus, RefreshCw, Search } from "lucide-react";
import ThemeToggle from "@/components/theme-toggle";
import { engineLabel } from "@/lib/engines";
import type { CaptureState } from "@/lib/workspace-scope";
import type { ScanRow } from "@/components/views/types";

export interface ProjectOption { id: string; name: string; role?: string; organizationName?: string }

/** Group by exact datastore ID. Equal display names may be different stores. */
export function groupByStore(scans: ScanRow[]): { key: string | null; label: string; items: ScanRow[] }[] {
  const groups = new Map<string | null, { key: string | null; label: string; items: ScanRow[] }>();
  for (const scan of scans) {
    const key = scan.dataStoreId ?? null;
    const group = groups.get(key) ?? { key, label: scan.storeName ?? (key ? "Captured datastore" : "Unattached designs"), items: [] };
    group.items.push(scan); groups.set(key, group);
  }
  const labels = new Map<string, number>();
  for (const { label } of groups.values()) labels.set(label, (labels.get(label) ?? 0) + 1);
  return [...groups.values()].map(group => ({ ...group,
    label: (labels.get(group.label) ?? 0) > 1 ? `${group.label} · ${group.key ? `${engineLabel(group.items[0].storeEngine ?? group.items[0].engine)} ${group.key}` : "unattached"}` : group.label }));
}
const projectLabel = (p: ProjectOption, projects: ProjectOption[]) => projects.filter(other => other.name === p.name).length > 1
  ? `${p.name} · ${p.organizationName ? `${p.organizationName} · ` : ""}${p.id}` : p.name;
const statusLabel: Record<CaptureState, string> = { ready: "Captured", partial: "Partial capture", empty: "No usable capture", failed: "Capture failed / cancelled", missing: "Capture unavailable", loading: "Loading capture", error: "Capture unavailable", refreshing: "Refreshing", stale: "Refresh failed · last loaded" };
const field = "w-full min-w-0 appearance-none truncate rounded-lg border border-line bg-elevated py-2 pl-2.5 pr-7 text-xs text-ink outline-none hover:border-indigo-400/50 focus-visible:ring-2 focus-visible:ring-indigo-500/60 disabled:opacity-60";

export default function TopBar({ project, projects, onProjectChange, scans, choice, selected, captureState, onScanChange, onMenu, onAddSchema, onOpenPalette, onNewProject, onRefresh, view, canWrite }: {
  project?: ProjectOption; projects: ProjectOption[]; onProjectChange: (id: string) => void;
  scans: ScanRow[]; choice: string; selected: ScanRow | null; captureState: CaptureState; onScanChange: (id: string) => void;
  onMenu: () => void; onAddSchema: () => void; onOpenPalette: () => void; onNewProject: () => void; onRefresh: () => void; view: string; canWrite: boolean;
}) {
  const groups = groupByStore(scans);
  const selectedStore = selected ? selected.storeName ?? (selected.dataStoreId ? "Captured datastore" : "Unattached designs") : undefined;
  const selectionText = selected ? `${selectedStore ?? "Captured datastore"} · captured ${engineLabel(selected.engine)}${selected.storeEngine && selected.storeEngine !== selected.engine ? ` (store now ${engineLabel(selected.storeEngine)})` : ""}${selected.version ? ` · v${selected.version}` : ""}${selected.label ? ` · ${selected.label}` : ""}` : "No selected capture";
  return (
    <header className="glass sticky top-0 z-30 border-b border-line">
      <div className="flex min-h-[62px] flex-wrap items-center gap-2 px-3 py-2 sm:gap-3 sm:px-5 lg:flex-nowrap">
        <button onClick={onMenu} className="shrink-0 rounded-lg p-2 text-ink-muted hover:bg-muted lg:hidden" aria-label="Open navigation"><Menu size={19} /></button>
        <div className="flex min-w-0 flex-1 items-center gap-2 lg:hidden">
          <Database size={15} className="shrink-0 text-indigo-500" /><span className="truncate text-sm font-semibold">{view}</span>
        </div>
        {/* One accessible pair of native selectors at every width. On small
            screens move the controls to their own two-column row, not offscreen. */}
        <div className="order-last grid w-full min-w-0 grid-cols-2 items-center gap-2 lg:order-none lg:flex lg:flex-1">
          <span className="hidden max-w-[115px] truncate text-xs text-ink-muted xl:block">{project?.organizationName ?? "Workspace"}</span>
          <ChevronRight size={12} className="hidden shrink-0 text-ink-muted/60 xl:block" />
          <div className="relative min-w-0 lg:w-[160px] xl:w-[185px]">
            <select value={project?.id ?? ""} onChange={(e) => onProjectChange(e.target.value)} aria-label="Select project" disabled={!projects.length} className={field}>
              {!project && <option value="">{projects.length ? "Select project" : "No projects"}</option>}
              {projects.map(p => <option key={p.id} value={p.id}>{projectLabel(p, projects)}</option>)}
            </select>
            <ChevronDown size={12} className="pointer-events-none absolute right-2 top-3 text-ink-muted" />
          </div>
          <ChevronRight size={12} className="hidden shrink-0 text-ink-muted/60 lg:block" />
          <motion.span key={view} initial={{ opacity: 0, x: -4 }} animate={{ opacity: 1, x: 0 }} className="hidden min-w-0 truncate text-xs font-semibold text-ink lg:block">{view}</motion.span>
          <div className="relative min-w-0 lg:ml-auto lg:w-[195px] xl:w-[260px]">
            <select value={choice} onChange={(e) => onScanChange(e.target.value)} aria-label="Select schema version" disabled={!project} className={field}>
              <option value="">Latest capture in project</option>
              {choice && !scans.some(s => s.id === choice) && <option value={choice}>Selected capture unavailable</option>}
              {groups.map(group => <optgroup key={group.key ?? "unattached"} label={group.label}>{group.items.map(s => <option key={s.id} value={s.id}>{s.version ? `v${s.version} · ` : ""}{s.label ?? `${engineLabel(s.engine)} · ${s.id.slice(0, 8)}`}{s.storeEngine && s.storeEngine !== s.engine ? ` · captured ${engineLabel(s.engine)}` : ""}{s.status !== "completed" ? ` · ${s.status}` : ""}</option>)}</optgroup>)}
            </select>
            <ChevronDown size={12} className="pointer-events-none absolute right-2 top-3 text-ink-muted" />
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button onClick={onOpenPalette} className="flex items-center gap-2 rounded-lg border border-line bg-elevated px-2.5 py-2 text-xs text-ink-muted transition hover:border-indigo-400/50 hover:text-ink" aria-label="Open command palette">
            <Search size={14} /><span className="hidden 2xl:inline">Jump to…</span><kbd className="hidden items-center gap-0.5 rounded border border-line bg-muted px-1 py-0.5 font-mono text-[10px] xl:flex"><Command size={9} />K</kbd>
          </button>
          <button type="button" onClick={onRefresh} disabled={!project} className="rounded-lg border border-line p-2 text-ink-muted transition hover:text-ink disabled:opacity-50" aria-label="Refresh project and capture" title="Refresh project and capture"><RefreshCw size={14} /></button>
          <ThemeToggle compact />
          <button onClick={onNewProject} className="hidden rounded-lg border border-line p-2 text-ink-muted transition hover:text-ink xl:block" title="New project" aria-label="New project"><Plus size={15} /></button>
          {canWrite && <button onClick={onAddSchema} className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-2 text-xs font-bold text-white shadow-sm shadow-indigo-600/20 transition hover:bg-indigo-500" aria-label="Add schema"><Plus size={14} /><span className="hidden xl:inline">Add schema</span></button>}
        </div>
      </div>
      {project && <div aria-label="Workspace capture scope" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line/60 px-3 py-1.5 text-[11px] text-ink-muted sm:px-5">
        <span className="capitalize">{project.role ?? "member"}</span>{projects.some(p => p.id !== project.id && p.name === project.name) && <span className="font-mono text-[10px]" title={project.id}>project {project.id.slice(0, 8)}</span>}<span className="font-medium text-ink">{choice ? "Pinned" : "Latest"}</span>
        <span className="min-w-0 break-words" title={selectionText}>{selectionText}</span>
        {selected?.dataStoreId && <span className="font-mono text-[10px]" title={selected.dataStoreId}>store {selected.dataStoreId.slice(0, 8)}</span>}{selected && <span className="font-mono text-[10px]" title={selected.id}>scan {selected.id.slice(0, 8)}</span>}
        <span role="status" className={`font-semibold ${["error", "failed", "missing", "stale", "partial"].includes(captureState) ? "text-amber-700 dark:text-amber-300" : "text-ink-muted"}`}>{statusLabel[captureState]}{selected?.status === "partial" && captureState !== "partial" ? " · partial capture" : ""}</span>
      </div>}
    </header>
  );
}
