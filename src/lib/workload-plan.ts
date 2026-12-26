/**
 * Offline PostgreSQL EXPLAIN JSON diagnostics. Browser-safe: no database,
 * credentials, network or persistence. Retains only allowlisted operators,
 * bounded numeric fields, generated node IDs and exact captured identifiers.
 * Unknown/ambiguous imported names, labels, SQL, expressions, settings,
 * parameters, worker/JIT/trigger details and raw JSON are never echoed.
 */
export const PLAN_MAX_BYTES=256*1024;
export const PLAN_MAX_NODES=160;
export const PLAN_MAX_DEPTH=20;
const MAX_METRIC=1e12;
const MAX_LOOPS=1e9;
const LARGE_ROWS=10_000;
const RATIO_THRESHOLD=10;
const MIN_GAP=100;

export type WorkloadScope={projectId:string;storeId:string;scanId:string;versionId:string;project:string;store:string;label?:string|null;version?:number|null;status:string};
export type WorkloadEntity={id:string;name:string;namespace:string;shortName:string;kind:string;indexes?:{name:string}[]};
export type WorkloadModel={engine:string;namespaces:string[];entities:WorkloadEntity[]};
type Snapshot={
  scan:{id:string;projectId?:string;dataStoreId?:string|null;engine:string;status:string};
  version:{id?:string;scanId?:string;projectId?:string;model:WorkloadModel}|null;
  store?:{id:string;engine?:string}|null;
};
/** Asynchronous detail responses must match *every* selected source identity. */
export function selectedWorkloadSnapshot<T extends Snapshot>(detail:T|null,projectId:string,scanId:string):T|null {
  if(!detail||!projectId||!scanId||detail.scan.id!==scanId||detail.scan.projectId!==projectId||
    !detail.scan.dataStoreId||detail.store?.id!==detail.scan.dataStoreId||detail.store.engine!=="postgres"||
    detail.scan.engine!=="postgres"||!["completed","partial"].includes(detail.scan.status)||
    !detail.version?.id||detail.version.scanId!==scanId||detail.version.projectId!==projectId||
    detail.version.model.engine!=="postgres")return null;
  return detail;
}
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const own=(v:Record<string,unknown>,k:string)=>Object.prototype.hasOwnProperty.call(v,k);
const groups={
  scan:["Seq Scan","Sample Scan","Index Scan","Index Only Scan","Bitmap Heap Scan","Bitmap Index Scan","Tid Scan","Tid Range Scan","Foreign Scan","Subquery Scan","Function Scan","Table Function Scan","Values Scan","CTE Scan","Named Tuplestore Scan","WorkTable Scan","Custom Scan"],
  join:["Nested Loop","Hash Join","Merge Join"],
  aggregate:["Aggregate","Group","WindowAgg","Unique","SetOp","Sort","Incremental Sort","Hash","BitmapAnd","BitmapOr"],
  flow:["Append","Merge Append","Recursive Union","Gather","Gather Merge","Limit","Result","ProjectSet","Materialize","Memoize","LockRows","ModifyTable"],
} as const;
export type OperatorGroup=keyof typeof groups|"other";
const operatorMap=new Map<string,OperatorGroup>(Object.entries(groups).flatMap(([group,names])=>names.map(name=>[name,group as OperatorGroup])));
const relationOperators=new Set(["Seq Scan","Sample Scan","Index Scan","Index Only Scan","Bitmap Heap Scan","Tid Scan","Tid Range Scan","Foreign Scan","ModifyTable"]);
export type Binding=
  |{status:"matched";entityId:string;name:string;kind:"table"|"view"|"materialized_view"|"foreign_table"|"entity"}
  |{status:"missing_schema"|"unmatched"|"ambiguous"|"not_applicable"};
