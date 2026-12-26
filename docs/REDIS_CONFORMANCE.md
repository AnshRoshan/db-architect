# Disposable Redis adapter conformance

A **hosted synthetic adapter-boundary** conformance job, not a production setup or a test against any real Redis store. It exercises the same adapter registered by the application, without the Next.js app, application metadata DB, API routes, providers or browser. No deployment or release.

The [dedicated workflow](../.github/workflows/redis-conformance.yml) uses the official immutable Redis 8.12.2 image (`redis:8.12.2@sha256:1a83f8503a70bf0197c8a1dbf96a12ade5954714e9170955cc6e9159431b7a71`). It runs on disposable GitHub-hosted Linux with pinned actions, read-only repository permissions, locked dependencies/disabled lifecycle scripts, an isolated bridge/container and one dynamic IPv4 loopback host port. It refuses a remote Docker daemon and checks that non-loopback runner addresses cannot connect. The container runs as the Redis user, without bind mounts, snapshots or AOF persistence. Only generated fixture-specific credentials are used; cleanup removes that container, volume and network.

## What the lane asserts

- Explicit host admission, successful connection against the pinned version, wrong-credential refusal, real logical DB discovery and exact fixture counts.
- A narrowly granted ACL scanner can perform the adapter's necessary read/shape commands but not unrestricted whole-value commands, writes or CONFIG. It reads bounded JSON prefixes, hash-field samples and the newest stream entry **inside the process** to infer field types. HSCAN COUNT is a hint; compact hashes may return more than requested, and field names can themselves contain information. It is not a metadata-only permission or strict per-value byte-budget model in the SQL sense.
- Canonical Redis keyspaces for string/JSON, hash, list, set, sorted set and stream, explicit logical DB selection and MATCH filtering, grouped key patterns, data-type and field-shape evidence, TTL coverage and bounded ranges, cardinality and memory metadata. A denied CONFIG read must be reported as an unknown eviction policy.
- Fictional value markers and numeric key instance IDs are absent from serialized canonical output. Representative fixture values/counts are checked after denied-write tests, and the adapter refuses general row sampling. This is not blanket redaction: schema/key/field names and literal key segments are metadata and may themselves be sensitive.
- A separate dense fixture across three logical DBs checks one **total** capture budget rather than an accidental per-DB minimum. Synthetic unit coverage additionally checks repeated SCAN keys. A failure is a failing job, never a silent skip.

## Capability boundary

| Capability | Evidence / limitation |
|---|---|
| Redis key-dump import and inferred model | Pure model/unit tests; no live connection needed |
| Connection, discovery and bounded key-shape capture | This disposable single-node Redis job |
| Key count estimates | Extrapolated sample evidence, not exact per-pattern/MATCH counts or workload statistics |
| TLS, clustered or managed Redis and full application route/tenant behavior | Not tested by this lane; transport and authorization require separate evidence |
| Source row sampling, Redis migration generation and cross-engine transformation | Not supported; no claim of relational feature equivalence |

Use [MySQL conformance](MYSQL_CONFORMANCE.md) for its separate disposable metadata contract. The broader multi-engine effort remains tracked in issue #45.
