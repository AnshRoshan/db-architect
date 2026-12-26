/** Versioned, explicitly supplied PostgreSQL metadata fixture. This is not a
 * DDL parser, an application capture manifest, or a proof of database state. */
import { createHash } from "node:crypto";
import { parseDsl } from "./dsl";
import { entityId, fieldId, indexId, constraintId, relId, modelStats, SCHEMA_MODEL_VERSION, type SchemaModel } from "./schema-model";

export const OFFLINE_INPUT_FORMAT = "db-architect.pg-review-input";
export const OFFLINE_INPUT_VERSION = 1;
export const OFFLINE_INPUT_MAX_BYTES = 512 * 1024;
export const OFFLINE_INPUT_LIMITS = {
  namespaces: 32, tables: 200, fieldsPerTable: 100, indexesPerTable: 64,
  constraintsPerTable: 64, columnsPerKey: 16, totalFields: 4_000,
  totalIndexes: 1_500, totalConstraints: 1_500, jsonDepth: 12,
} as const;

export type OfflineCoverage = "complete_subset" | "partial" | "unknown";
export type OfflineScope = { store: string; includedNamespaces: string[]; excludedNamespaces: string[]; coverage: OfflineCoverage };
export type OfflineField = { name: string; type: string; nullable: boolean };
export type OfflineIndex = { name: string; columns: string[]; unique: boolean; method: "btree" };
export type OfflineAction = "NO ACTION" | "RESTRICT" | "CASCADE" | "SET NULL" | "SET DEFAULT";
export type OfflineConstraint =
  | { name: string; kind: "primary_key" | "unique"; columns: string[] }
  | { name: string; kind: "foreign_key"; columns: string[]; referencedEntity: string; referencedColumns: string[]; onDelete: OfflineAction; onUpdate: OfflineAction };
export type OfflineEntity = { name: string; kind: "table"; fields: OfflineField[]; indexes: OfflineIndex[]; constraints: OfflineConstraint[] };
export type OfflineInput = {
  format: typeof OFFLINE_INPUT_FORMAT; version: typeof OFFLINE_INPUT_VERSION; engine: "postgres";
  scope: OfflineScope; entities: OfflineEntity[];
};

export type OfflineErrorCode = "invalid_json" | "duplicate_json_key" | "unsupported_format" | "invalid_shape" | "invalid_identifier" |
  "unsupported_type" | "unsupported_metadata" | "ambiguous_identity" | "invalid_reference" | "input_limit" |
  "scope_mismatch" | "internal_review_error" | "input_unavailable" | "invalid_arguments";
export class OfflineReviewError extends Error {
  readonly code: OfflineErrorCode;
  constructor(code: OfflineErrorCode) { super(code); this.name = "OfflineReviewError"; this.code = code; }
}
export const fail = (code: OfflineErrorCode): never => { throw new OfflineReviewError(code); };
export const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const bytes = (s: string) => new TextEncoder().encode(s).byteLength;
const id = /^[a-z_][a-z0-9_]{0,62}$/;
const fullId = /^[a-z_][a-z0-9_]{0,62}\.[a-z_][a-z0-9_]{0,62}$/;
const scalarTypes = new Set(["smallint","integer","bigint","text","boolean","uuid","date","timestamp","timestamptz",
  "json","jsonb","bytea","real","double precision","numeric","varchar","inet","cidr","interval"]);
const actions = new Set<OfflineAction>(["NO ACTION","RESTRICT","CASCADE","SET NULL","SET DEFAULT"]);
const byName = <T extends { name: string }>(a: T,b: T) => cmp(a.name,b.name);

