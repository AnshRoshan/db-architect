/**
 * Strict, offline SQL Server DDL subset. This adapter intentionally does not
 * register a live engine, persist a scan, generate migration SQL, or execute DDL.
 * SQL Server collation and session defaults are not inferred from pasted text.
 */
import { SCHEMA_MODEL_VERSION, stableId } from "./schema-model";
import type { ConstraintModel, EntityModel, FieldModel, IndexModel, RelationshipModel, SchemaModel } from "./schema-model";

export const TSQL_IMPORT_MAX_BYTES = 500_000;
const LIMITS = { tokens: 100_000, nesting: 32, tables: 256, perTable: 256, namespaces: 128 };

export interface TsqlEntityModel extends Omit<EntityModel, "engine"> { engine: "sqlserver" }
export interface TsqlSchemaModel extends Omit<SchemaModel, "engine" | "entities"> {
  engine: "sqlserver";
  entities: TsqlEntityModel[];
}

type TsqlErrorCode = "invalid_syntax" | "input_limit" | "invalid_identifier" | "qualified_name_required" |
  "quoted_identifier_mode_required" | "unsupported_statement" | "unsupported_type" | "unsupported_clause" |
  "ambiguous_identity" | "ambiguous_nullability" | "invalid_reference" | "empty_schema";
