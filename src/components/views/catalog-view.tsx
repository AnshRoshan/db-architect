"use client";
import { useEffect, useMemo, useState } from "react";
import type { DashData } from "./dashboard-view";
import { loadCatalog, MAX_STORES, PAGE_SIZE, searchCatalog, storePlans, type CatalogResult, type CatalogTarget } from "@/lib/project-catalog";

const control = "w-full rounded-lg border border-line bg-elevated px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-indigo-500";
const button = "rounded-lg border border-line bg-elevated px-3 py-2 text-xs font-semibold text-ink focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:opacity-50";

export default function CatalogView({projectId, dashboard, initialStore, onOpen}: {
  projectId: string; dashboard: DashData; initialStore: string | null; onOpen: (target: CatalogTarget) => void;
}) {
  const plans = useMemo(() => storePlans(projectId,dashboard), [projectId,dashboard]);
  // Store names may repeat after a rename. Show the exact identity when the
  // display label would otherwise be ambiguous, including in accessible names.
  const nameCounts = useMemo(() => {
    const counts = new Map<string,number>();
    for(const {store} of plans){const name=store.name.toLowerCase();counts.set(name,(counts.get(name)??0)+1);}
    return counts;
  },[plans]);
  const storeLabel = (store:{name:string;id:string}) => (nameCounts.get(store.name.toLowerCase())??0)>1 ? `${store.name} · store ${store.id}` : store.name;
  const [selection,setSelection] = useState<string[]>(() => initialStore && plans.some(p=>p.store.id===initialStore) ? [initialStore] : []);
  const selected = useMemo(() => plans.filter(p=>selection.includes(p.store.id)),[plans,selection]);
  const [loaded,setLoaded] = useState<{selection: typeof selected; results: ReadonlyMap<string,CatalogResult>} | null>(null);
  const [query,setQuery] = useState(""), [exact,setExact] = useState(false), [fields,setFields] = useState(false);
  const [engine,setEngine] = useState(""), [role,setRole] = useState(""), [kind,setKind] = useState(""), [page,setPage] = useState(0);
  const results = loaded?.selection === selected ? loaded.results : null;
  useEffect(() => {
    const controller = new AbortController();
    void loadCatalog(projectId,selected,controller.signal,async (row,signal) => {
      const r = await fetch("/api/v1/scans/"+encodeURIComponent(row.id),{cache:"no-store",redirect:"error",signal});
      if (!r.ok) throw new Error("Capture unavailable");
      return r.json();
    }).then(data => { if (!controller.signal.aborted) setLoaded({selection:selected,results:data}); });
    return () => controller.abort();
  },[projectId,selected]);
  const all = useMemo(()=>selected.flatMap(p=>results?.get(p.store.id)?.entries??[]),[selected,results]);
  const byId = useMemo(()=>new Map(selected.map(p=>[p.store.id,p])),[selected]);
  const matches = useMemo(()=>searchCatalog(all.filter(e=>{
    const p=byId.get(e.target.storeId);
    return !!p && (!engine || p.row?.engine===engine) && (!role || p.store.role===role);
  }),query,exact,fields,kind),[all,byId,engine,role,query,exact,fields,kind]);
  const last=Math.max(0,Math.ceil(matches.length/PAGE_SIZE)-1), current=Math.min(page,last);
  const filter = (label:string,value:string,set:(v:string)=>void,options:string[]) => <label className="min-w-0 text-xs font-semibold text-ink-muted">{label}<select className={control} value={value} onChange={e=>{set(e.target.value);setPage(0);}}><option value="">All</option>{[...new Set(options.filter(Boolean))].sort().map(v=><option key={v}>{v}</option>)}</select></label>;
  return <div className="space-y-4">
    <section className="surface space-y-3 p-4" aria-label="Catalog scope">
      <h2 className="font-semibold">Choose datastores</h2>
      <p className="text-sm text-ink-muted">Browse metadata from each selected store’s latest usable capture. This does not query live sources or imply that matching names refer to the same object.</p>
      <label className="block text-xs font-semibold text-ink-muted">Add datastore ({selected.length}/{MAX_STORES})<select value="" disabled={selected.length>=MAX_STORES} className={control} onChange={e=>{const id=e.target.value;if(id && plans.some(p=>p.store.id===id))setSelection(old=>old.includes(id)||old.length>=MAX_STORES?old:[...old,id]);setPage(0);}}><option value="">Choose a datastore…</option>{plans.filter(p=>!selection.includes(p.store.id)).map(p=><option key={p.store.id} value={p.store.id}>{p.store.name} · {p.store.role} · {p.store.id}</option>)}</select></label>
      <ul className="space-y-1" aria-label="Capture coverage">{selected.map(p=>{
        const result=results?.get(p.store.id);
        const state=!p.row?"No verified capture":!result?"Loading capture":result.status!=="available"?"Unavailable or not verified":p.row.status==="partial"?"Partial capture":"Completed capture";
        return <li key={p.store.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
          <div className="min-w-0 break-all"><strong>{storeLabel(p.store)}</strong> · {p.store.role}<div className="text-xs text-ink-muted">{state}{p.row && ` · ${p.row.engine} v${p.row.version}`}{p.newerAttempt?" · Newer attempt has no usable evidence":""}{p.engineChanged?" · Store engine has changed":""}{result?.truncated?" · Inventory limit reached; incomplete":""}</div></div>
          <button type="button" className={button} aria-label={"Remove "+storeLabel(p.store)} onClick={()=>{setSelection(old=>old.filter(id=>id!==p.store.id));setPage(0);}}>Remove</button></li>;
      })}</ul>
    </section>
    <section className="surface space-y-4 p-4" aria-label="Catalog results">
      <h2 className="font-semibold">Search captured metadata</h2>
      <label className="block text-xs font-semibold text-ink-muted">Qualified name or type<input type="search" maxLength={1024} className={control} value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}} /></label>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-xs font-semibold text-ink-muted">Inventory<select value={fields?"fields":"objects"} className={control} onChange={e=>{setFields(e.target.value==="fields");setPage(0);}}><option value="objects">Objects</option><option value="fields">Fields</option></select></label>
        {filter("Captured engine",engine,setEngine,selected.map(p=>p.row?.engine??""))}
        {filter("Store role",role,setRole,selected.map(p=>p.store.role))}
        {filter("Object kind",kind,setKind,all.map(e=>e.kind))}
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={exact} onChange={e=>{setExact(e.target.checked);setPage(0);}}/>Exact, case-sensitive match</label>
      <p role="status" className="text-xs text-ink-muted">{!selected.length?"Select a datastore to inspect its capture.":!results?"Loading selected captures…":matches.length===0?"No matching captured metadata in the selected scope.":`${matches.length} matching records · page ${current+1} of ${last+1}`}</p>
      <ul className="divide-y divide-line">{matches.slice(current*PAGE_SIZE,(current+1)*PAGE_SIZE).map(e=>{
        const p=byId.get(e.target.storeId)!;
        return <li key={e.key} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
          <div className="min-w-0 break-all"><code className="font-semibold">{[e.name,...e.field].join(".")}</code><div className="text-xs text-ink-muted">{storeLabel(p.store)} · {p.row?.engine} v{p.row?.version} · {e.type}</div></div>
          <button type="button" className={button} disabled={p.newerAttempt||p.engineChanged} aria-label={`Open ${e.name} in Explorer for ${storeLabel(p.store)}`} onClick={()=>onOpen(e.target)}>Open entity</button>
        </li>;
      })}</ul>
      {last>0 && <nav aria-label="Catalog pages" className="flex gap-2"><button type="button" className={button} disabled={current===0} onClick={()=>setPage(current-1)}>Previous</button><button type="button" className={button} disabled={current===last} onClick={()=>setPage(current+1)}>Next</button></nav>}
    </section>
  </div>;
}
