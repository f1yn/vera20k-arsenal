"""Read-only repository snapshot loader for VERA Reveal.

Uses the upstream ``tools.code_index`` parser when present (read-only import),
falls back to a small equivalent parser for hermetic fixtures, and overlays
drifted/missing files in memory only. Never writes under the upstream root.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import hashlib
import importlib
import json
from pathlib import Path
import re
import sqlite3
import sys
from typing import Any

from indexer.guards import (
    GuardAnnotations,
    classify_sim_borrow,
    extract_guard_annotations,
)

SOURCE_ROOTS = ("src", "crates", "services", "android")
CACHE_SCHEMA_VERSION = 2
MONOLITH_PROD_SLOC = 2000

DOMAIN_DEFS: tuple[tuple[str, str], ...] = (
    ("simulation", "Simulation"),
    ("rules-and-assets", "Rules & Assets"),
    ("presentation-and-ui", "Presentation & UI"),
    ("client-and-app", "Client & App"),
    ("networking-and-platform", "Networking & Platform"),
    ("foundation-and-tooling", "Foundation & Tooling"),
)
DOMAIN_KEY_BY_LABEL: dict[str, str] = {label: key for key, label in DOMAIN_DEFS}
DOMAIN_ID_BY_LABEL: dict[str, int] = {label: idx for idx, (_, label) in enumerate(DOMAIN_DEFS)}

CORE_CRATES_FALLBACK = frozenset({
    "vera20k-core",
    "vera20k-rules",
    "vera20k-sim",
    "vera20k-sim-world",
    "vera20k-sim-combat-core",
    "vera20k-sim-movement-core",
    "vera20k-sim-snapshot",
    "vera20k-net",
})

PROTECTED_EXACT = frozenset({
    "AGENTS.md",
    "AGENTS.override.md",
    "CLAUDE.md",
    "CLAUDE.local.md",
    "Cargo.toml",
    "Cargo.lock",
    "build.rs",
    "clippy.toml",
    "rust-toolchain.toml",
    "src/Cargo.toml",
    "tools/code_index.py",
})
PROTECTED_PREFIXES = (
    ".github/",
    ".agents/",
    ".claude/",
    "src/architecture_guards/",
    "android/",
    "crates/wasm-ext/abi/",
    "services/relay-protocol/",
    "tools/save_compatibility/fixtures/",
)
_GUARDED_PATH_RE = re.compile(
    r"(?i)(^|/)(AGENTS(\.override)?|CLAUDE(\.local)?)\.md$"
    r"|^\.(agents|claude|codex|github|cargo|vscode)/"
    r"|(^|/)build\.rs$|(^|/)Cargo\.(toml|lock)$|^rust-toolchain"
    r"|^\.git(attributes|modules|ignore)$"
    r"|^tools/(cargo_run|prepare_checkout|run_tests|skill_sync)\.py$"
    r"|\.(sh|ps1|bat|cmd)$"
)

_PUB_ITEM_RE = re.compile(
    r"(?m)^[ \t]*(pub(?:\([^)\n]*\))?)[ \t]+"
    r"(?:(?:async|const|unsafe|extern(?:\s+\"[^\"]*\")?)[ \t]+)*"
    r"(fn|struct|enum|trait|type|const|static|mod)[ \t]+"
    r"([A-Za-z_][A-Za-z0-9_]*)"
)
_USE_RE = re.compile(r"(?m)^[ \t]*(?:pub(?:\([^)\n]*\))?[ \t]+)?use[ \t]+([^;]+);")
_VA_RE = re.compile(r"\b(0x00[4-8][0-9a-fA-F]{5})\b")
_SIM_SCALE_RE = re.compile(r"sim-scale deviation", re.IGNORECASE)
_DOC_LINE_RE = re.compile(r"(?m)^[ \t]*///?[! ]?(.*)$")
_TOKEN_RE = re.compile(r"[A-Za-z0-9_]+")
_CAMEL_SPLIT_RE = re.compile(r"([a-z0-9])([A-Z])|([A-Z]+)([A-Z][a-z])")
_USE_WHITESPACE_RE = re.compile(r"\s+")
_RUST_PATH_REF_RE = re.compile(r"\b(?:crate|vera20k(?:_[a-z0-9]+)?)::([a-z_][a-z0-9_]*)")
_TEST_MOD_DECL_RE = re.compile(
    r"(?m)^[ \t]*#\[\s*cfg\s*\(([^\[\]]*)\)\s*\]"
    r"(?:\s*#\[[^\[\]]*\])*"
    r"\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+[A-Za-z_][A-Za-z0-9_]*\s*([\{;])"
)
_UNSAFE_RE = re.compile(r"\bunsafe\s*(?:\{|fn\b|impl\b|trait\b)")
_UNWRAP_RE = re.compile(r"\.(?:unwrap|expect)\s*\(")
_CLONE_RE = re.compile(r"\.clone\s*\(\s*\)")

_SIM_SUBDIRS = {
    "world": "sim/world",
    "snapshot": "sim/world",
    "trigger_runtime": "sim/world",
    "vision": "sim/world",
    "crates": "sim/world",
    "scenario_bootstrap": "sim/world",
    "combat": "sim/combat",
    "movement": "sim/movement",
    "aircraft": "sim/movement",
    "docking": "sim/movement",
    "miner": "sim/movement",
    "passenger": "sim/movement",
    "radio": "sim/movement",
    "mission": "sim/movement",
    "pathfinding": "sim/pathfinding",
    "pathfinding_sim_tests": "sim/pathfinding",
    "team_script_vm": "sim/ai-and-scripts",
    "vera_commander": "sim/ai-and-scripts",
    "teams": "sim/ai-and-scripts",
    "ai": "sim/ai-and-scripts",
    "superweapon": "sim/superweapon",
    "production": "sim/production",
    "base": "sim/base-and-substrate",
    "substrate": "sim/base-and-substrate",
    "bridge_state": "sim/base-and-substrate",
    "ext_modules": "sim/extensions",
    "ext_state": "sim/extensions",
    "scenario_tests": "sim/scenario-tests",
}
_APP_SUBDIRS = {
    "presentation": "app/presentation",
    "input": "app/input",
    "frontend": "app/frontend-and-menus",
    "shell_wol": "app/frontend-and-menus",
    "leaf": "app/runtime-and-match",
    "match_layer": "app/runtime-and-match",
    "match_runtime": "app/runtime-and-match",
    "diagnostics": "app/diagnostics",
}
_FALLBACK_SUBSYSTEMS: dict[str, tuple[str, str]] = {
    "sim/world": ("Simulation · World & Lifecycle", "Simulation"),
    "sim/entities": ("Simulation · Entities & Animation", "Simulation"),
    "sim/combat": ("Simulation · Combat & Weapons", "Simulation"),
    "sim/movement": ("Simulation · Movement, Aircraft & Missions", "Simulation"),
    "sim/pathfinding": ("Simulation · Pathfinding", "Simulation"),
    "sim/ai-and-scripts": ("Simulation · AI & Team Script VM", "Simulation"),
    "sim/superweapon": ("Simulation · Superweapons", "Simulation"),
    "sim/production": ("Simulation · Production & Economy", "Simulation"),
    "sim/base-and-substrate": ("Simulation · Base, Bridges & Substrate", "Simulation"),
    "sim/extensions": ("Simulation · Extension Modules", "Simulation"),
    "sim/scenario-tests": ("Simulation · Scenario & Parity Tests", "Simulation"),
    "rules": ("Rules & INI Engine", "Rules & Assets"),
    "map": ("Map & Terrain Loader", "Rules & Assets"),
    "assets": ("Asset Formats & Tools", "Rules & Assets"),
    "i18n": ("Internationalization", "Rules & Assets"),
    "render": ("GPU Rendering Engine", "Presentation & UI"),
    "ui": ("In-Game & Shell UI", "Presentation & UI"),
    "crates/gui-and-shared": ("GUI Framework Crate", "Presentation & UI"),
    "audio": ("Audio Engine", "Presentation & UI"),
    "app/presentation": ("App · Presentation & Instances", "Client & App"),
    "app/input": ("App · Input & Orders", "Client & App"),
    "app/frontend-and-menus": ("App · Menus, Lobby & WOL", "Client & App"),
    "app/runtime-and-match": ("App · Match Runtime & Layers", "Client & App"),
    "app/diagnostics": ("App · Diagnostics & Overlays", "Client & App"),
    "app/state-and-platform": ("App · Client State & Platform", "Client & App"),
    "client/entry": ("Client Entry & Binaries", "Client & App"),
    "headless-and-cli": ("Headless Runner & CLI", "Client & App"),
    "net": ("Lockstep & P2P Networking", "Networking & Platform"),
    "services/relay": ("Multiplayer Relay Service", "Networking & Platform"),
    "crates/wasm-ext": ("WebAssembly Mod Host & ABI", "Networking & Platform"),
    "platform/android": ("Android Native Bridge", "Networking & Platform"),
    "integrations/launcher": ("Desktop Launcher (Tauri)", "Networking & Platform"),
    "util": ("Core Utilities & Math", "Foundation & Tooling"),
    "values": ("Shared Values & Vocabulary", "Foundation & Tooling"),
    "architecture_guards": ("Architecture & Ownership Guards", "Foundation & Tooling"),
    "tools/verification": ("Verification & Compatibility Tools", "Foundation & Tooling"),
}
_FALLBACK_DOMAIN_KEY_BY_LABEL = DOMAIN_KEY_BY_LABEL

_UPSTREAM_CACHE: dict[str, tuple[Any, Any, Any] | None] = {}


@dataclass(frozen=True)
class LoadedSymbol:
    symbol_id: int
    file_id: int
    name: str
    kind: str
    vis: str
    line: int
    sig: str
    sig_hash: str
    takes_sim_ref: bool
    takes_sim_mut: bool


@dataclass(frozen=True)
class LoadedFile:
    file_id: int
    rel_path: str
    crate_pkg: str
    subsystem: str
    domain_id: int
    is_test: bool
    prod_sloc: int
    test_sloc: int
    unsafe_blocks: int
    prod_unwraps: int
    prod_clones: int
    size: int
    mtime_ns: int
    sha1: str
    symbols: tuple[LoadedSymbol, ...]
    uses: tuple[str, ...]
    vas: tuple[tuple[str, int, str], ...]
    sim_scale_lines: tuple[int, ...]
    layer_violations: tuple[str, ...]
    fts_tokens: str
    client_layer_id: int
    layer_pin_count: int
    is_protected: bool


@dataclass(frozen=True)
class CrateSnapshot:
    package: str
    manifest_dir: str
    deps: tuple[str, ...]
    rdeps: tuple[str, ...]
    transitive_rdeps: int
    stratum: int
    domain_id: int
    file_count: int
    prod_file_count: int
    prod_sloc: int
    test_sloc: int
    unsafe_blocks: int
    prod_unwraps: int


@dataclass(frozen=True)
class RepoSnapshot:
    root: Path
    files: tuple[LoadedFile, ...]
    prod_file_count: int
    test_file_count: int
    symbols: tuple[LoadedSymbol, ...]
    crates: dict[str, CrateSnapshot]
    crate_order: tuple[str, ...]
    subsystem_titles: dict[str, str]
    subsystem_domains: dict[str, int]
    subsystem_grades: dict[str, dict[str, object]]
    guards: GuardAnnotations
    upstream_available: bool
    core_crates: frozenset[str]
    symbol_lookup: dict[tuple[int, str], tuple[int, ...]]

    def find_symbol_ids(self, file_id: int, name: str) -> tuple[int, ...]:
        """Return dense symbol IDs matching name in file_id."""
        return self.symbol_lookup.get((file_id, name), ())


@dataclass(frozen=True)
class _RawSymbol:
    name: str
    kind: str
    vis: str
    line: int
    sig: str
    sig_hash: str


@dataclass
class _RawFile:
    rel_path: str
    size: int
    mtime_ns: int
    sha1: str
    crate_pkg: str
    subsystem: str
    is_test: bool
    prod_sloc: int
    test_sloc: int
    unsafe_blocks: int
    prod_unwraps: int
    prod_clones: int
    symbols: list[_RawSymbol]
    uses: tuple[str, ...]
    vas: list[tuple[str, int, str]]
    sim_scale_lines: tuple[int, ...]
    layer_violations: tuple[str, ...]
    fts_tokens: str


@dataclass(frozen=True)
class _FallbackCrate:
    package: str
    manifest_dir: str
    deps: tuple[str, ...]


class _FallbackGraph:
    def __init__(
        self,
        crates: dict[str, _FallbackCrate],
        reverse_deps: dict[str, tuple[str, ...]],
        dir_to_crate: tuple[tuple[str, str], ...],
        layer_rules: dict[str, tuple[str, ...]],
        explicit_files: dict[str, str],
        root: Path,
    ) -> None:
        self.crates = crates
        self.reverse_deps = reverse_deps
        self.dir_to_crate = dir_to_crate
        self.layer_rules = layer_rules
        self.explicit_files = explicit_files
        self.root = root
        self._cache: dict[str, str] = {}

    def crate_of(self, rel_path: str) -> str:
        norm = rel_path.replace("\\", "/")
        cached = self._cache.get(norm)
        if cached is not None:
            return cached
        pkg = self.explicit_files.get(norm)
        if pkg is None:
            for prefix, candidate in self.dir_to_crate:
                if prefix == ".":
                    continue
                if norm == prefix or norm.startswith(prefix + "/"):
                    pkg = candidate
                    break
        if pkg is None:
            pkg = "vera20k" if "vera20k" in self.crates else "workspace"
        self._cache[norm] = pkg
        return pkg


def strip_comments_and_strings(text: str) -> str:
    """Mask Rust strings, char literals and comments preserving line count."""
    out: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            nl = text.find("\n", i + 2)
            if nl == -1:
                break
            out.append("\n")
            i = nl + 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "*":
            depth = 1
            i += 2
            while i < n and depth > 0:
                c = text[i]
                if c == "/" and i + 1 < n and text[i + 1] == "*":
                    depth += 1
                    i += 2
                elif c == "*" and i + 1 < n and text[i + 1] == "/":
                    depth -= 1
                    i += 2
                else:
                    if c == "\n":
                        out.append("\n")
                    i += 1
            continue
        raw_prefix_len = 0
        if ch == "r":
            raw_prefix_len = 1
        elif ch in ("b", "c") and i + 1 < n and text[i + 1] == "r":
            raw_prefix_len = 2
        if raw_prefix_len:
            prev_ok = i == 0 or not (text[i - 1].isalnum() or text[i - 1] == "_")
            if prev_ok:
                j = i + raw_prefix_len
                hashes = 0
                while j < n and text[j] == "#":
                    hashes += 1
                    j += 1
                if j < n and text[j] == '"':
                    end_delim = '"' + ("#" * hashes)
                    end = text.find(end_delim, j + 1)
                    if end == -1:
                        newlines = text.count("\n", j + 1)
                        out.append('""' + ("\n" * newlines))
                        break
                    newlines = text.count("\n", j + 1, end)
                    out.append('""' + ("\n" * newlines))
                    i = end + len(end_delim)
                    continue
        if ch == '"' or (
            ch in ("b", "c")
            and i + 1 < n
            and text[i + 1] == '"'
            and (i == 0 or not (text[i - 1].isalnum() or text[i - 1] == "_"))
        ):
            j = i + (2 if ch in ("b", "c") else 1)
            newlines = 0
            while j < n:
                c = text[j]
                if c == "\\" and j + 1 < n:
                    if text[j + 1] == "\n":
                        newlines += 1
                    j += 2
                    continue
                if c == '"':
                    j += 1
                    break
                if c == "\n":
                    newlines += 1
                j += 1
            if ch == '"' and newlines == 0 and text[i:j] == '"test-support"':
                out.append('"test-support"')
            else:
                out.append('""' + ("\n" * newlines))
            i = j
            continue
        if ch == "'" or (ch == "b" and i + 1 < n and text[i + 1] == "'"):
            j = i + (2 if ch == "b" else 1)
            if j < n and text[j] == "\\":
                k = text.find("'", j + 2)
                if k != -1 and k - j <= 12:
                    out.append('""')
                    i = k + 1
                    continue
            elif j + 1 < n and text[j + 1] == "'" and text[j] != "\n":
                out.append('""')
                i = j + 2
                continue
        out.append(ch)
        i += 1
    return "".join(out)


def _split_top_level_csv(expr: str) -> list[str]:
    parts: list[str] = []
    depth = 0
    start = 0
    for idx, ch in enumerate(expr):
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth = max(0, depth - 1)
        elif ch == "," and depth == 0:
            item = expr[start:idx].strip()
            if item:
                parts.append(item)
            start = idx + 1
    tail = expr[start:].strip()
    if tail:
        parts.append(tail)
    return parts


def _cfg_is_test_only(cfg_inner: str) -> bool:
    expr = " ".join(cfg_inner.split())
    if expr == "test":
        return True
    if expr.startswith("all(") and expr.endswith(")"):
        args = _split_top_level_csv(expr[4:-1])
        return "test" in args
    if expr.startswith("any(") and expr.endswith(")"):
        args = _split_top_level_csv(expr[4:-1])
        return bool(args) and all(
            a == "test" or a.replace(" ", "") == 'feature="test-support"' for a in args
        )
    return False


def _line_offsets(text: str) -> list[int]:
    offsets = [0]
    pos = 0
    while True:
        nl = text.find("\n", pos)
        if nl == -1:
            break
        offsets.append(nl + 1)
        pos = nl + 1
    return offsets


def _line_of_offset(offsets: list[int], idx: int) -> int:
    lo, hi = 0, len(offsets) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if offsets[mid] <= idx:
            lo = mid + 1
        else:
            hi = mid - 1
    return hi + 1


def split_production_code(cleaned: str) -> tuple[str, str, list[tuple[int, int]]]:
    """Split cleaned Rust text into prod/test code plus inline test line ranges."""
    prod_chunks: list[str] = []
    test_chunks: list[str] = []
    spans: list[tuple[int, int]] = []
    last_prod = 0
    pos = 0
    n = len(cleaned)
    while pos < n:
        m = _TEST_MOD_DECL_RE.search(cleaned, pos)
        if not m:
            break
        if not _cfg_is_test_only(m.group(1)):
            pos = m.end()
            continue
        prod_chunks.append(cleaned[last_prod : m.start()])
        if m.group(2) == ";":
            end = m.end()
        else:
            depth = 1
            idx = m.end()
            while idx < n and depth > 0:
                ch = cleaned[idx]
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                idx += 1
            end = idx
        test_chunks.append(cleaned[m.start() : end])
        spans.append((m.start(), end))
        last_prod = pos = end
    if not test_chunks:
        return cleaned, "", []
    prod_chunks.append(cleaned[last_prod:])
    prod_code = "".join(prod_chunks)
    test_code = "\n".join(test_chunks)
    offsets = _line_offsets(cleaned)
    line_ranges = [
        (_line_of_offset(offsets, start), _line_of_offset(offsets, max(start, end - 1)))
        for start, end in spans
    ]
    return prod_code, test_code, line_ranges


def _line_in_ranges(line: int, ranges: list[tuple[int, int]]) -> bool:
    return any(start <= line <= end for start, end in ranges)


def _split_ident_tokens(text: str) -> str:
    parts: list[str] = []
    for tok in _TOKEN_RE.findall(text):
        low = tok.lower()
        parts.append(low)
        spaced = _CAMEL_SPLIT_RE.sub(r"\1 \3 \2\4", tok).replace("_", " ")
        for piece in spaced.split():
            p_low = piece.lower()
            if len(p_low) >= 2 and p_low != low:
                parts.append(p_low)
    seen: set[str] = set()
    out: list[str] = []
    for part in parts:
        if part not in seen:
            seen.add(part)
            out.append(part)
            if len(out) >= 2500:
                break
    return " ".join(out)


def _expand_use_targets(expr: str) -> list[str]:
    cleaned = _USE_WHITESPACE_RE.sub(" ", expr.strip())
    if "{" not in cleaned:
        stem = cleaned.split(" as ", 1)[0].strip()
        return [stem] if stem else []
    prefix_part, _, rest = cleaned.partition("{")
    prefix = prefix_part.strip().rstrip(":")
    inner = rest.rsplit("}", 1)[0]
    out: list[str] = []
    for raw_item in inner.split(","):
        item = raw_item.strip().split(" as ", 1)[0].strip()
        if not item or item == "self" or item == "*":
            if prefix:
                out.append(prefix)
            continue
        if "{" in item or "}" in item:
            if prefix:
                out.append(prefix)
            continue
        out.append(f"{prefix}::{item}" if prefix else item)
    return out


def _normalize_sig(code: str, start: int) -> str:
    end = len(code)
    for stop in ("{", ";"):
        idx = code.find(stop, start)
        if idx != -1 and idx < end:
            end = idx
    header = code[start : min(end, start + 320)]
    return " ".join(header.split())


def _fallback_is_test_path(rel_path: str) -> bool:
    norm = rel_path.replace("\\", "/")
    parts = norm.split("/")
    name = parts[-1]
    if parts[0] == "tests" or "tests" in parts[:-1]:
        return True
    if any(p in ("scenario_tests", "pathfinding_sim_tests", "architecture_guards") for p in parts[:-1]):
        return True
    return (
        name == "tests.rs"
        or name.endswith("_tests.rs")
        or name.endswith("_test.rs")
        or name.startswith("test_")
    )


def _fallback_subsystem_of(rel_path: str) -> str:
    parts = rel_path.replace("\\", "/").split("/")
    root = parts[0]
    if root == "src":
        if len(parts) == 2:
            return "client/entry"
        top = parts[1]
        if top == "sim":
            if len(parts) >= 4:
                sub = parts[2]
                if sub in _SIM_SUBDIRS:
                    return _SIM_SUBDIRS[sub]
                if "test" in sub:
                    return "sim/scenario-tests"
            return "sim/entities"
        if top == "app" or top.startswith("app_"):
            if top == "app" and len(parts) >= 4 and parts[2] in _APP_SUBDIRS:
                return _APP_SUBDIRS[parts[2]]
            return "app/state-and-platform"
        if top in ("rules", "rules_in_core"):
            return "rules"
        if top in ("map", "map_in_core"):
            return "map"
        if top in ("assets", "asset_tools"):
            return "assets"
        if top in ("headless_scenario", "play_cli", "skirmish_launch"):
            return "headless-and-cli"
        if top in (
            "render",
            "ui",
            "net",
            "util",
            "values",
            "audio",
            "i18n",
            "architecture_guards",
        ):
            return top
        return "client/entry"
    if root == "crates":
        if len(parts) >= 2 and parts[1] == "wasm-ext":
            return "crates/wasm-ext"
        return "crates/gui-and-shared"
    if root == "services":
        return "services/relay"
    if root == "android":
        return "platform/android"
    if root == "integrations":
        return "integrations/launcher"
    if root == "tests":
        return "sim/scenario-tests"
    if root == "tools":
        return "tools/verification"
    return "client/entry"


def _fallback_domain_label(subsystem: str) -> str:
    info = _FALLBACK_SUBSYSTEMS.get(subsystem)
    if info is not None:
        return info[1]
    prefix = subsystem.split("/", 1)[0]
    if prefix == "sim":
        return "Simulation"
    if prefix in ("rules", "map", "assets", "i18n"):
        return "Rules & Assets"
    if prefix in ("render", "ui", "audio"):
        return "Presentation & UI"
    if prefix in ("app", "client", "headless-and-cli"):
        return "Client & App"
    if prefix in ("net", "services", "crates", "platform", "integrations"):
        return "Networking & Platform"
    return "Foundation & Tooling"


def _is_protected_path(rel_path: str, upstream: tuple[Any, Any, Any] | None) -> bool:
    if upstream is not None:
        fn = getattr(upstream[0], "_is_protected_path", None)
        if callable(fn):
            try:
                return bool(fn(rel_path))
            except Exception:
                pass
    norm = rel_path.replace("\\", "/")
    return (
        norm in PROTECTED_EXACT
        or norm.startswith(PROTECTED_PREFIXES)
        or bool(_GUARDED_PATH_RE.search(norm))
    )


def _load_upstream_tools(root: Path) -> tuple[Any, Any, Any] | None:
    root = root.resolve()
    key = str(root)
    if key in _UPSTREAM_CACHE:
        return _UPSTREAM_CACHE[key]
    if not (root / "tools" / "code_index.py").is_file():
        _UPSTREAM_CACHE[key] = None
        return None
    prev_bytecode = sys.dont_write_bytecode
    sys.dont_write_bytecode = True
    inserted = False
    root_str = str(root)
    if root_str not in sys.path:
        sys.path.insert(0, root_str)
        inserted = True
    try:
        ci = importlib.import_module("tools.code_index")
        cs = importlib.import_module("tools.code_stats")
        gt = importlib.import_module("tools.group_tests")
        loaded: tuple[Any, Any, Any] | None = (ci, cs, gt)
    except Exception:
        loaded = None
    finally:
        if inserted and root_str in sys.path:
            sys.path.remove(root_str)
        sys.dont_write_bytecode = prev_bytecode
    _UPSTREAM_CACHE[key] = loaded
    return loaded


def _read_cargo_manifest(path: Path) -> dict[str, Any]:
    import tomllib

    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _collect_manifest_deps(manifest: dict[str, Any]) -> set[str]:
    names: set[str] = set()
    for key in ("dependencies", "build-dependencies"):
        table = manifest.get(key)
        if isinstance(table, dict):
            names.update(table.keys())
    return names


def _fallback_workspace_graph(root: Path, guards: GuardAnnotations) -> _FallbackGraph:
    root = root.resolve()
    crates: dict[str, _FallbackCrate] = {}
    raw_deps: dict[str, set[str]] = {}
    explicit_files: dict[str, str] = {}
    manifest_dirs: list[Path] = [root]
    root_manifest = _read_cargo_manifest(root / "Cargo.toml")
    members = root_manifest.get("workspace", {}).get("members", [])
    if isinstance(members, list):
        for member in members:
            if isinstance(member, str):
                p = root / member
                if (p / "Cargo.toml").is_file():
                    manifest_dirs.append(p)
    for mdir in manifest_dirs:
        data = _read_cargo_manifest(mdir / "Cargo.toml")
        pkg_table = data.get("package", {})
        pkg = pkg_table.get("name") if isinstance(pkg_table, dict) else None
        if not isinstance(pkg, str) or not pkg:
            continue
        rel_dir = mdir.relative_to(root).as_posix() if mdir != root else "."
        raw_deps[pkg] = _collect_manifest_deps(data)
        crates[pkg] = _FallbackCrate(package=pkg, manifest_dir=rel_dir, deps=())
        lib_table = data.get("lib")
        if isinstance(lib_table, dict) and isinstance(lib_table.get("path"), str):
            try:
                rel = (mdir / lib_table["path"]).resolve().relative_to(root).as_posix()
                explicit_files[rel] = pkg
            except (OSError, ValueError):
                pass
        bins = data.get("bin")
        if isinstance(bins, list):
            for entry in bins:
                if isinstance(entry, dict) and isinstance(entry.get("path"), str):
                    try:
                        rel = (mdir / entry["path"]).resolve().relative_to(root).as_posix()
                        explicit_files[rel] = pkg
                    except (OSError, ValueError):
                        pass
    ws_names = set(crates)
    reverse: dict[str, set[str]] = {p: set() for p in ws_names}
    resolved: dict[str, _FallbackCrate] = {}
    for pkg, info in crates.items():
        deps = tuple(sorted(d for d in raw_deps.get(pkg, set()) if d in ws_names and d != pkg))
        resolved[pkg] = _FallbackCrate(package=pkg, manifest_dir=info.manifest_dir, deps=deps)
        for dep in deps:
            reverse[dep].add(pkg)
    dir_to_crate = tuple(
        sorted(
            ((info.manifest_dir, pkg) for pkg, info in resolved.items()),
            key=lambda item: (-len(item[0]) if item[0] != "." else 0, item[0]),
        )
    )
    return _FallbackGraph(
        crates=resolved,
        reverse_deps={pkg: tuple(sorted(v)) for pkg, v in reverse.items()},
        dir_to_crate=dir_to_crate,
        layer_rules=guards.layer_rules,
        explicit_files=explicit_files,
        root=root,
    )


def _display_path(root: Path, path: Path) -> str:
    return path.relative_to(root).as_posix()


def _discover_rust_files(root: Path) -> list[Path]:
    found: list[Path] = []
    for base in SOURCE_ROOTS:
        base_dir = root / base
        if not base_dir.is_dir():
            continue
        for path in base_dir.rglob("*.rs"):
            if "target" in path.parts:
                continue
            if path.is_file():
                found.append(path)
    return sorted(found, key=lambda p: p.relative_to(root).as_posix())


def _fallback_parse_file(
    rel_path: str,
    data: bytes,
    graph: _FallbackGraph,
    *,
    size: int,
    mtime_ns: int,
) -> _RawFile:
    text = data.replace(b"\r\n", b"\n").decode("utf-8", errors="replace")
    sha1 = hashlib.sha1(data).hexdigest()
    is_test = _fallback_is_test_path(rel_path)
    crate_pkg = graph.crate_of(rel_path)
    subsystem = _fallback_subsystem_of(rel_path)
    cleaned = strip_comments_and_strings(text)
    if is_test:
        prod_code = ""
        test_code = cleaned
        line_ranges: list[tuple[int, int]] = []
    else:
        prod_code, test_code, line_ranges = split_production_code(cleaned)
    prod_sloc = sum(1 for ln in prod_code.splitlines() if ln.strip()) if prod_code else 0
    test_sloc = sum(1 for ln in test_code.splitlines() if ln.strip()) if test_code else 0
    unsafe_blocks = len(_UNSAFE_RE.findall(prod_code)) if prod_code else 0
    prod_unwraps = len(_UNWRAP_RE.findall(prod_code)) if prod_code else 0
    prod_clones = len(_CLONE_RE.findall(prod_code)) if prod_code else 0
    clean_offsets = _line_offsets(cleaned)
    text_offsets = _line_offsets(text)
    symbols: list[_RawSymbol] = []
    for match in _PUB_ITEM_RE.finditer(cleaned):
        line = _line_of_offset(clean_offsets, match.start())
        if line_ranges and _line_in_ranges(line, line_ranges):
            continue
        vis, kind, name = match.group(1), match.group(2), match.group(3)
        sig = _normalize_sig(cleaned, match.start())
        sig_hash = hashlib.sha1(sig.encode("utf-8")).hexdigest()[:12]
        symbols.append(_RawSymbol(name=name, kind=kind, vis=vis, line=line, sig=sig, sig_hash=sig_hash))
    uses_set: set[str] = set()
    scan_code = cleaned if is_test else prod_code
    for match in _USE_RE.finditer(scan_code):
        if line_ranges:
            line = _line_of_offset(clean_offsets, match.start())
            if _line_in_ranges(line, line_ranges):
                continue
        for target in _expand_use_targets(match.group(1)):
            uses_set.add(target)
    vas: list[tuple[str, int, str]] = []
    if "0x00" in text or "0X00" in text:
        for match in _VA_RE.finditer(text):
            line = _line_of_offset(text_offsets, match.start())
            if line_ranges and _line_in_ranges(line, line_ranges):
                continue
            vas.append(("0x" + match.group(1)[2:].upper(), line, ""))
    sim_scale_lines: list[int] = []
    if "sim-scale" in text.lower():
        for match in _SIM_SCALE_RE.finditer(text):
            line = _line_of_offset(text_offsets, match.start())
            if line_ranges and _line_in_ranges(line, line_ranges):
                continue
            sim_scale_lines.append(line)
    layer_violations: list[str] = []
    if not is_test:
        parts = rel_path.split("/")
        if len(parts) >= 3 and parts[0] == "src":
            src_layer = parts[1]
            forbidden = set(graph.layer_rules.get(src_layer, ()))
            for match in _RUST_PATH_REF_RE.finditer(prod_code):
                if match.group(1) in forbidden:
                    layer_violations.append(f"{src_layer}->{match.group(1)}")
    doc_chunks: list[str] = []
    for match in _DOC_LINE_RE.finditer(text):
        line = _line_of_offset(text_offsets, match.start())
        if line_ranges and _line_in_ranges(line, line_ranges):
            continue
        doc_chunks.append(match.group(1))
    fts_source = " ".join(
        [
            rel_path.replace("/", " ").replace(".", " "),
            crate_pkg,
            subsystem,
            " ".join(s.name for s in symbols),
            " ".join(v[0] for v in vas),
            " ".join(doc_chunks[:120]),
        ]
    )
    return _RawFile(
        rel_path=rel_path,
        size=size,
        mtime_ns=mtime_ns,
        sha1=sha1,
        crate_pkg=crate_pkg,
        subsystem=subsystem,
        is_test=is_test,
        prod_sloc=prod_sloc,
        test_sloc=test_sloc,
        unsafe_blocks=unsafe_blocks,
        prod_unwraps=prod_unwraps,
        prod_clones=prod_clones,
        symbols=symbols,
        uses=tuple(sorted(uses_set)),
        vas=vas,
        sim_scale_lines=tuple(sim_scale_lines),
        layer_violations=tuple(sorted(set(layer_violations))),
        fts_tokens=_split_ident_tokens(fts_source),
    )


def _upstream_parsed_to_raw(
    parsed: Any,
    *,
    data_size: int,
    mtime_ns: int,
) -> _RawFile:
    symbols = [
        _RawSymbol(
            name=s.name,
            kind=s.kind,
            vis=s.vis,
            line=int(s.line),
            sig=s.sig,
            sig_hash=s.sig_hash,
        )
        for s in parsed.symbols
    ]
    vas = [("0x" + v.va[2:].upper(), int(v.line), str(v.item_name)) for v in parsed.vas]
    return _RawFile(
        rel_path=str(parsed.rel_path),
        size=data_size,
        mtime_ns=mtime_ns,
        sha1=str(parsed.sha1),
        crate_pkg=str(parsed.crate_pkg),
        subsystem=str(parsed.subsystem),
        is_test=bool(parsed.is_test),
        prod_sloc=int(parsed.prod_sloc),
        test_sloc=int(parsed.test_sloc),
        unsafe_blocks=int(parsed.unsafe_blocks),
        prod_unwraps=int(parsed.prod_unwraps),
        prod_clones=int(parsed.prod_clones),
        symbols=symbols,
        uses=tuple(str(u) for u in parsed.uses),
        vas=vas,
        sim_scale_lines=tuple(int(x) for x in parsed.sim_scale_lines),
        layer_violations=tuple(str(v) for v in parsed.layer_violations),
        fts_tokens=str(parsed.fts_tokens),
    )


def _read_sqlite_cache(root: Path) -> dict[str, Any] | None:
    db_path = root / ".git" / "vera-index.sqlite"
    if not db_path.is_file():
        return None
    uri = f"file:{db_path.as_posix()}?mode=ro"
    try:
        con = sqlite3.connect(uri, uri=True)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA query_only = ON")
        meta_row = con.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
        if meta_row is None or str(meta_row[0]) != str(CACHE_SCHEMA_VERSION):
            con.close()
            return None
        files: dict[str, dict[str, Any]] = {}
        for row in con.execute("SELECT * FROM files"):
            files[str(row["rel_path"])] = dict(row)
        symbols_by_path: dict[str, list[sqlite3.Row]] = {}
        for row in con.execute("SELECT * FROM symbols ORDER BY rowid"):
            symbols_by_path.setdefault(str(row["rel_path"]), []).append(row)
        vas_by_path: dict[str, list[sqlite3.Row]] = {}
        for row in con.execute("SELECT * FROM vas ORDER BY rowid"):
            vas_by_path.setdefault(str(row["rel_path"]), []).append(row)
        fts_by_path: dict[str, str] = {}
        for row in con.execute("SELECT rel_path, tokens FROM docs_fts"):
            fts_by_path[str(row["rel_path"])] = str(row["tokens"] or "")
        con.close()
        return {
            "files": files,
            "symbols": symbols_by_path,
            "vas": vas_by_path,
            "fts": fts_by_path,
        }
    except sqlite3.Error:
        return None


def _raw_from_cache(cache: dict[str, Any], rel_path: str, size: int, mtime_ns: int) -> _RawFile | None:
    row = cache["files"].get(rel_path)
    if row is None:
        return None
    if int(row["size"]) != size or int(row["mtime_ns"]) != mtime_ns:
        return None
    try:
        sim_scale = json.loads(str(row["sim_scale_json"]))
        layer_violations = json.loads(str(row["layer_violations_json"]))
        uses = json.loads(str(row["uses_json"]))
    except json.JSONDecodeError:
        return None
    symbols = [
        _RawSymbol(
            name=str(s["name"]),
            kind=str(s["kind"]),
            vis=str(s["vis"]),
            line=int(s["line"]),
            sig=str(s["sig"]),
            sig_hash=str(s["sig_hash"]),
        )
        for s in cache["symbols"].get(rel_path, [])
    ]
    vas = [
        (str(v["va"]), int(v["line"]), str(v["item_name"]))
        for v in cache["vas"].get(rel_path, [])
    ]
    return _RawFile(
        rel_path=rel_path,
        size=int(row["size"]),
        mtime_ns=int(row["mtime_ns"]),
        sha1=str(row["sha1"]),
        crate_pkg=str(row["crate_pkg"]),
        subsystem=str(row["subsystem"]),
        is_test=bool(row["is_test"]),
        prod_sloc=int(row["prod_sloc"]),
        test_sloc=int(row["test_sloc"]),
        unsafe_blocks=int(row["unsafe_blocks"]),
        prod_unwraps=int(row["prod_unwraps"]),
        prod_clones=int(row["prod_clones"]),
        symbols=symbols,
        uses=tuple(str(u) for u in uses),
        vas=vas,
        sim_scale_lines=tuple(int(x) for x in sim_scale),
        layer_violations=tuple(str(v) for v in layer_violations),
        fts_tokens=str(cache["fts"].get(rel_path, "")),
    )


def _catalog(
    upstream: tuple[Any, Any, Any] | None,
) -> tuple[dict[str, tuple[str, str]], frozenset[str]]:
    if upstream is not None:
        cs = upstream[1]
        catalog = getattr(cs, "SUBSYSTEM_CATALOG", None)
        core = getattr(upstream[0], "CORE_CRATES", None)
        if isinstance(catalog, dict):
            return {str(k): (str(v[0]), str(v[1])) for k, v in catalog.items()}, frozenset(
                core if core is not None else CORE_CRATES_FALLBACK
            )
    return dict(_FALLBACK_SUBSYSTEMS), CORE_CRATES_FALLBACK


def _crate_strata(crates: dict[str, _FallbackCrate]) -> dict[str, int]:
    memo: dict[str, int] = {}
    visiting: set[str] = set()

    def depth(pkg: str) -> int:
        if pkg in memo:
            return memo[pkg]
        if pkg in visiting:
            return 0
        visiting.add(pkg)
        deps = [d for d in crates[pkg].deps if d in crates and d != pkg and d not in visiting]
        if not deps:
            value = 0
        else:
            value = 1 + max(depth(d) for d in deps)
        visiting.discard(pkg)
        memo[pkg] = value
        return value

    for pkg in sorted(crates):
        depth(pkg)
    return memo


def _transitive_rdeps(
    crates: dict[str, _FallbackCrate],
    reverse_deps: dict[str, tuple[str, ...]],
) -> dict[str, int]:
    counts: dict[str, int] = {}
    for pkg in crates:
        seen: set[str] = set()
        queue = deque(reverse_deps.get(pkg, ()))
        while queue:
            cur = queue.popleft()
            if cur in seen or cur == pkg:
                continue
            seen.add(cur)
            queue.extend(reverse_deps.get(cur, ()))
        counts[pkg] = len(seen)
    return counts


def load_repo_snapshot(root: Path, *, include_tests: bool = True) -> RepoSnapshot:
    """Load a deterministic read-only snapshot of a VERA20K-shaped checkout."""
    root = Path(root).resolve()
    guards = extract_guard_annotations(root)
    upstream = _load_upstream_tools(root)
    catalog, core_crates = _catalog(upstream)

    if upstream is not None:
        graph: Any = upstream[0].load_workspace_graph(root)
        crates_src: dict[str, _FallbackCrate] = {
            pkg: _FallbackCrate(
                package=pkg,
                manifest_dir=info.manifest_dir,
                deps=tuple(info.deps),
            )
            for pkg, info in graph.crates.items()
        }
        reverse_deps: dict[str, tuple[str, ...]] = {
            pkg: tuple(graph.reverse_deps.get(pkg, ())) for pkg in crates_src
        }
    else:
        graph = _fallback_workspace_graph(root, guards)
        crates_src = dict(graph.crates)
        reverse_deps = dict(graph.reverse_deps)

    cache = _read_sqlite_cache(root)
    raw_files: list[_RawFile] = []
    for path in _discover_rust_files(root):
        rel = _display_path(root, path)
        try:
            st = path.stat()
        except OSError:
            continue
        size = int(st.st_size)
        mtime_ns = int(st.st_mtime_ns)
        raw: _RawFile | None = None
        if cache is not None:
            raw = _raw_from_cache(cache, rel, size, mtime_ns)
        if raw is None:
            try:
                data = path.read_bytes()
            except OSError:
                continue
            if upstream is not None:
                parsed = upstream[0].parse_rust_bytes(
                    rel,
                    data,
                    graph,
                    size=size,
                    mtime_ns=mtime_ns,
                    build_fts=True,
                )
                raw = _upstream_parsed_to_raw(parsed, data_size=size, mtime_ns=mtime_ns)
            else:
                raw = _fallback_parse_file(rel, data, graph, size=size, mtime_ns=mtime_ns)
        if not include_tests and raw.is_test:
            continue
        raw_files.append(raw)

    prod_raw = sorted((f for f in raw_files if not f.is_test), key=lambda f: f.rel_path)
    test_raw = sorted((f for f in raw_files if f.is_test), key=lambda f: f.rel_path)
    ordered_raw = prod_raw + test_raw
    prod_count = len(prod_raw)
    test_count = len(test_raw)

    def domain_of_subsystem(subsystem: str) -> int:
        info = catalog.get(subsystem)
        label = info[1] if info is not None else _fallback_domain_label(subsystem)
        return DOMAIN_ID_BY_LABEL.get(label, DOMAIN_ID_BY_LABEL["Foundation & Tooling"])

    subsystem_titles: dict[str, str] = {}
    subsystem_domains: dict[str, int] = {}
    for raw in ordered_raw:
        info = catalog.get(raw.subsystem)
        subsystem_titles.setdefault(raw.subsystem, info[0] if info is not None else raw.subsystem)
        subsystem_domains.setdefault(raw.subsystem, domain_of_subsystem(raw.subsystem))

    symbols: list[LoadedSymbol] = []
    symbol_lookup: dict[tuple[int, str], list[int]] = {}
    loaded_files: list[LoadedFile] = []
    for file_id, raw in enumerate(ordered_raw):
        client_layer_id = guards.client_layer_of(raw.rel_path)
        layer_pin_count = guards.layer_pin_count(raw.rel_path)
        loaded_symbols: list[LoadedSymbol] = []
        for raw_sym in raw.symbols:
            takes_ref, takes_mut = classify_sim_borrow(raw_sym.sig)
            sym_id = len(symbols)
            symbol = LoadedSymbol(
                symbol_id=sym_id,
                file_id=file_id,
                name=raw_sym.name,
                kind=raw_sym.kind,
                vis=raw_sym.vis,
                line=raw_sym.line,
                sig=raw_sym.sig,
                sig_hash=raw_sym.sig_hash,
                takes_sim_ref=takes_ref,
                takes_sim_mut=takes_mut,
            )
            symbols.append(symbol)
            loaded_symbols.append(symbol)
            symbol_lookup.setdefault((file_id, raw_sym.name), []).append(sym_id)
        loaded_files.append(
            LoadedFile(
                file_id=file_id,
                rel_path=raw.rel_path,
                crate_pkg=raw.crate_pkg,
                subsystem=raw.subsystem,
                domain_id=domain_of_subsystem(raw.subsystem),
                is_test=raw.is_test,
                prod_sloc=raw.prod_sloc,
                test_sloc=raw.test_sloc,
                unsafe_blocks=raw.unsafe_blocks,
                prod_unwraps=raw.prod_unwraps,
                prod_clones=raw.prod_clones,
                size=raw.size,
                mtime_ns=raw.mtime_ns,
                sha1=raw.sha1,
                symbols=tuple(loaded_symbols),
                uses=raw.uses,
                vas=tuple(raw.vas),
                sim_scale_lines=raw.sim_scale_lines,
                layer_violations=raw.layer_violations,
                fts_tokens=raw.fts_tokens,
                client_layer_id=client_layer_id,
                layer_pin_count=layer_pin_count,
                is_protected=_is_protected_path(raw.rel_path, upstream),
            )
        )

    strata = _crate_strata(crates_src)
    transitive = _transitive_rdeps(crates_src, reverse_deps)
    files_by_crate: dict[str, list[LoadedFile]] = {}
    for lf in loaded_files:
        files_by_crate.setdefault(lf.crate_pkg, []).append(lf)

    crate_order = tuple(sorted(crates_src))
    crates: dict[str, CrateSnapshot] = {}
    for pkg in crate_order:
        info = crates_src[pkg]
        crate_files = files_by_crate.get(pkg, [])
        domain_counts: dict[int, int] = {}
        for lf in crate_files:
            domain_counts[lf.domain_id] = domain_counts.get(lf.domain_id, 0) + 1
        if domain_counts:
            domain_id = min(domain_counts, key=lambda d: (-domain_counts[d], d))
        else:
            subsystem_guess = _fallback_subsystem_of(info.manifest_dir.rstrip("/") + "/x.rs")
            domain_id = domain_of_subsystem(subsystem_guess)
        crates[pkg] = CrateSnapshot(
            package=pkg,
            manifest_dir=info.manifest_dir,
            deps=tuple(info.deps),
            rdeps=tuple(reverse_deps.get(pkg, ())),
            transitive_rdeps=transitive.get(pkg, 0),
            stratum=strata.get(pkg, 0),
            domain_id=domain_id,
            file_count=len(crate_files),
            prod_file_count=sum(1 for lf in crate_files if not lf.is_test),
            prod_sloc=sum(lf.prod_sloc for lf in crate_files),
            test_sloc=sum(lf.test_sloc for lf in crate_files),
            unsafe_blocks=sum(lf.unsafe_blocks for lf in crate_files),
            prod_unwraps=sum(lf.prod_unwraps for lf in crate_files),
        )

    from indexer.guards import load_subsystem_grades

    grades = load_subsystem_grades(root)
    lookup = {key: tuple(ids) for key, ids in symbol_lookup.items()}
    return RepoSnapshot(
        root=root,
        files=tuple(loaded_files),
        prod_file_count=prod_count,
        test_file_count=test_count,
        symbols=tuple(symbols),
        crates=crates,
        crate_order=crate_order,
        subsystem_titles=subsystem_titles,
        subsystem_domains=subsystem_domains,
        subsystem_grades=grades,
        guards=guards,
        upstream_available=upstream is not None,
        core_crates=core_crates,
        symbol_lookup=lookup,
    )