export class TsqlImportError extends Error {
  constructor(readonly code: TsqlErrorCode) { super(code); this.name = "TsqlImportError"; }
}
const fail = (code: TsqlErrorCode): never => { throw new TsqlImportError(code); };
const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const fold = (s: string) => s.toLowerCase();
// Frame the identity tuple before using the canonical ID helper: quoted names
// can contain "::", commas and dots, so concatenated components are ambiguous.
const id = (...parts: string[]) => stableId(JSON.stringify(["sqlserver-offline-v1", ...parts]));
const reserved = new Set(("ADD ALTER AS ASC AUTHORIZATION BY CASCADE CLUSTERED CONSTRAINT CREATE DEFAULT DELETE DESC DROP FOREIGN FROM GROUP INCLUDE INDEX INSERT INTO KEY NO NONCLUSTERED NOT NULL ON ORDER PRIMARY REFERENCES SELECT SET TABLE TYPE UNIQUE UPDATE USE USER VALUES VIEW WHERE").split(" "));
const simple = /^[A-Za-z_][A-Za-z0-9_@$#]*$/;
const word = (s: string) => simple.test(s) && !reserved.has(s.toUpperCase()) ? s : `[${s.replace(/]/g, "]]")}]`;
type Qualified = { namespace: string; shortName: string; name: string };
const qualify = (namespace: string, shortName: string): Qualified => ({ namespace, shortName, name: `${word(namespace)}.${word(shortName)}` });
const qkey = (q: Qualified) => JSON.stringify([q.namespace, q.shortName]);
const qfold = (q: Qualified) => JSON.stringify([fold(q.namespace), fold(q.shortName)]);

type Token = { kind: "word" | "bracket" | "double" | "string" | "number" | "punct" | "batch"; text: string };
function tokenize(source: string): Token[] {
  if (Buffer.byteLength(source, "utf8") > TSQL_IMPORT_MAX_BYTES) return fail("input_limit");
  const out: Token[] = [];
  const push = (kind: Token["kind"], text: string) => {
    if (out.length >= LIMITS.tokens) fail("input_limit");
    out.push({ kind, text });
  };
  const words = /[A-Za-z_][A-Za-z0-9_@$#]*/y;
  const numbers = /[+-]?\d+(?:\.\d+)?/y;
  let i = 0;
  while (i < source.length) {
    const c = source[i], next = source[i + 1];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "-" && next === "-") {
      i += 2; while (i < source.length && source[i] !== "\n" && source[i] !== "\r") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      let depth = 1; i += 2;
      while (i < source.length && depth) {
        if (source[i] === "/" && source[i + 1] === "*") { depth++; i += 2; if (depth > LIMITS.nesting) fail("input_limit"); }
        else if (source[i] === "*" && source[i + 1] === "/") { depth--; i += 2; }
        else i++;
      }
      if (depth) fail("invalid_syntax");
      continue;
    }
    if (c === "[" || c === '"' || c === "'") {
      const start = i, end = c === "[" ? "]" : c;
      let value = "", closed = false; i++;
      while (i < source.length) {
        if (source[i] === end) {
          if (source[i + 1] === end) { value += end; i += 2; continue; }
          i++; closed = true; break;
        }
        value += source[i++];
      }
      if (!closed) fail("invalid_syntax");
      push(c === "[" ? "bracket" : c === '"' ? "double" : "string", c === "'" ? source.slice(start, i) : value);
      continue;
    }
    words.lastIndex = i;
    const w = words.exec(source);
    if (w) {
      const start = i; i = words.lastIndex;
      if (w[0].toUpperCase() === "GO") {
        const left = source.lastIndexOf("\n", start - 1) + 1;
        const right = source.indexOf("\n", i);
        const line = source.slice(left, right === -1 ? source.length : right);
        if (/^[\t ]*GO[\t ]*(?:--[^\r\n]*)?\r?$/i.test(line)) { push("batch", "GO"); continue; }
      }
      push("word", w[0]); continue;
    }
    numbers.lastIndex = i;
    const n = numbers.exec(source);
    if (n) { push("number", n[0]); i = numbers.lastIndex; continue; }
    if (/[(),.;=<>+*/%-]/.test(c)) { push("punct", c); i++; continue; }
    fail("invalid_syntax");
  }
  return out;
}

function statements(tokens: Token[]): Token[][] {
  const out: Token[][] = [];
  let depth = 0, current: Token[] = [];
  for (const token of tokens) {
    if (token.kind === "batch" && depth !== 0) fail("invalid_syntax");
    if (token.kind === "batch" || (token.kind === "punct" && token.text === ";" && depth === 0)) {
      if (current.length) out.push(current);
      current = []; continue;
    }
    if (token.kind === "punct" && token.text === "(") { if (++depth > LIMITS.nesting) fail("input_limit"); }
    if (token.kind === "punct" && token.text === ")" && --depth < 0) fail("invalid_syntax");
    current.push(token);
  }
  if (depth !== 0) fail("invalid_syntax");
  if (current.length) out.push(current);
  return out;
}

class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[], private readonly quotedIdentifiers: boolean) {}
  peek() { return this.tokens[this.pos]; }
  atWord(s: string) { const t = this.peek(); return t?.kind === "word" && t.text.toUpperCase() === s; }
  atPunct(s: string) { const t = this.peek(); return t?.kind === "punct" && t.text === s; }
  takeWord(s: string) { if (!this.atWord(s)) return false; this.pos++; return true; }
  takePunct(s: string) { if (!this.atPunct(s)) return false; this.pos++; return true; }
  needWord(s: string, code: TsqlErrorCode = "invalid_syntax") { if (!this.takeWord(s)) fail(code); }
  needPunct(s: string, code: TsqlErrorCode = "invalid_syntax") { if (!this.takePunct(s)) fail(code); }
  done(code: TsqlErrorCode = "unsupported_clause") { if (this.peek()) fail(code); }
  rawToken() { const t = this.peek(); if (!t) return fail("invalid_syntax"); this.pos++; return t; }
  identifier(): string {
    const t = this.rawToken();
    if (t.kind === "double" && !this.quotedIdentifiers) return fail("quoted_identifier_mode_required");
    if (t.kind !== "bracket" && t.kind !== "double" && (t.kind !== "word" || reserved.has(t.text.toUpperCase()))) return fail("invalid_identifier");
    if (!t.text.trim() || t.text.length > 128 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(t.text)) return fail("invalid_identifier");
    return t.text;
  }
  qualified(): Qualified {
    const namespace = this.identifier();
    this.needPunct(".", "qualified_name_required");
    const shortName = this.identifier();
    if (this.atPunct(".") || shortName.startsWith("#")) return fail("qualified_name_required");
    return qualify(namespace, shortName);
  }
  names(): string[] { return this.orderedNames(false).map(x => x.name); }
  orderedNames(direction: boolean): { name: string; order: "ASC" | "DESC" }[] {
    this.needPunct("(");
    const list: { name: string; order: "ASC" | "DESC" }[] = [];
    do {
      if (list.length >= LIMITS.perTable) fail("input_limit");
      const name = this.identifier();
      const order = direction && this.takeWord("DESC") ? "DESC" : "ASC";
      if (direction && order === "ASC") this.takeWord("ASC");
      list.push({ name, order });
    } while (this.takePunct(","));
    this.needPunct(")");
    uniqueNames(list.map(x => x.name));
    return list;
  }
  integer(min: number, max: number, code: TsqlErrorCode): number {
    const t = this.rawToken();
    const v = Number(t.text);
    if (t.kind !== "number" || !/^[+-]?\d+$/.test(t.text) || !Number.isSafeInteger(v) || v < min || v > max) return fail(code);
    return v;
  }
}
function uniqueNames(names: string[]) {
  if (new Set(names.map(fold)).size !== names.length) fail("ambiguous_identity");
}
const plainTypes = new Set(["bigint", "int", "integer", "smallint", "tinyint", "bit", "money", "smallmoney", "real", "uniqueidentifier", "date", "datetime", "smalldatetime"]);
const sizedTypes = new Set(["char", "varchar", "nchar", "nvarchar", "binary", "varbinary"]);
const temporalTypes = new Set(["time", "datetime2", "datetimeoffset"]);

