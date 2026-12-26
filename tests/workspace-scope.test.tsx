import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Providers from "../src/components/providers";
import DBArchitect from "../src/app/app/page";
import { useWorkspaceScope } from "../src/components/app-shell/use-workspace-scope";
import { groupByStore } from "../src/components/app-shell/topbar";
import { captureKey, matchCaptureDetail, selectedRow, validateDashboard, usableCapture } from "../src/lib/workspace-scope";
import { selectedImpactSnapshot } from "../src/lib/dependency-impact";
import { selectedWorkloadSnapshot } from "../src/lib/workload-plan";
import { selectedAskSnapshot } from "../src/lib/ask-data";
import { clearToken } from "../src/lib/client-session";
import type { ScanRow } from "../src/components/views/types";

const A={id:"project-a",name:"Commerce",organizationName:"Team A",role:"owner"};
const B={id:"project-b",name:"Commerce",organizationName:"Team B",role:"owner"};
const S1={id:"store-id-exact-1",name:"Commerce core",engine:"postgres",role:"primary",scanId:"a1",versions:2,entities:2,namespaces:1,findings:0,designScore:81};
const S2={...S1,id:"store-id-exact-2",engine:"mongodb",scanId:"a2",versions:1,entities:1,designScore:60};
const SB={...S1,id:"store-id-exact-b",name:"Other datastore",scanId:"b1",entities:3};
function scan(id:string, projectId:string, store:typeof S1, version:number, status="completed"):ScanRow {
  return {id, projectId, dataStoreId:store.id, storeEngine:store.engine, engine:store.engine, status, source:"upload",progress:100,version,versionId:`version-${id}`,label:`Capture ${id}`,storeName:store.name,stats:{designScore:store.designScore??80,entities:777,findings:888}};
}
const a1=scan("a1",A.id,S1,2);
const a2=scan("a2",A.id,S2,1,"partial");
const a3=scan("a3",A.id,S1,3);
const bad={...scan("failed",A.id,S1,5,"failed"),versionId:null,version:null};
const missing={...scan("missing",A.id,S1,6),versionId:null,version:null};
const b1=scan("b1",B.id,SB,1);
const rowsA=[bad,missing,a1,a2];
function dash(project= A, rows:ScanRow[]=rowsA, stores= [S1,S2], latest=rows.find(usableCapture)?.id??null){
  return {project, recentScans:rows, stores, latestScanId:latest, stats:{stores:stores.length,engines:stores.length,flows:1,capturedVersions:rows.filter(usableCapture).length,connections:5,healthyConnections:4,entities:777,findings:888,namespaces:999,designScore:99,bySeverity:{critical:888}}};
}
function detail(s:ScanRow, entityCount=1, extraFindings=0){
  const store=[S1,S2,SB].find(x=>x.id===s.dataStoreId)!;
  const entities=Array.from({length:entityCount},(_,i)=>({id:`${s.id}-e${i}`,name:`public.${s.id}_entity_${i}`,shortName:`${s.id}_entity_${i}`,namespace:"public",kind:"table",fields:[{name:"id",type:"integer",nullable:false}],indexes:[],constraints:[]}));
  return {scan:s,version:{id:s.versionId,scanId:s.id,projectId:s.projectId,version:s.version,engine:s.engine,label:s.label,model:{database:`DB-${s.id}`,engine:s.engine,namespaces:["public"],entities,relationships:[],warnings:[],sourceMetadata:{limitations:[]}}},store:{id:store.id,name:store.name,engine:store.engine},findings:Array.from({length:extraFindings},(_,i)=>({id:`${s.id}-f${i}`,scanId:s.id,ruleId:"FIXTURE",category:"structure",severity:"high",title:`Finding ${s.id}`,object:entities[0].name,evidence:{},explanation:"Synthetic fixture",recommendation:"Review",confidence:80,requiresWorkload:false,limitations:[],evidenceLevel:"schema",status:i===1?"fixed":"open"})),layout:null};
}
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
function deferred(){let resolve!:(r:Response)=>void;const p=new Promise<Response>(r=>{resolve=r;});return {p,send:(data:unknown,status=200)=>resolve(response(data,status))};}
const path=(input:RequestInfo|URL)=>new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url,"http://fixture.local");
function mockFetch(handler:(url:URL)=>Response|Promise<Response>){ return vi.spyOn(globalThis,"fetch").mockImplementation(async input=>handler(path(input))); }
function fallback(url:URL){
  if(url.pathname.endsWith("/projects"))return response({projects:[A,B]});
  if(url.pathname.endsWith("/dashboard"))return response(url.searchParams.get("projectId")===A.id?dash():dash(B,[b1],[SB]));
  const id=url.pathname.split("/").at(-1);const s=[a1,a2,a3,b1].find(x=>x.id===id);
  return s?response(detail(s,s===a1?2:s===b1?3:1,s===a1?2:1)):response({error:"unavailable"},404);
}
beforeEach(()=>{
  cleanup();clearToken();window.localStorage.clear();window.history.replaceState(null,"","/app");
  Object.defineProperty(window,"matchMedia",{writable:true,value:vi.fn().mockImplementation((q:string)=>({matches:false,media:q,onchange:null,addListener:vi.fn(),removeListener:vi.fn(),addEventListener:vi.fn(),removeEventListener:vi.fn(),dispatchEvent:vi.fn()}))});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();});

