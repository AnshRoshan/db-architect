"""Exercise secret/state and local-context contracts without a Docker daemon."""
from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
FAKE_DOCKER = """#!/usr/bin/env python3
import os,sys
from pathlib import Path
a=sys.argv[1:]
if a==["context","show"]:
    print("fixture")
elif a[:2]==["context","inspect"]:
    print(os.getenv("FAKE_ENDPOINT","unix:///tmp/synthetic-docker.sock"))
elif a[:1]==["version"]:
    print(os.getenv("FAKE_VERSION","28.3.0"))
elif a[:2]==["compose","version"]:
    print("Docker Compose version v2.fixture")
elif a==["compose","up","--help"]:
    print("--wait-timeout")
elif a[:2]==["volume","ls"]:
    print(os.getenv("FAKE_VOLUME",""))
elif a[:1]==["compose"] and a[-3:]==["port","ingress","3000"]:
    envfile=Path(a[a.index("--env-file")+1])
    port=dict(line.split("=",1) for line in envfile.read_text().splitlines())["DEMO_PORT"]
    print(os.getenv("FAKE_PUBLISHED_PORT","127.0.0.1:"+port))
elif a[:1]==["compose"]:
    pass
else:
    sys.exit(2)
"""


class WrapperTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="demo-wrapper ")
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.repo = root / "example checkout"
        deploy = self.repo / "deploy" / "local-demo"
        deploy.mkdir(parents=True)
        self.wrapper = deploy / "demo.sh"
        shutil.copy2(HERE / "demo.sh", self.wrapper)
        shutil.copy2(HERE / "compose.yaml", deploy / "compose.yaml")
        fake = root / "bin"
        fake.mkdir()
        docker = fake / "docker"
        docker.write_text(FAKE_DOCKER, encoding="utf-8")
        docker.chmod(0o700)
        self.state = self.repo / ".env.db-architect-demo.local" / "settings.env"
        self.env = {**os.environ, "PATH": str(fake) + os.pathsep + os.environ["PATH"],
                    "DOCKER_HOST": "", "DB_ARCHITECT_DEMO_PORT": "3200"}

    def call(self, action="up", **extra):
        return subprocess.run([str(self.wrapper), action], env={**self.env, **extra},
                              text=True, capture_output=True, timeout=15)

    def test_generates_distinct_private_stable_settings_once(self):
        first = self.call(DEMO_PORT="9999", DEMO_SEAL_KEY="inherited-not-a-demo-key")
        self.assertEqual(first.returncode, 0, first.stderr)
        data = self.state.read_bytes()
        settings = dict(line.split("=", 1) for line in data.decode().splitlines())
        self.assertEqual(settings.pop("DEMO_PORT"), "3200")
        self.assertEqual(len(settings), 3)
        self.assertEqual(len(set(settings.values())), 3)
        self.assertTrue(all(re.fullmatch(r"[0-9a-f]{64}", value) for value in settings.values()))
        self.assertEqual(self.state.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.state.parent.stat().st_mode & 0o777, 0o700)
        self.assertNotIn("inherited-not-a-demo-key", data.decode())
        self.assertTrue(all(value not in first.stdout + first.stderr for value in settings.values()))
        second = self.call(DB_ARCHITECT_DEMO_PORT="3201")
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(self.state.read_bytes(), data)
        self.assertIn("localhost:3200", second.stdout)
        self.assertEqual(self.call("down").returncode, 0)
        self.assertEqual(self.state.read_bytes(), data)

    def test_fails_before_creating_state_when_not_a_supported_local_engine(self):
        for settings in ({"FAKE_ENDPOINT": "ssh://fixture.invalid"},
                         {"DOCKER_HOST": "tcp://fixture.invalid:2375"},
                         {"FAKE_VERSION": "27.0.0"},
                         {"FAKE_VOLUME": "synthetic_existing_volume"},
                         {"DB_ARCHITECT_DEMO_PORT": "0.0.0.0:3000"}):
            with self.subTest(settings=settings):
                self.assertNotEqual(self.call(**settings).returncode, 0)
                self.assertFalse(self.state.exists())

    def test_refuses_unpublished_or_public_ingress(self):
        for address in ("", "0.0.0.0:3200", "127.0.0.1:9999"):
            with self.subTest(address=address):
                result = self.call(FAKE_PUBLISHED_PORT=address)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Could not verify the expected localhost ingress", result.stderr)
                self.assertNotIn("Local demo:", result.stdout)
                self.assertTrue(self.state.is_file())

    def test_rejects_invalid_settings_without_replacing_them(self):
        self.state.parent.mkdir(mode=0o700)
        broken = b"DEMO_PORT=3000\nCOMPOSE_FILE=unexpected.yml\n"
        self.state.write_bytes(broken)
        self.state.chmod(0o600)
        result = self.call()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Invalid local demo settings", result.stderr)
        self.assertEqual(self.state.read_bytes(), broken)

    def test_refuses_a_directory_at_the_settings_path(self):
        self.state.parent.mkdir(mode=0o700)
        self.state.mkdir(mode=0o700)
        result = self.call()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Invalid demo settings path", result.stderr)
        self.assertEqual(list(self.state.iterdir()), [])

    def test_refuses_broadly_readable_existing_state_without_changing_modes(self):
        self.assertEqual(self.call().returncode, 0)
        data = self.state.read_bytes()
        self.state.chmod(0o644)
        result = self.call()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("inspect permissions manually", result.stderr)
        self.assertEqual(self.state.stat().st_mode & 0o777, 0o644)
        self.assertEqual(self.state.read_bytes(), data)
        self.state.chmod(0o600)
        self.state.parent.chmod(0o755)
        self.assertNotEqual(self.call().returncode, 0)
        self.assertEqual(self.state.parent.stat().st_mode & 0o777, 0o755)


class BuildInputTests(unittest.TestCase):
    """Regression contracts for the narrow production app build context."""

    def test_offline_migration_proof_is_not_a_production_source_dependency(self):
        # The closed fixture and CLI proof live outside the app image. This
        # targeted guard catches recurrence of the missing-fixture TS2307.
        root = HERE.parents[1]
        references = []
        for source in sorted((root / "src").rglob("*")):
            if source.suffix not in {".ts", ".tsx"}:
                continue
            text = source.read_text(encoding="utf-8")
            if any(name in text for name in (
                "synthetic-transform-proof", "pg-sqlite-invoices-v1.json",
            )):
                references.append(source.relative_to(root).as_posix())
        self.assertEqual(references, [], "Keep the offline proof and fixture outside production src")

    def test_smoke_runs_for_app_source_and_build_input_pull_requests(self):
        # Pin the broad source glob, not just today's fixture/helper paths:
        # any source-only change may alter the Docker build closure.
        workflow = (HERE.parents[1] / ".github/workflows/local-demo-smoke.yml").read_text(encoding="utf-8")
        match = re.search(r"^  pull_request:\n(?P<config>(?:^    [^\n]*\n)+)", workflow, re.MULTILINE)
        self.assertIsNotNone(match, "Expected a pull_request configuration")
        paths = set(re.findall(r"^      - '([^']+)'$", match.group("config"), re.MULTILINE))
        required = {
            "deploy/local-demo/**", ".github/workflows/local-demo-smoke.yml",
            "src/**", "package.json", "bun.lock", "next.config.ts",
            "postcss.config.mjs", "tsconfig.json", "LICENSE",
        }
        self.assertEqual(required - paths, set(), "Docker build inputs must trigger the real PR smoke")


if __name__ == "__main__":
    unittest.main()