export type PlanNode={
  id:string;parentId:string|null;depth:number;ordinal:number;operator:string;group:OperatorGroup;
  binding:Binding;capturedIndex?:string;
  estimate:{rows:number|null;startupCost:number|null;totalCost:number|null};
  actual:{rowsPerLoop:number;loops:number;approxOutputRows:number|null;totalTimePerLoopMs:number|null;removedByFilterPerLoop:number|null}|null;
};
export type PlanSignal={nodeId:string;kind:"estimate_gap"|"large_seq_scan"|"repeated_loops"|"reported_time"|"modification";evidence:"estimated"|"reported_actual"|"plan_structure";title:string;detail:string};
export type PlanReport={
  format:"db-architect-workload-summary/v1";origin:"imported"|"synthetic";scope:WorkloadScope|null;
  evidence:"estimated"|"reported_runtime"|"mixed";planningTimeMs:number|null;executionTimeMs:number|null;
  nodes:PlanNode[];signals:PlanSignal[];
  summary:{operators:number;depth:number;relationNodes:number;matchedNodes:number;actualNodes:number;executedNodes:number;signals:number};
  limitations:string[];
};
export class WorkloadPlanError extends Error {
  constructor(public code:"size"|"json"|"shape"|"depth"|"nodes"|"metric"|"scope",message:string){super(message);this.name="WorkloadPlanError";}
}
const shape=()=>new WorkloadPlanError("shape","Choose one standard PostgreSQL EXPLAIN JSON document: an array containing one object with a Plan tree.");
const metricError=()=>new WorkloadPlanError("metric","A supported plan metric is malformed or outside the numeric limits. Export a fresh standard JSON plan.");
function metric(obj:Record<string,unknown>,key:string,max=MAX_METRIC,integer=false):number|null{
  if(!own(obj,key))return null;
  const v=obj[key];
  if(typeof v!=="number"||!Number.isFinite(v)||v<0||v>max||(integer&&!Number.isSafeInteger(v)))throw metricError();
  return v;
}
function hasNonemptyString(v:unknown):v is string{return typeof v==="string"&&v.length>0&&v.length<=256;}
function matchEntity(node:Record<string,unknown>,operator:string,model:WorkloadModel):{binding:Binding;capturedIndex?:string}{
  const relationBearing=relationOperators.has(operator)||own(node,"Relation Name");
  if(!relationBearing)return {binding:{status:"not_applicable"}};
  // Do not bind by casefolded or shortened names, aliases, query text, guessed
  // namespaces, index labels, or an unqualified search path.
  if(!hasNonemptyString(node["Relation Name"]))return {binding:{status:"unmatched"}};
  if(!hasNonemptyString(node.Schema))return {binding:{status:"missing_schema"}};
  const matches=model.entities.filter(e=>e.namespace===node.Schema&&e.shortName===node["Relation Name"]&&model.namespaces.includes(e.namespace));
  if(matches.length!==1)return {binding:{status:matches.length?"ambiguous":"unmatched"}};
  const e=matches[0];
  if(model.entities.filter(x=>x.id===e.id).length!==1)return {binding:{status:"ambiguous"}};
  const kind:Extract<Binding,{status:"matched"}>["kind"]=(["table","view","materialized_view","foreign_table"] as const).find(k=>k===e.kind)??"entity";
  // Retain only names from the authorized snapshot, not the imported string.
  const index=e.indexes?.filter(i=>i.name===node["Index Name"])??[];
  return {binding:{status:"matched",entityId:e.id,name:e.name,kind},...(index.length===1?{capturedIndex:index[0].name}:{})};
}
function approxRows(rows:number,loops:number):number|null{
  const n=rows*loops;
  return Number.isFinite(n)&&n<=Number.MAX_SAFE_INTEGER?n:null;
}
function signalsFor(n:PlanNode):PlanSignal[]{
  const out:PlanSignal[]=[];
  const add=(kind:PlanSignal["kind"],evidence:PlanSignal["evidence"],title:string,detail:string)=>out.push({nodeId:n.id,kind,evidence,title,detail});
  const est=n.estimate.rows,a=n.actual;
  if(a&&a.loops>0&&est!==null&&Math.abs(a.rowsPerLoop-est)>=MIN_GAP){
    const hi=Math.max(a.rowsPerLoop,est),lo=Math.min(a.rowsPerLoop,est);
    if(lo===0||hi/lo>=RATIO_THRESHOLD) add("estimate_gap","reported_actual",a.rowsPerLoop>est?"Reported rows exceed estimate":"Reported rows below estimate",
      "The per-loop actual output and estimate differ by at least 100 rows and 10× (or one value is zero). Check statistics, selectivity and plan conditions in a controlled environment; no index recommendation follows from this signal alone.");
  }
  if(n.operator==="Seq Scan"){
    const observed=a&&a.loops>0&&a.approxOutputRows!==null;
    if(observed&&a!.approxOutputRows!>=LARGE_ROWS) add("large_seq_scan","reported_actual","Large reported sequential-scan output",
      "Reported output across loops is approximately 10,000 rows or more. It does not measure all rows visited, disk reads, or whether the scan is appropriate.");
    else if((!a||a.loops===0)&&est!==null&&est>=LARGE_ROWS) add("large_seq_scan","estimated","Large estimated sequential-scan output",
      "The planner estimates at least 10,000 output rows per invocation. This is not measured execution, table cardinality or proof an index is needed.");
  }
  if(a&&a.loops>=100) add("repeated_loops","reported_actual","Repeated operator execution",
    "At least 100 loops are reported. Inspect the parent/child operator context and the approximate output volume; repeated loops alone do not establish an N+1 issue or bottleneck.");
  if(a&&a.loops>0&&a.totalTimePerLoopMs!==null&&a.totalTimePerLoopMs>=100) add("reported_time","reported_actual","Reported elapsed time ≥100 ms per loop",
    "Node times are inclusive averages per loop. They overlap child work and cannot be summed into total query latency or isolated as a bottleneck.");
  if(n.operator==="ModifyTable") add("modification","plan_structure","Modification operator is present",
    "The imported plan contains a data-modification operator. This tool only reads the JSON artifact and never executes or recommends running the underlying statement.");
  return out;
}
const LIMITATIONS=[
  "Only the imported JSON's allowlisted fields are shown. Its origin, age, completeness and relationship to the selected database are not verified.",
  "Qualified-name binding is an exact match to captured metadata, not proof that the artifact came from this store, version, role or schema state.",
  "Planner costs are unitless estimates, not milliseconds. Reported actual rows and times are per-loop averages; approximate output rows multiply rows × loops and can be rounded. Nodes with zero loops were not reported as executed.",
  "Node timings include child work and may overlap. Do not sum node rows, times, or costs across the plan. A single plan is not workload frequency, P95, throughput, or an index recommendation.",
  "Missing fields are unavailable, never imputed as zero. Original SQL, filter expressions, parameters, literals, worker details, raw plans and file names are not retained or included in the summary.",
];
/** Parse standard one-statement PostgreSQL EXPLAIN FORMAT JSON. All validation
 * errors are fixed messages; no caller-supplied text is included. */
