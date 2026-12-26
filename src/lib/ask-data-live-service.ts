// Server-authoritative source resolution, one-time audited dispatch and result
// handling. Never accepts SQL, credentials, or identifier names from the client.
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { auditLogs, databaseConnections, dataStores, organizationMembers, organizations, projects, schemaScans, schemaVersions } from "@/db/schema";
import type { Identity } from "./auth";
import { decryptCredentials } from "./secrets";
import type { SchemaModel } from "./schema-model";
import { approvedCredentials, denied, LiveCountError, openReview, prepareCount, readLiveConfig, signReview, stale, type LiveConfig, type Scope } from "./ask-data-live-policy";
import { executeApprovedCount } from "./ask-data-live-postgres";

type Db=ReturnType<typeof drizzle>;
type Reader=Pick<Db,"select">;
// Isolated bounded application-metadata pool, not a customer connection. Two
// slots permit the independently committed nonce while source locks are held;
// a saturated shared app pool cannot stall the dispatch/audit after auth.
let pilot:Db|undefined;
function pilotDb():Db {
  if(pilot)return pilot;
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:3,connectionTimeoutMillis:1500,idleTimeoutMillis:10000,allowExitOnIdle:true,
    statement_timeout:2500,lock_timeout:500,query_timeout:3000,idle_in_transaction_session_timeout:15000});
  pool.on("error",()=>{/* never log DB error internals */});
  pilot=drizzle(pool);
  return pilot;
}
const ACTION="ask_data.live_count";
const attempts=6;
const unavailable=()=>new LiveCountError(503,"unavailable","Live counts are not enabled for this deployment.");
const busy=()=>new LiveCountError(429,"busy","The live count pilot is busy. Try a fresh review later.");
const internal=()=>new LiveCountError(503,"audit_unavailable","The live count could not be authorized and audited. No result was returned.");

async function resolve(reader:Reader,config:LiveConfig,scope:Scope,user:Identity,lock=false) {
  if(scope.projectId!==config.target.projectId||user.email==="demo@dbarchitect.local") throw denied();
  // Existing workspace RBAC: join the *current* organization membership rather
  // than relying on a role, store, connection or model reported by the browser.
  const query=reader.select({scan:schemaScans,version:schemaVersions,store:dataStores,conn:databaseConnections,role:organizationMembers.role,orgSlug:organizations.slug})
    .from(schemaScans)
    .innerJoin(projects,eq(projects.id,schemaScans.projectId))
    .innerJoin(organizations,eq(organizations.id,projects.orgId))
    .innerJoin(organizationMembers,and(eq(organizationMembers.orgId,projects.orgId),eq(organizationMembers.userId,user.id)))
    .innerJoin(schemaVersions,eq(schemaVersions.scanId,schemaScans.id))
    .innerJoin(dataStores,eq(dataStores.id,schemaScans.dataStoreId))
    .innerJoin(databaseConnections,eq(databaseConnections.id,schemaScans.connectionId))
    .where(and(eq(schemaScans.id,scope.scanId),eq(schemaScans.projectId,scope.projectId))).limit(2);
  const rows=lock?await query.for("share"):await query;
  if(rows.length!==1) throw denied();
  const r=rows[0];
  if(!["owner","admin"].includes(r.role)||r.orgSlug.startsWith("demo-")) throw denied();
  const latest=await reader.select({id:schemaScans.id}).from(schemaScans)
    .where(and(eq(schemaScans.projectId,scope.projectId),eq(schemaScans.dataStoreId,r.store.id)))
    .orderBy(desc(schemaScans.createdAt),desc(schemaScans.id)).limit(1);
  const plan=prepareCount(config.target,{scope,actorId:user.id,scan:r.scan,version:{...r.version,model:r.version.model as unknown as SchemaModel},
    store:r.store,conn:r.conn,latestScanId:latest[0]?.id??"",role:r.role,demo:false});
  // Decrypt only after authorization, generation, binding, freshness and table
  // policy are satisfied; validate decrypted values against approved identity.
  const creds=approvedCredentials(config.target,r.conn,decryptCredentials<Record<string,unknown>>(r.conn.secretCiphertext));
  return {plan,creds};
}

