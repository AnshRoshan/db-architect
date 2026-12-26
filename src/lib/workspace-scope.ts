import type { StoredLayout } from "@/components/diagram-studio";
import type { DashData } from "@/components/views/dashboard-view";
import type { FindingRow, ModelT, ScanRow } from "@/components/views/types";
import type { CaptureManifest } from "./capture-manifest-contract";

export type ProjectItem = { id: string; name: string; description?: string; role?: string; organizationName?: string };
export type CaptureDetail = {
  scan: ScanRow;
  version: { model: ModelT; label?: string | null; version: number; id: string; scanId: string; projectId: string; engine?: string } | null;
  store?: { id: string; name: string; engine?: string } | null;
  /** Additive scope-bound receipt; legacy responses may omit it. */
  captureManifest?: CaptureManifest;
  findings: FindingRow[];
  layout: { svg?: string; layout?: StoredLayout } | null;
};
export type CaptureChoice = string; // "" means follow the project's latest usable capture; otherwise an exact scan ID.
export type Selection = { projectId: string; choice: CaptureChoice };
export type CaptureState = "loading" | "ready" | "partial" | "empty" | "failed" | "missing" | "error" | "refreshing" | "stale";
const id = (v: unknown): v is string => typeof v === "string" && !!v;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The API returns scan attempts, including failed attempts. Only an exact,
 * uniquely identified completed/partial capture is usable as evidence. */
export function usableCapture(row: ScanRow): boolean {
  return ["completed", "partial"].includes(row.status) && id(row.versionId) &&
    Number.isInteger(row.version) && Number(row.version) > 0 &&
    (row.dataStoreId === null ? row.storeEngine === null : id(row.dataStoreId) && id(row.storeEngine));
}
export function captureKey(projectId: string, row: ScanRow | null): string | null {
  return row && row.projectId === projectId && usableCapture(row)
    ? JSON.stringify([projectId, row.dataStoreId, row.id, row.versionId, row.version, row.engine, row.status, row.storeEngine]) : null;
}
export function selectedRow(dash: DashData | null, choice: CaptureChoice): ScanRow | null {
  if (!dash) return null;
  const scanId = choice || dash.latestScanId;
  if (!scanId) return null;
  const matches = (dash.recentScans ?? []).filter(s => s.id === scanId);
  return matches.length === 1 ? matches[0] : null;
}

/** Reject ambiguous or cross-project catalogue rows rather than attempting to
 * guess their intended owner. Display names are never selection keys. */
export function validateDashboard(value: unknown, projectId: string): DashData | null {
  if (!object(value) || !object(value.project) || value.project.id !== projectId ||
    !Array.isArray(value.recentScans) || !Array.isArray(value.stores) || !object(value.stats)) return null;
  const scanIds = new Set<string>(), versionIds = new Set<string>(), stores = new Map<string, string>();
  for (const store of value.stores) {
    if (!object(store) || !id(store.id) || typeof store.name !== "string" || typeof store.engine !== "string" || stores.has(store.id)) return null;
    stores.set(store.id, store.engine);
  }
  for (const scan of value.recentScans) {
    if (!object(scan) || !id(scan.id) || scan.projectId !== projectId || typeof scan.engine !== "string" ||
      typeof scan.status !== "string" || scanIds.has(scan.id) ||
      !(scan.dataStoreId === null ? scan.storeEngine === null : id(scan.dataStoreId) && id(scan.storeEngine) && stores.get(scan.dataStoreId) === scan.storeEngine)) return null;
    scanIds.add(scan.id);
    if (scan.versionId != null) {
      if (!id(scan.versionId) || versionIds.has(scan.versionId) || !Number.isInteger(scan.version) || Number(scan.version) < 1) return null;
      versionIds.add(scan.versionId);
    }
  }
  if (value.latestScanId !== null && (!id(value.latestScanId) || !scanIds.has(value.latestScanId))) return null;
  const dash = value as unknown as DashData;
  if ((dash.recentScans?.find(usableCapture)?.id ?? null) !== dash.latestScanId) return null;
  return dash;
}

/** Verify the returned detail against *all* catalogue identities, not just the
 * requested scan URL. A store's current engine may legitimately differ from a
 * historical capture, so verify that mutable metadata against the catalogue
 * separately from the immutable scan/version/model engine. Legacy unattached
 * captures explicitly have null stores. */
export function matchCaptureDetail(value: unknown, projectId: string, row: ScanRow): CaptureDetail | null {
  if (!captureKey(projectId, row) || !object(value) || !object(value.scan) || !object(value.version) || !object(value.version.model) || !Array.isArray(value.findings)) return null;
  const scan = value.scan, version = value.version;
  const model = version.model;
  if (!object(model)) return null;
  if (scan.id !== row.id || scan.projectId !== projectId || scan.dataStoreId !== row.dataStoreId || scan.engine !== row.engine || scan.status !== row.status ||
    version.id !== row.versionId || version.scanId !== row.id || version.projectId !== projectId || version.version !== row.version ||
    version.engine !== row.engine || model.engine !== row.engine || !Array.isArray(model.entities) || !Array.isArray(model.namespaces) || !Array.isArray(model.relationships)) return null;
  if (row.dataStoreId === null ? value.store !== null : !object(value.store) || value.store.id !== row.dataStoreId || value.store.engine !== row.storeEngine) return null;
  if (value.findings.some(f => !object(f) || f.scanId !== row.id)) return null;
  return value as unknown as CaptureDetail;
}
export function validateProjects(value: unknown): ProjectItem[] | null {
  if (!object(value) || !Array.isArray(value.projects)) return null;
  const ids = new Set<string>();
  for (const p of value.projects) {
    if (!object(p) || !id(p.id) || typeof p.name !== "string" || ids.has(p.id)) return null;
    ids.add(p.id);
  }
  return value.projects as ProjectItem[];
}
