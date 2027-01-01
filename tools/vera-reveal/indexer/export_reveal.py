"""VERA Reveal export CLI: read-only upstream -> deterministic static bundle."""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import subprocess
import sys
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from indexer import (
    REVEAL_SCHEMA_VERSION,
    SYMBOL_KIND_IDS,
    EdgeFlags,
    NodeGuardFlags,
)
from indexer.binary_pack import (
    ForwardCSRData,
    ReverseCSRData,
    StrataPackedInput,
    SymbolPackedInput,
    UnwrappedCSRData,
    VaPackedInput,
    pack_verabm25,
    pack_veratop1,
    write_bytes_atomic,
)
from indexer.guards import DocRef, extract_doc_refs
from indexer.resolver import CouplingResolution, ResolvedEdge, resolve_coupling_graph
from indexer.snapshot import (
    DOMAIN_DEFS,
    MONOLITH_PROD_SLOC,
    RepoSnapshot,
    load_repo_snapshot,
)
from indexer.strata import compute_strata_layout

_TOKEN_RE = re.compile(r"0x00[4-8][0-9a-fA-F]{5}|[A-Za-z0-9_]+")
_CAMEL_SPLIT_RE = re.compile(r"([a-z0-9])([A-Z])|([A-Z]+)([A-Z][a-z])")
_ASYNC_UNSAFE_RE = re.compile(r"\b(?:async|unsafe)\b")

FIELD_VA = 1
FIELD_SYMBOL = 2
FIELD_PATH = 4
FIELD_FTS = 8
FIELD_DOC = 16


def _git_info(root: Path) -> tuple[str, str]:
    try:
        head = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=False,
        )
        sha = head.stdout.strip() if head.returncode == 0 else ""
        commit_sha = sha if re.fullmatch(r"[0-9a-f]{40}", sha) else "unknown"
        branch_proc = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "--abbrev-ref", "HEAD"],
            capture_output=True,
            text=True,
            check=False,
        )
        branch = branch_proc.stdout.strip() if branch_proc.returncode == 0 else ""
        if not branch or branch == "HEAD":
            branch = "detached"
        return commit_sha, branch
    except OSError:
        return "unknown", "detached"


def _build_csr(
    edges: tuple[ResolvedEdge, ...] | list[ResolvedEdge],
    node_count: int,
) -> tuple[ForwardCSRData, ReverseCSRData]:
    grouped: list[list[ResolvedEdge]] = [[] for _ in range(node_count)]
    for edge in sorted(edges, key=lambda e: (e.src_file_id, e.dst_file_id)):
        if 0 <= edge.src_file_id < node_count and 0 <= edge.dst_file_id < node_count:
            grouped[edge.src_file_id].append(edge)
    row_ptr = [0] * (node_count + 1)
    dst_file: list[int] = []
    edge_flags: list[int] = []
    sym_slice_off: list[int] = [0]
    edge_sym_ids: list[int] = []
    cursor = 0
    rev_groups: list[list[tuple[int, int]]] = [[] for _ in range(node_count)]
    for src_id in range(node_count):
        row_ptr[src_id] = cursor
        for edge in grouped[src_id]:
            dst_file.append(edge.dst_file_id)
            edge_flags.append(int(edge.flags))
            edge_sym_ids.extend(int(s) for s in edge.symbol_ids)
            rev_groups[edge.dst_file_id].append((src_id, cursor))
            cursor += 1
            sym_slice_off.append(len(edge_sym_ids))
    row_ptr[node_count] = cursor
    rev_row_ptr = [0] * (node_count + 1)
    src_file: list[int] = []
    fwd_edge_idx: list[int] = []
    rev_cursor = 0
    for dst_id in range(node_count):
        rev_row_ptr[dst_id] = rev_cursor
        for src_id, fwd_idx in sorted(rev_groups[dst_id]):
            src_file.append(src_id)
            fwd_edge_idx.append(fwd_idx)
            rev_cursor += 1
    rev_row_ptr[node_count] = rev_cursor
    return (
        ForwardCSRData(
            row_ptr=tuple(row_ptr),
            dst_file=tuple(dst_file),
            edge_flags=tuple(edge_flags),
            sym_slice_off=tuple(sym_slice_off),
            edge_sym_ids=tuple(edge_sym_ids),
        ),
        ReverseCSRData(
            rev_row_ptr=tuple(rev_row_ptr),
            src_file=tuple(src_file),
            fwd_edge_idx=tuple(fwd_edge_idx),
        ),
    )


