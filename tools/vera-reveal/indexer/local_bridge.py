"""Loopback-only fail-closed HTTP bridge for LOCAL VERA Reveal development."""

from __future__ import annotations

from dataclasses import asdict, dataclass, is_dataclass
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import socketserver
import subprocess
import threading
from typing import Any
from urllib.parse import parse_qs, urlparse

from indexer.export_reveal import export_reveal_bundle

LOOPBACK_HOST = "127.0.0.1"
SOURCE_BYTE_CAP = 65536
_DIFF_BASE_RE = re.compile(r"^[A-Za-z0-9_./~^@{}-]+$")


class BridgePathError(ValueError):
    """Path validation failure carrying the HTTP status to return."""

    def __init__(self, message: str, status: int = 403) -> None:
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class BridgeConfig:
    """Configuration for the read-only local loopback bridge."""

    root: Path = Path("../../../")
    cache_dir: Path = Path(".cache/reveal")
    token: str | None = None
    host: str = LOOPBACK_HOST
    port: int = 9742


class RevealBridgeState:
    """Thread-safe bundle cache, allowlist, source reader and diff service."""

    def __init__(self, config: BridgeConfig, token: str) -> None:
        self.config = config
        self.token = token
        self.root = Path(config.root).resolve()
        self.cache_dir = Path(config.cache_dir)
        self._lock = threading.Lock()
        self._allowed_paths: frozenset[str] | None = None
        self._meta_map: dict[str, int] | None = None

    def _bundle_paths(self) -> dict[str, Path]:
        return {
            "meta": self.cache_dir / "reveal-meta.json",
            "graph": self.cache_dir / "reveal-graph.bin",
            "bm25": self.cache_dir / "reveal-bm25.bin",
        }

    def _load_meta_index_locked(self) -> None:
        meta_path = self._bundle_paths()["meta"]
        try:
            data = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            self._allowed_paths = frozenset()
            self._meta_map = {}
            return
        files = data.get("files") if isinstance(data, dict) else None
        rel_paths: set[str] = set()
        meta_map: dict[str, int] = {}
        if isinstance(files, list):
            for idx, record in enumerate(files):
                if isinstance(record, list) and record and isinstance(record[0], str):
                    rel_paths.add(record[0])
                    meta_map[record[0]] = idx
        self._allowed_paths = frozenset(rel_paths)
        self._meta_map = meta_map

    def ensure_bundle(self) -> None:
        """Build the cached bundle on first use if any artifact is absent."""
        with self._lock:
            paths = self._bundle_paths()
            if any(not path.is_file() for path in paths.values()):
                export_reveal_bundle(self.root, self.cache_dir)
                self._allowed_paths = None
                self._meta_map = None
            if self._allowed_paths is None or self._meta_map is None:
                self._load_meta_index_locked()

    def refresh(self) -> dict[str, Any]:
        """Serialize incremental bundle rebuilds behind a mutex."""
        with self._lock:
            summary = export_reveal_bundle(self.root, self.cache_dir)
            self._allowed_paths = None
            self._meta_map = None
            self._load_meta_index_locked()
            return {"ok": True, "summary": summary}

    def allowed_paths(self) -> frozenset[str]:
        """Return the current cached meta file allowlist."""
        self.ensure_bundle()
        with self._lock:
            return self._allowed_paths or frozenset()

    def meta_file_map(self) -> dict[str, int]:
        """Return rel_path -> file_id mapping from cached meta."""
        self.ensure_bundle()
        with self._lock:
            return dict(self._meta_map or {})

    def read_bundle_part(self, part: str) -> tuple[bytes, str]:
        """Return (bytes, content_type) for meta|graph|bm25."""
        if part not in ("meta", "graph", "bm25"):
            raise BridgePathError("unknown bundle part", 404)
        self.ensure_bundle()
        path = self._bundle_paths()[part]
        try:
            data = path.read_bytes()
        except OSError as exc:
            raise BridgePathError("bundle unavailable", 503) from exc
        content_type = "application/json" if part == "meta" else "application/octet-stream"
        return data, content_type

    def read_source(self, rel_path: str, line: int, radius: int) -> dict[str, Any]:
        """Read a bounded, allowlisted source window from VERA20K_ROOT."""
        allowed = self.allowed_paths()
        resolved = validate_allowed_path(rel_path, allowed, self.root)
        if line < 1:
            line = 1
        radius = max(10, min(120, radius))
        start_line = max(1, line - radius)
        end_line = line + radius
        max_bytes = SOURCE_BYTE_CAP
        collected: list[str] = []
        used = 0
        try:
            with resolved.open("r", encoding="utf-8", errors="replace") as handle:
                for idx, raw_line in enumerate(handle, 1):
                    if idx > end_line:
                        break
                    if idx < start_line:
                        continue
                    encoded = raw_line.encode("utf-8")
                    if used + len(encoded) > max_bytes:
                        remaining = max_bytes - used
                        if remaining > 0:
                            collected.append(encoded[:remaining].decode("utf-8", errors="ignore"))
                        end_line = idx
                        break
                    collected.append(raw_line.rstrip("\n"))
                    used += len(encoded)
        except OSError as exc:
            raise BridgePathError("source unreadable", 404) from exc
        actual_end = start_line + len(collected) - 1 if collected else start_line - 1
        return {
            "relPath": rel_path.replace("\\", "/"),
            "startLine": start_line,
            "endLine": min(end_line, actual_end if actual_end >= start_line else end_line),
            "lines": collected,
            "commitSha": self._git_head(),
        }

    def _git_head(self) -> str:
        proc = subprocess.run(
            ["git", "-C", str(self.root), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=False,
        )
        sha = proc.stdout.strip() if proc.returncode == 0 else ""
        return sha if re.fullmatch(r"[0-9a-f]{40}", sha) else "unknown"

    def health(self) -> dict[str, Any]:
        """Return health, commit SHA and dirty flag (never secrets)."""
        commit_sha = self._git_head()
        dirty = False
        proc = subprocess.run(
            ["git", "-C", str(self.root), "status", "--porcelain"],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0:
            dirty = bool(proc.stdout.strip())
        return {"ok": True, "commit_sha": commit_sha, "dirty": dirty}

    def read_diff(self, base: str) -> dict[str, Any]:
        """Run a read-only git diff and optional code_index assessment."""
        if not base or not _DIFF_BASE_RE.match(base):
            raise BridgePathError("invalid diff base", 400)
        changed_paths: list[str] = []
        proc = subprocess.run(
            ["git", "-C", str(self.root), "diff", "--name-only", base],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0:
            changed_paths = sorted(
                line.strip() for line in proc.stdout.splitlines() if line.strip()
            )
        meta_map = self.meta_file_map()
        changed_file_ids = sorted(
            meta_map[path] for path in changed_paths if path in meta_map
        )
        payload: dict[str, Any] = {
            "base": base,
            "changed_paths": changed_paths,
            "changed_file_ids": changed_file_ids,
            "risk_tier": "low",
            "score": 0,
            "alerts": [],
        }
        if changed_paths:
            assessment = self._assess_changes(changed_paths, base)
            if assessment is not None:
                if is_dataclass(assessment):
                    raw = asdict(assessment)
                elif isinstance(assessment, dict):
                    raw = assessment
                else:
                    raw = {}
                try:
                    serializable = json.loads(json.dumps(raw, default=str))
                except (TypeError, ValueError):
                    serializable = {}
                if isinstance(serializable, dict):
                    for key in ("risk_tier", "score", "alerts", "touched_crates", "prod_files", "test_files"):
                        if key in serializable:
                            payload[key] = serializable[key]
                    payload["assessment"] = serializable
        return payload

    def _assess_changes(self, changed_paths: list[str], base: str) -> Any:
        try:
            from indexer.snapshot import _load_upstream_tools

            upstream = _load_upstream_tools(self.root)
            if upstream is None:
                return None
            return upstream[0].assess_changes(
                self.root,
                changed_paths,
                base,
                "HEAD",
                use_cache=False,
                head_from_git=False,
            )
        except Exception:
            return None


def validate_allowed_path(
    rel_path: str,
    allowed: frozenset[str],
    root: Path,
) -> Path:
    """Validate a source path against traversal, allowlist and symlink escape."""
    if not rel_path or "\x00" in rel_path:
        raise BridgePathError("invalid path", 403)
    normalized = rel_path.replace("\\", "/")
    if normalized.startswith("/") or "\\" in rel_path:
        raise BridgePathError("invalid path", 403)
    parts = normalized.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise BridgePathError("path traversal rejected", 403)
    if normalized not in allowed:
        raise BridgePathError("path is not indexed", 404)
    root_resolved = Path(root).resolve()
    candidate = (root_resolved / normalized).resolve()
    try:
        candidate.relative_to(root_resolved)
    except ValueError as exc:
        raise BridgePathError("path escapes repository root", 403) from exc
    if not candidate.is_file():
        raise BridgePathError("source file missing", 404)
    return candidate


def _is_loopback_hostname(hostname: str | None) -> bool:
    if not hostname:
        return False
    return hostname in ("127.0.0.1", "localhost", "::1", "[::1]")


class _BridgeHandler(BaseHTTPRequestHandler):
    server_version = "VeraRevealBridge/1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Never log tokens or query strings.
        return

    @property
    def state(self) -> RevealBridgeState:
        return self.server.bridge_state  # type: ignore[attr-defined]

    def _send_json(self, status: int, payload: Any) -> None:
        body = json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorize(self) -> bool:
        host_header = self.headers.get("Host", "")
        hostname = host_header
        if host_header.startswith("["):
            hostname = host_header.split("]", 1)[0] + "]"
        elif ":" in host_header:
            hostname = host_header.rsplit(":", 1)[0]
        if not _is_loopback_hostname(hostname):
            self._send_json(403, {"error": "non-loopback Host rejected"})
            return False
        origin = self.headers.get("Origin")
        if origin:
            origin_host = urlparse(origin).hostname
            if not _is_loopback_hostname(origin_host):
                self._send_json(403, {"error": "non-loopback Origin rejected"})
                return False
        supplied = self.headers.get("X-Vera-Reveal-Token")
        if not supplied or not hmac.compare_digest(supplied, self.state.token):
            self._send_json(401, {"error": "missing or invalid bridge token"})
            return False
        return True

    def _handle_exception(self, exc: Exception) -> None:
        if isinstance(exc, BridgePathError):
            self._send_json(exc.status, {"error": str(exc)})
            return
        self._send_json(500, {"error": "internal bridge error"})

    def do_GET(self) -> None:  # noqa: N802
        if not self._authorize():
            return
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        try:
            if parsed.path == "/health":
                self._send_json(200, self.state.health())
                return
            if parsed.path.startswith("/bundle/"):
                part = parsed.path[len("/bundle/") :]
                body, content_type = self.state.read_bundle_part(part)
                self._send_bytes(200, body, content_type)
                return
            if parsed.path == "/source":
                rel_path = (query.get("path") or [""])[0]
                try:
                    line = int((query.get("line") or ["1"])[0])
                    radius = int((query.get("radius") or ["30"])[0])
                except ValueError as exc:
                    raise BridgePathError("invalid source query", 400) from exc
                payload = self.state.read_source(rel_path, line, radius)
                self._send_json(200, payload)
                return
            if parsed.path == "/diff":
                base = (query.get("base") or ["HEAD"])[0]
                self._send_json(200, self.state.read_diff(base))
                return
            self._send_json(404, {"error": "not found"})
        except Exception as exc:  # noqa: BLE001
            self._handle_exception(exc)

    def do_POST(self) -> None:  # noqa: N802
        if not self._authorize():
            return
        parsed = urlparse(self.path)
        try:
            if parsed.path == "/refresh":
                length = int(self.headers.get("Content-Length", "0") or "0")
                if length > 0:
                    self.rfile.read(min(length, 65536))
                self._send_json(200, self.state.refresh())
                return
            self._send_json(404, {"error": "not found"})
        except Exception as exc:  # noqa: BLE001
            self._handle_exception(exc)


class _LoopbackHTTPServer(ThreadingHTTPServer):
    """ThreadingHTTPServer skipping slow reverse-DNS getfqdn() on loopback bind."""

    def server_bind(self) -> None:
        socketserver.TCPServer.server_bind(self)
        host, port = self.server_address[:2]
        self.server_name = str(host)
        self.server_port = int(port)


def create_bridge_server(config: BridgeConfig) -> ThreadingHTTPServer:
    """Create a loopback-only bridge server, failing closed without token."""
    host = config.host
    if host != LOOPBACK_HOST:
        raise ValueError("local_bridge must bind strictly to 127.0.0.1")
    token = config.token if config.token is not None else os.environ.get("VERA_REVEAL_BRIDGE_TOKEN")
    if not token or not token.strip():
        raise ValueError("VERA_REVEAL_BRIDGE_TOKEN is required")
    state = RevealBridgeState(config, token)
    server = _LoopbackHTTPServer((LOOPBACK_HOST, int(config.port)), _BridgeHandler)
    server.daemon_threads = True
    server.bridge_state = state  # type: ignore[attr-defined]
    return server


def build_parser() -> Any:
    import argparse

    parser = argparse.ArgumentParser(description="Run the VERA Reveal local loopback bridge.")
    parser.add_argument(
        "--root",
        default=os.environ.get("VERA20K_ROOT", "../../../"),
        help="Path to read-only vera20k repository root.",
    )
    parser.add_argument(
        "--cache-dir",
        default=".cache/reveal",
        help="Local cached bundle output directory.",
    )
    parser.add_argument("--host", default=LOOPBACK_HOST)
    parser.add_argument("--port", type=int, default=9742)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    config = BridgeConfig(
        root=Path(args.root),
        cache_dir=Path(args.cache_dir),
        host=args.host,
        port=args.port,
    )
    server = create_bridge_server(config)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
