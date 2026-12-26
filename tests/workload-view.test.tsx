import React from "react";
import { afterEach,describe,expect,it,vi } from "vitest";
import { act,cleanup,fireEvent,render,screen,within } from "@testing-library/react";
import { parseSqlDdl } from "../src/lib/dsl";
import WorkloadView from "../src/components/views/workload-view";
import { PLAN_MAX_BYTES, type WorkloadScope } from "../src/lib/workload-plan";

const model=parseSqlDdl("CREATE TABLE sales.orders(id integer PRIMARY KEY);","sample","postgres").model;
const scope:WorkloadScope={projectId:"p1",storeId:"store1",scanId:"s1",versionId:"v1",project:"Example",store:"Core",label:"Captured schema",version:1,status:"completed"};
const artifact='[{"Query Text":"PRIVATE_QUERY_MARKER","Plan":{"Node Type":"Seq Scan","Schema":"sales","Relation Name":"orders","Plan Rows":100,"Actual Rows":12500,"Actual Loops":2,"Filter":"PRIVATE_LITERAL_MARKER"},"Execution Time":40}]';
const onConnect=()=>{};
const stubFile=(content:string,size=content.length,name="PRIVATE_FILENAME.json")=>({name,size,text:vi.fn(async()=>content)});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe("Workload Plans UI privacy and lifecycle",()=>{
  it("synthetic example is independent, interactive, and never calls network",()=>{
    const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
    render(<WorkloadView model={null} scope={null} onConnect={onConnect}/>);
    expect((screen.getByRole("button",{name:"Import EXPLAIN JSON"}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button",{name:"Try synthetic plan"}));
    const report=screen.getByLabelText("Workload plan summary");
    expect(report.textContent).toContain("Synthetic · fictional");
    expect(report.textContent).toContain("Illustrative execution");
    fireEvent.click(screen.getByRole("button",{name:/n3 Index Scan workshop.items/}));
    expect(report.textContent).toContain("12,500");
    expect(report.textContent).toContain("25,000");
    fireEvent.change(screen.getByLabelText("Filter operators"),{target:{value:"scan"}});
    expect(within(screen.getByLabelText("Plan operators")).queryByRole("button",{name:/n1 Nested Loop/})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Clear plan"}));
    expect(screen.queryByLabelText("Workload plan summary")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("local file import renders only sanitized evidence, not raw file name/text/literals, and does not fetch",async()=>{
    const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
    render(<WorkloadView model={model} scope={scope} onConnect={onConnect}/>);
    const file=stubFile(artifact);
    fireEvent.change(screen.getByLabelText("Import PostgreSQL EXPLAIN JSON"),{target:{files:[file]}});
    const report=await screen.findByLabelText("Workload plan summary");
    expect(report.textContent).toContain("Imported · unverified");
    expect(report.textContent).toContain("sales.orders");
    expect(report.textContent).toContain("12,500");
    expect(report.textContent).toContain("25,000");
    const download=screen.getByRole("button",{name:"Download sanitized summary"});
    expect(download.getAttribute("aria-describedby")).toBe("workload-export-note");
    expect(document.getElementById("workload-export-note")?.textContent).toContain("selected project, store, scan and version IDs/labels, exact matched schema/table/index names");
    expect(document.getElementById("workload-export-note")?.textContent).toContain("may be sensitive; review before sharing");
    expect(document.body.textContent).not.toMatch(/PRIVATE_QUERY|PRIVATE_LITERAL|PRIVATE_FILENAME/);
    expect(file.text).toHaveBeenCalledOnce();expect(fetch).not.toHaveBeenCalled();
  });
  it("validates size without reading oversized files and keeps errors generic",async()=>{
    render(<WorkloadView model={model} scope={scope} onConnect={onConnect}/>);
    const input=screen.getByLabelText("Import PostgreSQL EXPLAIN JSON");
    const big=stubFile("PRIVATE_MARKER",PLAN_MAX_BYTES+1);
    fireEvent.change(input,{target:{files:[big]}});
    expect(screen.getByRole("alert").textContent).toContain("256 KiB");
    expect(big.text).not.toHaveBeenCalled();
    fireEvent.change(input,{target:{files:[stubFile("PRIVATE_INVALID_JSON")]}});
    expect((await screen.findByRole("alert")).textContent).toContain("Invalid JSON");
    expect(document.body.textContent).not.toContain("PRIVATE_INVALID_JSON");
    expect(screen.queryByLabelText("Workload plan summary")).toBeNull();
  });
  it("rejects stale asynchronous reads and clears imported report on changed store or version",async()=>{
    const {rerender}=render(<WorkloadView model={model} scope={scope} onConnect={onConnect}/>);
    let resolve!:(s:string)=>void;
    const file={size:artifact.length,text:vi.fn(()=>new Promise<string>(r=>{resolve=r;}))};
    fireEvent.change(screen.getByLabelText("Import PostgreSQL EXPLAIN JSON"),{target:{files:[file]}});
    const next={...scope,storeId:"store2",versionId:"v2",store:"Other",version:2};
    rerender(<WorkloadView model={model} scope={next} onConnect={onConnect}/>);
    await act(async()=>{resolve(artifact);});
    expect(screen.queryByLabelText("Workload plan summary")).toBeNull();
    fireEvent.change(screen.getByLabelText("Import PostgreSQL EXPLAIN JSON"),{target:{files:[stubFile(artifact)]}});
    await screen.findByLabelText("Workload plan summary");
    rerender(<WorkloadView model={null} scope={null} onConnect={onConnect}/>);
    expect(screen.queryByLabelText("Workload plan summary")).toBeNull();
  });
});

describe("two-artifact local workload comparison",()=>{
  const secondArtifact='[{"Query Text":"PRIVATE_SECOND_QUERY","Plan":{"Node Type":"Index Scan","Schema":"sales","Relation Name":"orders","Plan Rows":300,"Actual Rows":50,"Actual Loops":0,"Filter":"PRIVATE_SECOND_FILTER"}}]';
  const candidate=secondArtifact.replace('"Actual Rows":50,"Actual Loops":0','"Actual Rows":50,"Actual Loops":1');
  async function importA(){
    fireEvent.change(screen.getByLabelText("Import PostgreSQL EXPLAIN JSON"),{target:{files:[stubFile(artifact)]}});
    await screen.findByLabelText("Workload plan summary");
  }
  async function importB(content=candidate){
    fireEvent.change(screen.getByLabelText("Import second PostgreSQL EXPLAIN JSON"),{target:{files:[stubFile(content)]}});
    return await screen.findByLabelText("Plan comparison summary");
  }
  it("shows same-snapshot comparison with neutral deltas and preserves both inspectors and privacy",async()=>{
    const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
    render(<WorkloadView model={model} scope={scope} onConnect={onConnect}/>);
    expect(screen.queryByRole("button",{name:"Compare a second plan"})).toBeNull();
    await importA();expect(screen.getByRole("button",{name:"Compare a second plan"})).toBeTruthy();
    const summary=await importB();
    expect(summary.textContent).toContain("Same selected snapshot");
    expect(summary.textContent).toContain("Partial evidence / correspondence");
    expect(summary.textContent).toContain("Seq Scan");
    expect(summary.textContent).toContain("Index Scan");
    expect(summary.textContent).toContain("sales.orders");
    expect(summary.textContent).toContain("No delta: at least one field is unavailable.");
    expect(summary.textContent).toContain("not a benchmark, speedup");
    expect(document.body.textContent).not.toMatch(/PRIVATE_/);
    for(const name of ["Download Plan A sanitized summary","Download Plan B sanitized summary"]){
      expect(screen.getByRole("button",{name}).getAttribute("aria-describedby")).toBe("workload-export-note");
    }
    fireEvent.click(screen.getByRole("button",{name:/^Plan A$/}));
    expect(screen.getByLabelText("Workload plan summary").textContent).toContain("Seq Scan");
    fireEvent.click(screen.getByRole("button",{name:/^Plan B$/}));
    expect(screen.getByLabelText("Workload plan summary").textContent).toContain("Index Scan");
    fireEvent.click(screen.getByRole("button",{name:/^Comparison$/}));
    expect(screen.getByLabelText("Plan comparison summary")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Clear comparison"}));
    expect(screen.queryByLabelText("Plan comparison summary")).toBeNull();
    expect(screen.getByLabelText("Workload plan summary").textContent).toContain("Seq Scan");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("replacing B with malformed or oversized data discards only B and never exposes payloads",async()=>{
    render(<WorkloadView model={model} scope={scope} onConnect={onConnect}/>);
    await importA();await importB();
    const input=screen.getByLabelText("Import second PostgreSQL EXPLAIN JSON");
    fireEvent.change(input,{target:{files:[stubFile(secondArtifact)]}});
    expect((await screen.findByRole("alert")).textContent).toContain("Plan B:");
    expect(screen.queryByLabelText("Plan comparison summary")).toBeNull();
    expect(screen.getByLabelText("Workload plan summary").textContent).toContain("Seq Scan");
    const big=stubFile("PRIVATE_TOO_BIG",PLAN_MAX_BYTES+1);
    fireEvent.change(input,{target:{files:[big]}});
    expect(screen.getByRole("alert").textContent).toContain("256 KiB");
    expect(big.text).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/PRIVATE_/);
  });
  it("rejects delayed reads after clearing/replacing A, switching snapshot, or entering synthetic practice",async()=>{
    const {rerender}=render(<WorkloadView model={model} scope={scope} onConnect={onConnect}/>);
    await importA();
    let resolve!:(s:string)=>void;
    const delayed=()=>({size:candidate.length,text:vi.fn(()=>new Promise<string>(r=>{resolve=r;}))});
    fireEvent.change(screen.getByLabelText("Import second PostgreSQL EXPLAIN JSON"),{target:{files:[delayed()]}});
    fireEvent.click(screen.getByRole("button",{name:"Clear comparison"}));
    await act(async()=>resolve(candidate));
    expect(screen.queryByLabelText("Plan comparison summary")).toBeNull();
    fireEvent.change(screen.getByLabelText("Import second PostgreSQL EXPLAIN JSON"),{target:{files:[delayed()]}});
    const newScope={...scope,versionId:"v2"};
    rerender(<WorkloadView model={model} scope={newScope} onConnect={onConnect}/>);
    await act(async()=>resolve(candidate));
    expect(screen.queryByLabelText("Workload plan summary")).toBeNull();
    expect(screen.queryByLabelText("Plan comparison summary")).toBeNull();
    await importA();await importB();
    await importA(); // replacing A clears B
    expect(screen.queryByLabelText("Plan comparison summary")).toBeNull();
    expect(screen.getByRole("button",{name:"Compare a second plan"})).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Import second PostgreSQL EXPLAIN JSON"),{target:{files:[delayed()]}});
    fireEvent.click(screen.getByRole("button",{name:"Try synthetic plan"}));
    await act(async()=>resolve(candidate));
    expect(screen.queryByLabelText("Plan comparison summary")).toBeNull();
    expect(screen.queryByRole("button",{name:"Compare a second plan"})).toBeNull();
    expect(screen.getByLabelText("Workload plan summary").textContent).toContain("Synthetic · fictional");
  });
});
