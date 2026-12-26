/**
 * Ask Data plans against captured schema metadata only.
 *
 * This module is deliberately browser-safe and pure. It has no database client,
 * credential access, provider adapter, SQL interpreter, or persistence.
 * SQL is composed exclusively from reflected identifiers and fixed templates.
 */
import type { EntityModel, FieldModel, RelationshipModel, SchemaModel } from "./schema-model";
import { parseType } from "./type-map";
import { q, type SqlDialect } from "./sql-dialects";

type Field = Pick<FieldModel, "name" | "type" | "nullable" | "isPrimaryKey" | "isUnique">;
export type AskEntity = Pick<EntityModel, "id" | "name" | "shortName" | "namespace"> & {
  kind: string;
  fields: Field[];
  constraints: { name: string; kind: string; columns: string[]; referencedEntity?: string | null; referencedColumns?: string[] }[];
};
export type AskRelationship = Pick<RelationshipModel, "id" | "name" | "fromEntity" | "fromColumns" | "toEntity" | "toColumns"> & { provenance: string; cardinality: string };
export type AskDataModel = Pick<SchemaModel, "database" | "namespaces" | "warnings"> & {
  engine: string;
  entities: AskEntity[];
  relationships: AskRelationship[];
  sourceMetadata: { limitations: string[] };
};
export type Recipe = "inventory" | "describe" | "keys" | "relationships" | "count" | "group" | "projection" | "join";
export type AskRequest =
  | { kind: "inventory" }
  | { kind: "describe" | "keys" | "relationships" | "count"; entity?: string }
  | { kind: "group"; entity: string; field: string }
  | { kind: "projection"; entity: string; fields: string[] }
  | { kind: "join"; relationship: string };
export type AnswerTable = { title: string; columns: string[]; rows: string[][]; total: number };
export type AskAnswer = {
  status: "metadata" | "proposal" | "clarify" | "refused";
  title: string;
  explanation: string;
  evidence: string[];
  limitations: string[];
  tables: AnswerTable[];
  sql?: string;
  dialect?: SqlDialect;
};
/** Fail closed on any stale or incomplete async scan-detail response. */
export function selectedAskSnapshot<T extends { scan: { id: string; projectId?: string }; version: unknown }>(
  detail: T | null, projectId: string, scanId: string,
): T | null {
  return !!projectId && !!scanId && detail?.scan.id === scanId && detail.scan.projectId === projectId && Boolean(detail.version) ? detail : null;
}
const MAX_DISPLAY = 40;
const MAX_QUESTION = 500;
const LIMIT = 25;
const BASE_LIMITATION = "Captured schema metadata only; row counts, values, freshness and execution plans are not observed.";
const PLAN_LIMITATION = "SQL is a review artifact, not executed or validated against a running database. Review privileges, workload and sensitive columns before using it elsewhere.";
const SENSITIVE_NAME = /(?:password|passwd|secret|credential|token|api.?key|private.?key|key.?hash|ssn|credit.?card)/i;
const DIALECTS = new Set(["postgres", "mysql", "sqlite"]);

