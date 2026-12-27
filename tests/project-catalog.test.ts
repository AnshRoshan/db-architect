import { describe, expect, it, vi } from "vitest";
import { loadCatalog, MAX_STORES, PAGE_SIZE, projectCatalog, searchCatalog, storePlans } from "../src/lib/project-catalog";
import type { DashData,StoreCard } from "../src/components/views/dashboard-view";
import type { ScanRow } from "../src/components/views/types";

const projectId="p";
const store=(engine:string,id=engine):StoreCard=>({id,name:"Repeated store",engine,captureEngine:engine,role:engine==="redis"?"cache":"primary",scanId:"s-"+id,versions:1,entities:1,namespaces:1,findings:0,designScore:null});
const stores=[store("postgres"),store("mongodb"),store("redis")];
const row=(s:StoreCard):ScanRow=>({id:s.scanId!,projectId,dataStoreId:s.id,storeEngine:s.engine,engine:s.engine,source:"upload",status:s.engine==="mongodb"?"partial":"completed",progress:100,version:1,versionId:"v-"+s.id});
const dashboard=(s=stores):DashData=>({project:{id:projectId},stats:{},stores:s,recentScans:s.map(row),latestScanId:s[0].scanId});
const plans=storePlans(projectId,dashboard());
const entity=(i=0)=>({id:"entity-"+i,name:i===0?"app.orders":"app.order_"+i,kind:"table",shortName:"orders",namespace:"app",indexes:[],constraints:[],fields:[{name:"id",type:"int",comment:"PRIVATE_SENTINEL",defaultValue:"PRIVATE_SENTINEL"}],metadata:{sample:"PRIVATE_SENTINEL"}});
const detail=(r:ScanRow,entities=[entity()])=>({scan:{...r,connectionId:"PRIVATE_SENTINEL"},version:{id:r.versionId,scanId:r.id,projectId:r.projectId,version:r.version,engine:r.engine,
  model:{engine:r.engine,entities,namespaces:["app"],relationships:[],warnings:["PRIVATE_SENTINEL"]}},store:{id:r.dataStoreId,engine:r.storeEngine},findings:[],layout:null});
const signal=()=>new AbortController().signal;
describe("project-level catalog",()=>{
  it("keeps repeated object names and field paths in three independently versioned stores",async()=>{
    const out=await loadCatalog(projectId,plans,signal(),async r=>detail(r));
    const entries=[...out.values()].flatMap(r=>r.entries);
    expect(new Set(entries.map(e=>e.key)).size).toBe(6);
    expect(searchCatalog(entries,"app.orders",true,false,"table")).toHaveLength(3);
    expect(searchCatalog(entries,"app.orders.id",true,true,"")).toHaveLength(3);
    expect(searchCatalog(entries,"orders",true,false,"")).toHaveLength(0);
    expect(searchCatalog(entries,"INT",false,true,"")).toHaveLength(3);
    expect(JSON.stringify(entries)).not.toContain("PRIVATE_SENTINEL");
  });
  it("refuses foreign scope and inconsistent or ambiguous capture and entity identities",()=>{
    const p=plans[0], d=detail(p.row!);
    expect(storePlans("foreign",dashboard())).toEqual([]);
    for (const bad of [{...d,scan:{...d.scan,projectId:"foreign"}},{...d,store:{...d.store,id:"wrong"}},{...d,version:{...d.version,id:"wrong"}},
      detail(p.row!,[entity(),entity()]), detail(p.row!,[{...entity(),fields:[...entity().fields,...entity().fields]}])]) {
      expect(projectCatalog(projectId,p,bad)).toEqual({status:"unavailable",entries:[],truncated:false});
    }
    const changed=dashboard(); changed.stores=[{...stores[0],scanId:"stale"},...stores.slice(1)];
    expect(storePlans(projectId,changed)[0].row).toBeNull();
  });
  it("marks missing, partial, newer attempt and engine drift without silently inventing a capture",()=>{
    const d=dashboard(), old=d.recentScans![0];
    d.stores=[{...stores[0],engine:"mysql"},stores[1],{...stores[2],scanId:null}];
    d.recentScans=[{...old,storeEngine:"mysql",id:"failed",status:"failed",version:null,versionId:null},{...old,storeEngine:"mysql"},...d.recentScans!.slice(1)];
    const [pg,mongo,redis]=storePlans(projectId,d);
    expect([pg.newerAttempt,pg.engineChanged,mongo.row?.status,redis.row]).toEqual([true,true,"partial",null]);
  });
  it("rejects a selection larger than the limit and caps concurrent reads at three",async()=>{
    const big=Array.from({length:MAX_STORES+1},(_,i)=>store("postgres","s"+i));
    const targets=storePlans(projectId,dashboard(big)); let active=0,peak=0;
    const read=vi.fn(async(r:ScanRow)=>{active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,1));active--;return detail(r);});
    expect((await loadCatalog(projectId,targets,signal(),read)).size).toBe(0);expect(read).not.toHaveBeenCalled();
    expect((await loadCatalog(projectId,targets.slice(0,8),signal(),read)).size).toBe(8);expect(peak).toBe(3);
    expect((await loadCatalog(projectId,[targets[0],targets[0]],signal(),read)).size).toBe(0);
  });
  it("drops completed late replies and refuses failed reads",async()=>{
    const c=new AbortController(); let resolve!:(v:unknown)=>void;
    const pending=loadCatalog(projectId,[plans[0]],c.signal,()=>new Promise(r=>{resolve=r;}));
    c.abort();resolve(detail(plans[0].row!));expect((await pending).size).toBe(0);
    expect((await loadCatalog(projectId,[plans[1]],signal(),async()=>{throw Error("forbidden");})).get(stores[1].id)?.status).toBe("unavailable");
  });
  it("explicitly marks bounded projections and searches pages deterministically",()=>{
    const p=plans[0],entities=Array.from({length:1300},(_,i)=>entity(i));
    const result=projectCatalog(projectId,p,detail(p.row!,entities));expect(result.truncated).toBe(true);expect(result.entries).toHaveLength(2500);
    const first=searchCatalog(result.entries,"",false,false,"").slice(0,PAGE_SIZE);
    expect(first).toHaveLength(50);
    expect(searchCatalog([...result.entries].reverse(),"",false,false,"").slice(0,PAGE_SIZE)).toEqual(first);
  });
});
