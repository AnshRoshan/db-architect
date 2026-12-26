import { afterEach, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ inspected: [] as {db:number;key:string}[], scans: [] as number[] }));
vi.mock("ioredis", () => ({ default: class {
  db: number;
  constructor(options: {db:number}) { this.db = options.db; }
  on() {}
  async connect() {}
  disconnect() {}
  async info(section: string) { return section === "server" ? "redis_version:8.12.2" : "db0:keys=60\ndb1:keys=60\ndb2:keys=60"; }
  async config() { throw new Error("fixture CONFIG denied"); }
  async dbsize() { return 60; }
  async scan(cursor: string) {
    fixture.scans.push(this.db);
    const prefix = this.db * 100;
    const keys = (start: number, count: number) => Array.from({length:count},(_,i)=>"cap:item:"+(prefix+start+i));
    // SCAN is cursor-based and can report repeated keys.
    return cursor === "0" ? ["1", [...keys(1,20),...keys(1,20)]] : ["0", keys(11,50)];
  }
  pipeline() {
    const db = this.db, results: [null,unknown][] = [];
    return {
      type(key:string) { fixture.inspected.push({db,key}); results.push([null,"set"]); },
      ttl() { results.push([null,-1]); },
      call() { results.push([null,64]); },
      scard() { results.push([null,2]); },
      async exec() { return results; },
    };
  }
} }));
import { getAdapter } from "../src/lib/connectors";

afterEach(() => { vi.unstubAllEnvs(); fixture.inspected.length=0; fixture.scans.length=0; });

it("splits a single budget across selected databases, ignoring repeated SCAN keys", async () => {
  vi.stubEnv("DB_ARCHITECT_HOST_ALLOWLIST", "127.0.0.1");
  const model = await getAdapter("redis").introspect({ host:"127.0.0.1",port:6379,db:0,schemaSelection:"db0,db1,db2",maxKeys:100,match:"cap:*" });
  expect(model.sourceMetadata.sampleSize).toBe(100);
  expect(fixture.inspected).toHaveLength(100);
  expect(new Set(fixture.inspected.map(x=>x.db+":"+x.key)).size).toBe(100);
  expect(new Set(fixture.scans)).toEqual(new Set([0,1,2]));
  expect([0,1,2].map(db=>fixture.inspected.filter(x=>x.db===db).length)).toEqual([34,33,33]);
  expect(model.entities.map(e=>e.metadata.sampledKeys).sort()).toEqual([33,33,34]);
});