function table(title: string, columns: string[], rows: string[][]): AnswerTable {
  return { title, columns, rows: rows.slice(0, MAX_DISPLAY), total: rows.length };
}
function answer(model: AskDataModel, status: AskAnswer["status"], title: string, explanation: string,
  evidence: string[] = [], tables: AnswerTable[] = [], sql?: string): AskAnswer {
  const limitations = [BASE_LIMITATION];
  if (sql) limitations.push(PLAN_LIMITATION);
  if (model.sourceMetadata.limitations.length) limitations.push(...model.sourceMetadata.limitations.slice(0, 3));
  if (model.warnings.length) limitations.push(`The captured model has ${model.warnings.length} warning(s); review Explorer before relying on this plan.`);
  return { status, title, explanation, evidence: evidence.slice(0, 12), tables, limitations,
    ...(sql ? { sql, dialect: model.engine as SqlDialect } : {}) };
}
function clarify(model: AskDataModel, explanation: string): AskAnswer {
  return answer(model, "clarify", "Choose a captured object", explanation);
}
function entityMatch(model: AskDataModel, value?: string): AskEntity | AskAnswer {
  const needle = value?.trim();
  if (!needle) return clarify(model, "Select an entity or include its exact qualified name in the question.");
  // Qualified names and opaque entity IDs identify one captured object. Short
  // names never silently select the first of several namespaces.
  const exact = model.entities.filter(e => e.id === needle || e.name === needle);
  if (exact.length === 1) return exact[0];
  const fold = needle.toLowerCase();
  const matches = model.entities.filter(e => e.name.toLowerCase() === fold || e.shortName.toLowerCase() === fold);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) return clarify(model, `“${needle}” is ambiguous in this snapshot. Use a qualified name: ${matches.slice(0, 8).map(e => e.name).join(", ")}${matches.length > 8 ? ", …" : ""}.`);
  return clarify(model, `“${needle}” is not a captured entity. Choose from the schema selector; no object will be invented.`);
}
function fieldMatch(entity: AskEntity, value: string): Field | undefined {
  const exact = entity.fields.filter(f => f.name === value.trim());
  if (exact.length === 1) return exact[0];
  const matches = entity.fields.filter(f => f.name.toLowerCase() === value.trim().toLowerCase());
  return matches.length === 1 ? matches[0] : undefined;
}
const isAnswer = (e: AskEntity | AskAnswer): e is AskAnswer => "status" in e;
const isRelationalTable = (model: AskDataModel, entity: AskEntity) => DIALECTS.has(model.engine) && entity.kind === "table";
export function projectableFields(entity: AskEntity): Field[] {
  // A name-based precaution, not a PII classifier or execution permission.
  return entity.fields.filter(f => !SENSITIVE_NAME.test(f.name));
}
export function groupableFields(model: AskDataModel, entity: AskEntity): Field[] {
  if (!isRelationalTable(model, entity)) return [];
  return projectableFields(entity).filter(f => !["json", "bytes", "array", "other"].includes(parseType(f.type, model.engine as SqlDialect).family));
}

function entitySql(dialect: SqlDialect, entity: AskEntity): string {
  // Retain the captured namespace for multi-schema PG, multi-database MySQL,
  // and attached SQLite schema names; never rely on the execution search path.
  return entity.namespace ? `${q(dialect, entity.namespace)}.${q(dialect, entity.shortName)}` : q(dialect, entity.shortName);
}
function primaryKey(entity: AskEntity): string[] {
  const pk = entity.constraints.find(c => c.kind === "primary_key");
  return pk?.columns.length ? [...pk.columns] : entity.fields.filter(f => f.isPrimaryKey).map(f => f.name);
}
function relationRows(model: AskDataModel, entity?: AskEntity): string[][] {
  return model.relationships.filter(r => !entity || r.fromEntity === entity.name || r.toEntity === entity.name).map(r => [
    `${r.fromEntity} (${r.fromColumns.join(", ")})`,
    `${r.toEntity} (${r.toColumns.join(", ")})`,
    r.cardinality, r.provenance === "explicit" ? "Declared" : r.provenance === "user_confirmed" ? "User confirmed" : "Inferred / candidate",
  ]);
}
export function eligibleJoins(model: AskDataModel): AskRelationship[] {
  if (!DIALECTS.has(model.engine)) return [];
  return model.relationships.filter(r => {
    if (r.provenance !== "explicit" || !r.fromColumns.length || r.fromColumns.length !== r.toColumns.length) return false;
    const from = model.entities.find(e => e.name === r.fromEntity);
    const to = model.entities.find(e => e.name === r.toEntity);
    return !!from && !!to && from.kind === "table" && to.kind === "table" &&
      r.fromColumns.every(c => from.fields.some(f => f.name === c) && !SENSITIVE_NAME.test(c)) &&
      r.toColumns.every(c => to.fields.some(f => f.name === c) && !SENSITIVE_NAME.test(c));
  });
}

