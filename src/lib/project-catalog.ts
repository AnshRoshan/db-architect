import type { DashData, StoreCard } from "@/components/views/dashboard-view";
import type { ScanRow } from "@/components/views/types";
import { captureKey, matchCaptureDetail } from "./workspace-scope";

export const MAX_STORES = 8;
export const PAGE_SIZE = 50;
const MAX_ROWS = 2500, MAX_ENTITIES = 2500, MAX_DEPTH = 12;
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 1024;
const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export type StorePlan = { store: Pick<StoreCard,"id"|"name"|"engine"|"role">; row: ScanRow | null; key: string | null; newerAttempt: boolean; engineChanged: boolean };
export type CatalogTarget = { storeId: string; scanId: string; key: string; entityId: string };
export type CatalogEntry = { target: CatalogTarget; key: string; name: string; field: string[]; type: string; kind: string };
export type CatalogResult = { status: "available" | "missing" | "unavailable"; truncated: boolean; entries: CatalogEntry[] };
const empty = (status: CatalogResult["status"]): CatalogResult => ({ status, entries: [], truncated: false });

/** Input is the dashboard already validated by useWorkspaceScope. Reconfirm the
 * store card's latest usable capture rather than guessing from names or order. */
export function storePlans(projectId: string, dash: DashData): StorePlan[] {
  if (!projectId || dash.project?.id !== projectId) return [];
  const scans = dash.recentScans ?? [];
  return (dash.stores ?? []).map(({id,name,engine,role,scanId,captureEngine}) => {
    const own = scans.filter(s => s.dataStoreId === id && s.projectId === projectId);
    const row = own.find(s => captureKey(projectId,s)) ?? null;
    const usable = row && row.id === scanId && row.storeEngine === engine && (captureEngine === undefined || captureEngine === row.engine) ? row : null;
    return { store: {id,name,engine,role}, row: usable, key: captureKey(projectId,usable), newerAttempt: !!usable && own[0].id !== usable.id,
      engineChanged: !!usable && usable.engine !== engine };
  });
}

/** Store only allowlisted fields. Never copy the raw capture or unstructured text
 * (samples, comments, default expressions, warnings, findings or metadata).
 * Entity identities must be unique over the whole capture before navigation. */
export function projectCatalog(projectId: string, plan: StorePlan, payload: unknown): CatalogResult {
  if (!plan.row || !plan.key) return empty("missing");
  const detail = matchCaptureDetail(payload, projectId, plan.row);
  if (!detail?.version || plan.key !== captureKey(projectId,plan.row)) return empty("unavailable");
  const entities = detail.version.model.entities;
  if (entities.length > MAX_ENTITIES) return { ...empty("unavailable"), truncated: true };
  const ids = new Set<string>();
  for (const e of entities) {
    if (!record(e) || !text(e.id) || ids.has(e.id) || !text(e.name) || !text(e.kind) || !Array.isArray(e.fields)) return empty("unavailable");
    ids.add(e.id);
  }
  const entries: CatalogEntry[] = [];
  let truncated = false;
  for (const e of entities) {
    if (entries.length === MAX_ROWS) { truncated = true; break; }
    const target = {storeId:plan.store.id,scanId:plan.row.id,key:plan.key,entityId:e.id};
    const add = (field: string[], type: string) => entries.push({target, key: JSON.stringify([plan.key,e.id,field]), name:e.name, kind:e.kind, field, type});
    add([], e.kind);
    const walk = (fields: unknown[], path: string[]): boolean => {
      if (fields.length && path.length >= MAX_DEPTH) { truncated = true; return true; }
      const names = new Set<string>();
      for (const f of fields) {
        if (entries.length === MAX_ROWS) { truncated = true; return true; }
        if (!record(f) || !text(f.name) || names.has(f.name) || !text(f.type) || (f.nested != null && !Array.isArray(f.nested))) return false;
        names.add(f.name);
        const next = [...path,f.name]; add(next,f.type);
        if (Array.isArray(f.nested) && !walk(f.nested,next)) return false;
      }
      return true;
    };
    if (!walk(e.fields,[])) return empty("unavailable");
  }
  return {status:"available",entries,truncated};
}

type Read = (row: ScanRow, signal: AbortSignal) => Promise<unknown>;
export async function loadCatalog(projectId: string, plans: StorePlan[], signal: AbortSignal, read: Read): Promise<ReadonlyMap<string,CatalogResult>> {
  const results = new Map<string,CatalogResult>();
  if (plans.length > MAX_STORES || new Set(plans.map(p=>p.store.id)).size !== plans.length) return results;
  let next = 0;
  const worker = async () => {
    while (!signal.aborted && next < plans.length) {
      const plan = plans[next++];
      let result = empty("missing");
      if (plan.row && plan.key === captureKey(projectId,plan.row) && plan.row.dataStoreId === plan.store.id) {
        try { result = projectCatalog(projectId,plan,await read(plan.row,signal)); }
        catch { result = empty("unavailable"); }
      }
      if (!signal.aborted) results.set(plan.store.id,result);
    }
  };
  await Promise.all(Array.from({length:Math.min(3,plans.length)},worker));
  return signal.aborted ? new Map() : results;
}

export function searchCatalog(entries: CatalogEntry[], query: string, exact: boolean, fields: boolean, kind: string) {
  const q = query.trim();
  return entries.filter(e => {
    if (!!e.field.length !== fields || (kind && e.kind !== kind)) return false;
    const name=[e.name,...e.field].join(".");
    return !q || (exact ? name === q || e.type === q : (name.toLowerCase().includes(q.toLowerCase()) || e.type.toLowerCase().includes(q.toLowerCase())));
  }).sort((a,b)=>a.name < b.name ? -1 : a.name > b.name ? 1 : a.key<b.key ? -1 : a.key>b.key ? 1 : 0);
}
