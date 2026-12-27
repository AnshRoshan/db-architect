"""Closed in-memory fixture oracle. Never execute generated SQL or open a database path."""
import hashlib
import json
import sqlite3
import sys
from decimal import Decimal
from pathlib import Path

FORMAT = "db-architect.synthetic-transform-proof/v1"
DDL = """
PRAGMA foreign_keys = ON;
CREATE TABLE invoices (
 tenant_id INTEGER NOT NULL, invoice_no INTEGER NOT NULL, receipt_code TEXT NOT NULL,
 memo TEXT, amount NUMERIC NOT NULL, issued_at TEXT NOT NULL,
 PRIMARY KEY (tenant_id, invoice_no), UNIQUE (tenant_id, receipt_code)
);
CREATE TABLE invoice_lines (
 tenant_id INTEGER NOT NULL, invoice_no INTEGER NOT NULL, line_no INTEGER NOT NULL,
 PRIMARY KEY (tenant_id, invoice_no, line_no),
 FOREIGN KEY (tenant_id, invoice_no) REFERENCES invoices(tenant_id, invoice_no)
);
"""
TABLES = ("invoices", "invoice_lines")
FIELDS = {
    "invoices": ("tenant_id", "invoice_no", "receipt_code", "memo", "amount", "issued_at"),
    "invoice_lines": ("tenant_id", "invoice_no", "line_no"),
}
KEYS = {"invoices": ("tenant_id", "invoice_no"), "invoice_lines": FIELDS["invoice_lines"]}
INSERT = {"invoices": "INSERT INTO invoices VALUES (?,?,?,?,?,?)",
          "invoice_lines": "INSERT INTO invoice_lines VALUES (?,?,?)"}
ALL = {"invoices": "SELECT * FROM invoices", "invoice_lines": "SELECT * FROM invoice_lines"}


def target_shape(db):
    result = []
    for name in TABLES:
        fields = list(db.execute('SELECT name,type,"notnull",pk FROM pragma_table_info(?) ORDER BY cid', (name,)))
        unique = []
        for (idx,) in db.execute("SELECT name FROM pragma_index_list(?) WHERE origin='u' ORDER BY name", (name,)):
            unique.append([r[0] for r in db.execute('SELECT name FROM pragma_index_info(?) ORDER BY seqno', (idx,))])
        fk = {}
        for ident, parent, src, dst in db.execute('SELECT id,"table","from","to" FROM pragma_foreign_key_list(?) ORDER BY id,seq', (name,)):
            parts = fk.setdefault(ident, [[], "main." + parent, []])
            parts[0].append(src)
            parts[2].append(dst)
        result.append({"name": "main." + name, "columns": [[n, t.lower(), not req] for n,t,req,k in fields],
                       "pk": [f[0] for f in sorted(fields, key=lambda f:f[3]) if f[3]],
                       "unique": unique, "fk": list(fk.values())})
    return sorted(result, key=lambda x:x["name"])


def load(db, rows):
    for name in TABLES:
        for r in rows["main." + name]:
            if set(r) != set(FIELDS[name]):
                raise ValueError("unexpected column set")
            db.execute(INSERT[name], [r[k] for k in FIELDS[name]])


