"""Security and functional tests for the loopback local dev bridge."""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from unittest import mock
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

from indexer import VERABM25_MAGIC, VERATOP1_MAGIC
from indexer.local_bridge import (
    BridgeConfig,
    create_bridge_server,
    validate_allowed_path,
)


def _write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def _build_fixture(root: Path) -> None:
    _write(
        root / "Cargo.toml",
        '[package]\nname = "vera20k"\nversion = "0.1.0"\n',
    )
    _write(root / "src" / "lib.rs", "pub mod sim;\n")
    _write(root / "src" / "sim" / "mod.rs", "pub mod foo;\n")
    _write(root / "src" / "sim" / "foo.rs", "pub fn foo() {}\n")
    _write(
        root / "src" / "architecture_guards" / "mod.rs",
        "const LAYER_RULES: &[(&str, &[&str])] = &[(\"sim\", &[\"render\"])];\n",
    )


def _git(root: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=True)


class LocalBridgeTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "repo"
        self.root.mkdir()
        _build_fixture(self.root)
        _git(self.root, "init")
        _git(self.root, "config", "user.email", "test@example.invalid")
        _git(self.root, "config", "user.name", "Vera Reveal Test")
        _git(self.root, "add", ".")
        _git(self.root, "commit", "-m", "fixture")
        _write(self.root / "src" / "lib.rs", "pub mod sim;\n// changed\n")
        self.config = BridgeConfig(
            root=self.root,
            cache_dir=Path(self._tmp.name) / "cache",
            token="test-token",
            host="127.0.0.1",
            port=0,
        )
        self.server = create_bridge_server(self.config)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        try:
            self.server.shutdown()
            self.server.server_close()
            self.thread.join(timeout=2)
        except Exception:
            pass
        self._tmp.cleanup()

    def _request(
        self,
        path: str,
        *,
        token: str | None = "test-token",
        method: str = "GET",
    ) -> tuple[int, bytes, str]:
        url = f"http://127.0.0.1:{self.port}{path}"
        headers: dict[str, str] = {}
        if token is not None:
            headers["X-Vera-Reveal-Token"] = token
        request = Request(url, headers=headers, method=method)
        try:
            with urlopen(request, timeout=30) as response:
                return response.status, response.read(), response.headers.get("Content-Type", "")
        except HTTPError as error:
            body = error.read()
            content_type = error.headers.get("Content-Type", "")
            status = error.code
            error.close()
            return status, body, content_type

    def test_non_loopback_host_and_missing_token_fail_closed(self) -> None:
        with self.assertRaises(ValueError):
            create_bridge_server(
                BridgeConfig(root=self.root, cache_dir=self.root / "cache", token="x", host="0.0.0.0", port=0)
            )
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(ValueError):
                create_bridge_server(
                    BridgeConfig(root=self.root, cache_dir=self.root / "cache", token=None, port=0)
                )

    def test_request_authentication_fail_closed(self) -> None:
        status, _body, _ct = self._request("/health", token=None)
        self.assertEqual(status, 401)
        status, _body, _ct = self._request("/health", token="wrong-token")
        self.assertEqual(status, 401)

    def test_path_validation_traversal_and_allowlist(self) -> None:
        allowed = frozenset({"src/lib.rs"})
        with self.assertRaises(ValueError):
            validate_allowed_path("../Cargo.toml", allowed, self.root)
        with self.assertRaises(ValueError):
            validate_allowed_path("/etc/passwd", allowed, self.root)
        with self.assertRaises(ValueError):
            validate_allowed_path("src/unindexed.rs", allowed, self.root)
        resolved = validate_allowed_path("src/lib.rs", allowed, self.root)
        self.assertEqual(resolved.name, "lib.rs")

        status, _body, _ct = self._request(f"/source?path={quote('../Cargo.toml')}&line=1&radius=20")
        self.assertEqual(status, 403)
        status, _body, _ct = self._request("/source?path=%2Fetc%2Fpasswd&line=1&radius=20")
        self.assertEqual(status, 403)
        status, _body, _ct = self._request("/source?path=src%2Funindexed.rs&line=1&radius=20")
        self.assertEqual(status, 404)
        status, body, _ct = self._request("/source?path=src%2Flib.rs&line=1&radius=20")
        self.assertEqual(status, 200)
        payload = json.loads(body)
        self.assertEqual(payload["relPath"], "src/lib.rs")
        self.assertIn("pub mod sim;", "\n".join(payload["lines"]))

    def test_bundle_endpoints_and_refresh(self) -> None:
        status, meta_body, content_type = self._request("/bundle/meta")
        self.assertEqual(status, 200)
        self.assertIn("application/json", content_type)
        meta = json.loads(meta_body)
        self.assertEqual(meta["schema_version"], 1)
        self.assertGreater(meta["meta"]["total_file_count"], 0)

        status, graph_body, _ct = self._request("/bundle/graph")
        self.assertEqual(status, 200)
        self.assertEqual(graph_body[:8], VERATOP1_MAGIC)

        status, bm25_body, _ct = self._request("/bundle/bm25")
        self.assertEqual(status, 200)
        self.assertEqual(bm25_body[:8], VERABM25_MAGIC)

        status, refresh_body, _ct = self._request("/refresh", method="POST")
        self.assertEqual(status, 200)
        refresh = json.loads(refresh_body)
        self.assertTrue(refresh["ok"])
        self.assertIn("summary", refresh)

    def test_health_and_diff(self) -> None:
        status, health_body, _ct = self._request("/health")
        self.assertEqual(status, 200)
        health = json.loads(health_body)
        self.assertTrue(health["ok"])
        self.assertEqual(len(health["commit_sha"]), 40)
        self.assertTrue(health["dirty"])

        status, diff_body, _ct = self._request("/diff?base=HEAD")
        self.assertEqual(status, 200)
        diff = json.loads(diff_body)
        self.assertIn("src/lib.rs", diff["changed_paths"])
        self.assertTrue(diff["changed_file_ids"])

    def test_clean_shutdown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.assertFalse(self.thread.is_alive())


if __name__ == "__main__":
    unittest.main()
