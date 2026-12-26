import React from "react";
import { afterEach,describe,expect,it,vi } from "vitest";
import { cleanup,fireEvent,render,screen,within } from "@testing-library/react";
import AskDataView from "../src/components/views/ask-data-view";
import { parseSqlDdl } from "../src/lib/dsl";

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const model=parseSqlDdl("CREATE TABLE sales.orders (id integer PRIMARY KEY, status text);","commerce","postgres").model;
const scope={project:"Example",store:"core",scanId:"12345678-test",version:2,label:"Fixture",status:"completed"};

describe("Ask Data view",()=>{
  it("asks against the selected snapshot and refuses execution without external requests",()=>{
    const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
    render(<AskDataView model={model} scope={scope} onConnect={()=>{}}/>);
    expect(screen.getByLabelText("Ask Data scope").textContent).toContain("Example / core");
    const question=screen.getByLabelText("Data question");
    fireEvent.change(question,{target:{value:"Count rows in sales.orders"}});
    fireEvent.click(screen.getByRole("button",{name:"Ask"}));
    expect(screen.getByLabelText("Ask Data answer").textContent).toContain("SQL proposed · not executed");
    expect(screen.getByLabelText("SQL proposal").textContent).toContain('FROM "sales"."orders";');
    fireEvent.change(question,{target:{value:"Run SELECT * FROM sales.orders"}});
    fireEvent.click(screen.getByRole("button",{name:"Ask"}));
    expect(screen.getByLabelText("Ask Data answer").textContent).toContain("Execution is not available");
    expect(screen.queryByLabelText("SQL proposal")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("offers isolated synthetic practice, clears results on recipe change, and only computes on Run",()=>{
    const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
    render(<AskDataView model={null} scope={null} onConnect={()=>{}}/>);
    expect(screen.getByText("Select a captured schema")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Synthetic practice"}));
    expect(screen.queryByLabelText("Synthetic result")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Run sample"}));
    expect(within(screen.getByLabelText("Synthetic result")).getByText("5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:/How many units by category/}));
    expect(screen.queryByLabelText("Synthetic result")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Run sample"}));
    expect(within(screen.getByLabelText("Synthetic result")).getByText("Pen")).toBeTruthy();
    expect(within(screen.getByLabelText("Synthetic result")).getByText("7")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("opt-in count UI",()=>{
  it("requires a server review and explicit consent; no query on tab open",async()=>{
    const m=structuredClone(model);m.entities[0].metadata={pgRelationKind:"r",pgRelationOid:"12345"};
    const fetch=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({kind:"review",token:"opaque",sql:"SELECT pg_catalog.count(*) FROM ONLY \"sales\".\"orders\";",expiresAt:Date.now()+120000,note:"Count only"})})
      .mockResolvedValueOnce({ok:true,json:async()=>({kind:"result",count:"5",observedAt:new Date().toISOString()})});
    vi.stubGlobal("fetch",fetch);
    render(<AskDataView model={m} scope={{...scope,projectId:"p",versionId:"v",liveCountReady:true}} onConnect={()=>{}}/>);
    fireEvent.click(screen.getByRole("button",{name:"Live count · opt-in"}));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"Prepare live review"}));
    await screen.findByLabelText("Approved SQL");
    const run=screen.getByRole("button",{name:"Run approved count"}) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(run.disabled).toBe(false);
    fireEvent.click(run);
    await screen.findByLabelText("Live count result");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({action:"run",token:"opaque",consent:true});
    expect(screen.queryByRole("button",{name:"Run approved count"})).toBeNull();
  });
});
