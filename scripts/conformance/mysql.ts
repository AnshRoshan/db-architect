/** Live MySQL adapter contract on a disposable fictional hosted fixture.
 * No application metadata store, saved connection, sample(), or API key.
 * Never emit driver errors, credentials, grants, rows, or the model itself. */
import { createConnection, type RowDataPacket } from "mysql2/promise";
import { getAdapter } from "../../src/lib/connectors";
import type { ConstraintModel, EntityModel } from "../../src/lib/schema-model";

class ConformanceFailure extends Error {}
function requireCheck(condition: unknown, label: string): asserts condition {
  if (!condition) throw new ConformanceFailure(label);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const names = (values: {name:string}[]) => values.map(v=>v.name).sort();
const fixedUser = "dba_conformance";
let phase = "fixture environment";

function entity(entities:EntityModel[], name:string): EntityModel {
  const value=entities.find(e=>e.name===name);
  requireCheck(value, "expected fixture entity exists");
  return value;
}
function fk(entity:EntityModel,name:string,from:string[],target:string,to:string[],del:string,upd:string):ConstraintModel {
  const c=entity.constraints.find(k=>k.name===name);
  requireCheck(c?.kind==="foreign_key" && same(c.columns,from) && c.referencedEntity===target &&
    same(c.referencedColumns,to) && c.onDelete===del && c.onUpdate===upd, "exact FK declaration and ordered mapping");
  return c;
}

async function main() {
  requireCheck(process.env.GITHUB_ACTIONS==="true" && process.env.MYSQL_CONFORMANCE==="disposable-hosted", "hosted-only fixture guard");
  const password=process.env.MYSQL_CONFORMANCE_PASSWORD;
  const portText=process.env.MYSQL_CONFORMANCE_PORT;
  requireCheck(typeof password==="string" && /^[0-9a-f]{64}$/.test(password), "generated fixture credentials");
  requireCheck(typeof portText==="string" && /^[1-9][0-9]{0,4}$/.test(portText), "numeric fixture port");
  const port=Number(portText);
  requireCheck(port>=1024&&port<=65535, "unprivileged loopback fixture port");
  const host="127.0.0.1";
  const cfg={host,port,username:fixedUser,password,database:"fixturecore",sslMode:"disable",schemaSelection:"fixture*,!fixtureexcluded"};

  phase="deployment allowlist guard";
  delete process.env.DATABASE_URL;
  delete process.env.DB_ARCHITECT_HOST_ALLOWLIST;
  const adapter=getAdapter("mysql");
  requireCheck(adapter.live&&adapter.engine==="mysql"&&!adapter.validate(cfg).ok,"loopback refused without allowlist");
  process.env.DB_ARCHITECT_HOST_ALLOWLIST=host;
  delete process.env.DB_ARCHITECT_MYSQL_LOCAL_PLAINTEXT_PORTS;
  requireCheck(!adapter.validate(cfg).ok, "loopback also requires exact port approval");
  process.env.DB_ARCHITECT_MYSQL_LOCAL_PLAINTEXT_PORTS=String(port);
  requireCheck(adapter.validate(cfg).ok, "explicit fixture loopback and port allowed");
  const creds=adapter.credentials(cfg);
  requireCheck(!JSON.stringify(adapter.display(cfg)).includes(password), "display masks generated password");

  phase="metadata-only account";
  const conn=await createConnection({host,port,user:fixedUser,password,database:"fixturecore",connectTimeout:8000});
  try {
    const [grants]=await conn.query<RowDataPacket[]>("SHOW GRANTS FOR CURRENT_USER");
    const lines=grants.map(r=>String(Object.values(r)[0]??""));
    const grantScopes=lines.map(line=>line.toUpperCase().replaceAll("`","").split(" TO ")[0]).sort();
    const expectedScopes=["GRANT USAGE ON *.*","GRANT REFERENCES ON FIXTURECORE.*","GRANT REFERENCES ON FIXTURESALES.*",
      "GRANT REFERENCES ON FIXTUREEXCLUDED.*","GRANT SHOW VIEW ON FIXTURESALES.ORDER_SUMMARY"].sort();
    requireCheck(same(grantScopes,expectedScopes)&&lines.every(line=>!/WITH GRANT OPTION/i.test(line)),
      "exact fixture-only metadata grants, never row access or writes");
    for (const table of ["fixturecore.accounts","fixtureexcluded.archive","fixtureprivate.hidden","fixturesales.orders"]) {
      let denied=false;
      try { await conn.query(`SELECT 1 FROM ${table} LIMIT 1`); }
      catch (error) {
        denied=typeof error==="object" && error!==null && "code" in error &&
          ["ER_TABLEACCESS_DENIED_ERROR","ER_DBACCESS_DENIED_ERROR","ER_COLUMNACCESS_DENIED_ERROR"].includes(String(error.code));
      }
      requireCheck(denied, "source table SELECT denied by database privileges");
    }
  } finally { await conn.end(); }
  console.log("Metadata privilege proof: source table SELECT denied; no write/global grants.");

  phase="live adapter connection and discovery";
  const connection=await adapter.test(creds);
  requireCheck(connection.ok&&connection.transportProfile==="local_plaintext"&&typeof connection.version==="string"&&/^8\.4\.13(?:[.-]|$)/.test(connection.version),"pinned server connection succeeds");
  const wrong=await adapter.test({...creds,password:"0".repeat(64)});
  requireCheck(!wrong.ok&&!JSON.stringify(wrong).includes("0".repeat(64)),"bad fixture login fails without echo");
  const discovered=await adapter.discover(creds);
  requireCheck(discovered.kind==="database" && same(names(discovered.namespaces),["fixturecore","fixtureexcluded","fixturesales"]), "only permitted non-system databases discovered");
  requireCheck(discovered.namespaces.some(n=>n.name==="fixturecore"&&n.tables===1&&n.views===0) &&
    discovered.namespaces.some(n=>n.name==="fixturesales"&&n.tables===2&&n.views===1) &&
    discovered.namespaces.some(n=>n.name==="fixtureexcluded"&&n.tables===1&&n.views===0),"fixture table and view discovery counts");
  let missingRejected=false;
  try { await adapter.introspect({...creds,schemaSelection:"fixture_missing_only"}); }
  catch { missingRejected=true; }
  requireCheck(missingRejected,"all-missing namespace selection rejected");

  phase="selected live multi-database capture";
  const model=await adapter.introspect(creds);
  requireCheck(model.engine==="mysql"&&model.sourceMetadata.source==="introspection:mysql","real MySQL metadata source");
  requireCheck(same([...model.namespaces].sort(),["fixturecore","fixturesales"]),"wildcard and explicit exclusion select exactly two databases");
  requireCheck(same(names(model.entities),["fixturecore.accounts","fixturesales.dual_refs","fixturesales.order_summary","fixturesales.orders"]),"excluded/private entities absent");
  requireCheck(same(names(model.catalog?.namespaces??[]),["fixturecore","fixturesales"]),"selected catalog namespaces");
  requireCheck(model.sourceMetadata.limitations.some(s=>s.includes("estimates")&&s.includes("workload evidence")),"row estimates explicitly not workload evidence");
  const account=entity(model.entities,"fixturecore.accounts");
  const orders=entity(model.entities,"fixturesales.orders");
  const dual=entity(model.entities,"fixturesales.dual_refs");
  requireCheck(entity(model.entities,"fixturesales.order_summary").kind==="view","view kind preserved");
  requireCheck(account.constraints.some(c=>c.kind==="primary_key"&&same(c.columns,["tenant_id","account_id"])),"ordered composite primary key");
  requireCheck(orders.fields.some(f=>f.name==="order_id"&&f.identity==="auto_increment"&&f.isPrimaryKey&&!f.nullable),"generated primary identity captured");
  requireCheck(orders.fields.some(f=>f.name==="total"&&f.type.toLowerCase()==="decimal(12,2)"&&!f.nullable),"numeric precision captured");
  requireCheck(orders.fields.some(f=>f.name==="memo"&&f.nullable),"column nullability captured");
  requireCheck(orders.indexes.some(i=>i.name==="ix_order_account"&&!i.unique&&i.method==="btree"&&same(i.columns,["tenant_id","account_id"])),"ordered plain composite index");
  requireCheck(orders.constraints.some(c=>c.kind==="unique"&&c.name==="uq_order_ref"&&same(c.columns,["tenant_id","external_ref"])),"ordered composite unique constraint");
  fk(orders,"fk_order_account",["tenant_id","account_id"],"fixturecore.accounts",["tenant_id","account_id"],"RESTRICT","CASCADE");
  fk(orders,"fk_order_archive",["archive_id"],"fixtureexcluded.archive",["archive_id"],"SET NULL","CASCADE");
  requireCheck(model.relationships.some(r=>r.fromEntity===orders.name && r.toEntity===account.name &&
    r.provenance==="explicit"&&same(r.fromColumns,["tenant_id","account_id"])&&same(r.toColumns,["tenant_id","account_id"])),"cross-database composite relationship preserved");
  requireCheck(model.relationships.some(r=>r.fromEntity===orders.name&&r.toEntity==="fixtureexcluded.archive"&&r.provenance==="explicit"),"excluded target remains explicit boundary reference");
  const serialized=JSON.stringify(model);
  requireCheck(!serialized.includes(password)&&!serialized.includes("fixture_row_only_marker_5f9e1")&&!serialized.includes("fixture_only_order"),"no credential or fictional row values in model");
  requireCheck(model.entities.every(e=>e.fields.every(f=>!f.sampleValues?.length)),"schema-only model without row samples");
  console.log("Live adapter discovery, scoped capture, view, ordered keys/indexes and composite FK boundary verified.");

  // This is a correct-result regression, not an expected-failure test or a
  // claim that the current code already supports all mappings.
  phase="distinct same-endpoint FK relationship completeness";
  fk(dual,"fk_dual_primary",["tenant_id","account_id"],"fixturecore.accounts",["tenant_id","account_id"],"RESTRICT","CASCADE");
  fk(dual,"fk_dual_billing",["billing_tenant","billing_account"],"fixturecore.accounts",["tenant_id","account_id"],"SET NULL","CASCADE");
  const edges=model.relationships.filter(r=>r.fromEntity===dual.name&&r.toEntity===account.name);
  requireCheck(edges.length===2 && new Set(edges.map(r=>r.id)).size===2 &&
    edges.some(r=>r.provenance==="explicit"&&same(r.fromColumns,["tenant_id","account_id"])&&same(r.toColumns,["tenant_id","account_id"])) &&
    edges.some(r=>r.provenance==="explicit"&&same(r.fromColumns,["billing_tenant","billing_account"])&&same(r.toColumns,["tenant_id","account_id"])),
    "both distinct declared FK mappings must survive the graph");
  console.log("Both independent same-endpoint composite FK paths verified.");
  console.log("Disposable MySQL adapter conformance passed.");
}

main().catch(error=>{
  console.error(`MySQL conformance failed in ${phase}: ${error instanceof ConformanceFailure?error.message:"adapter or fixture operation failed"}.`);
  process.exitCode=1;
});