export async function reviewLiveCount(config:LiveConfig,scope:Scope,user:Identity) {
  const db=pilotDb();
  const {plan}=await resolve(db,config,scope,user);
    return {kind:"review" as const,sql:plan.sql,scope,...signReview(config.reviewSecret,user.id,scope,plan.fingerprint),
      limits:{statementMs:3000,lockMs:500,rows:1},note:"Exact count of one approved PostgreSQL table. May scan the entire table; no row values are returned or stored."};
}

export async function runLiveCount(config:LiveConfig,token:string,user:Identity,signal?:AbortSignal) {
  const review=openReview(config.reviewSecret,token,user.id);
  if(signal?.aborted) throw new LiveCountError(409,"cancelled","The live count was cancelled.");
  // Cross-process serialization and bounded quota. Hold a short app-DB
  // transaction and shared row locks while dispatching at most one count
  // globally. The nonce/intent is committed separately BEFORE source access,
  // ensuring a process crash/rollback does not allow the same review to replay.
  const db=pilotDb();
  const outcome=await db.transaction(async tx=>{
    await tx.execute(sql`SET LOCAL statement_timeout = '2500ms'`);
    await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
    await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout = '15000ms'`);
    const result=await tx.execute<{locked:boolean}>(sql`SELECT pg_try_advisory_xact_lock(3491,18792) AS locked`);
    if(result.rows[0]?.locked!==true) throw busy();
    const {plan,creds}=await resolve(tx,config,review.scope,user,true);
    if(review.fingerprint!==plan.fingerprint||review.expiresAt<=Date.now()) throw stale();
    const configNow=readLiveConfig();
    if(!configNow||JSON.stringify(configNow.target)!==JSON.stringify(config.target)||configNow.reviewSecret!==config.reviewSecret) throw unavailable();
    const recent=await tx.select({id:auditLogs.id}).from(auditLogs)
      .where(and(eq(auditLogs.projectId,review.scope.projectId),eq(auditLogs.action,ACTION),gte(auditLogs.createdAt,new Date(Date.now()-60_000)))).limit(attempts);
    if(recent.length>=attempts) throw busy();
    if(signal?.aborted) throw new LiveCountError(409,"cancelled","The live count was cancelled.");
    let inserted;
    try {
      inserted=await db.insert(auditLogs).values({id:review.nonce,projectId:review.scope.projectId,actor:user.id,action:ACTION,
        entityType:"scan",entityId:review.scope.scanId,detail:{recipe:"count",status:"started"}})
        .onConflictDoNothing({target:auditLogs.id}).returning({id:auditLogs.id});
    } catch {throw internal();}
    if(inserted.length!==1) throw new LiveCountError(409,"review_used","This review was already used. Prepare a new review.");
    let count:string|null=null,error:LiveCountError|null=null;
    try {
      // Recheck before opening source socket, including latest scan, and after
      // reading. A newly captured or changed scope never returns stale results.
      const current=await resolve(tx,config,review.scope,user,true);
      if(current.plan.fingerprint!==review.fingerprint||review.expiresAt<=Date.now()) throw stale();
      count=await executeApprovedCount(config.target,creds,plan,signal);
      const after=await resolve(tx,config,review.scope,user,true);
      if(after.plan.fingerprint!==review.fingerprint||signal?.aborted) throw stale();
    } catch(e) {error=e instanceof LiveCountError?e:internal();count=null;}
    try {
      const updated=await db.update(auditLogs).set({detail:{recipe:"count",status:error?"failed":"completed",...(error?{outcome:error.code}:{})}})
        .where(and(eq(auditLogs.id,review.nonce),eq(auditLogs.projectId,review.scope.projectId))).returning({id:auditLogs.id});
      if(updated.length!==1) throw internal();
    } catch {throw internal();}
    return {count,error};
  });
  if(outcome.error) throw outcome.error;
  if(outcome.count===null) throw internal();
  return {kind:"result" as const,count:outcome.count,scope:review.scope,observedAt:new Date().toISOString()};
}