describe("capture catalogue and exact evidence",()=>{
  it("groups identical store display names by distinct exact IDs, keeps unique labels and includes partial captures",()=>{
    const groups=groupByStore([a1,a2]);expect(groups.map(g=>g.key)).toEqual([S1.id,S2.id]);
    expect(groups[0].label).not.toBe(groups[1].label);expect(groups[0].items[0].id).toBe(a1.id);
    expect(validateDashboard(dash(),A.id)).not.toBeNull();expect(selectedRow(dash(),"")?.id).toBe(a1.id);
    expect(usableCapture(a2)).toBe(true);expect(usableCapture(bad)).toBe(false);expect(usableCapture(missing)).toBe(false);
  });
  it.each([
    { recentScans:[...rowsA,a1] },
    { recentScans:[{...a1,projectId:B.id}] },
    { recentScans:[{...a1,dataStoreId:SB.id}] },
    { recentScans:[{...a1,storeEngine:"mysql"}] },
    { recentScans:[{...a1,dataStoreId:"unknown",storeEngine:undefined}] },
    { recentScans:[a1,{...a2,versionId:a1.versionId}] },
    { latestScanId:bad.id },{latestScanId:missing.id},{latestScanId:"unknown"},{latestScanId:a2.id},
  ])("refuses inconsistent/ambiguous catalogue rather than substituting evidence %#",change=>{
    expect(validateDashboard({...dash(),...change},A.id)).toBeNull();
  });
  it.each([
    {scan:{...a1,projectId:B.id}}, {scan:{...a1,id:a2.id}}, {scan:{...a1,dataStoreId:S2.id}},
    {scan:{...a1,status:"failed"}}, {scan:{...a1,engine:"mysql"}}, {version:null},
    {version:{...detail(a1).version,id:"other-version"}}, {version:{...detail(a1).version,projectId:B.id}},
    {version:{...detail(a1).version,scanId:a2.id}}, {version:{...detail(a1).version,version:3}},
    {version:{...detail(a1).version,model:{...detail(a1).version.model,engine:"redis"}}},
    {store:{id:S2.id,name:S2.name,engine:S2.engine}}, {store:null}, {findings:[{id:"foreign", scanId:b1.id}]},
  ])("refuses a mismatched detail tuple %#",change=>{
    expect(matchCaptureDetail({...detail(a1),...change},A.id,a1)).toBeNull();
    expect(matchCaptureDetail(detail(a1),A.id,a1)).not.toBeNull();
  });
  it("allows an exact historical capture from the same datastore after its current engine changes, but not wrong current metadata or foreign IDs",()=>{
    const historical={...a1,storeEngine:"mysql"};
    const changedStore={...S1,engine:"mysql",captureEngine:"postgres"};
    const catalog=dash(A,[{...bad,engine:"mysql",storeEngine:"mysql"},historical,a2],[changedStore,S2],historical.id);
    expect(validateDashboard(catalog,A.id)).not.toBeNull();
    const d={...detail(a1),store:{id:S1.id,name:S1.name,engine:"mysql"}};
    const verified=matchCaptureDetail(d,A.id,historical);
    expect(verified?.version?.model.engine).toBe("postgres");
    expect(selectedAskSnapshot(verified,A.id,a1.id)).not.toBeNull();
    expect(selectedImpactSnapshot(verified,A.id,a1.id)).toBeNull();
    expect(selectedWorkloadSnapshot(verified,A.id,a1.id)).toBeNull();
    expect(matchCaptureDetail(d,A.id,a1)).toBeNull();
    expect(matchCaptureDetail({...d,store:{...d.store,id:S2.id}},A.id,historical)).toBeNull();
    expect(captureKey(A.id,historical)).not.toBe(captureKey(A.id,a1));
  });
  it("accepts a verified unattached capture only with explicit null store and exact version",()=>{
    const row={...a1,dataStoreId:null,storeEngine:null,storeName:null};const d={...detail(a1),scan:row,store:null};
    expect(matchCaptureDetail(d,A.id,row)).not.toBeNull();expect(captureKey(A.id,row)).not.toBe(captureKey(A.id,a1));
    expect(matchCaptureDetail({...d,store:detail(a1).store},A.id,row)).toBeNull();
  });
});

