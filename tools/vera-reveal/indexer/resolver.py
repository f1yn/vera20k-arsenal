"""Deterministic 3-pass Rust module-tree and pub-use coupling resolver."""

from __future__ import annotations

from dataclasses import dataclass
import posixpath
import re
import tomllib
from pathlib import Path
from typing import Iterable

from indexer import EdgeFlags
from indexer.guards import GuardAnnotations
from indexer.snapshot import (
    LoadedFile,
    LoadedSymbol,
    RepoSnapshot,
    split_production_code,
    strip_comments_and_strings,
)

MAX_REEXPORT_DEPTH = 6
RESOLVE_DEPTH_LIMIT = 16

_MOD_DECL_RE = re.compile(r"\bmod\s+([A-Za-z_][A-Za-z0-9_]*)\s*([;{])")
_ATTR_TAIL_RE = re.compile(r"((?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?)$")
_ATTR_PATH_RE = re.compile(r'#\[\s*path\s*=\s*"([^"]+)"\s*\]')
_CLEANED_PATH_ATTR_RE = re.compile(r'#\[\s*path\s*=\s*"([^"]*)"\s*\]')
_USE_STATEMENT_RE = re.compile(r"(?m)^[ \t]*(?:pub(?:\([^)\n]*\))?[ \t]+)?use[ \t]+([^;]+);")
_SCOPED_USE_RE = re.compile(
    r"(?m)^[ \t]*(pub(?:\([^)\n]*\))?[ \t]+)?use[ \t]+([^;]+);"
)
_ALIAS_RE = re.compile(r"\s+as\s+([A-Za-z_][A-Za-z0-9_]*)$")
_RUST_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_ROOT_PREFIXES = ("crate", "super", "self")


@dataclass(frozen=True)
class ResolvedEdge:
    """One deduplicated directed edge between dense file IDs."""

    src_file_id: int
    dst_file_id: int
    flags: int
    symbol_ids: tuple[int, ...]


@dataclass(frozen=True)
class CouplingResolution:
    """Complete syntactic and facade-unwrapped coupling resolution result."""

    syntactic_edges: tuple[ResolvedEdge, ...]
    unwrapped_edges: tuple[ResolvedEdge, ...]
    resolution_rate: float
    total_workspace_uses: int
    exact_resolved: int
    facade_files: frozenset[int]


@dataclass(frozen=True)
class ModuleTrees:
    """Per-crate logical module maps built in Pass 1."""

    crate_mod_to_file: dict[tuple[str, tuple[str, ...]], int]
    file_to_logical_mod: dict[int, tuple[str, tuple[str, ...]]]
    crate_ident_to_pkg: dict[str, str]
    code_by_file: dict[int, str]
    external_crates: frozenset[str] = frozenset()


@dataclass(frozen=True)
class _UseDetail:
    path: tuple[str, ...]
    alias: str | None
    is_glob: bool


@dataclass(frozen=True)
class _Scope:
    crate_ident: str
    module_path: tuple[str, ...]
    file_id: int


@dataclass(frozen=True)
class _ReexportDecl:
    owner_file_id: int
    owner_crate: str
    owner_module_path: tuple[str, ...]
    target_path: tuple[str, ...]
    is_glob: bool
    is_reexport: bool


@dataclass(frozen=True)
class _ChildResult:
    is_module: bool
    file_id: int
    scope: _Scope | None
    symbol_name: str
    facade_file_id: int | None


@dataclass(frozen=True)
class _PathResolution:
    origin_file_id: int
    origin_symbol: str
    facade_file_id: int | None
    is_module: bool
    module_scope: _Scope | None


def _split_top_level(text: str, sep: str = ",") -> list[str]:
    parts: list[str] = []
    depth = 0
    start = 0
    for idx, ch in enumerate(text):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth = max(0, depth - 1)
        elif ch == sep and depth == 0:
            piece = text[start:idx].strip()
            if piece:
                parts.append(piece)
            start = idx + 1
    tail = text[start:].strip()
    if tail:
        parts.append(tail)
    return parts


def _expand_use_details(expr: str) -> list[_UseDetail]:
    cleaned = " ".join(expr.strip().split())
    if not cleaned:
        return []

    def expand(prefix: list[str], body: str) -> list[_UseDetail]:
        details: list[_UseDetail] = []
        for raw_item in _split_top_level(body):
            item = raw_item.strip()
            if not item:
                continue
            if "{" in item and item.endswith("}"):
                head, _, rest = item.partition("{")
                inner = rest[:-1]
                head = head.strip().rstrip(":")
                base = prefix + ([p for p in head.split("::") if p] if head else [])
                details.extend(expand(base, inner))
                continue
            alias = None
            m_alias = _ALIAS_RE.search(item)
            if m_alias:
                alias = m_alias.group(1)
                item = item[: m_alias.start()].strip()
            is_glob = item == "*" or item.endswith("::*")
            if is_glob:
                path_part = "" if item == "*" else item[:-3].rstrip(":")
                base = prefix + ([p for p in path_part.split("::") if p] if path_part else [])
                if base:
                    details.append(_UseDetail(tuple(base), alias, True))
                continue
            segments = [p for p in item.split("::") if p]
            if not segments:
                continue
            if segments == ["self"]:
                if prefix:
                    details.append(_UseDetail(tuple(prefix), alias, False))
                continue
            details.append(_UseDetail(tuple(prefix + segments), alias, False))
        return details

    return expand([], cleaned)


