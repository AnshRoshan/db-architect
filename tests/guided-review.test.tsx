import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import Providers from "../src/components/providers";
import DBArchitect from "../src/app/app/page";
import { clearToken } from "../src/lib/client-session";
import type { EntityT, ModelT, ScanRow } from "../src/components/views/types";

const project={id:"fixture-project",name:"Commerce fixture",role:"owner",organizationName:"Synthetic workspace"};
const store={id:"fixture-store",name:"Captured fixture",engine:"postgres",role:"primary",scanId:"scan-a",versions:2,entities:4,namespaces:3,findings:3,designScore:80,captureEngine:"postgres"};
const scan=(id:string,version:number,status="completed"):ScanRow=>({id,projectId:project.id,dataStoreId:store.id,engine:"postgres",storeEngine:"postgres",storeName:store.name,status,source:"upload",progress:100,label:`Fixture ${id}`,version,versionId:`version-${id}`,stats:{designScore:80}});
const first=scan("scan-a",2), second=scan("scan-b",1,"partial");
const entity=(id:string,namespace:string,shortName:string,fields:string[]):EntityT=>({id,name:`${namespace}.${shortName}`,namespace,shortName,kind:"table",fields:fields.map(name=>({name,type:"int",nullable:false})),indexes:[],constraints:[]});
const auth=entity("auth-u","auth","users",["id"]), audit=entity("audit-u","audit","users",["id"]), orders=entity("orders","sales","orders",["id","user_id"]), items=entity("items","sales","order_items",["id","order_id"]);
const model:ModelT={database:"commerce_fixture",engine:"postgres",namespaces:["auth","audit","sales"],entities:[auth,audit,orders,items],relationships:[
  {id:"rel-1",name:"orders_users",fromEntity:orders.name,fromColumns:["user_id"],toEntity:audit.name,toColumns:["id"],cardinality:"one-to-many",provenance:"explicit"},
  {id:"rel-2",name:"items_orders",fromEntity:items.name,fromColumns:["order_id"],toEntity:orders.name,toColumns:["id"],cardinality:"one-to-many",provenance:"explicit"},
],warnings:[],sourceMetadata:{limitations:[]}};
const fixtureFinding=(s:ScanRow,id:string,object:string,ruleId="PG-CONST-001")=>({id,scanId:s.id,ruleId,objectName:object,title:ruleId==="PG-SCHEMA-002"?"Duplicate table names":"Equal finding title",category:"structure",severity:ruleId==="PG-SCHEMA-002"?"medium":"high",evidence:{captured:true},explanation:"Fixture explanation",recommendation:"Review the captured evidence",confidence:80,requiresWorkload:false,limitations:["Synthetic metadata only"],evidenceLevel:"schema",status:"open"});
const detail=(s:ScanRow)=>({scan:s,version:{id:s.versionId,scanId:s.id,projectId:s.projectId,version:s.version,engine:s.engine,label:s.label,model},store:{id:store.id,name:store.name,engine:store.engine},findings:[fixtureFinding(s,`${s.id}-target`,audit.name),fixtureFinding(s,`${s.id}-other`,auth.name),fixtureFinding(s,`${s.id}-global`,"users","PG-SCHEMA-002")],layout:null});
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
function installMock(reportResponse?:()=>Promise<Response>){
  const calls:{method:string;pathname:string;search:string}[]=[];
  const spy=vi.spyOn(globalThis,"fetch").mockImplementation(async(input,init)=>{
    const url=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url,"http://fixture.local");
    calls.push({method:init?.method??"GET",pathname:url.pathname,search:url.search});
    if(url.pathname.endsWith("/auth"))return response({user:{id:"fixture-user",email:"demo@dbarchitect.local",name:"Synthetic"}});
    if(url.pathname.endsWith("/projects"))return response({projects:[project]});
    if(url.pathname.endsWith("/dashboard"))return response({project,stores:[store],recentScans:[first,second],latestScanId:first.id,stats:{stores:1,engines:1,flows:0,capturedVersions:2,connections:0,healthyConnections:0}});
    if(url.pathname.endsWith(`/scans/${first.id}`))return response(detail(first));
    if(url.pathname.endsWith(`/scans/${second.id}`))return response(detail(second));
    if(url.pathname.endsWith("/reports"))return reportResponse?reportResponse():new Response("# Synthetic fixture architecture report",{headers:{"Content-Type":"text/markdown; charset=utf-8"}});
    return response({error:"Unexpected mock route"},404);
  });return {calls,spy};
}
beforeEach(()=>{cleanup();clearToken();window.localStorage.clear();window.history.replaceState(null,"","/app");
  Object.defineProperty(window,"matchMedia",{writable:true,value:vi.fn().mockImplementation((q:string)=>({matches:false,media:q,onchange:null,addListener:vi.fn(),removeListener:vi.fn(),addEventListener:vi.fn(),removeEventListener:vi.fn(),dispatchEvent:vi.fn()}))});
  Object.defineProperty(HTMLElement.prototype,"scrollIntoView",{configurable:true,value:vi.fn()});
  Object.defineProperty(URL,"createObjectURL",{configurable:true,value:vi.fn(()=>"blob:fixture")});
  Object.defineProperty(URL,"revokeObjectURL",{configurable:true,value:vi.fn()});
  vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(()=>undefined);
});
afterEach(()=>{cleanup();vi.restoreAllMocks();});
const progress=()=>screen.getByRole("region",{name:"Guided review progress"});
const guide=()=>screen.getByRole("region",{name:"Guided architecture review"});
const article=(id:string)=>document.querySelector<HTMLElement>(`[data-finding-id="${id}"]`)!;
const nav=(name:string)=>fireEvent.click(within(screen.getByRole("navigation",{name:"Main"})).getByRole("button",{name:new RegExp(`^${name}`)}));
const showDashboard=async()=>{await waitFor(()=>expect(within(guide()).getByRole("button",{name:"Start guided review"})).toBeTruthy());};
async function openGuide(){fireEvent.click(within(guide()).getByRole("button",{name:"Start guided review"}));await waitFor(()=>expect(article("scan-a-target")?.querySelector('[aria-expanded="true"]')).toBeTruthy());}

