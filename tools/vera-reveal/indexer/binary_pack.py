"""Byte-deterministic VERATOP1 / VERABM25 binary packers."""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import struct
import tempfile

from indexer import REVEAL_SCHEMA_VERSION, VERABM25_MAGIC, VERATOP1_MAGIC, NodeGuardFlags


@dataclass(frozen=True)
class ForwardCSRData:
    """Forward CSR section inputs."""

    row_ptr: tuple[int, ...]
    dst_file: tuple[int, ...]
    edge_flags: tuple[int, ...]
    sym_slice_off: tuple[int, ...]
    edge_sym_ids: tuple[int, ...]


@dataclass(frozen=True)
class ReverseCSRData:
    """Reverse CSR section inputs."""

    rev_row_ptr: tuple[int, ...]
    src_file: tuple[int, ...]
    fwd_edge_idx: tuple[int, ...]


@dataclass(frozen=True)
class UnwrappedCSRData:
    """Facade-unwrapped forward + reverse CSR inputs."""

    forward: ForwardCSRData
    reverse: ReverseCSRData


@dataclass(frozen=True)
class SymbolPackedInput:
    """One C4 symbol record to pack."""

    file_id: int
    kind_and_flags: int
    line: int
    name: str
    sig: str


@dataclass(frozen=True)
class VaPackedInput:
    """One VA and its (file_id, line) reference list."""

    va: int
    refs: tuple[tuple[int, int], ...]


@dataclass(frozen=True)
class StrataPackedInput:
    """Strata coordinate arrays to pack."""

    node_x: tuple[float, ...]
    node_y: tuple[float, ...]
    node_radius: tuple[float, ...]
    node_stratum: tuple[int, ...]


def _u16(values: tuple[int, ...] | list[int]) -> bytes:
    if not values:
        return b""
    return struct.pack(f"<{len(values)}H", *values)


def _u32(values: tuple[int, ...] | list[int]) -> bytes:
    if not values:
        return b""
    return struct.pack(f"<{len(values)}I", *values)


def _f32(values: tuple[float, ...] | list[float]) -> bytes:
    if not values:
        return b""
    return struct.pack(f"<{len(values)}f", *values)


def _align4(data: bytes) -> bytes:
    pad = (-len(data)) % 4
    return data + (b"\x00" * pad) if pad else data


def _pack_forward_csr(csr: ForwardCSRData) -> bytes:
    out = bytearray()
    out.extend(_u32(csr.row_ptr))
    out.extend(_align4(_u16(csr.dst_file)))
    out.extend(_u32(csr.edge_flags))
    out.extend(_u32(csr.sym_slice_off))
    out.extend(_u32(csr.edge_sym_ids))
    return _align4(bytes(out))


def _pack_reverse_csr(csr: ReverseCSRData) -> bytes:
    out = bytearray()
    out.extend(_u32(csr.rev_row_ptr))
    out.extend(_align4(_u16(csr.src_file)))
    out.extend(_u32(csr.fwd_edge_idx))
    return _align4(bytes(out))


def _pack_unwrapped_csr(csr: UnwrappedCSRData) -> bytes:
    return _align4(_pack_forward_csr(csr.forward) + _pack_reverse_csr(csr.reverse))


def _pack_symbols(symbols: list[SymbolPackedInput] | tuple[SymbolPackedInput, ...]) -> bytes:
    pool = bytearray()
    pool_map: dict[bytes, int] = {}

    def add_string(value: str) -> int:
        raw = value.encode("utf-8")
        existing = pool_map.get(raw)
        if existing is not None:
            return existing
        offset = len(pool)
        pool.extend(raw)
        pool_map[raw] = offset
        return offset

    records: list[bytes] = []
    sig_offs: list[int] = []
    for sym in symbols:
        name_raw = sym.name.encode("utf-8")
        sig_raw = sym.sig.encode("utf-8")
        name_off = add_string(sym.name)
        sig_off = add_string(sym.sig)
        sig_offs.append(sig_off)
        records.append(
            struct.pack(
                "<HHIIHH",
                int(sym.file_id) & 0xFFFF,
                int(sym.kind_and_flags) & 0xFFFF,
                int(sym.line) & 0xFFFFFFFF,
                name_off,
                len(name_raw) & 0xFFFF,
                len(sig_raw) & 0xFFFF,
            )
        )
    out = bytearray()
    out.extend(b"".join(records))
    out.extend(_u32(sig_offs))
    out.extend(bytes(pool))
    return _align4(bytes(out))


def _pack_vas(vas: list[VaPackedInput] | tuple[VaPackedInput, ...]) -> bytes:
    grouped: dict[int, set[tuple[int, int]]] = {}
    for item in vas:
        bucket = grouped.setdefault(int(item.va), set())
        for file_id, line in item.refs:
            bucket.add((int(file_id), int(line)))
    entries: list[bytes] = []
    records: list[bytes] = []
    ref_cursor = 0
    for va in sorted(grouped):
        refs = sorted(grouped[va])
        entries.append(
            struct.pack(
                "<IHHI",
                va & 0xFFFFFFFF,
                len(refs) & 0xFFFF,
                0,
                ref_cursor,
            )
        )
        for file_id, line in refs:
            records.append(struct.pack("<HHI", file_id & 0xFFFF, 0, line & 0xFFFFFFFF))
        ref_cursor += len(refs)
    return _align4(b"".join(entries) + b"".join(records))


def _pack_strata(strata: StrataPackedInput) -> bytes:
    out = bytearray()
    out.extend(_f32(strata.node_x))
    out.extend(_f32(strata.node_y))
    out.extend(_f32(strata.node_radius))
    out.extend(_u16(strata.node_stratum))
    return _align4(bytes(out))