def expand_nested_use(expr: str) -> list[str]:
    """Expand nested Rust use braces into flat `a::b::Item` paths (glob keeps `*`)."""
    expanded: list[str] = []
    for detail in _expand_use_details(expr):
        path = "::".join(detail.path)
        expanded.append(f"{path}::*" if detail.is_glob else path)
    return expanded


def _text_from_disk(root: Path, lf: LoadedFile) -> str:
    try:
        raw = (root / lf.rel_path).read_bytes()
    except OSError:
        return ""
    text = raw.replace(b"\r\n", b"\n").decode("utf-8", errors="replace")
    cleaned = strip_comments_and_strings(text)
    if "path" in text:
        raw_paths = [m.group(1) for m in _ATTR_PATH_RE.finditer(text)]
        if raw_paths:
            it = iter(raw_paths)
            cleaned = _CLEANED_PATH_ATTR_RE.sub(
                lambda m: f'#[path = "{next(it, m.group(1))}"]', cleaned
            )
    if lf.is_test:
        return cleaned
    prod, _, _ = split_production_code(cleaned)
    return prod


def _norm_rel(path: str) -> str:
    norm = posixpath.normpath(path.replace("\\", "/"))
    if norm.startswith("./"):
        norm = norm[2:]
    return norm


def _match_brace_end(code: str, open_index: int) -> int:
    depth = 1
    idx = open_index + 1
    n = len(code)
    while idx < n and depth > 0:
        ch = code[idx]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        idx += 1
    return idx - 1


def _manifest_for_dir(root: Path, manifest_dir: str) -> dict[str, object]:
    path = root / ("." if manifest_dir == "." else manifest_dir) / "Cargo.toml"
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _crate_root_files(
    root: Path,
    snapshot: RepoSnapshot,
    rel_to_id: dict[str, int],
) -> tuple[dict[str, list[tuple[int, str, bool]]], set[str]]:
    roots: dict[str, list[tuple[int, str, bool]]] = {}
    dependency_idents: set[str] = set()
    for pkg in snapshot.crate_order:
        info = snapshot.crates[pkg]
        manifest_dir = "" if info.manifest_dir == "." else info.manifest_dir
        data = _manifest_for_dir(root, info.manifest_dir)
        for dep_key in ("dependencies", "dev-dependencies", "build-dependencies"):
            table = data.get(dep_key)
            if isinstance(table, dict):
                for dep_name in table:
                    dependency_idents.add(str(dep_name).replace("-", "_"))
        targets_table = data.get("target")
        if isinstance(targets_table, dict):
            for target_data in targets_table.values():
                if not isinstance(target_data, dict):
                    continue
                for dep_key in ("dependencies", "dev-dependencies", "build-dependencies"):
                    table = target_data.get(dep_key)
                    if isinstance(table, dict):
                        for dep_name in table:
                            dependency_idents.add(str(dep_name).replace("-", "_"))
        lib_rel: str | None = None
        lib_table = data.get("lib")
        if isinstance(lib_table, dict) and isinstance(lib_table.get("path"), str):
            lib_rel = _norm_rel(posixpath.join(manifest_dir, lib_table["path"]))
        else:
            default_lib = _norm_rel(posixpath.join(manifest_dir, "src/lib.rs"))
            if (root / default_lib).is_file():
                lib_rel = default_lib
        entries: list[tuple[int, str, bool]] = []
        if lib_rel and lib_rel in rel_to_id:
            entries.append((rel_to_id[lib_rel], lib_rel, True))
        bins: list[str] = []
        bin_table = data.get("bin")
        if isinstance(bin_table, list):
            for entry in bin_table:
                if isinstance(entry, dict) and isinstance(entry.get("path"), str):
                    bins.append(_norm_rel(posixpath.join(manifest_dir, entry["path"])))
        if not bins:
            default_main = _norm_rel(posixpath.join(manifest_dir, "src/main.rs"))
            if (root / default_main).is_file():
                bins.append(default_main)
            bin_dir = (root / manifest_dir / "src" / "bin") if manifest_dir else (root / "src" / "bin")
            if bin_dir.is_dir():
                for p in sorted(bin_dir.glob("*.rs")):
                    bins.append(_norm_rel(posixpath.join(manifest_dir, f"src/bin/{p.name}")))
        for bin_rel in bins:
            if bin_rel in rel_to_id:
                entries.append((rel_to_id[bin_rel], bin_rel, False))
        roots[pkg] = entries
    return roots, dependency_idents