describe("shared scope request generations (no real databases)",()=>{
  it("follows project latest, leaves a pinned version fixed through refresh, and accepts Latest again",async()=>{
    let newest=false;const refreshResponse=deferred();let delayed=false;
    mockFetch(url=>url.pathname.endsWith("/dashboard")&&newest?response(dash(A,[a3,...rowsA])):url.pathname.endsWith("/scans/a2")&&delayed?refreshResponse.p:fallback(url));
    const {result}=renderHook(()=>useWorkspaceScope("fixture-user"));await waitFor(()=>expect(result.current.detail?.scan.id).toBe(a1.id));
    expect(result.current.choice).toBe("");
    act(()=>result.current.selectCapture(a2.id));await waitFor(()=>expect(result.current.captureState).toBe("partial"));
    expect(result.current.detail?.scan.id).toBe(a2.id);
    newest=true;delayed=true;act(()=>result.current.reload());
    await waitFor(()=>expect(result.current.captureState).toBe("refreshing"));expect(result.current.detail?.scan.id).toBe(a2.id);
    await act(async()=>refreshResponse.send(detail(a2,1,3)));await waitFor(()=>expect(result.current.captureState).toBe("partial"));
    expect(result.current.detail?.findings.length).toBe(3);expect(result.current.choice).toBe(a2.id);
    act(()=>result.current.selectCapture(""));await waitFor(()=>expect(result.current.detail?.scan.id).toBe(a3.id));expect(result.current.choice).toBe("");
  });
  it("ignores out-of-order dashboard A→B→A even when returning to the same project ID",async()=>{
    const first=deferred(),second=deferred();let aCalls=0;
    const spy=mockFetch(url=>{
      if(url.pathname.endsWith("/dashboard")){if(url.searchParams.get("projectId")===A.id)return ++aCalls===1?first.p:response(dash(A,[a3,...rowsA]));return second.p;}return fallback(url);
    });
    const {result}=renderHook(()=>useWorkspaceScope("fixture-user"));await waitFor(()=>expect(result.current.projectId).toBe(A.id));
    act(()=>result.current.selectProject(B.id));expect(result.current.dash).toBeNull();expect(result.current.detail).toBeNull();
    act(()=>result.current.selectProject(A.id));await waitFor(()=>expect(result.current.detail?.scan.id).toBe(a3.id));
    await act(async()=>{second.send(dash(B,[b1],[SB]));first.send(dash());});
    expect(result.current.projectId).toBe(A.id);expect(result.current.row?.id).toBe(a3.id);expect(result.current.detail?.scan.id).toBe(a3.id);
    expect(spy.mock.calls.some(([input])=>path(input).pathname.endsWith("/scans/b1"))).toBe(false);
    expect(spy.mock.calls.some(([input])=>path(input).pathname.endsWith("/scans/a1"))).toBe(false);
  });
  it("ignores old details on A1→A2→A1 and when switching to another project",async()=>{
    const first=deferred(),second=deferred(),third=deferred();let calls=0;let delayedB=false;
    mockFetch(url=>url.pathname.endsWith("/scans/a1")?(++calls===1?first.p:calls===2?response(detail(a1,2,1)):third.p):url.pathname.endsWith("/scans/a2")?second.p:url.pathname.endsWith("/scans/b1")&&delayedB?response(detail(b1,3)):fallback(url));
    const {result}=renderHook(()=>useWorkspaceScope("fixture-user"));await waitFor(()=>expect(result.current.row?.id).toBe(a1.id));
    act(()=>result.current.selectCapture(a2.id));expect(result.current.detail).toBeNull();
    act(()=>result.current.selectCapture(a1.id));await waitFor(()=>expect(result.current.detail?.version?.model.entities.length).toBe(2));
    await act(async()=>{first.send(detail(a1,8));second.send(detail(a2,9));});
    expect(result.current.detail?.version?.model.entities.length).toBe(2);
    act(()=>result.current.reload());await waitFor(()=>expect(result.current.captureState).toBe("refreshing"));
    delayedB=true;act(()=>result.current.selectProject(B.id));expect(result.current.detail).toBeNull();await waitFor(()=>expect(result.current.detail?.scan.id).toBe(b1.id));
    await act(async()=>third.send(detail(a1,10)));expect(result.current.detail?.scan.id).toBe(b1.id);
  });
  it("does not fetch or silently substitute failed/missing captures; clears invalid and revoked detail",async()=>{
    let badDetail=false;let deny=false;
    const spy=mockFetch(url=>url.pathname.endsWith("/scans/a1")&&deny?response({error:"denied"},403):url.pathname.endsWith("/scans/a2")&&badDetail?response(detail(b1)):fallback(url));
    const {result}=renderHook(()=>useWorkspaceScope("fixture-user"));await waitFor(()=>expect(result.current.scanId).toBe(a1.id));
    act(()=>result.current.selectCapture(bad.id));expect(result.current.captureState).toBe("failed");expect(result.current.scanId).toBe("");
    act(()=>result.current.selectCapture(missing.id));expect(result.current.captureState).toBe("missing");expect(result.current.detail).toBeNull();
    act(()=>result.current.selectCapture("absent-pinned-id"));expect(result.current.choice).toBe("absent-pinned-id");expect(result.current.captureState).toBe("missing");
    expect(spy.mock.calls.some(([input])=>/\/scans\/(failed|missing|absent-pinned-id)$/.test(path(input).pathname))).toBe(false);
    badDetail=true;act(()=>result.current.selectCapture(a2.id));await waitFor(()=>expect(result.current.captureState).toBe("error"));expect(result.current.detail).toBeNull();
    act(()=>result.current.selectCapture(""));await waitFor(()=>expect(result.current.scanId).toBe(a1.id));
    deny=true;act(()=>result.current.reload());await waitFor(()=>expect(result.current.captureState).toBe("error"));expect(result.current.scanId).toBe("");expect(result.current.detail).toBeNull();
  });
  it("labels same-scope network refresh as stale, retains its valid snapshot, and invalidates old session callbacks",async()=>{
    let fail=false;const late=deferred();let deferredA=false;
    mockFetch(url=>url.pathname.endsWith("/dashboard")&&fail?response({},503):url.pathname.endsWith("/scans/a1")&&deferredA?late.p:fallback(url));
    const {result,rerender}=renderHook(({user})=>useWorkspaceScope(user),{initialProps:{user:"fixture-user" as string|null}});
    await waitFor(()=>expect(result.current.scanId).toBe(a1.id));
    fail=true;act(()=>result.current.reload());await waitFor(()=>expect(result.current.captureState).toBe("stale"));expect(result.current.detail?.scan.id).toBe(a1.id);
    fail=false;deferredA=true;act(()=>result.current.reload());await waitFor(()=>expect(result.current.captureState).toBe("refreshing"));
    const previous=result.current.selectCapture;act(()=>result.current.reset());rerender({user:null});expect(result.current.detail).toBeNull();
    await act(async()=>late.send(detail(a1,99)));expect(result.current.detail).toBeNull();expect(previous(a2.id)).toBe(false);
    expect(result.current.scans).toEqual([]);
  });
});

