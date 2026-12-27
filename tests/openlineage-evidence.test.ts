// @vitest-environment node
import {describe,expect,it} from "vitest";
import {parseSqlDdl} from "@/lib/dsl";
import {deriveCaptureManifest} from "@/lib/capture-manifest";
import type {CaptureSelection} from "@/lib/capture-manifest-contract";
import {inspectLineage,exportLineage,LineageError,SCHEMA,LIMIT,lineageScope} from "@/lib/openlineage-evidence";

const s:CaptureSelection={projectId:"10000000-0000-4000-8000-000000000001",storeId:"20000000-0000-4000-8000-000000000002",
  scanId:"30000000-0000-4000-8000-000000000003",versionId:"40000000-0000-4000-8000-000000000004",engine:"postgres",terminalStatus:"partial"};
const model=parseSqlDdl("CREATE TABLE raw.orders(id integer);\nCREATE TABLE sales.orders(id integer);","shop","postgres").model;
const m=deriveCaptureManifest({scan:{id:s.scanId,projectId:s.projectId,dataStoreId:s.storeId,engine:s.engine,status:s.terminalStatus,source:"upload"},
  version:{id:s.versionId,projectId:s.projectId,scanId:s.scanId,engine:s.engine,version:1,createdAt:"2026-01-05T00:00:00.000Z",model},versionCount:1,
  project:{id:s.projectId},store:{id:s.storeId,projectId:s.projectId,engine:s.engine}},s.projectId,s.scanId);
const ns="private-external-store";
const full={schemaURL:SCHEMA+"#/definitions/RunEvent",eventType:"START",eventTime:"2026-01-01T12:00:00.001+10:00",
  producer:"https://example.invalid/private-job-producer",run:{runId:"12345678-1234-4321-a123-123456789abc",facets:{private:"PRIVATE_RUN"}},
  job:{namespace:"PRIVATE_JOB_NAMESPACE",name:"PRIVATE_JOB_NAME",facets:{sql:"PRIVATE_QUERY"}},inputs:[{namespace:ns,name:"shop.raw.orders",facets:{schema:"PRIVATE_COLUMN"}}]};
const end={...full,eventType:"COMPLETE",eventTime:"2026-01-01T02:02:00Z",inputs:undefined,outputs:[{namespace:ns,name:"shop.sales.orders"}]};
const exec=(xs:unknown[],binding=ns,mod=model)=>inspectLineage(JSON.stringify(xs),binding,mod,m,s);