def _derive_logical_path(
    snapshot: RepoSnapshot,
    lf: LoadedFile,
) -> tuple[str, tuple[str, ...]]:
    ident = lf.crate_pkg.replace("-", "_")
    info = snapshot.crates.get(lf.crate_pkg)
    manifest_dir = "" if info is None or info.manifest_dir == "." else info.manifest_dir
    rel = lf.rel_path
    if manifest_dir and rel.startswith(manifest_dir + "/"):
        rel = rel[len(manifest_dir) + 1 :]
    if rel.startswith("src/"):
        rel = rel[4:]
    if rel.endswith(".rs"):
        rel = rel[:-3]
    parts = tuple(p for p in rel.split("/") if p)
    if parts and parts[-1] in ("lib", "main", "mod"):
        parts = parts[:-1]
    return ident, parts


def build_crate_module_trees(root: Path, snapshot: RepoSnapshot) -> ModuleTrees:
    """Build per-crate logical module trees, honoring #[path] and inline mods."""
    root = Path(root).resolve()
    rel_to_id = {lf.rel_path: lf.file_id for lf in snapshot.files}
    crate_mod_to_file: dict[tuple[str, tuple[str, ...]], int] = {}
    file_to_logical_mod: dict[int, tuple[str, tuple[str, ...]]] = {}
    crate_ident_to_pkg: dict[str, str] = {}
    code_by_file: dict[int, str] = {}
    for lf in snapshot.files:
        code_by_file[lf.file_id] = _text_from_disk(root, lf)

    crate_roots = _crate_root_files(root, snapshot, rel_to_id)
    roots_by_crate, dependency_idents = crate_roots
    crate_roots = roots_by_crate
    visited_scans: set[tuple[int, str, tuple[str, ...]]] = set()

    def register(crate_ident: str, logical_path: tuple[str, ...], file_id: int) -> None:
        crate_mod_to_file.setdefault((crate_ident, logical_path), file_id)
        file_to_logical_mod.setdefault(file_id, (crate_ident, logical_path))

    def scan_file(file_id: int, crate_ident: str, logical_path: tuple[str, ...]) -> None:
        rel = snapshot.files[file_id].rel_path
        file_dir = posixpath.dirname(rel)
        base = posixpath.basename(rel)
        stem = base[:-3] if base.endswith(".rs") else base
        if base in ("lib.rs", "main.rs", "mod.rs"):
            module_dir = file_dir
        else:
            module_dir = posixpath.join(file_dir, stem) if file_dir else stem
        code = code_by_file.get(file_id, "")
        scan_body(code, file_id, crate_ident, logical_path, module_dir, file_dir)

    def scan_body(
        code: str,
        file_id: int,
        crate_ident: str,
        logical_path: tuple[str, ...],
        module_dir: str,
        file_dir: str,
        *,
        inline_attr_base: str | None = None,
    ) -> None:
        key = (file_id, crate_ident, logical_path)
        if key in visited_scans:
            return
        visited_scans.add(key)
        pos = 0
        depth = 0
        for match in _MOD_DECL_RE.finditer(code):
            start = match.start()
            if start < pos:
                continue
            segment = code[pos:start]
            depth += segment.count("{") - segment.count("}")
            if depth != 0:
                pos = match.end()
                continue
            name = match.group(1)
            terminator = match.group(2)
            tail_start = max(0, start - 400)
            tail = code[tail_start:start]
            attr_match = _ATTR_TAIL_RE.search(tail)
            attrs = attr_match.group(1) if attr_match else ""
            path_match = _ATTR_PATH_RE.search(attrs)
            path_attr = path_match.group(1) if path_match else None
            child_logical = logical_path + (name,)
            if terminator == ";":
                if path_attr is not None:
                    attr_base = inline_attr_base if inline_attr_base is not None else file_dir
                    candidate = _norm_rel(posixpath.join(attr_base, path_attr))
                    candidates = [candidate]
                else:
                    candidates = [
                        _norm_rel(posixpath.join(module_dir, f"{name}.rs")),
                        _norm_rel(posixpath.join(module_dir, name, "mod.rs")),
                    ]
                resolved_rel = next((c for c in candidates if c in rel_to_id), None)
                if resolved_rel is not None:
                    child_id = rel_to_id[resolved_rel]
                    register(crate_ident, child_logical, child_id)
                    scan_file(child_id, crate_ident, child_logical)
                pos = match.end()
                continue
            if terminator == "{":
                open_index = match.end(2) - 1
                close_index = _match_brace_end(code, open_index)
                if path_attr is not None:
                    attr_base = inline_attr_base if inline_attr_base is not None else module_dir
                    child_module_dir = _norm_rel(posixpath.join(attr_base, path_attr))
                else:
                    child_module_dir = _norm_rel(posixpath.join(module_dir, name))
                register(crate_ident, child_logical, file_id)
                body = code[open_index + 1 : close_index] if close_index > open_index else ""
                scan_body(
                    body,
                    file_id,
                    crate_ident,
                    child_logical,
                    child_module_dir,
                    file_dir,
                    inline_attr_base=child_module_dir,
                )
                pos = close_index + 1
                continue

    for pkg in snapshot.crate_order:
        entries = crate_roots.get(pkg, [])
        if not entries:
            continue
        ident = pkg.replace("-", "_")
        crate_ident_to_pkg[ident] = pkg
        lib_entries = [e for e in entries if e[2]]
        bin_entries = [e for e in entries if not e[2]]
        if lib_entries:
            for file_id, _rel, _is_lib in lib_entries:
                register(ident, (), file_id)
                scan_file(file_id, ident, ())
            for file_id, rel, _is_lib in bin_entries:
                bin_ident = f"{ident}#bin:{posixpath.basename(rel)}"
                crate_ident_to_pkg[bin_ident] = pkg
                register(bin_ident, (), file_id)
                scan_file(file_id, bin_ident, ())
        else:
            for idx, (file_id, rel, _is_lib) in enumerate(bin_entries):
                bin_ident = ident if idx == 0 else f"{ident}#bin:{posixpath.basename(rel)}"
                crate_ident_to_pkg[bin_ident] = pkg
                register(bin_ident, (), file_id)
                scan_file(file_id, bin_ident, ())

    for lf in snapshot.files:
        if lf.file_id in file_to_logical_mod:
            continue
        ident, parts = _derive_logical_path(snapshot, lf)
        crate_ident_to_pkg.setdefault(ident, lf.crate_pkg)
        file_to_logical_mod.setdefault(lf.file_id, (ident, parts))
        crate_mod_to_file.setdefault((ident, parts), lf.file_id)

    return ModuleTrees(
        crate_mod_to_file=crate_mod_to_file,
        file_to_logical_mod=file_to_logical_mod,
        crate_ident_to_pkg=crate_ident_to_pkg,
        code_by_file=code_by_file,
        external_crates=frozenset(
            dependency_idents - {pkg.replace("-", "_") for pkg in snapshot.crate_order}
        ),
    )


