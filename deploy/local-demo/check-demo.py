"""Validate a disposable demo through the actual local app HTTP entrypoint."""
from __future__ import annotations

import argparse
import json
import http.client
from pathlib import Path
from urllib.parse import urlencode


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--restart", action="store_true")
    args = parser.parse_args()
    assert 1024 <= args.port <= 65535

    def request(path: str, body: dict | None = None, token: str | None = None) -> bytes:
        headers = {"Content-Type": "application/json"}
        if token is not None:
            headers["Authorization"] = "Bearer " + token
        data = None if body is None else json.dumps(body).encode()
        # Direct numeric loopback; no environment proxy or redirect handling.
        conn = http.client.HTTPConnection("127.0.0.1", args.port, timeout=30)
        try:
            conn.request("GET" if data is None else "POST", path, body=data, headers=headers)
            response = conn.getresponse()
            assert response.status == 200, f"unexpected local HTTP status {response.status}"
            return response.read()
        finally:
            conn.close()

    # Bootstrap readiness is not just an HTTP status or an open socket.
    assert b"DB Architect" in request("/")
    ready = json.loads(request("/api/health"))
    assert ready.get("ok") is True and ready.get("schemaReady") is True and ready.get("tables") == 5
    demo = json.loads(request("/api/v1/auth", {"action": "demo"}))
    assert demo.get("demo") is True and demo["user"]["email"] == "demo@dbarchitect.local"
    project = demo["project"]["id"]
    token = demo["token"]
    assert isinstance(token, str) and token
    query = "?" + urlencode({"projectId": project})
    scans = json.loads(request("/api/v1/scans" + query, token=token))["scans"]
    assert len(scans) == 3
    assert {scan["engine"] for scan in scans} == {"postgres", "mongodb", "redis"}
    assert all(scan["projectId"] == project and scan["source"] == "upload" and
               scan["status"] in ("completed", "partial") for scan in scans)
    assert json.loads(request("/api/v1/connections" + query, token=token))["connections"] == []
    # Persist only non-sensitive synthetic identity markers in the fixture;
    # never write or print the session token, connection strings or raw response.
    fixture = {"project": project, "scans": sorted(scan["id"] for scan in scans)}
    if args.restart:
        assert fixture == json.loads(args.snapshot.read_text(encoding="utf-8"))
        print("Recreated containers retained the exact synthetic metadata workspace.")
    else:
        with args.snapshot.open("x", encoding="utf-8") as handle:
            json.dump(fixture, handle)
        print("Loopback app booted; metadata schema and synthetic PostgreSQL/MongoDB/Redis demo verified.")


if __name__ == "__main__":
    main()