def run(p):
    if p["format"] != "db-architect.synthetic-transform-packet/v1" or p["fixtureId"] != "pg-sqlite-invoices/v1":
        raise ValueError("unsupported fixture")
    if (p["scope"] != {"sourceEngine":"postgres","targetEngine":"sqlite","family":"sql_to_sql"}
            or set(p["transformedRows"]) != {"main." + t for t in TABLES}
            or set(p["sourceRows"]) != {"public." + t for t in TABLES}):
        raise ValueError("unsupported scope")
    expected_hashes = {"fixtureSha256", "mappingSha256", "normalizedDdlSha256"}
    if set(p["identity"]) != expected_hashes or not all(
        isinstance(v, str) and len(v) == 64 and all(c in "0123456789abcdef" for c in v)
        for v in p["identity"].values()
    ):
        raise ValueError("unsupported identity")
    warnings = []
    for w in p["lossyFields"]:
        if (set(w) != {"entity", "field", "action"}
                or w["entity"] not in {"public." + t for t in TABLES}
                or w["field"] not in FIELDS[w["entity"].split(".")[1]]
                or w["action"] not in {"copy", "convert", "drop", "rename", "embed", "reference", "flatten"}):
            raise ValueError("unsupported mapping warning")
        warnings.append(w)
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    checks = []
    def check(key, good): checks.append({"id":key,"outcome":"pass" if good else "fail"})
    try:
        db.executescript(DDL)  # fixed reference schema above, never a field of the packet
        check("target-column-and-constraint-shape", target_shape(db) == p["target"])
        check("foreign-keys-enabled", db.execute("PRAGMA foreign_keys").fetchone()[0] == 1)
        base = p["transformedRows"]
        load(db, base)
        database = {t:[dict(r) for r in db.execute(ALL[t])] for t in TABLES}
        def evidence(t, rows):
            # Ordered tuples, not concatenated strings or an unscoped invoice number.
            return sorted(tuple(r[k] for k in KEYS[t]) for r in rows)
        for t in TABLES:
            src = p["sourceRows"]["public." + t]
            check(t + ".cardinality", len(database[t]) == len(src))
            check(t + ".composite-identities", evidence(t,database[t]) == evidence(t,src))
        src = p["sourceRows"]["public.invoices"]
        def by_key(rows):
            return {(r["tenant_id"],r["invoice_no"]):r for r in rows}
        sr, dst = by_key(src), by_key(database["invoices"])
        check("nullable-and-unique-values", sr.keys() == dst.keys() and all(
            sr[k]["memo"] == dst[k]["memo"] and sr[k]["receipt_code"] == dst[k]["receipt_code"] for k in sr))
        check("timestamp-text-roundtrip", sr.keys() == dst.keys() and all(
            sr[k]["issued_at"] == dst[k]["issued_at"] for k in sr))
        check("no-composite-orphans", db.execute("PRAGMA foreign_key_check").fetchall() == [])
        # The expected target amount comes independently from SQLite's own
        # numeric affinity over each original, bound fixture literal. A
        # reported precision gap must not mask arbitrary converter corruption.
        # The two small fixture amounts are exactly representable as well.
        stored_amounts = {k: Decimal(str(r["amount"])) for k,r in dst.items()}
        reference_amounts = {k: Decimal(str(db.execute("SELECT CAST(? AS NUMERIC)", (r["amount"],)).fetchone()[0]))
                             for k,r in sr.items()}
        exact_keys = ((2, 7), (1, 8))
        check("amount-conversion-and-representable-exactness",
              stored_amounts == reference_amounts and all(
                  k in sr and k in stored_amounts and stored_amounts[k] == Decimal(sr[k]["amount"])
                  for k in exact_keys))
        decimal_loss = any(stored_amounts[k] != Decimal(sr[k]["amount"]) for k in sr if k in stored_amounts)
        # Compare one counterfactual per clean savepoint; a different constraint is NOT a pass.
        probes = [
            ("reject-duplicate-composite-key","invoices",dict(base["main.invoices"][0],receipt_code="fresh"),"UNIQUE constraint failed: invoices.tenant_id, invoices.invoice_no"),
            ("reject-required-null","invoices",dict(base["main.invoices"][0],invoice_no=99,receipt_code=None),"NOT NULL constraint failed: invoices.receipt_code"),
            ("reject-tenant-unique-collision","invoices",dict(base["main.invoices"][0],invoice_no=99),"UNIQUE constraint failed: invoices.tenant_id, invoices.receipt_code"),
            ("reject-cross-tenant-orphan","invoice_lines",{"tenant_id":2,"invoice_no":8,"line_no":99},"FOREIGN KEY constraint failed"),
        ]
        for key,t,row,expected in probes:
            db.execute("SAVEPOINT negative_probe")
            try:
                db.execute(INSERT[t], [row[k] for k in FIELDS[t]])
                passed = False
            except sqlite3.IntegrityError as err:
                passed = str(err) == expected
            finally:
                db.execute("ROLLBACK TO negative_probe")
                db.execute("RELEASE negative_probe")
            check(key, passed)
        # A well-typed omission satisfies SQLite constraints; fixture equivalence must still notice it.
        db.execute("SAVEPOINT missing_probe")
        db.execute("DELETE FROM invoice_lines WHERE tenant_id=1 AND invoice_no=8 AND line_no=2")
        reduced = [dict(r) for r in db.execute(ALL["invoice_lines"])]
        check("detect-omitted-but-valid-row", len(reduced) == len(database["invoice_lines"])-1 and
              evidence("invoice_lines", reduced) != evidence("invoice_lines",p["sourceRows"]["public.invoice_lines"]))
        db.execute("ROLLBACK TO missing_probe")
        db.execute("RELEASE missing_probe")
        gaps = [{"id":"decimal-exactness","outcome":"observed_loss" if decimal_loss else "not_proven"},
                {"id":"timezone-semantic-equivalence","outcome":"not_proven"},
                {"id":"generated-ddl-etl-and-live-source","outcome":"not_executed"}]
        return {"format":FORMAT,"fixtureId":p["fixtureId"],"scope":p["scope"],"identity":{
              **p["identity"], "referenceDdlSha256":hashlib.sha256(DDL.encode()).hexdigest(),
              "runnerSha256":hashlib.sha256(Path(__file__).read_bytes()).hexdigest()},
                "sqliteVersion":sqlite3.sqlite_version,
                "target":"SQLite :memory:","fixtureChecksPassed":all(c["outcome"]=="pass" for c in checks),
                "productionReadiness":"requires_manual_review","checks":checks,"gaps":gaps,"mappingWarnings":warnings}
    finally:
        db.close()


if __name__ == "__main__":
    try:
        if len(sys.argv) != 1:
            raise ValueError("no arguments accepted")
        data = sys.stdin.buffer.read(65537)
        if len(data) > 65536:
            raise ValueError("input too large")
        report = run(json.loads(data))
        print(json.dumps(report, separators=(",",":"),sort_keys=True))
        sys.exit(0 if report["fixtureChecksPassed"] else 1)
    except (IndexError, KeyError, TypeError, ValueError, sqlite3.Error, ArithmeticError):
        print(json.dumps({"format":FORMAT,"fixtureChecksPassed":False,"productionReadiness":"requires_manual_review","error":"fixture_not_verified"}))
        sys.exit(1)
