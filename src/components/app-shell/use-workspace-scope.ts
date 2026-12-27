"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { DashData } from "@/components/views/dashboard-view";
import type { ScanRow } from "@/components/views/types";
import { captureKey, matchCaptureDetail, selectedRow, usableCapture, validateDashboard, validateProjects, type CaptureChoice, type CaptureDetail, type CaptureState, type ProjectItem, type Selection } from "@/lib/workspace-scope";

type Phase = "idle" | "loading" | "ready" | "refreshing" | "stale" | "error";
type Resource<T> = { key: string; phase: Phase; data: T | null };
type State = { userId: string | null; projectGeneration: number; choiceGeneration: number; projects: Resource<ProjectItem[]>; selection: Selection; dashboard: Resource<DashData>; detail: Resource<CaptureDetail> };
const resource = <T,>(key = ""): Resource<T> => ({ key, phase: "idle", data: null });
const initial = (userId: string | null = null, generation = 0): State => ({ userId, projectGeneration: generation, choiceGeneration: generation, projects: resource(), selection: { projectId: "", choice: "" }, dashboard: resource(), detail: resource() });
const rowFor = (s: State) => selectedRow(s.dashboard.data, s.selection.choice);
const keyFor = (s: State) => captureKey(s.selection.projectId, rowFor(s));
const refresh = <T,>(old: Resource<T>, key: string): Resource<T> => old.key === key && old.data
  ? { ...old, phase: "refreshing" } : { key, phase: "loading", data: null };
const failed = <T,>(old: Resource<T>, key: string, mayKeep: boolean): Resource<T> => old.key === key && old.data && mayKeep
  ? { ...old, phase: "stale" } : { key, phase: "error", data: null };
async function getJson(path: string): Promise<{ value: unknown; transient: boolean }> {
  try {
    const r = await fetch(path, { cache: "no-store" });
    if (!r.ok) return { value: null, transient: r.status >= 500 };
    return { value: await r.json(), transient: false };
  } catch { return { value: null, transient: true }; }
}

/** One synchronously updated selection and monotonic request generations.
 * A response is accepted only for the latest request and exact current tuple,
 * including A→B→A switches. Same-scope refresh retains the immutable snapshot
 * with a refresh/stale label instead of remounting valid offline workbenches. */
