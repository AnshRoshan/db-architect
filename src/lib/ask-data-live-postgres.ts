import { Client, Pool, type ClientConfig } from "pg";
import { checkServerIdentity } from "node:tls";
import type { PgConnConfig } from "./introspection";
import { LiveCountError, MAX_COUNT_BYTES, type ApprovedTarget, type CountPlan } from "./ask-data-live-policy";

export const CONNECT_MS=3500, STATEMENT_MS=3000, LOCK_MS=500, HARD_MS=9500;
export function pinnedPgConfig(target: ApprovedTarget, creds: PgConnConfig): ClientConfig {
  return {
    // pg dials the literal IPv4 address and never looks it up. Verify the
    // explicitly approved DNS identity, not the IP supplied to the socket.
    host:target.address, port:target.port, database:target.database, user:target.username, password:creds.password,
    ssl:{rejectUnauthorized:true,servername:target.host,checkServerIdentity:(_host,cert)=>checkServerIdentity(target.host,cert)},
    application_name:"db-architect-ask-data", connectionTimeoutMillis:CONNECT_MS,
    statement_timeout:STATEMENT_MS, lock_timeout:LOCK_MS, idle_in_transaction_session_timeout:4000, query_timeout:STATEMENT_MS+1000,
    options:"-c search_path=pg_catalog -c enable_indexscan=off -c enable_indexonlyscan=off -c enable_bitmapscan=off -c max_parallel_workers_per_gather=0 -c jit=off",
  };
}
/** Only the operator-approved metadata capture path uses this pool. */
export function approvedScanPool(target:ApprovedTarget,creds:PgConnConfig):Pool {
  return new Pool({...pinnedPgConfig(target,creds),max:1,statement_timeout:10000,query_timeout:11000,
    options:"-c search_path=pg_catalog -c default_transaction_read_only=on"});
}
const rejected = () => new LiveCountError(409,"source_policy","The live source no longer satisfies the approved read-only table and credential policy.");
const failed = () => new LiveCountError(502,"source_failure","The approved source could not complete the bounded count. No result was returned.");
const cancelled = () => new LiveCountError(409,"cancelled","The live count was cancelled.");
// Verify actual effective role, not the app's readOnly display flag. Disallow
// privileged/owner/member roles and writable database, schemas, tables,
// columns or sequences in this database. Operator still owns grant hygiene.
const ROLE_SQL=`SELECT r.rolname AS username,
  (NOT r.rolsuper AND NOT r.rolcreatedb AND NOT r.rolcreaterole AND NOT r.rolreplication AND NOT r.rolbypassrls
    AND current_user=session_user
    AND current_setting('default_transaction_read_only')='on'
    AND current_setting('transaction_read_only')='on'
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid)
    AND NOT pg_catalog.has_database_privilege(current_database(),'CREATE,TEMP')
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE pg_catalog.left(n.nspname,3)<>'pg_'
      AND n.nspname<>'information_schema' AND (n.nspowner=r.oid OR pg_catalog.has_schema_privilege(n.oid,'CREATE')))
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE pg_catalog.left(n.nspname,3)<>'pg_' AND n.nspname<>'information_schema'
        AND (c.relowner=r.oid
          OR CASE WHEN c.relkind IN ('r','p','v','m','f') THEN
              pg_catalog.has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
              OR pg_catalog.has_any_column_privilege(c.oid,'INSERT,UPDATE,REFERENCES')
            WHEN c.relkind='S' THEN pg_catalog.has_sequence_privilege(c.oid,'USAGE,UPDATE')
            ELSE false END))) AS safe,
  current_database() AS database
  FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`;
// Attest the captured relation before and after locking it. ONLY skips
// descendants; both inherited and partitioned relations are nevertheless
// refused. No views, foreign tables, RLS, custom access methods or rewrite rules.
const RELATION_SQL=`SELECT c.oid::pg_catalog.text AS oid,
 (c.relkind='r' AND c.relpersistence='p' AND NOT c.relispartition
  AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity AND NOT c.relhasrules
  AND a.amname='heap'
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid=c.oid OR i.inhparent=c.oid)
  AND pg_catalog.has_table_privilege(c.oid,'SELECT')) AS safe
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_catalog.pg_am a ON a.oid=c.relam
 WHERE n.nspname=$1 AND c.relname=$2`;

export function validateCount(value:unknown):string {
  if(typeof value!=="string"||Buffer.byteLength(value)>MAX_COUNT_BYTES||!/^(0|[1-9][0-9]{0,18})$/.test(value)||
    value.length===19&&value>"9223372036854775807") throw failed();
  return value;
}
/**
 * Executes one server-compiled COUNT only. No streaming rows, SQL from a
 * request, provider, raw DB errors or arbitrary query parameters.
 */
export async function executeApprovedCount(target:ApprovedTarget,creds:PgConnConfig,plan:CountPlan,signal?:AbortSignal):Promise<string> {
  if(signal?.aborted) throw cancelled();
  const client=new Client(pinnedPgConfig(target,creds));
  client.on("error",()=>{/* never log connection/server errors */});
  let ended=false, timer:ReturnType<typeof setTimeout>|undefined;
  const close=()=>{if(!ended){ended=true;void client.end().catch(()=>undefined);}};
  const onAbort=()=>close();
  signal?.addEventListener("abort",onAbort,{once:true});
  let deadlineError:((e:Error)=>void)|undefined;
  const deadline=new Promise<never>((_resolve,reject)=>{deadlineError=reject;timer=setTimeout(()=>{close();reject(failed());},HARD_MS);});
  const abort=()=>{onAbort();deadlineError?.(cancelled());};
  signal?.removeEventListener("abort",onAbort);
  signal?.addEventListener("abort",abort,{once:true});
  const step=async<T>(p:Promise<T>):Promise<T>=>Promise.race([p,deadline]);
  try {
    if(signal?.aborted) throw cancelled();
    await step(client.connect());
    await step(client.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY"));
    const role=await step(client.query(ROLE_SQL));
    if(role.rows.length!==1||role.rows[0].safe!==true||role.rows[0].username!==target.username||role.rows[0].database!==target.database) throw rejected();
    const check=async()=>{
      const r=await step(client.query(RELATION_SQL,[plan.namespace,plan.table]));
      if(r.rows.length!==1||r.rows[0].oid!==plan.oid||r.rows[0].safe!==true) throw rejected();
    };
    await check();
    await step(client.query(`LOCK TABLE ONLY ${plan.relation} IN ACCESS SHARE MODE`));
    await check();
    if(signal?.aborted) throw cancelled();
    const r=await step(client.query({text:plan.sql,rowMode:"array"}));
    if(r.rows.length!==1||r.fields.length!==1||r.fields[0].name!=="row_count"||r.rows[0].length!==1) throw failed();
    const result=validateCount(r.rows[0][0]);
    await step(client.query("ROLLBACK"));
    return result;
  } catch(e) {
    if(!ended) {try{await step(client.query("ROLLBACK"));}catch{/* closing socket rolls back */}}
    if(signal?.aborted) throw cancelled();
    if(e instanceof LiveCountError) throw e;
    throw failed();
  } finally {
    if(timer) clearTimeout(timer);
    signal?.removeEventListener("abort",abort);
    close();
  }
}
