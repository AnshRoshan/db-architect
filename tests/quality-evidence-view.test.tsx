import React from "react";
import {readFileSync} from "node:fs";
import {afterEach,describe,expect,it,vi} from "vitest";
import {act,cleanup,fireEvent,render,screen,within} from "@testing-library/react";
import {parseSqlDdl} from "@/lib/dsl";
import {FIXTURE_MULTISCHEMA_SQL} from "@/lib/fixtures-polyglot";
import type {QualityScope} from "@/lib/dbt-quality-evidence";
import QualityEvidenceView from "@/components/views/quality-evidence-view";

const manifest=readFileSync("examples/dbt-quality/manifest.json","utf8");
const results=readFileSync("examples/dbt-quality/run_results.json","utf8");
const scope:QualityScope={projectId:"10000000-0000-4000-8000-000000000001",storeId:"20000000-0000-4000-8000-000000000002",
  scanId:"30000000-0000-4000-8000-000000000003",versionId:"40000000-0000-4000-8000-000000000004",versionOrdinal:1,
  engine:"postgres",terminalStatus:"completed",captureRecordedAt:"2026-01-03T00:00:00.000Z",captureTimeKind:"version_recorded",captureReceiptSha256:"a".repeat(64)};
const model=parseSqlDdl(FIXTURE_MULTISCHEMA_SQL,"commerce_core","postgres").model;
const display={project:"Fixture project",store:"commerce-core",label:"Synthetic capture",version:1};
const input=()=>screen.getByLabelText("Choose dbt manifest and run results JSON files");
const buffer=(text:string)=>new TextEncoder().encode(text).buffer;
function file(text:string,name:string,read?:()=>Promise<ArrayBuffer>){
  const f=new File([text],name,{type:"application/json"});
  Object.defineProperty(f,"arrayBuffer",{value:read??(()=>Promise.resolve(buffer(text)))});
  return f;
}
const pair=()=>[file(manifest,"SECRET-manifest-name.json"),file(results,"SECRET-results-name.json")];
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
describe("local dbt Quality Evidence workspace",()=>{
  it("imports the paired files, shows reported aggregates and age, filters objects, exports only on explicit local click",async()=>{
    const fetchMock=vi.fn();vi.stubGlobal("fetch",fetchMock);
    const createObjectURL=vi.fn(()=> "blob:fixture"),revokeObjectURL=vi.fn();
    vi.stubGlobal("URL",Object.assign(class extends URL{}, {createObjectURL,revokeObjectURL}));
    const click=vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(()=>{});
    const stored=vi.spyOn(Storage.prototype,"setItem");
    render(<QualityEvidenceView model={model} scope={scope} display={display}/>);
    expect(screen.getByText("No quality artifact pair loaded")).toBeTruthy();
    fireEvent.change(input(),{target:{files:pair()}});
    const report=await screen.findByRole("region",{name:"Quality evidence summary"});
    expect(within(report).getByText("Imported · unverified")).toBeTruthy();
    expect(within(report).getByText("Earlier reported evidence.")).toBeTruthy();
    expect(within(report).getByText("sales.orders")).toBeTruthy();
    expect(within(report).getByText("auth.users")).toBeTruthy();
    expect(report.textContent).not.toContain("SECRET-");
    expect(report.textContent).not.toContain("test.shop");
    fireEvent.change(screen.getByLabelText("Filter captured quality observations"),{target:{value:"pass"}});
    expect(within(report).getByText("sales.orders")).toBeTruthy();
    expect(within(report).queryByText("auth.users")).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
    fireEvent.click(within(report).getByRole("button",{name:"Download summary"}));
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    const blob=(createObjectURL.mock.calls as unknown[][])[0][0] as Blob;
    const text=await new Promise<string>((resolve,reject)=>{const fr=new FileReader();fr.onload=()=>resolve(String(fr.result));fr.onerror=reject;fr.readAsText(blob);});
    const out=JSON.parse(text);
    expect(out.scope.versionId).toBe(scope.versionId);expect(out.summary.matched).toBe(5);
    expect(text).not.toMatch(/SECRET-|test\.shop|model\.shop|60000000-0000-4000-8000-000000000006/);
    expect(fetchMock).not.toHaveBeenCalled();expect(stored).not.toHaveBeenCalled();
    fireEvent.click(within(report).getByRole("button",{name:"Clear evidence"}));
    expect(screen.queryByRole("region",{name:"Quality evidence summary"})).toBeNull();
  });

  it("clears pending reads and completed evidence on exact scope/receipt changes; unsupported capture never inherits a report",async()=>{
    let resolveOld!:(value:ArrayBuffer)=>void;
    const delayed=new Promise<ArrayBuffer>(r=>{resolveOld=r;});
    const {rerender}=render(<QualityEvidenceView model={model} scope={scope} display={display}/>);
    fireEvent.change(input(),{target:{files:[file(manifest,"old.json",()=>delayed),file(results,"results.json")]}});
    const next={...scope,versionId:"50000000-0000-4000-8000-000000000005",versionOrdinal:2,captureReceiptSha256:"b".repeat(64)};
    rerender(<QualityEvidenceView model={model} scope={next} display={display}/>);
    await act(async()=>{resolveOld(buffer(manifest));await delayed;});
    expect(screen.queryByRole("region",{name:"Quality evidence summary"})).toBeNull();
    fireEvent.change(input(),{target:{files:pair()}});
    await screen.findByRole("region",{name:"Quality evidence summary"});
    rerender(<QualityEvidenceView model={model} scope={{...next,captureReceiptSha256:"c".repeat(64)}} display={display}/>);
    expect(screen.queryByRole("region",{name:"Quality evidence summary"})).toBeNull();
    rerender(<QualityEvidenceView model={null} scope={null} display={null}/>);
    expect(screen.getByText("Select an exact PostgreSQL capture")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"Download summary"})).toBeNull();
  });

  it("refuses bad pairs and malformed local UTF-8 with fixed messages, no previous report or raw echo",async()=>{
    render(<QualityEvidenceView model={model} scope={scope} display={display}/>);
    fireEvent.change(input(),{target:{files:pair()}});
    await screen.findByRole("region",{name:"Quality evidence summary"});
    fireEvent.change(input(),{target:{files:[file("{SECRET_RAW_INPUT","SECRET-name.json"),file(results,"second.json")]}});
    const error=await screen.findByRole("alert");
    expect(error.textContent).toContain("valid UTF-8 JSON");
    expect(error.textContent).not.toContain("SECRET");
    expect(screen.queryByRole("region",{name:"Quality evidence summary"})).toBeNull();
    fireEvent.change(input(),{target:{files:[file(manifest,"only.json")]}});
    expect((await screen.findByRole("alert")).textContent).toContain("exactly one manifest");
    const broken=file("bad","SECRET-bad.json",()=>Promise.resolve(new Uint8Array([0xc3,0x28]).buffer));
    fireEvent.change(input(),{target:{files:[broken,file(results,"second.json")]}});
    expect((await screen.findByRole("alert")).textContent).toContain("valid UTF-8 JSON");
    expect(screen.queryByRole("button",{name:"Download summary"})).toBeNull();
  });
});