export function planAskData(model: AskDataModel, request: AskRequest): AskAnswer {
  if (request.kind === "inventory") {
    const namespaces = [...new Set([...model.namespaces, ...model.entities.map(e => e.namespace)])];
    const fields = model.entities.reduce((n,e) => n + e.fields.length, 0);
    const declared = model.relationships.filter(r => r.provenance === "explicit").length;
    return answer(model, "metadata", "Captured data inventory",
      `This snapshot has ${model.entities.length} entities, ${fields} top-level fields and ${model.relationships.length} recorded relationships (${declared} declared). It is not a live database count.`,
      [`${model.database} · ${model.engine}`, `${namespaces.length} captured namespace(s)`],
      [table("Entities by namespace", ["Namespace", "Entities", "Tables", "Top-level fields"], namespaces.map(namespace => {
        const entities = model.entities.filter(e => e.namespace === namespace);
        return [namespace, String(entities.length), String(entities.filter(e => e.kind === "table").length), String(entities.reduce((n,e) => n + e.fields.length, 0))];
      }))]);
  }
  if (request.kind === "join") {
    const relation = eligibleJoins(model).find(r => r.id === request.relationship);
    if (!relation) return answer(model, "refused", "No safe declared join in this snapshot",
      "The planner requires a recorded explicit, complete foreign-key column pairing between two captured relational tables. Inferred, cross-store, incomplete and credential-field links are not used as SQL joins.");
    const dialect = model.engine as SqlDialect;
    const from = model.entities.find(e => e.name === relation.fromEntity)!;
    const to = model.entities.find(e => e.name === relation.toEntity)!;
    const parentFields = relation.toColumns.map(c => `p.${q(dialect,c)}`);
    const on = relation.fromColumns.map((c, i) => `c.${q(dialect,c)} = p.${q(dialect,relation.toColumns[i])}`);
    const select = parentFields.map((expr, i) => `${expr} AS ${q(dialect, `referenced_key_${i + 1}`)}`);
    const sql = `SELECT ${select.join(", ")}, COUNT(*) AS ${q(dialect,"related_rows")}\nFROM ${entitySql(dialect, from)} AS c\nJOIN ${entitySql(dialect,to)} AS p\n  ON ${on.join("\n AND ")}\nGROUP BY ${parentFields.join(", ")}\nORDER BY ${q(dialect,"related_rows")} DESC, ${parentFields.join(", ")}\nLIMIT ${LIMIT};`;
    return answer(model, "proposal", "Related row counts", `Review counts of matched ${from.name} rows by the recorded referenced key in ${to.name}. Unmatched rows are excluded; a LIMIT bounds result groups, not input work.`,
      [`Declared relationship: ${relation.name}`, `${from.name} → ${to.name}`], [table("Declared column pairing", ["Referencing column", "Referenced column"], relation.fromColumns.map((c,i) => [`${from.name}.${c}`, `${to.name}.${relation.toColumns[i]}`]))], sql);
  }
  if (request.kind === "relationships" && !request.entity) {
    const rows = relationRows(model);
    return answer(model,"metadata","Relationship inventory",
      `The snapshot lists ${rows.length} relationships. Declared, user-confirmed and inferred links are distinguished; inferred links are not database constraints.`,
      [`${model.database} · recorded relationships`], [table("Recorded links", ["From", "To", "Cardinality", "Provenance"], rows)]);
  }
  const found = entityMatch(model,request.entity);
  if (isAnswer(found)) return found;
  const entity = found;
  const pk = primaryKey(entity);
  if (request.kind === "describe" || request.kind === "keys") {
    const columns = entity.fields.filter(f => request.kind === "describe" || pk.includes(f.name) || f.isUnique || entity.constraints.some(c => c.kind === "foreign_key" && c.columns.includes(f.name)));
    const rows = columns.map(f => [f.name, f.type, f.nullable ? "Yes" : "No", [
      ...(pk.includes(f.name) ? ["PK"] : []), ...(f.isUnique ? ["Unique"] : []),
      ...(entity.constraints.some(c => c.kind === "foreign_key" && c.columns.includes(f.name)) ? ["FK"] : []),
    ].join(", ") || "—"]);
    return answer(model,"metadata", request.kind === "keys" ? `Keys in ${entity.name}` : `Columns in ${entity.name}`,
      `${entity.name} is a captured ${entity.kind.replace("_"," ")} with ${entity.fields.length} top-level fields. ${pk.length ? `Recorded primary key: ${pk.join(", ")}.` : "No primary key is recorded in this model."}`,
      [`${entity.namespace} · ${entity.name}`, `${entity.constraints.length} recorded constraint(s)`],
      [table(request.kind === "keys" ? "Recorded key fields" : "Captured fields",["Field","Type","Nullable","Keys"],rows),
       ...(request.kind === "keys" ? [table("Declared key constraints",["Constraint","Kind","Columns","References"],
         entity.constraints.filter(c => ["primary_key","foreign_key","unique"].includes(c.kind)).map(c => [c.name,c.kind,c.columns.join(", "), c.referencedEntity ? `${c.referencedEntity} (${c.referencedColumns?.join(", ") ?? ""})` : "—"]))] : [])]);
  }
  if (request.kind === "relationships") {
    const rows = relationRows(model,entity);
    return answer(model,"metadata",`Relationships for ${entity.name}`, `The snapshot records ${rows.length} links involving this entity. Candidate links are not constraints.`,
      [entity.name], [table("Recorded links", ["From", "To", "Cardinality", "Provenance"],rows)]);
  }
  if (!isRelationalTable(model,entity)) return answer(model,"refused","SQL plan unavailable for this object",
    "SQL proposals currently support captured PostgreSQL, MySQL and SQLite tables only. Use metadata questions for collections, keyspaces, views, foreign tables and other engines.",[entity.name]);
  const dialect = model.engine as SqlDialect;
  const from = entitySql(dialect,entity);
  if (request.kind === "count") return answer(model,"proposal",`Count rows in ${entity.name}`,
    "This statement would return one live count if an operator ran it. It may scan the entire table; no count has been measured.",
    [`Captured table: ${entity.name}`],[],`SELECT COUNT(*) AS ${q(dialect,"row_count")}\nFROM ${from};`);
  if (request.kind === "group") {
    const field = fieldMatch(entity,request.field);
    if (!field || !groupableFields(model,entity).some(f => f.name === field.name)) return clarify(model,
      "Select an existing scalar, non-credential-named column. Unknown, binary, JSON and array fields are not supported for grouped counts.");
    const col = q(dialect,field.name);
    const sql = `SELECT ${col} AS ${q(dialect,"group_value")}, COUNT(*) AS ${q(dialect,"row_count")}\nFROM ${from}\nGROUP BY ${col}\nORDER BY ${q(dialect,"row_count")} DESC, ${q(dialect,"group_value")}\nLIMIT ${LIMIT};`;
    return answer(model,"proposal",`Count rows by ${field.name}`, `Rank up to ${LIMIT} observed values by row count, including a NULL group if present. The query may aggregate all input rows.`,
      [entity.name,`${field.name} · ${field.type}`],[],sql);
  }
  if (request.kind === "projection") {
    if (!request.fields.length || request.fields.length > 5) return clarify(model,"Choose one to five explicitly named columns; no SELECT * is generated.");
    const fields = request.fields.map(f => fieldMatch(entity,f));
    if (fields.some(f => !f || SENSITIVE_NAME.test(f.name))) return clarify(model,"Each projected column must be in the snapshot and not credential-named. Choose explicit columns; this is only a name-based precaution.");
    const names = [...new Set(fields.map(f => f!.name))];
    const stable = pk.length > 0 && pk.every(c=>entity.fields.some(f=>f.name===c)) ? pk : [];
    const order = stable.length ? `\nORDER BY ${stable.map(c=>q(dialect,c)).join(", ")}` : "";
    return answer(model,"proposal",`Preview selected fields from ${entity.name}`,
      `Return at most ${LIMIT} rows with explicitly chosen fields. ${stable.length ? "Recorded primary-key ordering is included." : "No key ordering is recorded; the selected rows may vary."} A LIMIT does not replace access controls or masking.`,
      [entity.name, `Projected fields: ${names.join(", ")}`],[],`SELECT ${names.map(c => q(dialect,c)).join(", ")}\nFROM ${from}${order}\nLIMIT ${LIMIT};`);
  }
  return clarify(model,"Choose one of the guided metadata or SQL proposal recipes.");
}