describe("actual guided workspace flow (mocked synthetic metadata only)",()=>{
  it("exact finding focus, explicit evidence acknowledgments, validated dependency path and prepared report; no automatic triage",async()=>{
    const {calls}=installMock();render(<Providers><DBArchitect/></Providers>);await showDashboard();
    expect(guide().textContent).toContain("audit.users");expect(guide().textContent).not.toContain("Getting started");expect(guide().textContent).toContain("Not completed");
    await openGuide();expect(progress().textContent).toContain("0/3");
    expect(document.activeElement).toBe(article("scan-a-target").querySelector("button"));
    expect(article("scan-a-other").querySelector('[aria-expanded="true"]')).toBeNull();
    fireEvent.click(within(article("scan-a-target")).getByRole("button",{name:"Acknowledge finding evidence"}));expect(progress().textContent).toContain("1/3");
    // Refresh same exact capture doesn't credit another step or lose progress.
    fireEvent.click(screen.getByRole("button",{name:"Refresh project and capture"}));await waitFor(()=>expect(screen.getByLabelText("Workspace capture scope").textContent).toContain("Captured"));expect(progress().textContent).toContain("1/3");
    fireEvent.click(within(article("scan-a-target")).getByRole("button",{name:"Inspect dependency impact"}));
    const impact=await screen.findByLabelText("Dependency and change impact");expect(impact.textContent).toContain("audit.users");expect(progress().textContent).toContain("1/3");
    expect(document.activeElement).toBe(screen.getByRole("heading",{name:"users"}));
    fireEvent.click(within(impact).getByRole("button",{name:"Inspect path to sales.order_items"}));expect(progress().textContent).toContain("1/3");
    fireEvent.click(within(impact).getByRole("button",{name:"Acknowledge dependency evidence"}));expect(progress().textContent).toContain("2/3");
    fireEvent.click(within(progress()).getByRole("button",{name:"Prepare report"}));await screen.findByRole("heading",{name:"Reports"});expect(progress().textContent).toContain("2/3");
    fireEvent.click(screen.getByRole("button",{name:/Markdown documentation/}));await waitFor(()=>expect(progress().textContent).toContain("3/3"));
    expect(calls.some(c=>c.pathname==="/api/v1/reports"&&c.search.includes("scanId=scan-a")&&c.search.includes("format=markdown"))).toBe(true);
    expect(calls.some(c=>c.method!=="GET"||/\/api\/v1\/(ai|connections|transform|findings|ask-data)(\/|$)/.test(c.pathname))).toBe(false);
  });
  it("exact finding links do not select equally titled neighbors; namespace ambiguity stays unavailable",async()=>{
    installMock();render(<Providers><DBArchitect/></Providers>);await showDashboard();
    fireEvent.click(within(guide()).getByRole("button",{name:"Open exact finding"}));await waitFor(()=>expect(article("scan-a-target")?.querySelector('[aria-expanded="true"]')).toBeTruthy());
    expect(article("scan-a-other").querySelector('[aria-expanded="true"]')).toBeNull();expect(screen.queryByLabelText("Guided review progress")).toBeNull();
    fireEvent.click(within(article("scan-a-global")).getByRole("button",{name:/Duplicate table names/}));expect(within(article("scan-a-global")).getByText("This finding does not identify a single supported captured entity.")).toBeTruthy();
    expect(within(article("scan-a-global")).queryByRole("button",{name:"Inspect captured entity"})).toBeNull();
  });
  it("an early pending export cannot credit a later guide stage",async()=>{
    let resolveEarly!: (response:Response)=>void;
    let requested=0;
    const report=()=>new Response("# Synthetic fixture architecture report",{headers:{"Content-Type":"text/markdown; charset=utf-8"}});
    const pending=new Promise<Response>(resolve=>{resolveEarly=resolve;});
    installMock(()=>++requested===1?pending:Promise.resolve(report()));
    render(<Providers><DBArchitect/></Providers>);await showDashboard();await openGuide();
    nav("Reports");await screen.findByRole("heading",{name:"Reports"});
    fireEvent.click(screen.getByRole("button",{name:/Markdown documentation/}));expect(requested).toBe(1);
    fireEvent.click(within(progress()).getByRole("button",{name:"Review finding"}));await waitFor(()=>expect(article("scan-a-target")?.querySelector('[aria-expanded="true"]')).toBeTruthy());
    fireEvent.click(within(article("scan-a-target")).getByRole("button",{name:"Acknowledge finding evidence"}));
    fireEvent.click(within(progress()).getByRole("button",{name:"Review dependency evidence"}));const impact=await screen.findByLabelText("Dependency and change impact");
    fireEvent.click(within(impact).getByRole("button",{name:"Acknowledge dependency evidence"}));expect(progress().textContent).toContain("2/3");
    await act(async()=>{resolveEarly(report());await pending;});expect(progress().textContent).toContain("2/3");
    fireEvent.click(within(progress()).getByRole("button",{name:"Prepare report"}));await screen.findByRole("heading",{name:"Reports"});
    fireEvent.click(screen.getByRole("button",{name:/Markdown documentation/}));await waitFor(()=>expect(progress().textContent).toContain("3/3"));
  });
  it("scope switching and explicit cancellation discard old guide progress, including returning to same capture",async()=>{
    installMock();render(<Providers><DBArchitect/></Providers>);await showDashboard();await openGuide();
    fireEvent.click(within(article("scan-a-target")).getByRole("button",{name:"Acknowledge finding evidence"}));expect(progress().textContent).toContain("1/3");
    fireEvent.change(screen.getByLabelText("Select schema version"),{target:{value:second.id}});
    await waitFor(()=>expect(screen.getByLabelText("Workspace capture scope").textContent).toContain("Partial capture"));expect(screen.queryByLabelText("Guided review progress")).toBeNull();
    fireEvent.change(screen.getByLabelText("Select schema version"),{target:{value:first.id}});
    await waitFor(()=>expect(screen.getByLabelText("Workspace capture scope").textContent).toContain("Captured"));expect(screen.queryByLabelText("Guided review progress")).toBeNull();
    nav("Dashboard");await showDashboard();await openGuide();expect(progress().textContent).toContain("0/3");
    fireEvent.click(within(progress()).getByRole("button",{name:"Cancel guide"}));expect(screen.queryByLabelText("Guided review progress")).toBeNull();
  });
});