function fieldType(p: Parser): string {
  const t = p.rawToken();
  if (t.kind !== "word" || p.atPunct(".")) return fail("unsupported_type");
  const type = t.text.toLowerCase();
  if (plainTypes.has(type)) {
    if (p.atPunct("(")) fail("unsupported_type");
    return type;
  }
  if (sizedTypes.has(type)) {
    p.needPunct("(", "unsupported_type");
    const size = p.takeWord("MAX") ? "max" : p.integer(1, type.startsWith("n") ? 4000 : 8000, "unsupported_type");
    if (size === "max" && !["varchar", "nvarchar", "varbinary"].includes(type)) fail("unsupported_type");
    p.needPunct(")", "unsupported_type");
    return `${type}(${size})`;
  }
  if (type === "decimal" || type === "numeric") {
    p.needPunct("(", "unsupported_type");
    const precision = p.integer(1, 38, "unsupported_type");
    p.needPunct(",", "unsupported_type");
    const scale = p.integer(0, precision, "unsupported_type");
    p.needPunct(")", "unsupported_type");
    return `${type}(${precision},${scale})`;
  }
  if (temporalTypes.has(type) || type === "float") {
    if (!p.takePunct("(")) return type;
    const precision = p.integer(type === "float" ? 1 : 0, type === "float" ? 53 : 7, "unsupported_type");
    p.needPunct(")", "unsupported_type");
    return `${type}(${precision})`;
  }
  return fail("unsupported_type");
}

function defaultLiteral(p: Parser): string {
  let depth = 0;
  while (p.takePunct("(")) depth++;
  const unicode = p.takeWord("N");
  const t = p.rawToken();
  let value: string;
  if (t.kind === "string") value = (unicode ? "N" : "") + t.text;
  else if (!unicode && t.kind === "number") value = t.text;
  else if (!unicode && t.kind === "word" && t.text.toUpperCase() === "NULL") value = "NULL";
  else return fail("unsupported_clause");
  while (depth--) p.needPunct(")", "unsupported_clause");
  return value;
}