function isRecord(x: unknown): x is Record<string,unknown> { return !!x && typeof x === "object" && !Array.isArray(x); }
function record(x: unknown, keys: readonly string[]): Record<string,unknown> {
  if (!isRecord(x)) return fail("invalid_shape");
  const actual = Object.keys(x);
  if (actual.some(k => !keys.includes(k))) return fail("unsupported_metadata");
  if (keys.some(k => !Object.hasOwn(x,k))) return fail("invalid_shape");
  return x;
}
function list(x: unknown,max: number,min=0): unknown[] {
  if (!Array.isArray(x) || x.length < min) return fail("invalid_shape");
  if (x.length > max) return fail("input_limit");
  return x;
}
function unique<T>(values: T[]): T[] {
  if (new Set(values).size !== values.length) return fail("ambiguous_identity");
  return values;
}
function ident(x: unknown): string { return typeof x === "string" && x===x.trim() && id.test(x) ? x : fail("invalid_identifier"); }
function qualified(x: unknown): string { return typeof x === "string" && x===x.trim() && fullId.test(x) ? x : fail("invalid_identifier"); }
function bool(x: unknown): boolean { return typeof x === "boolean" ? x : fail("invalid_shape"); }
function typeOf(x: unknown): string {
  if (typeof x !== "string" || x!==x.trim()) return fail("unsupported_type");
  if (scalarTypes.has(x)) return x;
  if (/^(?:varchar|char)\([1-9][0-9]{0,3}\)$/.test(x)) return x;
  const m = /^numeric\(([1-9][0-9]{0,3}),([0-9]|[1-9][0-9]{1,3})\)$/.exec(x);
  if (m && Number(m[1]) <= 1000 && Number(m[2]) <= Number(m[1])) return x;
  return fail("unsupported_type");
}
function action(x: unknown): OfflineAction {
  return typeof x === "string" && actions.has(x as OfflineAction) ? x as OfflineAction : fail("unsupported_metadata");
}
function cols(x:unknown): string[] { return unique(list(x,OFFLINE_INPUT_LIMITS.columnsPerKey,1).map(ident)); }

/** JSON.parse validates syntax. Scan its string/object tokens as well to refuse
 * duplicate keys (including escaped equivalent keys) and deep documents before
 * converting to the normalized subset. No unknown data is retained. */
function parseJson(text:string):unknown {
  if(bytes(text)>OFFLINE_INPUT_MAX_BYTES)return fail("input_limit");
  let value:unknown;
  try { value=JSON.parse(text); } catch { return fail("invalid_json"); }
  const stack:(Set<string>|null)[]=[];
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==="{"||c==="["){
      stack.push(c==="{"?new Set<string>():null);
      if(stack.length>OFFLINE_INPUT_LIMITS.jsonDepth)return fail("input_limit");
    }else if(c==="}"||c==="]")stack.pop();
    else if(c==='"'){
      const start=i;
      for(i++;i<text.length;i++){if(text[i]==="\\"){i++;continue;}if(text[i]==='"')break;}
      let next=i+1;
      while(next<text.length&&/[ \r\n\t]/.test(text[next]))next++;
      if(text[next]===":"){
        const seen=stack.at(-1);
        const key=JSON.parse(text.slice(start,i+1)) as string;
        if(!seen||seen.has(key))return fail("duplicate_json_key");
        seen.add(key);
      }
    }
  }
  return value;
}

