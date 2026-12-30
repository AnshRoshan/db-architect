import { Client, type QueryResult } from "pg";

// Dedicated metadata connection: a failed probe must not occupy a shared
// application-pool slot or retain a pending bootstrap indefinitely.
const PROBE_TIMEOUT_MS = 4_000;
type Query = (sql: string) => Promise<QueryResult>;

export async function withMetadataProbe<T>(run: (query: Query) => Promise<T>): Promise<T> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Metadata connection unavailable");
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: PROBE_TIMEOUT_MS,
    query_timeout: PROBE_TIMEOUT_MS,
    statement_timeout: 3_000,
    lock_timeout: 2_000,
  });
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const query = (sql: string) => {
    if (!active) throw new Error("Metadata probe ended");
    return client.query(sql);
  };
  try {
    const deadline = new Promise<never>((_, reject) => {
      // pg can emit an asynchronous socket error even outside a query.
      client.on("error", error => {
        active = false;
        reject(error);
      });
      timer = setTimeout(() => {
        active = false;
        reject(new Error("Metadata probe timed out"));
      }, PROBE_TIMEOUT_MS);
    });
    return await Promise.race([
      deadline,
      (async () => {
        await client.connect();
        if (!active) throw new Error("Metadata probe ended");
        return run(query);
      })(),
    ]);
  } finally {
    active = false;
    clearTimeout(timer);
    // Do not let a stalled socket teardown defeat the wall-clock deadline.
    try {
      void client.end().catch(() => undefined);
    } catch {
      // Cleanup must not replace the probe result.
    }
  }
}
