# Capture receipts (v1)

Open **Explorer** on a uniquely selected PostgreSQL capture. Capture receipt shows the application's recorded source, processing status, known modeled or reported-excluded namespace information, warning/limitation counts and a deterministic structure fingerprint where supported. Expand **Exact scope, checksum & evidence limits** to see the selected identifiers and the limitations. Choose **Download receipt** to obtain the compact JSON receipt locally. This is useful for attaching the exact reviewed capture identity to an authorized design review, not for certifying a live database.

The receipt is derived from the already authorized existing scan-detail request. No extra source connection, database query for the receipt, new endpoint, schema migration, provider call or persisted receipt is introduced. The detail lookup reads at most two version rows to refuse ambiguous linkage and verifies the selected same-project datastore. The API is private/no-store. The browser checks both the exact selected catalogue capture and the receipt's own fixed shape/scope; unavailable or stale receipts cannot be downloaded. The user initiates a local Blob download, not an upload.

## Contract and evidence

Ready JSON uses format `db-architect.capture-receipt`, integer version `1`, evidence `app_reported_unverified_metadata`. Its scope contains actual authorized project, scan and version UUIDs, current attached datastore UUID (or explicitly null for an unattached legacy capture), engine, terminal processing status, recorded version ordinal where known, app scan finishing time and version recording time where known. These are application record timestamps, not database-observation or verified artifact-creation times. A mutable store assignment may change the receipt; the current assignment is not proof of the original source. A historical capture with a different current datastore engine is not eligible for this receipt.

- PostgreSQL DDL subset import and the built-in synthetic demo use the same actual application parser. Newly parsed PostgreSQL DDL records an app-authored producer contract revision in the existing canonical JSON model. This is a parser-path marker, **not attested provenance**, a proof of a complete SQL parse, the application package version or the source database version. Existing/legacy captures with no recognized marker explicitly report unknown producer revision. Recorded catalog introspection and other PostgreSQL metadata upload/legacy methods are labeled according to the app's recorded source and fixed discriminator, not guessed from filenames or checked against a database.
- Only completed/partial captures with one exact version, matching project/scan/version/model engine, explicit current store linkage and a supported source are eligible. The v1 receipt does not include proposed designs or non-PostgreSQL engines. If scope is inconsistent or versions ambiguous, no receipt or arbitrary replacement is returned.
- `coverage.status` is either `unknown` or `reported_limits`. Neither is verified completeness. Terminal `completed` describes app processing, not source coverage. `represented` records the model's namespace list, not a verified selection or all source namespaces. The PostgreSQL DDL parser may include inferred/default namespaces. `excluded` is known only if the existing adapter/model actually recorded a list; absent is unknown, and even a recorded empty list is not verified evidence of no exclusions. Each summary includes a count, bounded safe labels and explicit omitted label count. Large, unsupported or contradictory namespace labels are visibly limited/invalid rather than echoed. Note counts summarize the recorded warning and limitation arrays, not their contents. Missing counts are null. No old rows are rewritten or retroactively declared complete.

## Fingerprint and receipt checksum

`fingerprint.profile = "postgres-structure-subset/1"` is a deterministic SHA-256 of a newly reconstructed bounded metadata projection: exact compatible simple PostgreSQL names, represented namespaces, modeled entity kinds, field names and supported literal type spellings/nullability/key flags, named index labels/methods/flags and supported ordered column mappings, named constraint kinds and ordered columns/FK mappings/actions, and exact modeled relationship endpoints, ordered column pairs and provenance categories. Names are preserved case-sensitively; model namespaces, entities, fields, indexes, constraints and relationship tuples are sorted using locale-independent comparisons, while ordered key/column lists retain their order. Existing canonical relationship ingestion can omit same-endpoint declarations; fingerprinting does not repair or assert the complete FK inventory.

The profile intentionally excludes raw SQL, defaults, generated expressions, index predicate/expression/definition/sort semantics, arbitrary metadata, enum values, samples, comments, statistics, credential/source configuration and provider content. A known expression index can contribute its simple name and flags, but not its raw mapping; its count is explicit. Missing/outside-capture relationship or FK targets, other unsupported/ambiguous/malformed structural identities or mappings, unknown model version or exceeding limits make the fingerprint **unavailable**, not a hash of silently truncated metadata. The receipt still carries its safe scope and known/unknown coverage fields. Legacy/current capture identifiers and visible processing stage also do not become attestation. The fingerprint does not prove identical database objects, source SQL equivalence, origin, immutability of an upstream system, enforcement, data/column lineage, migration safety or freshness.

The receipt's final `sha256` field is a checksum of the compact UTF-8 `JSON.stringify` of the fixed receipt body without that field. The structural checksum hashes the separately normalized metadata subset, not the receipt or raw model. Repeated reads of the same exact recorded data/association produce the same receipt, excluding any changes to app-recorded state/coverage. Raw source note text or excluded structural fields are never incorporated into either checksum. These are integrity fingerprints, **not signatures** or necessarily evidence against intentional alteration. The exported JSON contains no raw model, SQL, note text, sample rows, source connection IDs, credentials or arbitrary source metadata. It does include the authorized scope IDs and safe modeled/reported-excluded namespace labels. Review those for sensitivity before sharing.

Example verify a locally downloaded receipt using Bun:

```js
const { sha256, ...body } = JSON.parse(await Bun.file("receipt.json").text());
const { createHash } = await import("node:crypto");
console.log(createHash("sha256").update(JSON.stringify(body)).digest("hex") === sha256);
```

This checks agreement with the receipt's recorded checksum only, not trust in who supplied it or whether its structural claim is true. The offline review CLI uses a **different** strict caller-supplied metadata fixture contract; this receipt is not a metadata export accepted by that CLI. Full engine-neutral adapter capability/provenance coverage and a reviewed interoperable capture export remain separate follow-ups.

## Limits and verification

The receipt shows up to 32 safe namespace labels per list, reports omission/count and accepts at most 256 names for fingerprinting. Structural bounds: 1,000 entities, 20,000 fields, 10,000 indexes, 10,000 constraints, 12,000 relationships, 1,000 fields/keys per entity, 128 columns per mapping, 100,000 column/mapping labels and 2,000,000 projected UTF-8 bytes. Known expression mappings are never hashed; malformed mapping shapes are refused. The entire receipt is at most 32,000 UTF-8 bytes. Simple namespace, table, field, index and constraint names and bounded type spellings only; quoted/complex or unresolved metadata falls outside the fingerprint profile rather than being guessed or redacted into a false match.

Unit tests exercise exact linkage, safe producer detection, actual built-in PostgreSQL demo, repeatability, changed types/ordered mappings, partial/legacy and reported exclusions, ambiguous/invalid/oversized input, metadata/SQL privacy and local-only browser export shape. The existing authorized detail route, diagram safety, selected workspace scope and offline CLI tests remain valid.

The real-browser fixture test is for a disposable loopback app with its own temporary application metadata PostgreSQL cluster only:

```sh
RECEIPT_DISPOSABLE_METADATA=1 RECEIPT_APP=http://127.0.0.1:3200 \
  RECEIPT_METADATA_URL=postgresql://test_architect:FIXTURE_ONLY_PASSWORD@127.0.0.1:PORT/postgres \
  CHROMIUM_EXECUTABLE=/path/to/chromium node e2e/capture-receipt.e2e.mjs
```

It imports fictional DDL as metadata (never runs it), verifies downloaded checksums and exact scope, checks delayed response refusal, simulates old/partial and duplicate capture records only in the disposable app metadata cluster, confirms unsupported engine refusal and responsive dark/light views. Do not point it at a customer or production database.