def pack_veratop1(
    *,
    node_count: int,
    edge_count: int,
    unwrapped_edge_count: int,
    symbol_count: int,
    va_count: int,
    flags: int = 0,
    forward_csr: ForwardCSRData,
    reverse_csr: ReverseCSRData,
    unwrapped_csr: UnwrappedCSRData,
    symbols: list[SymbolPackedInput] | tuple[SymbolPackedInput, ...],
    vas: list[VaPackedInput] | tuple[VaPackedInput, ...],
    strata: StrataPackedInput,
) -> bytes:
    """Pack the 4-byte-aligned little-endian VERATOP1 graph artifact."""
    if len(forward_csr.row_ptr) != node_count + 1:
        raise ValueError("forward row_ptr length mismatch")
    if len(forward_csr.dst_file) != edge_count:
        raise ValueError("forward dst_file length mismatch")
    if len(forward_csr.edge_flags) != edge_count:
        raise ValueError("forward edge_flags length mismatch")
    if len(forward_csr.sym_slice_off) != edge_count + 1:
        raise ValueError("forward sym_slice_off length mismatch")
    if len(reverse_csr.rev_row_ptr) != node_count + 1:
        raise ValueError("reverse row_ptr length mismatch")
    if len(reverse_csr.src_file) != edge_count:
        raise ValueError("reverse src_file length mismatch")
    if len(reverse_csr.fwd_edge_idx) != edge_count:
        raise ValueError("reverse fwd_edge_idx length mismatch")
    if len(unwrapped_csr.forward.dst_file) != unwrapped_edge_count:
        raise ValueError("unwrapped edge count mismatch")
    if len(symbols) != symbol_count:
        raise ValueError("symbol_count mismatch")
    if len(strata.node_x) != node_count:
        raise ValueError("strata node_count mismatch")

    sections = [
        _pack_forward_csr(forward_csr),
        _pack_reverse_csr(reverse_csr),
        _pack_unwrapped_csr(unwrapped_csr),
        _pack_symbols(symbols),
        _pack_vas(vas),
        _pack_strata(strata),
    ]
    offsets: list[int] = []
    cursor = 64
    for section in sections:
        offsets.append(cursor)
        cursor += len(section)
    header = struct.pack(
        "<8sHHIIIIIIIIIII8s",
        VERATOP1_MAGIC,
        REVEAL_SCHEMA_VERSION,
        int(flags) & 0xFFFF,
        node_count,
        edge_count,
        unwrapped_edge_count,
        symbol_count,
        va_count,
        offsets[0],
        offsets[1],
        offsets[2],
        offsets[3],
        offsets[4],
        offsets[5],
        b"\x00" * 8,
    )
    return header + b"".join(sections)


def pack_verabm25(
    *,
    node_count: int,
    terms: list[tuple[str, list[tuple[int, int, int]]]]
    | tuple[tuple[str, list[tuple[int, int, int]]], ...],
    centrality: list[float] | tuple[float, ...],
    doc_lengths: list[int] | tuple[int, ...],
) -> bytes:
    """Pack the 4-byte-aligned little-endian VERABM25 search artifact."""
    if len(centrality) != node_count * 4:
        raise ValueError("centrality must have node_count * 4 floats")
    if len(doc_lengths) != node_count:
        raise ValueError("doc_lengths length mismatch")

    sorted_terms = sorted(
        ((term, posts) for term, posts in terms),
        key=lambda item: item[0].encode("utf-8"),
    )
    entries: list[bytes] = []
    pool = bytearray()
    postings: list[bytes] = []
    post_cursor = 0
    for term, posts in sorted_terms:
        raw_term = term.encode("utf-8")
        str_off = len(pool)
        pool.extend(raw_term)
        dedup = sorted(
            {((int(fid), int(mask), int(tf))) for fid, mask, tf in posts},
            key=lambda item: item[0],
        )
        entries.append(
            struct.pack(
                "<IHHI",
                str_off,
                len(raw_term),
                len(dedup) & 0xFFFFFFFF,
                post_cursor,
            )
        )
        for fid, mask, tf in dedup:
            postings.append(struct.pack("<HBB", fid & 0xFFFF, mask & 0xFF, tf & 0xFF))
        post_cursor += len(dedup)
    terms_section = _align4(b"".join(entries) + bytes(pool))
    postings_section = _align4(b"".join(postings))
    centrality_section = _align4(_f32(centrality))
    doc_lengths_section = _align4(_u16(doc_lengths))

    sections = [terms_section, postings_section, centrality_section, doc_lengths_section]
    offsets: list[int] = []
    cursor = 64
    for section in sections:
        offsets.append(cursor)
        cursor += len(section)
    header = struct.pack(
        "<8sHHIIIIII",
        VERABM25_MAGIC,
        REVEAL_SCHEMA_VERSION,
        0,
        node_count,
        len(sorted_terms),
        offsets[0],
        offsets[1],
        offsets[2],
        offsets[3],
    ) + (b"\x00" * 28)
    return header + b"".join(sections)


def write_bytes_atomic(path: Path, data: bytes) -> None:
    """Write bytes to path via same-directory temp file + os.replace()."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(target.parent),
        prefix=f".{target.name}.",
        suffix=".tmp",
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, target)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass


# Re-exported for callers that build node flags alongside packer inputs.
__all__ = [
    "ForwardCSRData",
    "NodeGuardFlags",
    "ReverseCSRData",
    "StrataPackedInput",
    "SymbolPackedInput",
    "UnwrappedCSRData",
    "VaPackedInput",
    "pack_verabm25",
    "pack_veratop1",
    "write_bytes_atomic",
]