def _tokenize_counts(text: str) -> Counter[str]:
    counts: Counter[str] = Counter()
    for tok in _TOKEN_RE.findall(text):
        low = tok.lower()
        counts[low] += 1
        spaced = _CAMEL_SPLIT_RE.sub(r"\1 \3 \2\4", tok).replace("_", " ")
        for piece in spaced.split():
            piece_low = piece.lower()
            if len(piece_low) >= 2 and piece_low != low:
                counts[piece_low] += 1
    return counts


def _doc_tokens(doc: DocRef) -> Counter[str]:
    return _tokenize_counts(" ".join([doc.title, *doc.headings, doc.rel_path]))


def _node_flags(lf, snapshot: RepoSnapshot, resolution: CouplingResolution) -> int:
    guards = snapshot.guards
    flags = 0
    if lf.is_test:
        flags |= int(NodeGuardFlags.IS_TEST)
    if lf.prod_sloc >= MONOLITH_PROD_SLOC:
        flags |= int(NodeGuardFlags.IS_MONOLITH)
    if lf.layer_violations:
        flags |= int(NodeGuardFlags.HAS_LAYER_VIOLATION)
    if lf.layer_pin_count > 0:
        flags |= int(NodeGuardFlags.HAS_LAYER_PIN_DEBT)
    if lf.rel_path in guards.hot_parallel_ecs:
        flags |= int(NodeGuardFlags.IS_HOT_PARALLEL_ECS)
    if lf.rel_path in guards.cold_frame_orchestrators:
        flags |= int(NodeGuardFlags.IS_COLD_ORCHESTRATOR)
    if lf.rel_path in guards.pool_entry_pins:
        flags |= int(NodeGuardFlags.IS_POOL_ENTRY_PIN)
    if lf.sim_scale_lines:
        flags |= int(NodeGuardFlags.HAS_SIM_SCALE)
    if lf.vas:
        flags |= int(NodeGuardFlags.HAS_VA_ANCHOR)
    if any(s.kind == "trait" for s in lf.symbols):
        flags |= int(NodeGuardFlags.EXPOSES_PUB_TRAIT)
    if any(s.takes_sim_mut for s in lf.symbols):
        flags |= int(NodeGuardFlags.TAKES_SIM_MUT)
    if lf.file_id in resolution.facade_files:
        flags |= int(NodeGuardFlags.IS_FACADE_REEXPORTER)
    if lf.is_protected:
        flags |= int(NodeGuardFlags.IS_PROTECTED_PATH)
    return flags


def _build_bm25(
    snapshot: RepoSnapshot,
    resolution: CouplingResolution,
    file_flags: list[int],
    doc_refs_by_file: dict[int, list[tuple[int, DocRef]]],
) -> tuple[list[tuple[str, list[tuple[int, int, int]]]], list[float], list[int]]:
    node_count = len(snapshot.files)
    term_postings: dict[str, list[tuple[int, int, int]]] = {}
    doc_lengths: list[int] = []
    in_deg = [0] * node_count
    out_deg = [0] * node_count
    incident = [0] * node_count
    boundary_edges = [0] * node_count
    cross_mask = (
        int(EdgeFlags.CROSSES_CRATE)
        | int(EdgeFlags.CROSSES_SUBSYSTEM)
        | int(EdgeFlags.CROSSES_DOMAIN)
    )
    for edge in resolution.syntactic_edges:
        out_deg[edge.src_file_id] += 1
        in_deg[edge.dst_file_id] += 1
        incident[edge.src_file_id] += 1
        incident[edge.dst_file_id] += 1
        if int(edge.flags) & cross_mask:
            boundary_edges[edge.src_file_id] += 1
            boundary_edges[edge.dst_file_id] += 1
    max_in = max(in_deg) if in_deg else 0
    max_trans = max((c.transitive_rdeps for c in snapshot.crates.values()), default=0)

    for lf in snapshot.files:
        token_info: dict[str, tuple[int, int]] = {}

        def add_tokens(tokens: Counter[str], field_bit: int) -> None:
            for token, count in tokens.items():
                if not token or len(token) < 2:
                    continue
                mask, tf = token_info.get(token, (0, 0))
                token_info[token] = (mask | field_bit, min(255, tf + int(count)))

        va_text = " ".join(f"{va} {item}" for va, _line, item in lf.vas)
        if va_text:
            add_tokens(_tokenize_counts(va_text), FIELD_VA)
        if lf.symbols:
            sym_text = " ".join(sym.name for sym in lf.symbols)
            add_tokens(_tokenize_counts(sym_text), FIELD_SYMBOL)
        path_text = f"{lf.rel_path} {lf.crate_pkg} {lf.subsystem}"
        add_tokens(_tokenize_counts(path_text), FIELD_PATH)
        if lf.fts_tokens:
            fts_counts = Counter(lf.fts_tokens.split()[:120])
            add_tokens(fts_counts, FIELD_FTS)
        for _doc_id, doc in doc_refs_by_file.get(lf.file_id, []):
            add_tokens(_doc_tokens(doc), FIELD_DOC)

        total_len = 0
        for token, (mask, tf) in token_info.items():
            term_postings.setdefault(token, []).append((lf.file_id, mask, tf))
            total_len += tf
        doc_lengths.append(min(65535, total_len))

    centrality: list[float] = []
    for lf in snapshot.files:
        fid = lf.file_id
        fan_in = (in_deg[fid] / max_in) if max_in else 0.0
        crate = snapshot.crates.get(lf.crate_pkg)
        trans = (
            (crate.transitive_rdeps / max_trans)
            if crate is not None and max_trans
            else 0.0
        )
        deg = incident[fid]
        boundary = (boundary_edges[fid] / deg) if deg else 0.0
        seam_count = 0
        for flag in (
            NodeGuardFlags.HAS_LAYER_VIOLATION,
            NodeGuardFlags.TAKES_SIM_MUT,
            NodeGuardFlags.HAS_LAYER_PIN_DEBT,
            NodeGuardFlags.EXPOSES_PUB_TRAIT,
            NodeGuardFlags.IS_HOT_PARALLEL_ECS,
            NodeGuardFlags.HAS_SIM_SCALE,
        ):
            if file_flags[fid] & int(flag):
                seam_count += 1
        seam = min(1.0, seam_count * 0.25)
        centrality.extend(
            [
                float(max(0.0, min(1.0, fan_in))),
                float(max(0.0, min(1.0, trans))),
                float(max(0.0, min(1.0, boundary))),
                float(max(0.0, min(1.0, seam))),
            ]
        )
    terms = sorted(term_postings.items(), key=lambda item: item[0].encode("utf-8"))
    return terms, centrality, doc_lengths