describe("capture-local direct run evidence",()=>{
  it("normalizes offset times, accumulates event-side observations and removes repeat projections deterministically",()=>{
    const middle={...full,eventType:"RUNNING",eventTime:"2026-01-01T02:01:00Z",inputs:undefined};
    const x=exec([end,middle,full,{...full,irrelevant:"PRIVATE_IGNORE"}]);expect(x).toEqual(exec([middle,full,full,end]));
    expect(x).toMatchObject({events:4,duplicates:1,directLinks:2,runs:[{run:"run-1",job:"job-1",producer:"producer-1",firstAt:"2026-01-01T02:00:00.001Z",chronology:"earlier_than_capture",status:"complete",events:3,
      edges:[{direction:"input",name:"raw.orders"},{direction:"output",name:"sales.orders"}]}]});
    const exported=exportLineage(x,m,s);
    expect(exported).not.toMatch(/private|PRIVATE|12345678-1234|example\.invalid|facets|rowCount/);
    expect(x.scope).toMatchObject({storeId:s.storeId,terminalStatus:"partial"});
  });
  it("handles unreported sides versus explicitly empty lists, incomplete lifecycle and unsupported transitions",()=>{
    const x=exec([{...full,inputs:[]},{...end,outputs:undefined}]);
    expect(x.runs[0]).toMatchObject({status:"complete",edges:[],inputsReported:true,outputsReported:false});
    expect(exec([end]).runs[0]).toMatchObject({status:"incomplete",edges:[]});
    for(const eventType of ["FAIL","ABORT","OTHER"])expect(exec([full,{...end,eventType}]).runs[0]).toMatchObject({status:"unsupported",edges:[]});
    expect(exec([full,end,{...end,eventType:"FAIL"}]).runs[0]).toMatchObject({status:"conflicting",edges:[]});
  });
  it.each([
    {...end,job:{...end.job,name:"different"}},{...end,producer:"urn:other:producer"},{...end,eventTime:"2025-01-01T00:00:00Z"},
  ])("withholds contradictory runs from the graph",event=>{
    expect(exec([full,event]).runs[0]).toMatchObject({status:"conflicting",edges:[]});
  });
  it("withholds RUNNING records tied to either transition boundary, regardless of file order",()=>{
    for(const eventTime of [full.eventTime,end.eventTime]){
      const middle={...full,eventType:"RUNNING",eventTime};
      const a=exec([full,middle,end]),b=exec([end,middle,full]);
      expect(a).toEqual(b);expect(a.runs[0]).toMatchObject({status:"conflicting",edges:[]});
    }
    expect(exec([full,{...end,eventTime:full.eventTime}]).runs[0].status).toBe("complete");
  });
  it("keeps distinct runs separate even for the same job; never infers an asset-to-asset link",()=>{
    const run={runId:"99999999-1234-4321-a123-123456789abc"};
    const x=exec([end,full,{...full,run},{...end,run}]);
    expect(x.runs.map(r=>[r.run,r.job,r.producer,r.edges.length])).toEqual([["run-1","job-1","producer-1",2],["run-2","job-1","producer-1",2]]);
    expect(x.runs.flatMap(r=>r.edges.map(e=>Object.keys(e)))).toEqual(Array(4).fill(["direction","entityId","name"]));
  });
  it("refuses to alias case, namespaces, database, quoted/delimited names or ambiguous capture IDs",()=>{
    const outputs=[{namespace:"other",name:"shop.sales.orders"},{namespace:ns,name:"shop.sales.ORDERS"},{namespace:ns,name:"other.sales.orders"},
      {namespace:ns,name:'shop.sales."orders"'},{namespace:ns,name:"shop.sales.sub.orders"}];
    expect(exec([full,{...end,outputs}]).runs[0]).toMatchObject({unbound:{otherNamespace:1,otherDatabase:1,missingObject:1,unsupportedName:2}});
    expect(exec([full,end],"DIFFERENT").runs[0]).toMatchObject({edges:[],unbound:{otherNamespace:2}});
    const duplicate={...model,entities:[...model.entities,{...model.entities[0]}]};
    expect(exec([full,end],ns,duplicate).runs[0].unbound.ambiguousObject).toBe(1);
  });
  it("rejects stale store/version/receipt, unattached captures and malformed or incompatible event batches",()=>{
    const x=exec([full,end]);expect(m.status).toBe("ready");if(m.status!=="ready")throw Error();
    expect(()=>exportLineage(x,{...m,sha256:"0".repeat(64)},s)).toThrow(LineageError);
    expect(()=>exportLineage(x,m,{...s,storeId:s.projectId})).toThrow(LineageError);
    expect(lineageScope({...m,scope:{...m.scope,storeId:null}},{...s,storeId:null})).toBeNull();
    for(const change of [{schemaURL:"https://PRIVATE.invalid/arbitrary"},{eventType:"UNRECOGNIZED"},{eventTime:"2026-02-31T00:00:00Z"},
      {eventTime:"2026-01-01T00:00:00-00:00"},{inputs:[{namespace:ns}]},{run:{runId:"PRIVATE"}}])expect(()=>exec([{...full,...change}])).toThrow(LineageError);
  });
  it("enforces JSON duplicates including escaped keys, recursive structure and byte/event/reference/graph bounds",()=>{
    const read=(t:string)=>inspectLineage(t,ns,model,m,s);
    expect(()=>read('[{"x":1,"\\u0078":2}]')).toThrow(/Duplicate JSON keys/);
    expect(()=>read("[".repeat(60)+"]".repeat(60))).toThrow(/limit/);
    expect(()=>read(" ".repeat(LIMIT.bytes+1))).toThrow(/limit/);
    expect(()=>exec(Array(LIMIT.events+1).fill(full))).toThrow(/limit/);
    expect(()=>exec([{...full,inputs:Array(LIMIT.datasetsPerSide+1).fill(full.inputs[0])}])).toThrow(/limit/);
    const inputs=Array.from({length:64},(_,i)=>({namespace:ns,name:"shop.raw.order"+i}));
    expect(()=>exec(Array(33).fill({...full,inputs}))).toThrow(/limit/);
    const many={...model,entities:inputs.map((_,i)=>({...model.entities[0],name:"raw.order"+i,namespace:"raw",shortName:"order"+i,id:i.toString(16).padStart(16,"0")}))};
    const xs=Array.from({length:9},(_,i)=>{const run={runId:i.toString(16).padStart(8,"0")+"-1234-4321-a123-123456789abc"};return [{...full,run,inputs},{...end,run,outputs:[]}];}).flat();
    expect(()=>exec(xs,ns,many)).toThrow(/limit/);
  });
});