describe("actual workspace component and metric scope",()=>{
  it("renders project totals separately and exact captured metrics, and prevents false analysis success while switching",async()=>{
    const pending=deferred();let hold=false;
    mockFetch(url=>url.pathname.endsWith("/auth")?response({user:{id:"fixture-user",name:"Fixture",email:"fixture@example.invalid"}}):url.pathname.endsWith("/scans/a2")&&hold?pending.p:fallback(url));
    render(<Providers><DBArchitect/></Providers>);
    const selected=()=>screen.getByRole("region",{name:"Selected capture evidence"});
    await waitFor(()=>expect(within(selected()).getByText(/Capture a1/)).toBeTruthy());
    expect(selected().querySelector('[data-metric="Entities"]')?.textContent).toBe("2");
    expect(selected().querySelector('[data-metric="Active findings"]')?.textContent).toBe("1");
    expect(screen.getByRole("region",{name:"Project-wide metrics"}).querySelector('[data-metric="Connections"]')?.textContent).toBe("5");
    expect(selected().textContent).not.toContain("777");expect(selected().textContent).not.toContain("888");
    const select=screen.getByLabelText("Select schema version") as HTMLSelectElement;expect(select.value).toBe("");
    hold=true;act(()=>fireEvent.change(select,{target:{value:a2.id}}));
    expect(selected().querySelector('[data-metric="Entities"]')).toBeNull();expect(screen.queryByText(/Review 1 findings/)).toBeNull();
    expect(screen.getByLabelText("Workspace capture scope").textContent).toContain("Loading capture");
    await act(async()=>pending.send(detail(a2,1,0)));await waitFor(()=>expect(selected().querySelector('[data-metric="Entities"]')?.textContent).toBe("1"));
    expect(selected().querySelector('[data-metric="Active findings"]')?.textContent).toBe("0");expect(selected().textContent).toContain("partial");
    act(()=>fireEvent.change(select,{target:{value:bad.id}}));expect(selected().querySelector('[data-metric="Entities"]')).toBeNull();expect(screen.getByLabelText("Workspace capture scope").textContent).toContain("failed");
    const p=screen.getByLabelText("Select project") as HTMLSelectElement;expect(p.options[0].textContent).not.toBe(p.options[1].textContent);
    act(()=>fireEvent.change(p,{target:{value:B.id}}));await waitFor(()=>expect(selected().querySelector('[data-metric="Entities"]')?.textContent).toBe("3"));
    expect(select.value).toBe("");expect(selected().textContent).not.toContain("Capture a2");
  });
});
