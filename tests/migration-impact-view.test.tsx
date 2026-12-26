import React from "react";
import { afterEach,describe,expect,it,vi } from "vitest";
import { cleanup,fireEvent,render,screen } from "@testing-library/react";
import MigrationImpactView from "../src/components/views/migration-impact-view";
import { buildMigrationImpact } from "../src/lib/migration-impact";
import { parseSqlDdl } from "../src/lib/dsl";
import { diffModels } from "../src/lib/diff-migrate";
const sel={projectId:"p",sourceScanId:"s",targetScanId:"t"};
const a=parseSqlDdl("CREATE TABLE s.users(id integer PRIMARY KEY, status text);\nCREATE TABLE s.orders(id integer PRIMARY KEY, user_id integer REFERENCES s.users(id));\nCREATE TABLE s.items(id integer PRIMARY KEY, order_id integer REFERENCES s.orders(id));","fixture","postgres").model;
const b=parseSqlDdl("CREATE TABLE s.users(id integer PRIMARY KEY, status varchar(20));\nCREATE TABLE s.orders(id integer PRIMARY KEY, user_id integer REFERENCES s.users(id));\nCREATE TABLE s.items(id integer PRIMARY KEY, order_id integer, note text);","fixture","postgres").model;
const capture=(id:string,model:typeof a)=>({scan:{id,projectId:"p",engine:"postgres",dataStoreId:"store",status:"completed"},version:{id:`v-${id}`,scanId:id,projectId:"p",engine:"postgres",model,label:`Synthetic ${id}`},store:{id:"store",engine:"postgres",name:"Fixture store"}});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe("migration change-impact review view",()=>{
  it("renders independent captured sides and neutral paths, not a safety or causality claim or API request",()=>{
    const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
    const review=buildMigrationImpact(sel,capture("s",a),capture("t",b),diffModels(a,b));
    render(<MigrationImpactView review={review}/>);
    const region=screen.getByLabelText("Migration change impact review");
    expect(region.textContent).toContain("Before · source");expect(region.textContent).toContain("After · target");
    fireEvent.click(screen.getByRole("button",{name:"Review impact for s.users"}));
    expect(screen.getByLabelText("before indirect paths").textContent).toContain("s.items");
    expect(screen.getByLabelText("Before dependency evidence").textContent).toContain("user_id");
    expect(screen.queryByLabelText("after indirect paths")).toBeNull();
    expect(region.textContent).toContain("not affected rows, actual cascade/lineage, migration safety");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("shows explicit scope refusal without any previous review",()=>{
    render(<MigrationImpactView review={{status:"unavailable",selection:sel,reason:"different_store"}}/>);
    expect(screen.getByLabelText("Migration impact review unavailable").textContent).toContain("same attached datastore");
    expect(screen.queryByLabelText("Changed entity groups")).toBeNull();
  });
});