/** Finite natural-language patterns; no provider or free-form SQL generation. */
export function askMetadata(model: AskDataModel, input: string): AskAnswer {
  const question = input.trim().replace(/\?$/, "").trim();
  if (!question || question.length > MAX_QUESTION) return clarify(model,`Enter a supported question of up to ${MAX_QUESTION} characters.`);
  // Refuse raw SQL or requests to execute rather than interpreting them.
  if (/^(?:run|execute|select|insert|update|delete|drop|alter|create|truncate|grant|revoke|call|copy|with)\b/i.test(question)
    || /^(?:how (?:many|much)|show|list|give).*\b(?:actual|live|real)\b.*\b(?:rows|data|values|records|results)\b/i.test(question)) return answer(model,"refused","Execution is not available",
      "Ask Data does not execute SQL, access live rows or send metadata to a model. Use a guided metadata question or prepare a review-only query.");
  if (/^(?:inventory|catalog overview|summarize (?:this|the) schema|how many (?:tables|entities) (?:are )?in (?:this|the) schema)$/i.test(question)) return planAskData(model,{kind:"inventory"});
  let match = question.match(/^(?:describe|what columns (?:are )?in)\s+(.+)$/i);
  if (match) return planAskData(model,{kind:"describe",entity:match[1]});
  match = question.match(/^(?:keys for|what are the keys (?:for|in))\s+(.+)$/i);
  if (match) return planAskData(model,{kind:"keys",entity:match[1]});
  match = question.match(/^(?:list )?relationships(?: for\s+(.+))?$/i);
  if (match) return planAskData(model,{kind:"relationships",entity:match[1]});
  match = question.match(/^count rows by\s+(.+?)\s+in\s+(.+)$/i);
  if (match) return planAskData(model,{kind:"group",field:match[1],entity:match[2]});
  match = question.match(/^count rows in\s+(.+)$/i);
  if (match) return planAskData(model,{kind:"count",entity:match[1]});
  match = question.match(/^preview\s+(.+?)\s+from\s+(.+)$/i);
  if (match) return planAskData(model,{kind:"projection",fields:match[1].split(",").map(v=>v.trim()),entity:match[2]});
  return clarify(model,"This built-in planner handles only the listed question patterns. It cannot infer arbitrary business meanings or answer questions about real rows. Pick a guided recipe or type an exact supported question.");
}