def _iter_uses_in_segment(
    segment: str,
    scope_path: tuple[str, ...],
    out: list[tuple[tuple[str, ...], bool, str]],
) -> None:
    pos = 0
    depth = 0
    for match in _SCOPED_USE_RE.finditer(segment):
        chunk = segment[pos : match.start()]
        depth += chunk.count("{") - chunk.count("}")
        pos = match.end()
        if depth == 0:
            out.append((scope_path, match.group(1) is not None, match.group(2)))


def _iter_uses_by_scope(
    code: str,
    scope_path: tuple[str, ...],
    out: list[tuple[tuple[str, ...], bool, str]],
) -> None:
    last = 0
    pos = 0
    depth = 0
    for match in _MOD_DECL_RE.finditer(code):
        start = match.start()
        if start < pos:
            continue
        segment = code[pos:start]
        depth += segment.count("{") - segment.count("}")
        if depth != 0:
            pos = match.end()
            continue
        if match.group(2) == ";":
            pos = match.end()
            continue
        _iter_uses_in_segment(code[last:start], scope_path, out)
        open_index = match.end(2) - 1
        close_index = _match_brace_end(code, open_index)
        body = code[open_index + 1 : close_index] if close_index > open_index else ""
        _iter_uses_by_scope(body, scope_path + (match.group(1),), out)
        last = close_index + 1
        pos = close_index + 1
    _iter_uses_in_segment(code[last:], scope_path, out)


def _build_reexport_decls(
    snapshot: RepoSnapshot,
    trees: ModuleTrees,
) -> tuple[
    dict[tuple[int, str], list[_ReexportDecl]],
    dict[int, list[_ReexportDecl]],
    frozenset[int],
]:
    direct: dict[tuple[int, str], list[_ReexportDecl]] = {}
    globs: dict[int, list[_ReexportDecl]] = {}
    facade_files: set[int] = set()
    for lf in snapshot.files:
        code = trees.code_by_file.get(lf.file_id, "")
        if "use" not in code:
            continue
        root_crate, root_path = trees.file_to_logical_mod.get(
            lf.file_id, _derive_logical_path(snapshot, lf)
        )
        scoped_uses: list[tuple[tuple[str, ...], bool, str]] = []
        _iter_uses_by_scope(code, root_path, scoped_uses)
        for scope_path, is_pub, expr in scoped_uses:
            details = _expand_use_details(expr)
            if not details:
                continue
            if is_pub:
                facade_files.add(lf.file_id)
            for detail in details:
                if not detail.path:
                    continue
                decl = _ReexportDecl(
                    owner_file_id=lf.file_id,
                    owner_crate=root_crate,
                    owner_module_path=scope_path,
                    target_path=detail.path,
                    is_glob=detail.is_glob,
                    is_reexport=is_pub,
                )
                if detail.is_glob:
                    globs.setdefault(lf.file_id, []).append(decl)
                    continue
                if detail.alias:
                    exported = detail.alias
                elif detail.path:
                    exported = detail.path[-1]
                else:
                    continue
                direct.setdefault((lf.file_id, exported), []).append(decl)
    return direct, globs, frozenset(facade_files)


