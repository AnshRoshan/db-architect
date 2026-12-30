"""CI-only synthetic metadata dump/restore; no persistent backup or production data."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import uuid

# The parent smoke establishes a fresh isolated Compose project. Recheck the
# exact service identity and fixture before any database operation.
SHELL = r'''
set -eu
umask 077
target=$1
project_id=$2
scan_ids=$3
export PGCONNECT_TIMEOUT=5
admin() { psql -X -v ON_ERROR_STOP=1 -Atq -U postgres -d postgres "$@"; }
app() { PGPASSWORD="$DEMO_DB_APP_PASSWORD" psql -X -v ON_ERROR_STOP=1 -Atq -h 127.0.0.1 -U dbarchitect -d "$1" -c "$2"; }
guard="SELECT (SELECT count(*) FROM users)=1 AND (SELECT count(*) FROM users WHERE email='demo@dbarchitect.local')=1 AND (SELECT count(*) FROM projects)=1 AND (SELECT count(*) FROM projects WHERE id='$project_id')=1 AND (SELECT count(*) FROM schema_scans)=3 AND (SELECT string_agg(id::text,',' ORDER BY id::text) FROM schema_scans WHERE project_id='$project_id' AND source='upload')='$scan_ids' AND (SELECT count(*) FROM database_connections)=0"
[ "$(app db_architect "$guard")" = t ]
owner="SELECT pg_get_userbyid(datdba)='dbarchitect' FROM pg_database WHERE datname="
[ "$(admin -c "$owner 'db_architect'")" = t ]
[ "$(admin -c "SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication) FROM pg_roles WHERE rolname='dbarchitect'")" = t ]
[ "$(admin -c "SELECT count(*) FROM pg_database WHERE datname='$target'")" = 0 ]
fingerprint="SELECT md5(jsonb_build_array(
(SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM projects p WHERE id='$project_id'),
(SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM schema_scans s WHERE project_id='$project_id'),
(SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM schema_versions v WHERE project_id='$project_id'),
(SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM data_stores d WHERE project_id='$project_id'),
(SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM analysis_runs a WHERE project_id='$project_id'),
(SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM analysis_findings f JOIN schema_scans s ON s.id=f.scan_id WHERE s.project_id='$project_id'))::text)"
before=$(app db_architect "$fingerprint")
[ "${#before}" -eq 32 ]
archive_dir=$(mktemp -d)
created=false
cleanup(){
  rc=$?
  if "$created"; then dropdb -U postgres "$target" >/dev/null 2>&1 || rc=1; fi
  rm -rf "$archive_dir"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
pg_dump -U postgres --format=custom --file="$archive_dir/fixture.dump" db_architect
createdb -U postgres --template=template0 --owner=dbarchitect "$target"
created=true
pg_restore -U postgres --role=dbarchitect --no-owner --no-privileges --exit-on-error --single-transaction --dbname="$target" "$archive_dir/fixture.dump"
[ "$(admin -c "$owner '$target'")" = t ]
[ "$(app "$target" "$guard")" = t ]
[ "$(app "$target" "$fingerprint")" = "$before" ]
[ "$(app db_architect "$fingerprint")" = "$before" ]
'''


def run(project: str, container: str, fixture: Path) -> None:
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise ValueError("CI-only proof")
    root = Path(__file__).resolve().parents[2]
    expected_project = "db-architect-demo-" + hashlib.sha256(str(root).encode()).hexdigest()[:12]
    expected_fixture = root / ".env.db-architect-demo.local/ci-workspace.json"
    if project != expected_project or fixture != expected_fixture or fixture.is_symlink():
        raise ValueError("Unexpected fixture or project")
    if not re.fullmatch(r"[0-9a-f]{64}", container):
        raise ValueError("Expected full container ID")
    data = json.loads(fixture.read_text(encoding="utf-8"))
    if (not isinstance(data, dict) or set(data) != {"project", "scans"}
            or not isinstance(data["scans"], list) or len(data["scans"]) != 3):
        raise ValueError("Unexpected synthetic fixture")
    values = [data["project"], *data["scans"]]
    if any(not isinstance(v, str) or str(uuid.UUID(v)) != v for v in values) or len(set(values)) != 4:
        raise ValueError("Invalid fixture IDs")
    inspected = json.loads(subprocess.check_output(
        ["docker", "inspect", container], stderr=subprocess.DEVNULL, timeout=10))
    if len(inspected) != 1:
        raise ValueError("Unexpected metadata container")
    db = inspected[0]
    labels = db["Config"]["Labels"]
    if (db["Id"] != container or labels.get("com.docker.compose.project") != project
            or labels.get("com.docker.compose.service") != "metadata"
            or not db["State"]["Running"] or db["HostConfig"]["PortBindings"]):
        raise ValueError("Unexpected metadata container")
    target = "db_architect_restore_" + uuid.uuid4().hex
    subprocess.run(["docker", "exec", container, "timeout", "-k", "5", "90", "sh", "-c", SHELL, "backup-proof",
                    target, values[0], ",".join(sorted(values[1:]))],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--project", required=True)
    parser.add_argument("--container", required=True)
    parser.add_argument("--fixture", type=Path, required=True)
    args = parser.parse_args()
    try:
        run(args.project, args.container, args.fixture)
    except (ValueError, TypeError, KeyError, OSError, subprocess.SubprocessError):
        parser.exit(1, "Disposable metadata restore proof failed.\n")
    print("Disposable metadata dump/restore fingerprint and source preservation verified.")


if __name__ == "__main__":
    main()