def export_reveal_bundle(
    root: Path,
    out_dir: Path,
    *,
    generated_utc: str | None = None,
) -> dict[str, Any]:
    """Export reveal-meta.json, reveal-graph.bin and reveal-bm25.bin atomically."""
    root = Path(root).resolve()
    out = Path(out_dir)
    snapshot = load_repo_snapshot(root)
    resolution = resolve_coupling_graph(root, snapshot, snapshot.guards)
    strata = compute_strata_layout(snapshot, resolution)
    node_count = len(snapshot.files)
    commit_sha, branch = _git_info(root)
    if generated_utc is None:
        generated_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    rel_to_id = {lf.rel_path: lf.file_id for lf in snapshot.files}

    subsystems_present = sorted({lf.subsystem for lf in snapshot.files})
    subsystem_id_by_name = {name: idx for idx, name in enumerate(subsystems_present)}
    crate_id_by_pkg = {pkg: idx for idx, pkg in enumerate(snapshot.crate_order)}

    doc_refs = extract_doc_refs(
        root,
        crate_names=snapshot.crate_order,
        sub_names=subsystems_present,
        rel_paths=rel_to_id.keys(),
    )
    docs_entries: list[dict[str, Any]] = []
    doc_refs_by_file: dict[int, list[tuple[int, DocRef]]] = {}
    for doc_id, doc in enumerate(sorted(doc_refs, key=lambda d: d.rel_path)):
        crate_ids = sorted(
            crate_id_by_pkg[c] for c in doc.crate_names if c in crate_id_by_pkg
        )
        subsystem_ids = sorted(
            subsystem_id_by_name[s]
            for s in doc.subsystem_names
            if s in subsystem_id_by_name
        )
        file_ids = sorted(rel_to_id[p] for p in doc.file_paths if p in rel_to_id)
        docs_entries.append(
            {
                "id": doc_id,
                "rel_path": doc.rel_path,
                "title": doc.title,
                "crate_ids": crate_ids,
                "subsystem_ids": subsystem_ids,
                "file_ids": file_ids,
            }
        )
        for file_id in file_ids:
            doc_refs_by_file.setdefault(file_id, []).append((doc_id, doc))

    file_flags = [
        _node_flags(lf, snapshot, resolution) for lf in snapshot.files
    ]
    files_records: list[list[Any]] = []
    for lf in snapshot.files:
        sim_mut_count = sum(
            1
            for sym in lf.symbols
            if sym.kind == "fn" and (sym.takes_sim_ref or sym.takes_sim_mut)
        )
        doc_ids = sorted({doc_id for doc_id, _doc in doc_refs_by_file.get(lf.file_id, [])})
        files_records.append(
            [
                lf.rel_path,
                crate_id_by_pkg.get(lf.crate_pkg, 0),
                subsystem_id_by_name.get(lf.subsystem, 0),
                lf.domain_id,
                lf.client_layer_id,
                lf.prod_sloc,
                lf.test_sloc,
                lf.unsafe_blocks,
                lf.prod_unwraps,
                file_flags[lf.file_id],
                lf.layer_pin_count,
                sim_mut_count,
                list(lf.sim_scale_lines),
                doc_ids,
            ]
        )

    domains_entries: list[dict[str, Any]] = []
    for domain_id, (key, label) in enumerate(DOMAIN_DEFS):
        domain_files = [lf for lf in snapshot.files if lf.domain_id == domain_id]
        domain_strata = [strata.node_stratum[lf.file_id] for lf in domain_files]
        domains_entries.append(
            {
                "id": domain_id,
                "key": key,
                "label": label,
                "stratum_min": min(domain_strata) if domain_strata else 0,
                "stratum_max": max(domain_strata) if domain_strata else 0,
                "prod_sloc": sum(lf.prod_sloc for lf in domain_files),
                "file_count": len(domain_files),
            }
        )

    crates_entries: list[dict[str, Any]] = []
    for pkg in snapshot.crate_order:
        info = snapshot.crates[pkg]
        crates_entries.append(
            {
                "id": crate_id_by_pkg[pkg],
                "package": pkg,
                "dir": info.manifest_dir,
                "domain_id": info.domain_id,
                "stratum": info.stratum,
                "is_core": pkg in snapshot.core_crates,
                "files": info.file_count,
                "prod_sloc": info.prod_sloc,
                "test_sloc": info.test_sloc,
                "unsafe_blocks": info.unsafe_blocks,
                "unwraps": info.prod_unwraps,
                "deps": sorted(
                    crate_id_by_pkg[d] for d in info.deps if d in crate_id_by_pkg
                ),
                "rdeps": sorted(
                    crate_id_by_pkg[d] for d in info.rdeps if d in crate_id_by_pkg
                ),
                "transitive_rdeps": info.transitive_rdeps,
            }
        )

    subsystems_entries: list[dict[str, Any]] = []
    for name in subsystems_present:
        sub_files = [lf for lf in snapshot.files if lf.subsystem == name]
        entry: dict[str, Any] = {
            "id": subsystem_id_by_name[name],
            "name": name,
            "title": snapshot.subsystem_titles.get(name, name),
            "domain_id": snapshot.subsystem_domains.get(name, 0),
            "files": len(sub_files),
            "prod_sloc": sum(lf.prod_sloc for lf in sub_files),
            "test_sloc": sum(lf.test_sloc for lf in sub_files),
        }
        grade = snapshot.subsystem_grades.get(name)
        if grade is not None:
            entry["grade"] = {
                "overall": grade.get("overall", 0.0),
                "pillars": grade.get("pillars", {}),
            }
        subsystems_entries.append(entry)

    # VA table (production anchors, sorted by numeric VA by packer).
    va_refs: dict[str, list[tuple[int, int]]] = {}
    for lf in snapshot.files:
        if lf.is_test or not lf.vas:
            continue
        for va, line, _item in lf.vas:
            va_refs.setdefault(va, []).append((lf.file_id, line))
    va_inputs: list[VaPackedInput] = []
    for va_hex in sorted(va_refs):
        try:
            va_value = int(va_hex, 16)
        except ValueError:
            continue
        va_inputs.append(VaPackedInput(va=va_value, refs=tuple(va_refs[va_hex])))

    symbol_inputs: list[SymbolPackedInput] = []
    for sym in snapshot.symbols:
        kind_and_flags = SYMBOL_KIND_IDS.get(sym.kind, 0) & 0x0F
        if sym.takes_sim_ref:
            kind_and_flags |= 1 << 4
        if sym.takes_sim_mut:
            kind_and_flags |= 1 << 5
        if _ASYNC_UNSAFE_RE.search(sym.sig):
            kind_and_flags |= 1 << 6
        symbol_inputs.append(
            SymbolPackedInput(
                file_id=sym.file_id,
                kind_and_flags=kind_and_flags,
                line=sym.line,
                name=sym.name,
                sig=sym.sig[:48],
            )
        )

    syntactic_fwd, syntactic_rev = _build_csr(resolution.syntactic_edges, node_count)
    unwrapped_fwd, unwrapped_rev = _build_csr(resolution.unwrapped_edges, node_count)
    graph_bytes = pack_veratop1(
        node_count=node_count,
        edge_count=len(resolution.syntactic_edges),
        unwrapped_edge_count=len(resolution.unwrapped_edges),
        symbol_count=len(symbol_inputs),
        va_count=len(va_inputs),
        flags=1,
        forward_csr=syntactic_fwd,
        reverse_csr=syntactic_rev,
        unwrapped_csr=UnwrappedCSRData(forward=unwrapped_fwd, reverse=unwrapped_rev),
        symbols=symbol_inputs,
        vas=va_inputs,
        strata=StrataPackedInput(
            node_x=strata.node_x,
            node_y=strata.node_y,
            node_radius=strata.node_radius,
            node_stratum=strata.node_stratum,
        ),
    )

    terms, centrality, doc_lengths = _build_bm25(
        snapshot, resolution, file_flags, doc_refs_by_file
    )
    bm25_bytes = pack_verabm25(
        node_count=node_count,
        terms=terms,
        centrality=centrality,
        doc_lengths=doc_lengths,
    )

    meta_obj: dict[str, Any] = {
        "schema_version": REVEAL_SCHEMA_VERSION,
        "meta": {
            "commit_sha": commit_sha,
            "branch": branch,
            "generated_utc": generated_utc,
            "domain_count": len(domains_entries),
            "crate_count": len(crates_entries),
            "subsystem_count": len(subsystems_entries),
            "prod_file_count": snapshot.prod_file_count,
            "test_file_count": snapshot.test_file_count,
            "total_file_count": node_count,
            "edge_count": len(resolution.syntactic_edges),
            "pub_symbol_count": len(symbol_inputs),
            "va_count": len(va_inputs),
            "resolution_rate": round(float(resolution.resolution_rate), 6),
        },
        "domains": domains_entries,
        "crates": crates_entries,
        "subsystems": subsystems_entries,
        "client_layers": list(snapshot.guards.client_layer_names),
        "layer_rules": {
            key: list(value) for key, value in sorted(snapshot.guards.layer_rules.items())
        },
        "docs": docs_entries,
        "files": files_records,
    }
    meta_bytes = json.dumps(
        meta_obj,
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")

    meta_path = out / "reveal-meta.json"
    graph_path = out / "reveal-graph.bin"
    bm25_path = out / "reveal-bm25.bin"
    write_bytes_atomic(meta_path, meta_bytes)
    write_bytes_atomic(graph_path, graph_bytes)
    write_bytes_atomic(bm25_path, bm25_bytes)

    return {
        "output_dir": str(out),
        "meta_path": str(meta_path),
        "graph_path": str(graph_path),
        "bm25_path": str(bm25_path),
        "commit_sha": commit_sha,
        "branch": branch,
        "generated_utc": generated_utc,
        "prod_files": snapshot.prod_file_count,
        "test_files": snapshot.test_file_count,
        "total_files": node_count,
        "crates": len(crates_entries),
        "subsystems": len(subsystems_entries),
        "edge_count": len(resolution.syntactic_edges),
        "unwrapped_edge_count": len(resolution.unwrapped_edges),
        "symbol_count": len(symbol_inputs),
        "va_count": len(va_inputs),
        "resolution_rate": round(float(resolution.resolution_rate), 6),
        "meta_bytes": len(meta_bytes),
        "graph_bytes": len(graph_bytes),
        "bm25_bytes": len(bm25_bytes),
        "bundle_bytes": len(meta_bytes) + len(graph_bytes) + len(bm25_bytes),
        "term_count": len(terms),
    }


def build_parser() -> Any:
    import argparse

    parser = argparse.ArgumentParser(description="Export deterministic VERA Reveal bundle.")
    parser.add_argument(
        "--root",
        default=str(Path("../../")),
        help="Path to read-only vera20k repository root.",
    )
    parser.add_argument(
        "--out",
        default="assets/reveal",
        help="Output directory for reveal artifacts.",
    )
    parser.add_argument(
        "--generated-utc",
        default=None,
        help="Fixed ISO-8601 UTC timestamp for byte-deterministic exports.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Print the export summary as JSON.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    root = Path(args.root)
    out = Path(args.out)
    summary = export_reveal_bundle(root, out, generated_utc=args.generated_utc)
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
    else:
        print(
            f"exported {summary['total_files']} files, {summary['edge_count']} edges, "
            f"resolution={summary['resolution_rate']:.3f}, "
            f"bundle={summary['bundle_bytes']} bytes -> {summary['output_dir']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