class _Resolver:
    def __init__(
        self,
        snapshot: RepoSnapshot,
        trees: ModuleTrees,
        direct_reexports: dict[tuple[int, str], list[_ReexportDecl]],
        glob_reexports: dict[int, list[_ReexportDecl]],
    ) -> None:
        self.snapshot = snapshot
        self.trees = trees
        self.direct_reexports = direct_reexports
        self.glob_reexports = glob_reexports
        self.ws_idents = frozenset(
            {pkg.replace("-", "_") for pkg in snapshot.crate_order}
            | set(trees.crate_ident_to_pkg)
        )
        self.external_crates = frozenset(
            trees.external_crates
            | {"std", "core", "alloc", "proc_macro", "test"}
        )
        self.by_crate: dict[str, list[int]] = {}
        for lf in snapshot.files:
            self.by_crate.setdefault(lf.crate_pkg, []).append(lf.file_id)
        self._lookup_cache: dict[tuple[str, tuple[str, ...], int, str], _ChildResult | None] = {}
        self._scope_file_cache: dict[tuple[str, tuple[str, ...]], int] = {}

    def scope_for(self, crate_ident: str, module_path: tuple[str, ...]) -> _Scope | None:
        file_id = self.trees.crate_mod_to_file.get((crate_ident, module_path))
        if file_id is None:
            return None
        return _Scope(crate_ident, module_path, file_id)

    def _normalize_root(
        self,
        owner_crate: str,
        owner_module_path: tuple[str, ...],
        owner_file_id: int,
        path: tuple[str, ...],
    ) -> tuple[str, tuple[str, ...], list[str]] | None:
        segments = [s for s in path if s]
        if not segments:
            return None
        first = segments[0]
        if first == "crate":
            base_path: tuple[str, ...] = ()
            crate_ident = owner_crate
            rest = segments[1:]
        elif first == "super":
            base = list(owner_module_path)
            idx = 0
            while idx < len(segments) and segments[idx] == "super":
                if not base:
                    return None
                base.pop()
                idx += 1
            if idx < len(segments) and segments[idx] == "self":
                idx += 1
            base_path = tuple(base)
            crate_ident = owner_crate
            rest = segments[idx:]
        elif first == "self":
            crate_ident = owner_crate
            base_path = owner_module_path
            rest = segments[1:]
        elif first in self.ws_idents:
            crate_ident = first
            base_path = ()
            rest = segments[1:]
        else:
            if first in self.external_crates:
                return None
            return "__local__", (), segments
        return crate_ident, base_path, rest

    def _has_local_member(self, scope: _Scope, name: str) -> bool:
        if (scope.crate_ident, scope.module_path + (name,)) in self.trees.crate_mod_to_file:
            return True
        if (scope.file_id, name) in self.direct_reexports:
            return True
        if self.glob_reexports.get(scope.file_id):
            return True
        return bool(self.snapshot.find_symbol_ids(scope.file_id, name))

    def _start_scope(
        self,
        normalized: tuple[str, tuple[str, ...], list[str]],
        fallback_crate: str,
        owner_module_path: tuple[str, ...],
        fallback_file_id: int,
    ) -> tuple[_Scope | None, list[str]]:
        crate_ident, base_path, rest = normalized
        if crate_ident == "__local__":
            candidate_paths: list[tuple[str, ...]] = []
            if owner_module_path and owner_module_path != ():
                candidate_paths.append(owner_module_path)
            candidate_paths.append(())
            for path in candidate_paths:
                scope = self.scope_for(fallback_crate, path)
                if scope is None:
                    continue
                if rest and not self._has_local_member(scope, rest[0]):
                    continue
                return scope, rest
            return None, rest
        scope = self.scope_for(crate_ident, base_path)
        if scope is None:
            scope = _Scope(crate_ident, base_path, fallback_file_id)
        return scope, rest

    def _decl_target(
        self,
        decl: _ReexportDecl,
        depth: int,
        visiting: set[tuple[int, str, int]],
    ) -> _PathResolution | None:
        owner_scope = self.scope_for(decl.owner_crate, decl.owner_module_path)
        if owner_scope is None:
            owner_scope = _Scope(decl.owner_crate, decl.owner_module_path, decl.owner_file_id)
        normalized = self._normalize_root(
            decl.owner_crate,
            decl.owner_module_path,
            decl.owner_file_id,
            decl.target_path,
        )
        if normalized is None:
            return None
        start_scope, rest = self._start_scope(
            normalized,
            decl.owner_crate,
            decl.owner_module_path,
            decl.owner_file_id,
        )
        if start_scope is None:
            return None
        return self._resolve_relative(start_scope, rest, depth + 1, visiting)

    def _lookup_child(
        self,
        scope: _Scope,
        name: str,
        depth: int,
        visiting: set[tuple[int, str, int]],
    ) -> _ChildResult | None:
        if depth > RESOLVE_DEPTH_LIMIT:
            return None
        cache_key = (scope.crate_ident, scope.module_path, scope.file_id, name)
        if cache_key in self._lookup_cache:
            return self._lookup_cache[cache_key]
        visit_key = (scope.file_id, f"{scope.crate_ident}::{scope.module_path}::{name}", 0)
        if visit_key in visiting:
            return None
        visiting.add(visit_key)
        try:
            # 1. Direct child module in the module tree.
            child_path = scope.module_path + (name,)
            child_file = self.trees.crate_mod_to_file.get((scope.crate_ident, child_path))
            if child_file is not None:
                result = _ChildResult(
                    is_module=True,
                    file_id=child_file,
                    scope=_Scope(scope.crate_ident, child_path, child_file),
                    symbol_name="",
                    facade_file_id=None,
                )
                self._lookup_cache[cache_key] = result
                return result

            # 2. Direct pub use re-export declared in this file.
            decls = self.direct_reexports.get((scope.file_id, name), [])
            for decl in decls:
                target = self._decl_target(decl, depth, visiting)
                if target is None:
                    if decl.target_path and decl.target_path[0] in self.external_crates:
                        result = _ChildResult(
                            is_module=False,
                            file_id=scope.file_id,
                            scope=None,
                            symbol_name=name,
                            facade_file_id=(scope.file_id if decl.is_reexport else None),
                        )
                        self._lookup_cache[cache_key] = result
                        return result
                    continue
                if target.is_module:
                    target_scope = target.module_scope
                    if target_scope is None:
                        target_scope = self.scope_for(
                            self._crate_ident_of_file(target.origin_file_id),
                            self._module_path_of_file(target.origin_file_id),
                        )
                    if target_scope is None:
                        target_scope = _Scope(
                            self._crate_ident_of_file(target.origin_file_id),
                            self._module_path_of_file(target.origin_file_id),
                            target.origin_file_id,
                        )
                    result = _ChildResult(
                        is_module=True,
                        file_id=target_scope.file_id,
                        scope=target_scope,
                        symbol_name="",
                        facade_file_id=(
                            scope.file_id if decl.is_reexport else target.facade_file_id
                        ),
                    )
                    self._lookup_cache[cache_key] = result
                    return result
                result = _ChildResult(
                    is_module=False,
                    file_id=target.origin_file_id,
                    scope=None,
                    symbol_name=target.origin_symbol or name,
                    facade_file_id=(
                        scope.file_id if decl.is_reexport else target.facade_file_id
                    ),
                )
                self._lookup_cache[cache_key] = result
                return result

            # 3. Item defined in this file.
            if self.snapshot.find_symbol_ids(scope.file_id, name):
                result = _ChildResult(
                    is_module=False,
                    file_id=scope.file_id,
                    scope=None,
                    symbol_name=name,
                    facade_file_id=None,
                )
                self._lookup_cache[cache_key] = result
                return result

            # 4. Glob re-exports (flattened into this module's namespace).
            for decl in self.glob_reexports.get(scope.file_id, []):
                target = self._decl_target(decl, depth, visiting)
                if target is None or not target.is_module:
                    if decl.target_path and decl.target_path[0] in self.external_crates:
                        result = _ChildResult(
                            is_module=False,
                            file_id=scope.file_id,
                            scope=None,
                            symbol_name=name,
                            facade_file_id=(scope.file_id if decl.is_reexport else None),
                        )
                        self._lookup_cache[cache_key] = result
                        return result
                    continue
                target_scope = target.module_scope
                if target_scope is None:
                    target_scope = self.scope_for(
                        self._crate_ident_of_file(target.origin_file_id),
                        self._module_path_of_file(target.origin_file_id),
                    )
                if target_scope is None:
                    target_scope = _Scope(
                        self._crate_ident_of_file(target.origin_file_id),
                        self._module_path_of_file(target.origin_file_id),
                        target.origin_file_id,
                    )
                inner = self._lookup_child(target_scope, name, depth + 1, visiting)
                if inner is not None:
                    result = _ChildResult(
                        is_module=inner.is_module,
                        file_id=inner.file_id,
                        scope=inner.scope,
                        symbol_name=inner.symbol_name,
                        facade_file_id=(
                            scope.file_id if decl.is_reexport else inner.facade_file_id
                        ),
                    )
                    self._lookup_cache[cache_key] = result
                    return result

            return None
        finally:
            visiting.discard(visit_key)

    def _crate_ident_of_file(self, file_id: int) -> str:
        return self.trees.file_to_logical_mod.get(
            file_id, _derive_logical_path(self.snapshot, self.snapshot.files[file_id])
        )[0]

    def _module_path_of_file(self, file_id: int) -> tuple[str, ...]:
        return self.trees.file_to_logical_mod.get(
            file_id, _derive_logical_path(self.snapshot, self.snapshot.files[file_id])
        )[1]

    def _resolve_relative(
        self,
        start_scope: _Scope,
        segments: list[str],
        depth: int,
        visiting: set[tuple[int, str, int]],
    ) -> _PathResolution | None:
        if not segments:
            return _PathResolution(
                origin_file_id=start_scope.file_id,
                origin_symbol="",
                facade_file_id=None,
                is_module=True,
                module_scope=start_scope,
            )
        scope = start_scope
        first_facade: int | None = None
        for idx, seg in enumerate(segments):
            result = self._lookup_child(scope, seg, depth + 1, visiting)
            if result is None:
                return None
            is_last = idx == len(segments) - 1
            if result.facade_file_id is not None and first_facade is None:
                first_facade = result.facade_file_id
            if is_last:
                if result.is_module and result.scope is not None:
                    return _PathResolution(
                        origin_file_id=result.scope.file_id,
                        origin_symbol="",
                        facade_file_id=first_facade,
                        is_module=True,
                        module_scope=result.scope,
                    )
                return _PathResolution(
                    origin_file_id=result.file_id,
                    origin_symbol=result.symbol_name,
                    facade_file_id=first_facade,
                    is_module=False,
                    module_scope=None,
                )
            if not result.is_module or result.scope is None:
                return None
            scope = result.scope
        return None

    def resolve_use(
        self,
        file_id: int,
        path: tuple[str, ...],
        *,
        owner_crate: str | None = None,
        owner_module_path: tuple[str, ...] | None = None,
    ) -> tuple[str, _PathResolution | None, bool]:
        """Return (status, resolution, approx) for a raw use path."""
        root_crate, root_path = self.trees.file_to_logical_mod.get(
            file_id, _derive_logical_path(self.snapshot, self.snapshot.files[file_id])
        )
        crate_ctx = owner_crate if owner_crate is not None else root_crate
        path_ctx = owner_module_path if owner_module_path is not None else root_path
        normalized = self._normalize_root(crate_ctx, path_ctx, file_id, path)
        if normalized is None:
            return "external", None, False
        explicit_crate, _base, _rest = normalized
        start_scope, rest = self._start_scope(
            normalized, crate_ctx, path_ctx, file_id
        )
        if start_scope is None:
            if explicit_crate == "__local__":
                return "external", None, False
            crate_ident = explicit_crate
            rest = _rest
            start_scope = _Scope(explicit_crate, _base, file_id)
        else:
            crate_ident = (
                explicit_crate if explicit_crate != "__local__" else crate_ctx
            )
        visiting: set[tuple[int, str, int]] = set()
        resolved = self._resolve_relative(start_scope, rest, 0, visiting)
        if resolved is not None:
            return "workspace", resolved, False
        # Conservative stem fallback within the target crate.
        leaf_guess = rest[-1] if rest else ""
        pkg = self.trees.crate_ident_to_pkg.get(crate_ident)
        fallback = self._fallback_target(pkg or "", rest, leaf_guess)
        return "workspace", fallback, True

    def _fallback_target(
        self,
        crate_pkg: str,
        rest: list[str],
        leaf_guess: str,
    ) -> _PathResolution | None:
        if not crate_pkg:
            return None
        candidates = sorted(self.by_crate.get(crate_pkg, []))
        if not candidates:
            return None
        module_guess = rest[-2] if len(rest) >= 2 else ""
        if module_guess:
            for cand_id in candidates:
                _crate, cand_path = self.trees.file_to_logical_mod.get(
                    cand_id, _derive_logical_path(self.snapshot, self.snapshot.files[cand_id])
                )
                if cand_path and cand_path[-1] == module_guess:
                    return _PathResolution(
                        origin_file_id=cand_id,
                        origin_symbol=leaf_guess,
                        facade_file_id=None,
                        is_module=False,
                        module_scope=None,
                    )
        if module_guess:
            for cand_id in candidates:
                base = posixpath.basename(self.snapshot.files[cand_id].rel_path)
                stem = base[:-3] if base.endswith(".rs") else base
                if stem == module_guess:
                    return _PathResolution(
                        origin_file_id=cand_id,
                        origin_symbol=leaf_guess,
                        facade_file_id=None,
                        is_module=False,
                        module_scope=None,
                    )
        for cand_id in candidates:
            if self.snapshot.find_symbol_ids(cand_id, leaf_guess):
                return _PathResolution(
                    origin_file_id=cand_id,
                    origin_symbol=leaf_guess,
                    facade_file_id=None,
                    is_module=False,
                    module_scope=None,
                )
        return None


