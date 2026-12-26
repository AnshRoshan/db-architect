// Server-only narrow, operator-controlled live-count policy. No browser input
// can choose credentials, a network address, identifiers or SQL text.
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { SchemaModel } from "./schema-model";
import type { PgConnConfig } from "./introspection";
import { q } from "./sql-dialects";

export const REVIEW_MS = 120_000;
export const MAX_SCAN_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_COUNT_BYTES = 64;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id = /^[a-f0-9]{16}$/;
const ident = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const tableName = /^[A-Za-z_][A-Za-z0-9_]{0,62}\.[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const digest = /^[0-9a-f]{64}$/;

export class LiveCountError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export const denied = () => new LiveCountError(403, "ineligible", "This captured source is not approved for live counts.");
export const stale = () => new LiveCountError(409, "stale", "The source, scan, permissions or approval changed. Review a fresh eligible scan.");
const bad = () => new LiveCountError(400, "invalid_request", "Use the fixed count recipe with exact captured identifiers.");
export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const match = (v: unknown, re: RegExp): v is string => typeof v === "string" && re.test(v);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 255;

export function hasExplicitLiveSession(headers:Headers):boolean {
  const custom=headers.get("x-dba-session")?.trim();
  return custom ? /^[A-Za-z0-9_-]{43}$/.test(custom) : /^Bearer [A-Za-z0-9_-]{43}$/i.test(headers.get("authorization")??"");
}

export type Scope = { projectId: string; scanId: string; versionId: string; entityId: string };
export type LiveRequest = { action: "review"; scope: Scope } | { action: "run"; token: string; consent: true };
export function parseLiveRequest(v: unknown): LiveRequest {
  if (!isObject(v)) throw bad();
  if (v.action === "review" && exact(v, ["action","scope"]) && isObject(v.scope) && exact(v.scope,["projectId","scanId","versionId","entityId"])) {
    const s=v.scope;
    if (match(s.projectId,uuid)&&match(s.scanId,uuid)&&match(s.versionId,uuid)&&match(s.entityId,id)) {
      return {action:"review",scope:{projectId:s.projectId,scanId:s.scanId,versionId:s.versionId,entityId:s.entityId}};
    }
  }
  if (v.action==="run" && exact(v,["action","token","consent"]) && typeof v.token==="string" && v.token.length<=2048 && v.consent===true) return {action:"run",token:v.token,consent:true};
  throw bad();
}

export type ApprovedTarget = {
  projectId: string; storeId: string; connectionId: string; credentialRef: string;
  host: string; address: string; port: number; database: string; username: string; tables: string[];
};
export type LiveConfig = { target: ApprovedTarget; reviewSecret: string };
/**
 * One explicit deployment-approved IPv4 endpoint; no DNS lookup, discovery,
 * fallback, IPv6/mapped addresses or client-provided destinations. Private
 * addresses also require the existing explicit host allowlist entry.
 */
export function readLiveConfig(env = process.env): LiveConfig | null {
  if (env.DB_ARCHITECT_ASK_DATA_LIVE !== "true") return null;
  try {
    const raw: unknown=JSON.parse(env.DB_ARCHITECT_ASK_DATA_TARGET ?? "");
    const secret=env.DB_ARCHITECT_ASK_DATA_REVIEW_SECRET;
    if (!secret || secret.length<32 || !isObject(raw) || !exact(raw,["projectId","storeId","connectionId","credentialRef","host","address","port","database","username","tables"])) return null;
    if (!match(raw.projectId,uuid)||!match(raw.storeId,uuid)||!match(raw.connectionId,uuid)||!match(raw.credentialRef,/^local-kms:[0-9a-f-]{36}$/)) return null;
    if (!match(raw.host,/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i) || isIP(raw.host) || /(^|\.)metadata(?:\.|$)/i.test(raw.host)) return null;
    if (typeof raw.address!=="string" || isIP(raw.address)!==4) return null;
    const [a,b]=raw.address.split(".").map(Number);
    // Always block link-local/metadata, unspecified, multicast/reserved, CGN,
    // documentation/reserved special-use networks. Explicit loopback and RFC1918
    // are allowed only with a separate exact allowlist entry (e.g. test fixture).
    if (a===0||a===169&&b===254||a>=224||a===100&&b>=64&&b<=127||a===192&&b===0||a===198&&(b===18||b===19||b===51)||a===203&&b===0) return null;
    const privateAddress=a===10||a===127||a===172&&b>=16&&b<=31||a===192&&b===168;
    const hosts=(env.DB_ARCHITECT_HOST_ALLOWLIST??"").split(",").map(s=>s.trim().toLowerCase());
    if (privateAddress&&!hosts.includes(raw.address)) return null;
    if (typeof raw.port!=="number"||!Number.isInteger(raw.port)||raw.port<1||raw.port>65535||!match(raw.database,ident)||!match(raw.username,ident)) return null;
    // Never target the application metadata database, even by another alias.
    const appDb=decodeURIComponent(new URL(env.DATABASE_URL??"").pathname.slice(1));
    if (!appDb||raw.database.toLowerCase()===appDb.toLowerCase()) return null;
    if (!Array.isArray(raw.tables)||!raw.tables.length||raw.tables.length>50||raw.tables.some(t=>!match(t,tableName))||new Set(raw.tables).size!==raw.tables.length) return null;
    return {target:{projectId:raw.projectId,storeId:raw.storeId,connectionId:raw.connectionId,credentialRef:raw.credentialRef,host:raw.host.toLowerCase(),address:raw.address,port:raw.port,database:raw.database,username:raw.username,tables:raw.tables as string[]},reviewSecret:secret};
  } catch { return null; }
}
export type ConnectionIdentity = {
  id: string; projectId: string; engine: string; host: string | null; port: number | null; database: string | null; username: string | null;
  purpose: string; readOnly: boolean; status: string; secretRef: string | null; secretCiphertext: string | null; sslMode: string;
};
export function approvedCredentials(target: ApprovedTarget, conn: ConnectionIdentity, creds: Record<string, unknown>): PgConnConfig {
  if (conn.id!==target.connectionId||conn.projectId!==target.projectId||conn.secretRef!==target.credentialRef||!conn.secretCiphertext||conn.engine!=="postgres"||conn.purpose!=="ask_data_count"||
    !conn.readOnly||!["healthy","created"].includes(conn.status)||conn.host?.toLowerCase()!==target.host||conn.port!==target.port||
    conn.database!==target.database||conn.username!==target.username||conn.sslMode!=="require"||
    typeof creds.host!=="string"||creds.host.toLowerCase()!==target.host||creds.port!==target.port||creds.database!==target.database||creds.username!==target.username||
    creds.sslMode!=="require"||!text(creds.password)) throw denied();
  return {host:target.host,port:target.port,database:target.database,username:target.username,password:creds.password,sslMode:"require",schemaSelection:typeof creds.schemaSelection==="string"?creds.schemaSelection:"*"};
}
/** Digest only, never credentials or operator configuration in the scan. */
export function scanBinding(target: ApprovedTarget, conn: ConnectionIdentity): string {
  return sha(JSON.stringify([target,conn.secretRef,conn.secretCiphertext]));
}
export type CapturedScope = { scope: Scope; actorId: string; scan: {id:string; projectId:string; dataStoreId:string|null; connectionId:string|null; engine:string; source:string; status:string; finishedAt:Date|null; liveAnalysisBinding:string|null};
  version: {id:string; projectId:string; scanId:string; engine:string; model:SchemaModel};
  store: {id:string; projectId:string; connectionId:string|null; engine:string; databaseName:string|null};
  conn:ConnectionIdentity; latestScanId:string; role:string; demo:boolean; };
export type CountPlan = { relation: string; namespace: string; table: string; oid: string; sql: string; fingerprint: string };
export function prepareCount(target: ApprovedTarget, captured: CapturedScope, now=Date.now()): CountPlan {
  const {scope,scan,version,store,conn}=captured;
  if (captured.demo||!["owner","admin"].includes(captured.role)||scope.projectId!==target.projectId||
      conn.id!==target.connectionId||conn.projectId!==scope.projectId||conn.purpose!=="ask_data_count"||store.id!==target.storeId||
      store.projectId!==scope.projectId||store.engine!=="postgres"||store.connectionId!==conn.id||store.databaseName!==target.database||
      scan.id!==scope.scanId||scan.projectId!==scope.projectId||scan.dataStoreId!==store.id||scan.connectionId!==conn.id||
      scan.engine!=="postgres"||scan.source!=="introspection"||scan.status!=="completed"||
      version.id!==scope.versionId||version.scanId!==scan.id||version.projectId!==scope.projectId||version.engine!=="postgres"||
      version.model.engine!=="postgres"||version.model.database!==target.database||!scan.liveAnalysisBinding) throw denied();
  if (captured.latestScanId!==scan.id||!scan.finishedAt||now-scan.finishedAt.getTime()>MAX_SCAN_AGE_MS||scan.finishedAt.getTime()>now||
      conn.secretRef!==target.credentialRef||scan.liveAnalysisBinding!==scanBinding(target,conn)) throw stale();
  const matches=version.model.entities.filter(e=>e.id===scope.entityId);
  if(matches.length!==1) throw denied();
  const e=matches[0];
  if(e.engine!=="postgres"||e.kind!=="table"||!ident.test(e.namespace)||!ident.test(e.shortName)||e.name!==`${e.namespace}.${e.shortName}`||
    e.namespace.startsWith("pg_")||e.namespace==="information_schema"||!version.model.namespaces.includes(e.namespace)||
    !target.tables.includes(e.name)||e.metadata?.pgRelationKind!=="r"||!match(e.metadata?.pgRelationOid,/^[1-9][0-9]{0,9}$/)) throw denied();
  const relation=`${q("postgres",e.namespace)}.${q("postgres",e.shortName)}`;
  const sql=`SELECT pg_catalog.count(*)::pg_catalog.text AS row_count\nFROM ONLY ${relation};`;
  const oid=e.metadata.pgRelationOid;
  return {relation,namespace:e.namespace,table:e.shortName,oid,sql,fingerprint:sha(JSON.stringify([scope,scan.liveAnalysisBinding,oid,sql]))};
}
export type Review = { nonce:string; actorId:string; scope:Scope; fingerprint:string; expiresAt:number };
export function signReview(secret:string, actorId:string, scope:Scope, fingerprint:string, now=Date.now()): {token:string;expiresAt:number} {
  const value:Review={nonce:randomUUID(),actorId,scope,fingerprint,expiresAt:now+REVIEW_MS};
  const payload=Buffer.from(JSON.stringify(value)).toString("base64url");
  return {token:`${payload}.${createHmac("sha256",secret).update(payload).digest("base64url")}`,expiresAt:value.expiresAt};
}
export function openReview(secret:string, token:string, actorId:string, now=Date.now()): Review {
  try {
    const [payload,sig,...rest]=token.split(".");
    if(rest.length||!payload||!sig||token.length>2048) throw stale();
    const expected=createHmac("sha256",secret).update(payload).digest();
    const provided=Buffer.from(sig,"base64url");
    if (provided.length!==expected.length||!timingSafeEqual(provided,expected)) throw stale();
    const r:unknown=JSON.parse(Buffer.from(payload,"base64url").toString("utf8"));
    if(!isObject(r)||!exact(r,["nonce","actorId","scope","fingerprint","expiresAt"])||!match(r.nonce,uuid)||r.actorId!==actorId||
       !match(r.fingerprint,digest)||typeof r.expiresAt!=="number"||!Number.isSafeInteger(r.expiresAt)||r.expiresAt<=now||r.expiresAt>now+REVIEW_MS) throw stale();
    const req=parseLiveRequest({action:"review",scope:r.scope});
    if(req.action!=="review") throw stale();
    return {nonce:r.nonce,actorId,scope:req.scope,fingerprint:r.fingerprint,expiresAt:r.expiresAt};
  } catch { throw stale(); }
}
