import React from "react";
import { afterEach,describe,expect,it,vi } from "vitest";
import { cleanup,fireEvent,render,screen,within } from "@testing-library/react";
import DependencyImpactView from "../src/components/views/dependency-impact-view";
import type { ImpactModel,ImpactScope } from "../src/lib/dependency-impact";

const model:ImpactModel={
  entities:["auth.users","sales.orders","sales.items","catalog.products"].map(name=>({id:name,name,fields:["id","tenant","ref","tenant_ref"].map(name=>({name}))})),
  relationships:[
    {id:"a",fromEntity:"sales.orders",toEntity:"auth.users",fromColumns:["tenant_ref","ref"],toColumns:["tenant","id"],provenance:"explicit"},
    {id:"b",fromEntity:"sales.items",toEntity:"sales.orders",fromColumns:["ref"],toColumns:["id"],provenance:"explicit"},
    {id:"c",fromEntity:"auth.users",toEntity:"catalog.products",fromColumns:["ref"],toColumns:["id"],provenance:"inferred_schema"},
    {id:"d",fromEntity:"auth.users",toEntity:"PRIVATE_MISSING_RELATION",fromColumns:["ref"],toColumns:["id"],provenance:"explicit"},
  ],
  warnings:["PRIVATE_CAPTURE_WARNING"],
};
const scope:ImpactScope={projectId:"fixture",storeId:"store",scanId:"synthetic-scan",versionId:"version",project:"Synthetic project",store:"Core",status:"partial"};
const root={id:"auth.users",name:"auth.users"};
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe("dependency impact read-only UI",()=>{
  it("shows exact directed paths and ordered mappings, separates inferred links and refuses raw boundary names without any network",()=>{
    const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
    render(<DependencyImpactView model={model} scope={scope} entity={root}/>);
    const section=screen.getByLabelText("Dependency and change impact");
    expect(section.textContent).toContain("Partial / bounded evidence");
    expect(section.textContent).toContain("Captured metadata only");
    expect(section.textContent).toContain("No execution");
    const direct=screen.getByLabelText("Direct declared relationships");
    expect(direct.textContent).toContain("sales.orders");
    expect(direct.textContent).toContain("2 ordered fields");
    expect(Array.from(direct.querySelectorAll("ol li")).map(row=>row.textContent)).toEqual(["1tenant_reftenant","2refid"]);
    fireEvent.click(screen.getByRole("button",{name:"Inspect path to sales.items"}));
    const path=screen.getByLabelText("Selected declared path");
    expect(path.textContent).toContain("2 hops");
    expect(path.textContent).toContain("sales.items");
    expect(path.textContent).toContain("sales.orders");
    expect(path.textContent).toContain("not transitive column lineage");
    expect(within(section).getByLabelText("Non-authoritative links").textContent).toContain("catalog.products");
    expect(section.textContent).not.toMatch(/PRIVATE_/);
    fireEvent.click(screen.getByRole("button",{name:/^References:/}));
    expect(screen.queryByLabelText("Selected declared path")).toBeNull();
    expect(section.textContent).toContain("No other captured entity reached");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not display a prior snapshot when authorization/scope becomes unavailable",()=>{
    const {rerender}=render(<DependencyImpactView model={model} scope={scope} entity={root}/>);
    expect(screen.getByLabelText("Dependency and change impact")).toBeTruthy();
    rerender(<DependencyImpactView model={model} scope={null} entity={root}/>);
    expect(screen.queryByLabelText("Dependency and change impact")).toBeNull();
    expect(screen.getByLabelText("Dependency impact unavailable").textContent).not.toContain("auth.users");
  });
});