function normalScope(raw:unknown):OfflineScope{
  const s=record(raw,["store","includedNamespaces","excludedNamespaces","coverage"]);
  const includedNamespaces=unique(list(s.includedNamespaces,OFFLINE_INPUT_LIMITS.namespaces,1).map(ident)).sort(cmp);
  const excludedNamespaces=unique(list(s.excludedNamespaces,OFFLINE_INPUT_LIMITS.namespaces).map(ident)).sort(cmp);
  if(includedNamespaces.some(n=>excludedNamespaces.includes(n)))return fail("ambiguous_identity");
  if(s.coverage!=="complete_subset"&&s.coverage!=="partial"&&s.coverage!=="unknown")return fail("invalid_shape");
  // Never infer same connection/database identity from this caller label.
  return {store:ident(s.store),includedNamespaces,excludedNamespaces,coverage:s.coverage};
}
function field(raw:unknown):OfflineField{
  const f=record(raw,["name","type","nullable"]);
  return {name:ident(f.name),type:typeOf(f.type),nullable:bool(f.nullable)};
}
function plainIndex(raw:unknown):OfflineIndex{
  const i=record(raw,["name","columns","unique","method"]);
  if(i.method!=="btree")return fail("unsupported_metadata");
  return {name:ident(i.name),columns:cols(i.columns),unique:bool(i.unique),method:"btree"};
}
function constraint(raw:unknown):OfflineConstraint{
  if(!isRecord(raw))return fail("invalid_shape");
  const kind=raw.kind;
  if(kind==="primary_key"||kind==="unique"){
    const c=record(raw,["name","kind","columns"]);
    return {name:ident(c.name),kind,columns:cols(c.columns)};
  }
  if(kind!=="foreign_key")return fail("unsupported_metadata");
  const c=record(raw,["name","kind","columns","referencedEntity","referencedColumns","onDelete","onUpdate"]);
  const columns=cols(c.columns),referencedColumns=cols(c.referencedColumns);
  if(columns.length!==referencedColumns.length)return fail("invalid_reference");
  return {name:ident(c.name),kind,columns,referencedEntity:qualified(c.referencedEntity),referencedColumns,onDelete:action(c.onDelete),onUpdate:action(c.onUpdate)};
}
function entity(raw:unknown):OfflineEntity{
  const e=record(raw,["name","kind","fields","indexes","constraints"]);
  if(e.kind!=="table")return fail("unsupported_metadata");
  const fields=list(e.fields,OFFLINE_INPUT_LIMITS.fieldsPerTable,1).map(field).sort(byName);
  const indexes=list(e.indexes,OFFLINE_INPUT_LIMITS.indexesPerTable).map(plainIndex).sort(byName);
  const constraints=list(e.constraints,OFFLINE_INPUT_LIMITS.constraintsPerTable).map(constraint).sort(byName);
  unique(fields.map(f=>f.name));unique(indexes.map(i=>i.name));unique(constraints.map(c=>c.name));
  const names=new Set(fields.map(f=>f.name));
  for(const key of [...indexes,...constraints])if(key.columns.some(c=>!names.has(c)))return fail("invalid_reference");
  const primary=constraints.filter(c=>c.kind==="primary_key");
  if(primary.length>1)return fail("ambiguous_identity");
  if(primary[0]?.columns.some(name=>fields.some(f=>f.name===name&&f.nullable)))return fail("invalid_reference");
  return {name:qualified(e.name),kind:"table",fields,indexes,constraints};
}

export type PreparedOfflineInput={
  input:OfflineInput;
  hash:string;
  model:SchemaModel;
  stats:ReturnType<typeof modelStats>;
  excludedReferences:number;
};