def _edge_base_flags(
    src: LoadedFile,
    dst: LoadedFile,
    guards: GuardAnnotations,
) -> int:
    flags = 0
    if src.crate_pkg != dst.crate_pkg:
        flags |= int(EdgeFlags.CROSSES_CRATE)
    if src.subsystem != dst.subsystem:
        flags |= int(EdgeFlags.CROSSES_SUBSYSTEM)
    if src.domain_id != dst.domain_id:
        flags |= int(EdgeFlags.CROSSES_DOMAIN)
    src_parts = src.rel_path.split("/")
    dst_parts = dst.rel_path.split("/")
    if len(src_parts) >= 3 and src_parts[0] == "src" and len(dst_parts) >= 3 and dst_parts[0] == "src":
        forbidden = guards.layer_rules.get(src_parts[1], ())
        if dst_parts[1] in forbidden:
            flags |= int(EdgeFlags.IS_LAYER_VIOLATION)
    src_layer = src.client_layer_id
    dst_layer = dst.client_layer_id
    if src_layer >= 0 and dst_layer >= 0 and dst_layer < src_layer and src.layer_pin_count > 0:
        flags |= int(EdgeFlags.IS_LAYER_PIN_DEBT)
    if src.rel_path in guards.hot_parallel_ecs or dst.rel_path in guards.hot_parallel_ecs:
        flags |= int(EdgeFlags.CROSSES_ECS_HOT)
    return flags