export function analyzeWorkloadPlan(text:string,model:WorkloadModel,scope:WorkloadScope|null,origin:PlanReport["origin"]="imported"):PlanReport{
  if(model.engine!=="postgres"||(origin==="imported"&&!scope)||(origin==="synthetic"&&scope))throw new WorkloadPlanError("scope","Select a captured PostgreSQL project, datastore and version first.");
  if(typeof text!=="string"||text.length>PLAN_MAX_BYTES||new TextEncoder().encode(text).byteLength>PLAN_MAX_BYTES)
    throw new WorkloadPlanError("size","Plan file exceeds 256 KiB. Export a smaller single plan.");
  let document:unknown;
  try{document=JSON.parse(text);}catch{throw new WorkloadPlanError("json","Invalid JSON. Choose a standard PostgreSQL EXPLAIN JSON file, not SQL or text output.");}
  if(!Array.isArray(document)||document.length!==1||!record(document[0])||!record(document[0].Plan))throw shape();
  const root=document[0];
  const planningTimeMs=metric(root,"Planning Time"),executionTimeMs=metric(root,"Execution Time");
  const nodes:PlanNode[]=[],signals:PlanSignal[]=[];
  const stack:{raw:Record<string,unknown>;parentId:string|null;depth:number}[]=[{raw:root.Plan as Record<string,unknown>,parentId:null,depth:0}];
  while(stack.length){
    if(nodes.length>=PLAN_MAX_NODES)throw new WorkloadPlanError("nodes","Plan exceeds 160 operators. Use a smaller single query plan.");
    const {raw,parentId,depth}=stack.pop()!;
    if(depth>PLAN_MAX_DEPTH)throw new WorkloadPlanError("depth","Plan exceeds the 20-level nesting limit.");
    if(!hasNonemptyString(raw["Node Type"]))throw shape();
    const group=operatorMap.get(raw["Node Type"])??"other";
    const operator=group==="other"?"Other operator":raw["Node Type"];
    const rows=metric(raw,"Plan Rows"),startupCost=metric(raw,"Startup Cost"),totalCost=metric(raw,"Total Cost");
    if(startupCost!==null&&totalCost!==null&&startupCost>totalCost)throw metricError();
    const actualRows=metric(raw,"Actual Rows"),loops=metric(raw,"Actual Loops",MAX_LOOPS,true),actualTime=metric(raw,"Actual Total Time"),removed=metric(raw,"Rows Removed by Filter");
    if((actualRows===null)!==(loops===null)||actualRows===null&&(actualTime!==null||removed!==null)||loops===0&&(actualRows!==0||(actualTime??0)>0||(removed??0)>0))throw metricError();
    const ordinal=nodes.length+1,id=`n${ordinal}`;
    const n:PlanNode={id,parentId,depth,ordinal,operator,group,...matchEntity(raw,operator,model),estimate:{rows,startupCost,totalCost},
      actual:actualRows!==null&&loops!==null?{rowsPerLoop:actualRows,loops,approxOutputRows:approxRows(actualRows,loops),totalTimePerLoopMs:actualTime,removedByFilterPerLoop:removed}:null};
    nodes.push(n);signals.push(...signalsFor(n));
    if(own(raw,"Plans")){
      if(!Array.isArray(raw.Plans)||raw.Plans.some(p=>!record(p)))throw shape();
      if(raw.Plans.length+stack.length+nodes.length>PLAN_MAX_NODES)throw new WorkloadPlanError("nodes","Plan exceeds 160 operators. Use a smaller single query plan.");
      for(let i=raw.Plans.length-1;i>=0;i--)stack.push({raw:raw.Plans[i],parentId:id,depth:depth+1});
    }
  }
  const actualNodes=nodes.filter(n=>n.actual!==null).length;
  const evidence=actualNodes===nodes.length?"reported_runtime":actualNodes||executionTimeMs!==null?"mixed":"estimated";
  const safeScope=scope?{projectId:scope.projectId,storeId:scope.storeId,scanId:scope.scanId,versionId:scope.versionId,project:scope.project,store:scope.store,label:scope.label??null,version:scope.version??null,status:scope.status}:null;
  return {format:"db-architect-workload-summary/v1",origin,scope:safeScope,evidence,planningTimeMs,executionTimeMs,nodes,signals,
    summary:{operators:nodes.length,depth:Math.max(...nodes.map(n=>n.depth))+1,relationNodes:nodes.filter(n=>n.binding.status!=="not_applicable").length,
      matchedNodes:nodes.filter(n=>n.binding.status==="matched").length,actualNodes,executedNodes:nodes.filter(n=>(n.actual?.loops??0)>0).length,signals:signals.length},
    limitations:[...(origin==="synthetic"?["Fictional workshop plan and independent fixture schema. Values are illustrative, not measured in this app or associated with the selected source."]:[]),...LIMITATIONS]};
}