type Column = { name: string; type: string; nullable?: boolean; identity?: string; defaultValue?: string };
type Key = { name: string; kind: "primary_key" | "unique" | "foreign_key"; columns: string[]; cluster?: "CLUSTERED" | "NONCLUSTERED"; referenced?: Qualified; referencedColumns?: string[]; onDelete?: string; onUpdate?: string };
type Index = { name: string; columns: string[]; sortOrders: string[]; includeColumns?: string[]; unique: boolean; method?: string };
type Table = Qualified & { fields: Column[]; keys: Key[]; indexes: Index[] };

function parseColumn(p: Parser): Column {
  const c: Column = { name: p.identifier(), type: fieldType(p) };
  while (p.peek() && !p.atPunct(",") && !p.atPunct(")")) {
    if (p.takeWord("NOT")) {
      p.needWord("NULL"); if (c.nullable !== undefined) fail("unsupported_clause"); c.nullable = false;
    } else if (p.takeWord("NULL")) {
      if (c.nullable !== undefined) fail("unsupported_clause"); c.nullable = true;
    } else if (p.takeWord("IDENTITY")) {
      if (c.identity || !/^(?:bigint|int|integer|smallint|tinyint|(?:decimal|numeric)\(\d+,0\))$/.test(c.type)) fail("unsupported_clause");
      let seed = 1, increment = 1;
      if (p.takePunct("(")) {
        seed = p.integer(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, "unsupported_clause");
        p.needPunct(",");
        increment = p.integer(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, "unsupported_clause");
        p.needPunct(")");
      }
      if (!increment) fail("unsupported_clause");
      const decimalPrecision = Number(/^(?:decimal|numeric)\((\d+),0\)$/.exec(c.type)?.[1] ?? 0);
      const maxDecimal = decimalPrecision > 0 && decimalPrecision < 16 ? 10 ** decimalPrecision - 1 : Number.MAX_SAFE_INTEGER;
      const range = c.type === "tinyint" ? [0, 255] : c.type === "smallint" ? [-32768, 32767] : ["int", "integer"].includes(c.type) ? [-2147483648, 2147483647] : [-maxDecimal, maxDecimal];
      if (seed < range[0] || seed > range[1] || Math.abs(increment) > Math.max(Math.abs(range[0]), Math.abs(range[1]))) fail("unsupported_clause");
      c.identity = `IDENTITY(${seed},${increment})`;
    } else if (p.takeWord("DEFAULT")) {
      if (c.defaultValue !== undefined) fail("unsupported_clause");
      c.defaultValue = defaultLiteral(p);
    } else fail("unsupported_clause");
  }
  if (c.identity && c.defaultValue !== undefined) fail("unsupported_clause");
  return c;
}
function action(p: Parser): string {
  if (p.takeWord("CASCADE")) return "CASCADE";
  if (p.takeWord("NO")) { p.needWord("ACTION", "unsupported_clause"); return "NO ACTION"; }
  if (p.takeWord("SET")) {
    if (p.takeWord("NULL")) return "SET NULL";
    if (p.takeWord("DEFAULT")) return "SET DEFAULT";
  }
  return fail("unsupported_clause");
}
function parseKey(p: Parser): Key {
  p.needWord("CONSTRAINT", "unsupported_clause");
  const name = p.identifier();
  const kind = p.takeWord("PRIMARY") ? (p.needWord("KEY"), "primary_key") : p.takeWord("UNIQUE") ? "unique" :
    p.takeWord("FOREIGN") ? (p.needWord("KEY"), "foreign_key") : fail("unsupported_clause");
  const cluster = kind === "foreign_key" ? undefined : p.takeWord("CLUSTERED") ? "CLUSTERED" : p.takeWord("NONCLUSTERED") ? "NONCLUSTERED" : undefined;
  const k: Key = { name, kind, columns: p.names(), cluster };
  if (kind === "foreign_key") {
    p.needWord("REFERENCES");
    k.referenced = p.qualified();
    k.referencedColumns = p.names();
    while (p.takeWord("ON")) {
      if (p.takeWord("DELETE") && !k.onDelete) k.onDelete = action(p);
      else if (p.takeWord("UPDATE") && !k.onUpdate) k.onUpdate = action(p);
      else fail("unsupported_clause");
    }
  }
  return k;
}
function parseTable(p: Parser): Table {
  const table: Table = { ...p.qualified(), fields: [], keys: [], indexes: [] };
  p.needPunct("(");
  do {
    if (p.atWord("CONSTRAINT")) {
      if (table.keys.length >= LIMITS.perTable) fail("input_limit");
      table.keys.push(parseKey(p));
    } else {
      if (p.atWord("PRIMARY") || p.atWord("UNIQUE") || p.atWord("FOREIGN") || p.atWord("CHECK")) fail("unsupported_clause");
      if (table.fields.length >= LIMITS.perTable) fail("input_limit");
      table.fields.push(parseColumn(p));
    }
  } while (p.takePunct(","));
  p.needPunct(")");
  p.done();
  if (!table.fields.length) fail("invalid_syntax");
  uniqueNames(table.fields.map(f => f.name));
  uniqueNames(table.keys.map(k => k.name));
  return table;
}
function parseIndex(p: Parser): { target: Qualified; index: Index } {
  const unique = p.takeWord("UNIQUE");
  const method = p.takeWord("CLUSTERED") ? "clustered" : p.takeWord("NONCLUSTERED") ? "nonclustered" : undefined;
  p.needWord("INDEX", "unsupported_statement");
  const name = p.identifier(); p.needWord("ON"); const target = p.qualified();
  const keys = p.orderedNames(true);
  const index: Index = { name, columns: keys.map(k => k.name), sortOrders: keys.map(k => k.order), unique, method };
  if (p.takeWord("INCLUDE")) {
    if (method === "clustered") fail("unsupported_clause");
    index.includeColumns = p.names();
  }
  p.done();
  uniqueNames([...index.columns, ...(index.includeColumns ?? [])]);
  return { target, index };
}
function exactField(t: Table, name: string): Column {
  const f = t.fields.find(x => x.name === name);
  if (f) return f;
  return fail(t.fields.some(x => fold(x.name) === fold(name)) ? "ambiguous_identity" : "invalid_reference");
}
function keyCandidates(t: Table) {
  return [...t.keys.filter(k => k.kind !== "foreign_key").map(k => k.columns), ...t.indexes.filter(i => i.unique).map(i => i.columns)];
}
function sameOrdered(a: string[], b: string[]) { return a.length === b.length && a.every((x, i) => x === b[i]); }
function sameSet(a: string[], b: string[]) { return a.length === b.length && a.every(x => b.includes(x)); }