def _symbol_flags(
    snapshot: RepoSnapshot,
    target_file_id: int,
    leaf_name: str,
) -> tuple[int, tuple[int, ...]]:
    if not leaf_name or leaf_name == "*":
        return 0, ()
    ids = snapshot.find_symbol_ids(target_file_id, leaf_name)
    if not ids:
        return 0, ()
    flags = 0
    for sym_id in ids:
        sym: LoadedSymbol = snapshot.symbols[sym_id]
        if sym.takes_sim_mut:
            flags |= int(EdgeFlags.USES_SIM_MUT_SYMBOL)
        if sym.kind == "trait":
            flags |= int(EdgeFlags.IMPORTS_TRAIT)
    return flags, tuple(sorted(set(ids)))


def _cross_mask(flags: int) -> int:
    return flags & ~(
        int(EdgeFlags.CROSSES_CRATE)
        | int(EdgeFlags.CROSSES_SUBSYSTEM)
        | int(EdgeFlags.CROSSES_DOMAIN)
        | int(EdgeFlags.IS_LAYER_VIOLATION)
        | int(EdgeFlags.IS_LAYER_PIN_DEBT)
        | int(EdgeFlags.CROSSES_ECS_HOT)
    )


def resolve_coupling_graph(
    root: Path,
    snapshot: RepoSnapshot,
    guards: GuardAnnotations,
) -> CouplingResolution:
    """Resolve syntactic and facade-unwrapped coupling edges for snapshot."""
    root = Path(root).resolve()
    trees = build_crate_module_trees(root, snapshot)
    direct_reexports, glob_reexports, facade_files = _build_reexport_decls(
        snapshot, trees
    )
    resolver = _Resolver(snapshot, trees, direct_reexports, glob_reexports)

    syntactic: dict[tuple[int, int], tuple[int, set[int]]] = {}
    unwrapped: dict[tuple[int, int], tuple[int, set[int]]] = {}
    total_workspace_uses = 0
    exact_resolved = 0

    def add_edge(
        container: dict[tuple[int, int], tuple[int, set[int]]],
        src_id: int,
        dst_id: int,
        flags: int,
        symbol_ids: Iterable[int],
    ) -> None:
        if src_id == dst_id:
            return
        key = (src_id, dst_id)
        existing = container.get(key)
        if existing is None:
            container[key] = (flags, set(symbol_ids))
        else:
            existing[1].update(symbol_ids)
            container[key] = (existing[0] | flags, existing[1])

    for lf in snapshot.files:
        src_id = lf.file_id
        code = trees.code_by_file.get(src_id, "")
        for match in _USE_STATEMENT_RE.finditer(code):
            for detail in _expand_use_details(match.group(1)):
                if not detail.path:
                    continue
                status, resolved, approx = resolver.resolve_use(src_id, detail.path)
                if status != "workspace":
                    continue
                total_workspace_uses += 1
                if resolved is None:
                    continue
                if not approx:
                    exact_resolved += 1
                origin_id = resolved.origin_file_id
                syntactic_id = resolved.facade_file_id if resolved.facade_file_id is not None else origin_id
                traversed = resolved.facade_file_id is not None
                base_syn = _edge_base_flags(lf, snapshot.files[syntactic_id], guards)
                base_unw = _edge_base_flags(lf, snapshot.files[origin_id], guards)
                if detail.is_glob:
                    base_syn |= int(EdgeFlags.IS_GLOB_IMPORT)
                    base_unw |= int(EdgeFlags.IS_GLOB_IMPORT)
                if approx:
                    base_syn |= int(EdgeFlags.IS_APPROX_MATCH)
                    base_unw |= int(EdgeFlags.IS_APPROX_MATCH)
                syn_flags = base_syn
                if traversed:
                    syn_flags |= int(EdgeFlags.IS_FACADE_SYNTAX)
                syn_sym_flags, syn_sym_ids = _symbol_flags(
                    snapshot, syntactic_id, resolved.origin_symbol
                )
                add_edge(
                    syntactic,
                    src_id,
                    syntactic_id,
                    syn_flags | syn_sym_flags,
                    syn_sym_ids,
                )
                unw_flags = base_unw
                if traversed:
                    unw_flags |= int(EdgeFlags.IS_FACADE_UNWRAPPED)
                unw_sym_flags, unw_sym_ids = _symbol_flags(
                    snapshot, origin_id, resolved.origin_symbol
                )
                add_edge(
                    unwrapped,
                    src_id,
                    origin_id,
                    unw_flags | unw_sym_flags,
                    unw_sym_ids if unw_sym_ids else syn_sym_ids,
                )

    def finalize(container: dict[tuple[int, int], tuple[int, set[int]]]) -> tuple[ResolvedEdge, ...]:
        out: list[ResolvedEdge] = []
        for (src_id, dst_id) in sorted(container):
            flags, ids = container[(src_id, dst_id)]
            out.append(
                ResolvedEdge(
                    src_file_id=src_id,
                    dst_file_id=dst_id,
                    flags=flags,
                    symbol_ids=tuple(sorted(ids)),
                )
            )
        return tuple(out)

    rate = 1.0 if total_workspace_uses == 0 else exact_resolved / total_workspace_uses
    return CouplingResolution(
        syntactic_edges=finalize(syntactic),
        unwrapped_edges=finalize(unwrapped),
        resolution_rate=rate,
        total_workspace_uses=total_workspace_uses,
        exact_resolved=exact_resolved,
        facade_files=facade_files,
    )