const EXAMPLE_MODEL:WorkloadModel={engine:"postgres",namespaces:["workshop"],entities:[
  {id:"fixture-orders",name:"workshop.orders",namespace:"workshop",shortName:"orders",kind:"table",indexes:[]},
  {id:"fixture-items",name:"workshop.items",namespace:"workshop",shortName:"items",kind:"table",indexes:[{name:"items_order_id_idx"}]},
]};
/** Independent fictional sample; does not touch the selected model/scope. */
export function syntheticWorkloadPlan():PlanReport{
  return analyzeWorkloadPlan(JSON.stringify([{Plan:{"Node Type":"Nested Loop","Startup Cost":1.25,"Total Cost":240,"Plan Rows":100,"Actual Rows":25000,"Actual Loops":1,"Actual Total Time":165.2,Plans:[
    {"Node Type":"Seq Scan",Schema:"workshop","Relation Name":"orders","Startup Cost":0,"Total Cost":110,"Plan Rows":100,"Actual Rows":12500,"Actual Loops":1,"Actual Total Time":24.5,"Rows Removed by Filter":4700},
    {"Node Type":"Index Scan",Schema:"workshop","Relation Name":"items","Index Name":"items_order_id_idx","Startup Cost":1.25,"Total Cost":2.12,"Plan Rows":1,"Actual Rows":2,"Actual Loops":12500,"Actual Total Time":0.01},
  ]},"Planning Time":0.6,"Execution Time":172.4}]),EXAMPLE_MODEL,null,"synthetic");
}
/** Local, explicit export of the sanitized projection only. */
export function serializeWorkloadSummary(report:PlanReport):string{return JSON.stringify(report,null,2);}