export const PRACTICE_RECIPES = [
  { id: "orders", title: "How many workshop orders?", sql: 'SELECT COUNT(*) AS "row_count" FROM "workshop_orders";',
    explanation: "Count the rows in a fixed synthetic five-order fixture." },
  { id: "units", title: "How many units by category?", sql: 'SELECT "category", SUM("units") AS "total_units"\nFROM "workshop_orders" GROUP BY "category"\nORDER BY "total_units" DESC, "category";',
    explanation: "Sum the unit values for each category in the same practice fixture." },
] as const;
export type PracticeId = typeof PRACTICE_RECIPES[number]["id"];
// Independent, fixed, non-customer fixture. No data comes from a scan, DB,
// model or user input. The SQL is illustrative; JS evaluates just two recipes.
const WORKSHOP = [
  {category:"Notebook",units:2}, {category:"Pen",units:5}, {category:"Notebook",units:4},
  {category:"Folder",units:3}, {category:"Pen",units:2},
] as const;
export function runPractice(id: PracticeId): { columns: string[]; rows: (string|number)[][] } | null {
  if (id === "orders") return {columns:["row_count"],rows:[[WORKSHOP.length]]};
  if (id === "units") {
    const counts = new Map<string,number>();
    for (const row of WORKSHOP) counts.set(row.category,(counts.get(row.category) ?? 0)+row.units);
    return {columns:["category","total_units"],rows:[...counts.entries()].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]))};
  }
  return null;
}
export const PRACTICE_INPUTS = WORKSHOP.map(row => ({...row}));
