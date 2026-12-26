/** Real hosted fixture only. Never accept a host/URL or emit payloads,
 * credentials, raw server errors, commands or the captured model. */
import Redis from "ioredis";
import { getAdapter } from "../../src/lib/connectors";
import type { SchemaModel, EntityModel } from "../../src/lib/schema-model";

class Failure extends Error {}
function check(value: unknown, label: string): asserts value {
  if (!value) throw new Failure(label);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const names = (values: { name: string }[]) => values.map(v => v.name).sort();
const username = "dba_conformance";
let phase = "fixture guard";

function entity(model: SchemaModel, name: string): EntityModel {
  const result = model.entities.find(e => e.name === name);
  check(result, "expected canonical keyspace");
  return result;
}

async function main() {
  check(process.env.GITHUB_ACTIONS === "true" && process.env.REDIS_CONFORMANCE === "disposable-hosted", "hosted guard");
  const password = process.env.REDIS_CONFORMANCE_PASSWORD;
  const portText = process.env.REDIS_CONFORMANCE_PORT;
  check(typeof password === "string" && /^[a-f0-9]{64}$/.test(password), "random fixture credentials");
  check(typeof portText === "string" && /^[1-9][0-9]{0,4}$/.test(portText), "numeric fixture port");
  const port = Number(portText);
  check(port >= 1024 && port <= 65535, "unprivileged port");
  const host = "127.0.0.1", mode = process.env.REDIS_CONFORMANCE_CASE;
  check(mode === "metadata" || mode === "cap", "fixture phase selected");
  const adapter = getAdapter("redis");
  const cfg = { host, port, username, password, db: 0, sslMode: "disable", name: "disposable-redis", schemaSelection: "db0,db2", match: "fixture:*", maxKeys: 100 };
  delete process.env.DATABASE_URL;
  delete process.env.DB_ARCHITECT_HOST_ALLOWLIST;
  check(adapter.engine === "redis" && adapter.live && !adapter.validate(cfg).ok, "literal loopback denied without operator approval");
  const denied = await adapter.test(cfg);
  check(!denied.ok, "actual test entry rejects unapproved target without socket");
  process.env.DB_ARCHITECT_HOST_ALLOWLIST = host;
  check(adapter.validate(cfg).ok, "literal loopback fixture explicitly approved");
  const creds = adapter.credentials(cfg);
  check(!JSON.stringify(adapter.display(cfg)).includes(password), "password absent from display");

  if (mode === "cap") {
    phase = "total sample budget";
    const model = await adapter.introspect({ ...creds, schemaSelection: "db0,db1,db2", match: "cap:*", maxKeys: 100 });
    check(model.sourceMetadata.sampleSize === 100, "100-key total cap across three logical databases");
    check(same([...model.namespaces].sort(), ["db0", "db1", "db2"]), "all three selected DBs sampled");
    const sampled = model.entities.reduce((n, e) => n + Number(e.metadata.sampledKeys), 0);
    check(sampled === 100 && model.entities.length === 3, "grouped sample count and one normalized pattern per DB");
    check(!JSON.stringify(model).includes("REDIS_PRIVATE_CAP") && !JSON.stringify(model).includes("cap:item:81"), "no source value or numeric key instance");
    console.log("One 100-key total sampling budget verified across three real keyspaces.");
    return;
  }

  phase = "read-only ACL";
  const reader = new Redis({ host,port,username,password,db:0,lazyConnect:true,connectTimeout:8000,commandTimeout:5000,retryStrategy:()=>null,maxRetriesPerRequest:1 });
  reader.on("error", () => undefined);
  try {
    await reader.connect();
    // These are harmless, fictional commands on the isolated fixture only.
    // The scanner's actual bounded shape commands remain permitted.
    for (const [command, ...args] of [
      ["GET", "fixture:profile:720001"], ["HGETALL", "fixture:session:710001"],
      ["LRANGE", "fixture:queue:730001", "0", "-1"], ["SMEMBERS", "fixture:set:740001"],
      ["SET", "fixture:write-denied:990001", "REDIS_PRIVATE_TEST_WRITE"],
      ["DEL", "fixture:write-denied:990001"], ["CONFIG", "GET", "maxmemory-policy"],
    ]) {
      let denied = false;
      try { await reader.call(command, ...args); } catch (error) {
        denied = error instanceof Error && /^NOPERM\b/.test(error.message);
      }
      check(denied, "unauthorized whole-value, write or administrative command denied");
    }
    check(await reader.strlen("fixture:profile:720001") > 0, "permitted metadata command works");
  } finally { reader.disconnect(); }
  console.log("Fixture scanner ACL denies full-value and write commands; bounded shape reads remain permitted.");

  phase = "connection and discovery";
  const tested = await adapter.test(creds);
  check(tested.ok && tested.version === "8.12.2" && tested.keys === 6, "actual pinned Redis connection and DB0 count");
  const wrong = await adapter.test({ ...creds, password: "0".repeat(64) });
  check(!wrong.ok && !JSON.stringify(wrong).includes("0".repeat(64)), "incorrect fixture login rejected without echo");
  const discovery = await adapter.discover(creds);
  check(discovery.kind === "logical db" && same(names(discovery.namespaces), ["db0","db1","db2"]), "real logical DB discovery");
  check(discovery.namespaces.every(n => n.keys === ({ db0: 6, db1: 1, db2: 3 } as Record<string,number>)[n.name]), "DBSIZE counts reflect entire logical databases");

  phase = "canonical selected capture";
  const model = await adapter.introspect(creds);
  check(model.engine === "redis" && model.version === "8.12.2" && model.sourceMetadata.source === "introspection:redis", "real Redis canonical capture");
  check(same([...model.namespaces].sort(), ["db0","db2"]) && model.sourceMetadata.sampleSize === 8, "explicit DBs and MATCH sample eight keys");
  check(same(names(model.entities),[
    "db0.fixture:profile:{profile_id}","db0.fixture:queue:{queue_id}","db0.fixture:session:{session_id}",
    "db0.fixture:set:{set_id}","db2.fixture:events:{event_id}","db2.fixture:profile:{profile_id}","db2.fixture:ranking:{ranking_id}",
  ].sort()), "seven distinct patterns, including same pattern in separate DBs");
  const session = entity(model,"db0.fixture:session:{session_id}");
  check(session.kind === "keyspace" && session.metadata.redisType === "hash" && session.metadata.sampledKeys === 2, "two normalized hash keys");
  const ttl = session.metadata.ttl as {known:number;with:number;without:number;min:number;max:number};
  check(ttl.known === 2 && ttl.with === 1 && ttl.without === 1 && ttl.min > 0 && ttl.max <= 3600, "expiry coverage and bounded TTL range");
  check(session.fields.some(f => f.name === "visits" && f.type === "integer") &&
        session.fields.some(f => f.name === "status" && f.type === "string"), "hash field names and inferred types only");
  const profile = entity(model,"db0.fixture:profile:{profile_id}");
  const jsonValue = profile.fields.find(f => f.name === "value");
  check(jsonValue?.type === "json" && same(names(jsonValue.nested ?? []), ["display","enabled","score"]), "bounded JSON prefix produces only property shape");
  const queue = entity(model,"db0.fixture:queue:{queue_id}");
  const set = entity(model,"db0.fixture:set:{set_id}");
  const ranking = entity(model,"db2.fixture:ranking:{ranking_id}");
  const stream = entity(model,"db2.fixture:events:{event_id}");
  for (const [item, type, size] of [[queue,"list",2],[set,"set",2],[ranking,"zset",2],[stream,"stream",1]] as const) {
    check(item.metadata.redisType === type && (item.metadata.size as {min:number})?.min === size, "collection-specific cardinality");
    check((item.metadata.memory as {min:number})?.min > 0, "memory usage captured without raw data");
  }
  check(stream.fields.some(f => f.name === "duration" && f.type === "integer") && stream.fields.some(f => f.name === "event_type"), "bounded latest stream shape");

  const serialized = JSON.stringify(model);
  check(!serialized.includes("REDIS_PRIVATE_") && !serialized.includes(password) &&
        !["710001","710002","720001","720002","730001","740001","750001","760001","770001","780001"].some(id => serialized.includes(id)),
        "canonical output omits fictional value markers and instance IDs");
  check(!serialized.includes("outside:guard") && !serialized.includes("fixture:private"), "excluded prefix and namespace absent");
  check(model.sourceMetadata.limitations.some(s => s.includes("CONFIG GET") && s.includes("unknown")), "denied policy evidence explicitly unknown");
  let refused = false;
  try { await adapter.sample(creds,{ name:"fixture",shortName:"fixture",namespace:"db0" },1); } catch { refused = true; }
  check(refused, "row sampling is unavailable for Redis adapter");
  console.log("Pinned live Redis discovery, six types, key patterns, TTL coverage, memory, selected DBs and no raw value/instance output verified.");
}
main().catch(error => {
  console.error(`Redis conformance failed in ${phase}: ${error instanceof Failure ? error.message : "adapter or fixture operation failed"}.`);
  process.exitCode = 1;
});