export function parseTsqlDdl(source: string, options: { database?: string; importedAt?: Date } = {}): TsqlSchemaModel {
  const database = options.database ?? "imported_db";
  if (!database.trim() || database.length > 128 || /[\u0000-\u001f\u007f]/.test(database)) fail("invalid_identifier");
  const tables = new Map<string, Table>(), foldedTables = new Map<string, Table>();
  const namespaces = new Map<string, { name: string; declared: boolean; owner?: string }>();
  const ensureNamespace = (name: string, declared = false, owner?: string) => {
    const previous = namespaces.get(fold(name));
    if (previous) {
      if (previous.name !== name || (declared && previous.declared)) fail("ambiguous_identity");
      if (declared) Object.assign(previous, { declared, owner });
    } else {
      if (namespaces.size >= LIMITS.namespaces) fail("input_limit");
      namespaces.set(fold(name), { name, declared, owner });
    }
  };
  const tableFor = (q: Qualified) => {
    const exact = tables.get(qkey(q));
    if (exact) return exact;
    if (foldedTables.has(qfold(q))) return fail("ambiguous_identity");
    return fail("invalid_reference");
  };
  let quotedIdentifiers = false;
  for (const tokens of statements(tokenize(source))) {
    const p = new Parser(tokens, quotedIdentifiers);
    if (p.takeWord("SET")) {
      p.needWord("QUOTED_IDENTIFIER", "unsupported_statement");
      p.needWord("ON", "unsupported_statement"); p.done("unsupported_statement"); quotedIdentifiers = true;
    } else if (p.takeWord("CREATE")) {
      if (p.takeWord("SCHEMA")) {
        const name = p.identifier(), owner = p.takeWord("AUTHORIZATION") ? p.identifier() : undefined;
        p.done("unsupported_statement"); ensureNamespace(name, true, owner);
      } else if (p.takeWord("TABLE")) {
        if (tables.size >= LIMITS.tables) fail("input_limit");
        const t = parseTable(p); ensureNamespace(t.namespace);
        if (foldedTables.has(qfold(t))) fail("ambiguous_identity");
        tables.set(qkey(t), t); foldedTables.set(qfold(t), t);
      } else {
        const { target, index } = parseIndex(p);
        const t = tableFor(target);
        if (t.indexes.length >= LIMITS.perTable) fail("input_limit");
        uniqueNames([...t.indexes.map(i => i.name), index.name]);
        t.indexes.push(index);
      }
    } else if (p.takeWord("ALTER")) {
      p.needWord("TABLE", "unsupported_statement");
      const t = tableFor(p.qualified());
      p.needWord("ADD", "unsupported_statement");
      const k = parseKey(p); p.done();
      if (t.keys.length >= LIMITS.perTable) fail("input_limit");
      uniqueNames([...t.keys.map(x => x.name), k.name]);
      t.keys.push(k);
    } else fail("unsupported_statement");
  }
  if (!tables.size) fail("empty_schema");
  const ordered = [...tables.values()].sort((a, b) => cmp(a.name, b.name));
  // Constraint names belong to the schema, index names belong to their table.
  const schemaConstraintNames = new Map<string, Set<string>>();
  for (const t of ordered) {
    const names = schemaConstraintNames.get(t.namespace) ?? new Set<string>();
    schemaConstraintNames.set(t.namespace, names);
    const primary = t.keys.filter(k => k.kind === "primary_key");
    if (primary.length > 1 || t.fields.filter(f => f.identity).length > 1 ||
      t.keys.filter(k => k.cluster === "CLUSTERED").length + t.indexes.filter(i => i.method === "clustered").length > 1) fail("invalid_reference");
    for (const k of t.keys) {
      if (names.has(fold(k.name))) fail("ambiguous_identity");
      names.add(fold(k.name));
      for (const c of k.columns) exactField(t, c);
    }
    for (const f of t.fields) {
      if (primary[0]?.columns.includes(f.name)) {
        if (f.nullable === true) fail("invalid_reference");
        f.nullable = false;
      }
      if (f.nullable === undefined) fail("ambiguous_nullability");
      if (f.nullable && f.identity) fail("invalid_reference");
      if (f.defaultValue === "NULL" && !f.nullable) fail("invalid_reference");
    }
    for (const ix of t.indexes) for (const c of [...ix.columns, ...(ix.includeColumns ?? [])]) exactField(t, c);
    for (const k of [...t.keys, ...t.indexes]) {
      if (k.columns.some(col => /\(max\)$/.test(exactField(t, col).type))) fail("unsupported_type");
    }
  }

  const entities: TsqlEntityModel[] = [], relationships: RelationshipModel[] = [];
  for (const t of ordered) {
    const eid = id("entity", t.namespace, t.shortName);
    const primary = t.keys.find(k => k.kind === "primary_key");
    const fields: FieldModel[] = t.fields.map(f => ({ id: id("field", eid, f.name), name: f.name, type: f.type, nullable: f.nullable!,
      ...(f.defaultValue !== undefined ? { defaultValue: f.defaultValue } : {}), ...(f.identity ? { identity: f.identity } : {}),
      isPrimaryKey: !!primary?.columns.includes(f.name), isUnique: keyCandidates(t).some(k => sameOrdered(k, [f.name])) }));
    const constraints: ConstraintModel[] = [...t.keys].sort((a, b) => cmp(a.name, b.name)).map(k => {
      const c: ConstraintModel = { id: id("constraint", eid, k.name), name: k.name, kind: k.kind, columns: k.columns };
      if (k.kind === "foreign_key") {
        const target = tableFor(k.referenced!);
        const to = k.referencedColumns!;
        for (const col of to) exactField(target, col);
        if (k.columns.length !== to.length || !keyCandidates(target).some(cols => sameOrdered(cols, to))) fail("invalid_reference");
        // Require equal normalized type spellings in this subset. SQL Server's
        // broader coercion/collation rules require server metadata, not guesses.
        if (k.columns.some((col, i) => exactField(t, col).type !== exactField(target, to[i]).type)) fail("invalid_reference");
        if ([k.onDelete, k.onUpdate].includes("SET NULL") && k.columns.some(x => !exactField(t, x).nullable)) fail("invalid_reference");
        if ([k.onDelete, k.onUpdate].includes("SET DEFAULT") && k.columns.some(x => exactField(t, x).defaultValue === undefined)) fail("invalid_reference");
        Object.assign(c, { referencedEntity: target.name, referencedColumns: to, ...(k.onDelete ? { onDelete: k.onDelete } : {}), ...(k.onUpdate ? { onUpdate: k.onUpdate } : {}) });
        const rid = id("relationship", eid, k.name, target.name, JSON.stringify(k.columns), JSON.stringify(to));
        relationships.push({ id: rid, name: k.name, fromEntity: t.name, fromColumns: k.columns, toEntity: target.name, toColumns: to,
          cardinality: keyCandidates(t).some(cols => sameSet(cols, k.columns)) ? "one-to-one" : "one-to-many",
          optionality: k.columns.some(x => exactField(t, x).nullable) ? "optional" : "required", provenance: "explicit", constraintName: k.name, confidence: 1 });
      }
      return c;
    });
    const indexes: IndexModel[] = [...t.indexes].sort((a, b) => cmp(a.name, b.name)).map(i => ({ id: id("index", eid, i.name), name: i.name, columns: i.columns,
      sortOrders: i.sortOrders, unique: i.unique, ...(i.method ? { method: i.method } : {}), ...(i.includeColumns ? { includeColumns: i.includeColumns } : {}) }));
    entities.push({ id: eid, name: t.name, namespace: t.namespace, shortName: t.shortName, kind: "table", engine: "sqlserver", fields, constraints, indexes,
      metadata: { sqlServerKeyClustering: t.keys.filter(k => k.cluster).map(k => ({ name: k.name, mode: k.cluster })) } });
  }
  const catalog = [...namespaces.values()].sort((a, b) => cmp(a.name, b.name)).map(n => ({
    name: n.name, ...(n.owner !== undefined ? { owner: n.owner } : {}), tables: ordered.filter(t => t.namespace === n.name).length, views: 0,
  }));
  return { schemaModelVersion: SCHEMA_MODEL_VERSION, database, engine: "sqlserver", version: null,
    namespaces: catalog.map(n => n.name), catalog: { namespaces: catalog }, entities, relationships, dependencies: [],
    warnings: ["Offline SQL Server subset: server collation, catalog completeness, and session defaults are unknown. Names match exactly; case-only ambiguity is refused."],
    sourceMetadata: { source: "sql-ddl:sqlserver:offline", importedAt: (options.importedAt ?? new Date()).toISOString(), sampleSize: null,
      limitations: ["Only supplied supported table, schema, key and index declarations are modeled; no database connection, execution or migration support.", "Database name is a caller label. Defaults are literal only; no collation inference, foreign data access or runtime evidence."] } };
}