export function useWorkspaceScope(userId: string | null) {
  const [state, setState] = useState<State>(() => initial());
  const current = useRef(state);
  const requests = useRef({ projects: 0, dashboard: 0, detail: 0 });
  const commit = useCallback((next: State) => { current.current = next; setState(next); }, []);
  const invalidate = useCallback(() => { requests.current.projects++; requests.current.dashboard++; requests.current.detail++; }, []);
  const reset = useCallback(() => { invalidate(); commit(initial(null, current.current.projectGeneration + 1)); }, [commit, invalidate]);

  const loadDetail = useCallback(async (row: ScanRow, projectId: string) => {
    const key = captureKey(projectId, row);
    if (!key || !userId || current.current.userId !== userId || keyFor(current.current) !== key) return;
    const seq = ++requests.current.detail;
    commit({ ...current.current, detail: refresh(current.current.detail, key) });
    const { value, transient } = await getJson(`/api/v1/scans/${encodeURIComponent(row.id)}`);
    if (seq !== requests.current.detail || current.current.userId !== userId || keyFor(current.current) !== key) return;
    const data = matchCaptureDetail(value, projectId, row);
    commit({ ...current.current, detail: data ? { key, phase: "ready", data } : failed(current.current.detail, key, transient) });
  }, [commit, userId]);

  const loadDash = useCallback(async (projectId: string) => {
    if (!userId || current.current.userId !== userId || current.current.selection.projectId !== projectId || !projectId) return;
    const seq = ++requests.current.dashboard;
    commit({ ...current.current, dashboard: refresh(current.current.dashboard, projectId) });
    const { value, transient } = await getJson(`/api/v1/dashboard?projectId=${encodeURIComponent(projectId)}`);
    if (seq !== requests.current.dashboard || current.current.userId !== userId || current.current.selection.projectId !== projectId) return;
    const data = validateDashboard(value, projectId);
    const old = current.current;
    const next = { ...old, dashboard: data ? { key: projectId, phase: "ready" as const, data } : failed(old.dashboard, projectId, transient) };
    if (keyFor(next) !== keyFor(old)) { requests.current.detail++; next.detail = resource(); }
    commit(next);
    const row = rowFor(next);
    if (data && row && usableCapture(row)) void loadDetail(row, projectId);
  }, [commit, loadDetail, userId]);

  const selectProject = useCallback((projectId: string) => {
    const old = current.current;
    if (!userId || old.userId !== userId || !old.projects.data?.some(p => p.id === projectId)) return false;
    if (old.selection.projectId === projectId) return true;
    requests.current.dashboard++; requests.current.detail++;
    commit({ ...old, projectGeneration: old.projectGeneration + 1, choiceGeneration: old.choiceGeneration + 1, selection: { projectId, choice: "" }, dashboard: resource(projectId), detail: resource() });
    void loadDash(projectId);
    return true;
  }, [commit, loadDash, userId]);

  const loadProjects = useCallback(async () => {
    if (!userId || current.current.userId !== userId) return;
    const seq = ++requests.current.projects;
    commit({ ...current.current, projects: refresh(current.current.projects, userId) });
    const { value, transient } = await getJson("/api/v1/projects");
    if (seq !== requests.current.projects || current.current.userId !== userId) return;
    const projects = validateProjects(value);
    const old = current.current;
    const next = { ...old, projects: projects ? { key: userId, phase: "ready" as const, data: projects } : failed(old.projects, userId, transient) };
    if (!next.projects.data?.some(p => p.id === old.selection.projectId)) {
      requests.current.dashboard++; requests.current.detail++;
      next.projectGeneration++; next.choiceGeneration++; next.selection = { projectId: "", choice: "" }; next.dashboard = resource(); next.detail = resource();
    }
    commit(next);
    if (!next.selection.projectId && next.projects.data?.length) selectProject(next.projects.data[0].id);
  }, [commit, selectProject, userId]);

  useEffect(() => {
    invalidate(); commit(initial(userId, current.current.projectGeneration + 1));
    if (userId) void loadProjects();
    return invalidate;
  }, [commit, invalidate, loadProjects, userId]);

  // Expose only the state belonging to the authenticated identity in this
  // render. A logout or identity change cannot reveal the previous catalogue.
  const shown = state.userId === userId ? state : initial(userId);
  const projectId = shown.selection.projectId;
  const projectGeneration = shown.projectGeneration, choiceGeneration = shown.choiceGeneration;
  const isCurrentProject = useCallback(() => !!userId && current.current.userId === userId && current.current.selection.projectId === projectId && current.current.projectGeneration === projectGeneration, [projectGeneration, projectId, userId]);
  const isCurrentDashboard = useCallback((snapshot: DashData) => isCurrentProject() && current.current.projects.phase === "ready" &&
    current.current.dashboard.phase === "ready" && current.current.dashboard.data === snapshot, [isCurrentProject]);
  const isCurrentCapture = useCallback((key: string | null) => !!key && isCurrentProject() && keyFor(current.current) === key && current.current.detail.key === key && !!current.current.detail.data, [isCurrentProject]);
  const selectCapture = useCallback((choice: CaptureChoice) => {
    if (!isCurrentProject() || !projectId || current.current.choiceGeneration !== choiceGeneration) return false;
    const old = current.current;
    if (old.selection.choice === choice) return true;
    const next = { ...old, choiceGeneration: old.choiceGeneration + 1, selection: { projectId, choice } };
    const oldKey = keyFor(old), newKey = keyFor(next);
    if (oldKey !== newKey) { requests.current.detail++; next.detail = resource(); }
    commit(next);
    const row = rowFor(next);
    if (newKey && row && (oldKey !== newKey || !next.detail.data)) void loadDetail(row, projectId);
    return true;
  }, [choiceGeneration, commit, isCurrentProject, loadDetail, projectId]);
  const addProject = useCallback((project: ProjectItem) => {
    if (!userId || current.current.userId !== userId || !project.id || !project.name) return false;
    // A delayed list response must not erase a newly created project.
    requests.current.projects++;
    const projects = [...(current.current.projects.data ?? []).filter(p => p.id !== project.id), project];
    commit({ ...current.current, projects: { key: userId, phase: "ready", data: projects } });
    return selectProject(project.id);
  }, [commit, selectProject, userId]);
  const reload = useCallback(() => { if (isCurrentProject()) void loadDash(projectId); }, [isCurrentProject, loadDash, projectId]);
  const projects = shown.projects.data ?? [];
  const project = projects.find(p => p.id === projectId);
  const dash = project && shown.dashboard.key === projectId ? shown.dashboard.data : null;
  const row = dash ? selectedRow(dash, shown.selection.choice) : null;
  const key = captureKey(projectId, row);
  const detail = key && shown.detail.key === key ? shown.detail.data : null;
  let captureState: CaptureState;
  if (!project || !dash) captureState = shown.dashboard.phase === "error" || shown.projects.phase === "error" ? "error" : project ? "loading" : "empty";
  else if (!row) captureState = shown.dashboard.phase === "loading" || shown.dashboard.phase === "refreshing" ? "loading" : shown.selection.choice ? "missing" : "empty";
  else if (!usableCapture(row)) captureState = row.status === "failed" || row.status === "cancelled" ? "failed" : row.status === "completed" || row.status === "partial" ? "missing" : "loading";
  else if (shown.dashboard.phase === "stale" && detail) captureState = "stale";
  else if (shown.detail.key !== key || shown.detail.phase === "loading" || shown.detail.phase === "idle") captureState = "loading";
  else if (shown.detail.phase === "error") captureState = "error";
  else if (shown.detail.phase === "stale") captureState = "stale";
  else if (shown.detail.phase === "refreshing" || shown.dashboard.phase === "refreshing") captureState = "refreshing";
  else captureState = row.status === "partial" ? "partial" : "ready";

  return { projects, project, projectId, projectsPhase: shown.projects.phase, dashboardPhase: shown.dashboard.phase, dash, scans: dash?.recentScans ?? [], choice: shown.selection.choice, row, detail,
    scanId: detail?.scan.id ?? "", captureState, captureKey: key, selectProject, selectCapture, addProject, reload, loadProjects, reset, isCurrentProject, isCurrentCapture, isCurrentDashboard };
}