export function prepareOfflineInput(text:string):PreparedOfflineInput{
  const decoded=parseJson(text);
  if(!isRecord(decoded))return fail("invalid_shape");
  if(decoded.format!==OFFLINE_INPUT_FORMAT||decoded.version!==OFFLINE_INPUT_VERSION||decoded.engine!=="postgres")return fail("unsupported_format");
  const doc=record(decoded,["format","version","engine","scope","entities"]);
  const scope=normalScope(doc.scope);
  const entities=list(doc.entities,OFFLINE_INPUT_LIMITS.tables).map(entity).sort(byName);
  unique(entities.map(e=>e.name));
  const byEntity=new Map(entities.map(e=>[e.name,e]));
  const indexNames:string[]=[],relationshipIds:string[]=[],allIds:string[]=[];
  let fields=0,indexes=0,constraints=0,excludedReferences=0;
  const relationships:{name:string;from:string;fromColumns:string[];to:string;toColumns:string[]}[]=[];
  for(const e of entities){
    const [namespace,short]=e.name.split(".");
    if(!scope.includedNamespaces.includes(namespace))return fail("invalid_reference");
    fields+=e.fields.length;indexes+=e.indexes.length;constraints+=e.constraints.length;
    if(fields>OFFLINE_INPUT_LIMITS.totalFields||indexes>OFFLINE_INPUT_LIMITS.totalIndexes||constraints>OFFLINE_INPUT_LIMITS.totalConstraints)return fail("input_limit");
    const eid=entityId("postgres",namespace,short);
    allIds.push(eid,...e.fields.map(f=>fieldId(eid,f.name)),
      ...e.indexes.map(i=>indexId(eid,i.name)),...e.constraints.map(c=>constraintId(eid,c.name)));
    for(const i of e.indexes)indexNames.push(`${namespace}.${i.name}`);
    for(const c of e.constraints){
      if(c.kind!=="foreign_key")continue;
      const target=byEntity.get(c.referencedEntity);
      if(target){
        const targetFields=new Set(target.fields.map(f=>f.name));
        if(c.referencedColumns.some(name=>!targetFields.has(name)))return fail("invalid_reference");
      }else{
        if(!scope.excludedNamespaces.includes(c.referencedEntity.split(".")[0]))return fail("invalid_reference");
        excludedReferences++;
      }
      // The general DSL parser deduplicates derived FK edges by entity pair.
      // Give it all validated distinct ordered declarations explicitly, retaining
      // multiple mappings between the same tables instead of fabricating edges.
      relationshipIds.push(relId(e.name,c.columns,c.referencedEntity,c.referencedColumns));
      relationships.push({name:c.name,from:e.name,fromColumns:c.columns,to:c.referencedEntity,toColumns:c.referencedColumns});
    }
  }
  unique(indexNames);unique(relationshipIds);unique([...allIds,...relationshipIds]);
  const input:OfflineInput={format:OFFLINE_INPUT_FORMAT,version:OFFLINE_INPUT_VERSION,engine:"postgres",scope,entities};
  const dsl={
    engine:"postgres",database:scope.store,namespaces:scope.includedNamespaces,
    entities:entities.map(e=>({
      ...e,fields:e.fields.map(f=>({...f,primaryKey:e.constraints.some(c=>c.kind==="primary_key"&&c.columns.includes(f.name)),
        unique:e.constraints.some(c=>c.kind==="unique"&&c.columns.length===1&&c.columns[0]===f.name)})),
    })),
    relationships,
  };
  // Only a freshly normalized, allowlisted object crosses the existing parser.
  // Never pass arbitrary user input into the permissive DSL/SQL parsers.
  const {model}=parseDsl(JSON.stringify(dsl),"offline-review.json");
  if(model.engine!=="postgres"||model.schemaModelVersion!==SCHEMA_MODEL_VERSION||
    model.entities.length!==entities.length||model.relationships.length!==relationships.length)return fail("internal_review_error");
  model.catalog={namespaces:scope.includedNamespaces.map(name=>({name,tables:entities.filter(e=>e.name.startsWith(name+".")).length,views:0})),
    excludedNamespaces:scope.excludedNamespaces};
  model.sourceMetadata={source:"offline_metadata_fixture",importedAt:"",limitations:["Caller-supplied subset; not verified against a database."]};
  // Empty table set is permitted when explicitly supplied; it is not a parser
  // failure. No raw parser warnings or timestamps enter the report.
  model.warnings=[];
  return {input,hash:sha256(input),model,stats:modelStats(model),excludedReferences};
}

export function sameOfflineScope(a:OfflineScope,b:OfflineScope):boolean{
  return a.store===b.store&&JSON.stringify(a.includedNamespaces)===JSON.stringify(b.includedNamespaces)&&
    JSON.stringify(a.excludedNamespaces)===JSON.stringify(b.excludedNamespaces);
}
