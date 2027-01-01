"""Round-trip, alignment, determinism and strata tests for export_reveal."""

from __future__ import annotations

import json
import math
from pathlib import Path
import struct
import tempfile
import unittest

from indexer import VERABM25_MAGIC, VERATOP1_MAGIC
from indexer.export_reveal import export_reveal_bundle


def _write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def _build_fixture(root: Path) -> None:
    _write(
        root / "Cargo.toml",
        '[package]\nname = "vera20k"\nversion = "0.1.0"\n\n'
        '[workspace]\nmembers = ["crates/a", "crates/b"]\n',
    )
    _write(root / "src" / "lib.rs", "pub mod sim;\n")
    _write(root / "src" / "sim" / "mod.rs", "pub mod foo;\npub mod bar;\n")
    _write(
        root / "src" / "sim" / "foo.rs",
        "pub trait SimTrait {}\n"
        "pub fn step(sim: &mut Simulation) {}\n"
        "// sim-scale deviation marker\n",
    )
    _write(root / "src" / "sim" / "bar.rs", "use crate::sim::foo::SimTrait;\npub fn bar() {}\n")
    _write(
        root / "crates" / "a" / "Cargo.toml",
        '[package]\nname = "vera20k-a"\nversion = "0.1.0"\n',
    )
    _write(root / "crates" / "a" / "src" / "lib.rs", "pub fn a() {}\n")
    _write(
        root / "crates" / "b" / "Cargo.toml",
        '[package]\nname = "vera20k-b"\nversion = "0.1.0"\n\n'
        "[dependencies]\nvera20k-a = { path = \"../a\" }\n",
    )
    _write(
        root / "crates" / "b" / "src" / "lib.rs",
        "use vera20k_a::a;\npub fn b() { let _ = a(); }\n",
    )
    _write(root / "crates" / "a" / "src" / "tests.rs", "pub fn helper() {}\n")
    _write(
        root / "src" / "architecture_guards" / "mod.rs",
        "const LAYER_RULES: &[(&str, &[&str])] = &[(\"sim\", &[\"render\"])];\n",
    )
    _write(
        root / "docs" / "en" / "guide.md",
        "# Guide\n\n## Coupling\n\nSee crates/a/src/lib.rs and vera20k-a.\n",
    )
    _write(
        root / "docs" / "stats" / "rust-grades.json",
        json.dumps({"subsystems": {"sim/entities": {"score": 80.0, "pillars": {"x": 80}}}}),
    )


def _parse_forward(
    data: bytes,
    offset: int,
    end: int,
    node_count: int,
    edge_count: int,
) -> tuple[list[int], list[int], list[int], list[int], list[int]]:
    cursor = offset
    row_ptr = list(struct.unpack_from(f"<{node_count + 1}I", data, cursor))
    cursor += (node_count + 1) * 4
    dst_file = list(struct.unpack_from(f"<{edge_count}H", data, cursor))
    cursor += edge_count * 2
    cursor += (-cursor) % 4
    edge_flags = list(struct.unpack_from(f"<{edge_count}I", data, cursor))
    cursor += edge_count * 4
    sym_slice_off = list(struct.unpack_from(f"<{edge_count + 1}I", data, cursor))
    cursor += (edge_count + 1) * 4
    sym_count = sym_slice_off[-1]
    edge_sym_ids = list(struct.unpack_from(f"<{sym_count}I", data, cursor))
    cursor += sym_count * 4
    return row_ptr, dst_file, edge_flags, sym_slice_off, edge_sym_ids


def _parse_reverse(
    data: bytes,
    offset: int,
    node_count: int,
    edge_count: int,
) -> tuple[list[int], list[int], list[int]]:
    cursor = offset
    rev_row_ptr = list(struct.unpack_from(f"<{node_count + 1}I", data, cursor))
    cursor += (node_count + 1) * 4
    src_file = list(struct.unpack_from(f"<{edge_count}H", data, cursor))
    cursor += edge_count * 2
    cursor += (-cursor) % 4
    fwd_edge_idx = list(struct.unpack_from(f"<{edge_count}I", data, cursor))
    return rev_row_ptr, src_file, fwd_edge_idx


class ExportRevealTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "repo"
        self.root.mkdir()
        _build_fixture(self.root)
        self.out1 = Path(self._tmp.name) / "out1"
        self.out2 = Path(self._tmp.name) / "out2"
        self.summary = export_reveal_bundle(
            self.root, self.out1, generated_utc="2026-01-01T00:00:00Z"
        )
        export_reveal_bundle(
            self.root, self.out2, generated_utc="2026-01-01T00:00:00Z"
        )

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_byte_determinism_and_atomic_files(self) -> None:
        for name in ("reveal-meta.json", "reveal-graph.bin", "reveal-bm25.bin"):
            first = (self.out1 / name).read_bytes()
            second = (self.out2 / name).read_bytes()
            self.assertEqual(first, second, f"{name} must be byte-identical")
        files = sorted(p.name for p in self.out1.iterdir())
        self.assertEqual(files, ["reveal-bm25.bin", "reveal-graph.bin", "reveal-meta.json"])

    def test_meta_contract(self) -> None:
        meta = json.loads((self.out1 / "reveal-meta.json").read_text(encoding="utf-8"))
        self.assertEqual(meta["schema_version"], 1)
        self.assertEqual(meta["meta"]["generated_utc"], "2026-01-01T00:00:00Z")
        self.assertEqual(meta["meta"]["total_file_count"], len(meta["files"]))
        self.assertEqual(meta["meta"]["prod_file_count"] + meta["meta"]["test_file_count"], len(meta["files"]))
        self.assertEqual(len(meta["domains"]), 6)
        self.assertEqual(len(meta["client_layers"]), 15)
        self.assertEqual(meta["layer_rules"]["sim"], ["render"])
        self.assertTrue(meta["docs"])
        self.assertTrue(meta["meta"]["resolution_rate"] >= 0.5)
        for record in meta["files"]:
            self.assertEqual(len(record), 14)
            self.assertIsInstance(record[12], list)
            self.assertIsInstance(record[13], list)
        prod_ids = [i for i, rec in enumerate(meta["files"]) if not (rec[9] & 1)]
        test_ids = [i for i, rec in enumerate(meta["files"]) if rec[9] & 1]
        self.assertTrue(all(i < meta["meta"]["prod_file_count"] for i in prod_ids))
        self.assertTrue(all(i >= meta["meta"]["prod_file_count"] for i in test_ids))

    def test_veratop1_round_trip_alignment_and_strata(self) -> None:
        data = (self.out1 / "reveal-graph.bin").read_bytes()
        header = struct.unpack_from("<8sHHIIIIIIIIIII8s", data, 0)
        (
            magic,
            schema,
            flags,
            node_count,
            edge_count,
            unwrapped_count,
            symbol_count,
            va_count,
            off_fwd,
            off_rev,
            off_unwrapped,
            off_symbols,
            off_vas,
            off_strata,
            reserved,
        ) = header
        self.assertEqual(magic, VERATOP1_MAGIC)
        self.assertEqual(schema, 1)
        self.assertEqual(flags, 1)
        self.assertEqual(reserved, b"\x00" * 8)
        meta = json.loads((self.out1 / "reveal-meta.json").read_text(encoding="utf-8"))
        self.assertEqual(node_count, len(meta["files"]))
        self.assertEqual(node_count, self.summary["total_files"])
        self.assertEqual(edge_count, meta["meta"]["edge_count"])
        self.assertEqual(edge_count, self.summary["edge_count"])
        self.assertEqual(unwrapped_count, self.summary["unwrapped_edge_count"])
        self.assertEqual(symbol_count, meta["meta"]["pub_symbol_count"])
        self.assertEqual(va_count, meta["meta"]["va_count"])
        offsets = [off_fwd, off_rev, off_unwrapped, off_symbols, off_vas, off_strata]
        self.assertTrue(all(o >= 64 and o % 4 == 0 for o in offsets))
        self.assertEqual(offsets, sorted(offsets))

        row_ptr, dst_file, edge_flags, sym_slice_off, edge_sym_ids = _parse_forward(
            data, off_fwd, off_rev, node_count, edge_count
        )
        self.assertEqual(row_ptr[0], 0)
        self.assertEqual(row_ptr[-1], edge_count)
        self.assertEqual(len(dst_file), edge_count)
        self.assertTrue(all(0 <= d < node_count for d in dst_file))
        self.assertEqual(len(edge_flags), edge_count)
        self.assertEqual(sym_slice_off[0], 0)
        self.assertEqual(sym_slice_off[-1], len(edge_sym_ids))
        self.assertTrue(all(0 <= s < symbol_count for s in edge_sym_ids))

        rev_row_ptr, src_file, fwd_edge_idx = _parse_reverse(
            data, off_rev, node_count, edge_count
        )
        self.assertEqual(rev_row_ptr[0], 0)
        self.assertEqual(rev_row_ptr[-1], edge_count)
        self.assertTrue(all(0 <= s < node_count for s in src_file))
        self.assertTrue(all(0 <= idx < edge_count for idx in fwd_edge_idx))

        # Unwrapped CSR section.
        u_fwd_u32 = (node_count + 1) * 4
        u_dst_bytes = unwrapped_count * 2
        u_dst_padded = u_dst_bytes + ((-u_dst_bytes) % 4)
        u_flags_bytes = unwrapped_count * 4
        u_sym_off_bytes = (unwrapped_count + 1) * 4
        u_sym_off_start = off_unwrapped + u_fwd_u32 + u_dst_padded + u_flags_bytes
        u_sym_total = struct.unpack_from(
            "<I", data, u_sym_off_start + unwrapped_count * 4
        )[0]
        u_sym_ids_bytes = u_sym_total * 4
        u_rev_start = u_sym_off_start + u_sym_off_bytes + u_sym_ids_bytes
        u_row_ptr, u_dst, _u_flags, _u_slice, _u_syms = _parse_forward(
            data, off_unwrapped, off_symbols, node_count, unwrapped_count
        )
        self.assertEqual(u_row_ptr[-1], unwrapped_count)
        self.assertTrue(all(0 <= d < node_count for d in u_dst))
        u_rev_row, u_src, u_idx = _parse_reverse(
            data, u_rev_start, node_count, unwrapped_count
        )
        self.assertEqual(u_rev_row[-1], unwrapped_count)
        self.assertTrue(all(0 <= idx < unwrapped_count for idx in u_idx))
        self.assertTrue(all(0 <= s < node_count for s in u_src))

        # Symbol table.
        cursor = off_symbols
        records = []
        for _ in range(symbol_count):
            records.append(struct.unpack_from("<HHIIHH", data, cursor))
            cursor += 16
        sig_offsets = list(struct.unpack_from(f"<{symbol_count}I", data, cursor))
        cursor += symbol_count * 4
        pool = data[cursor:off_vas]
        for (file_id, kind_flags, line, name_off, name_len, sig_len), sig_off in zip(
            records, sig_offsets
        ):
            self.assertLess(file_id, node_count)
            self.assertLessEqual(kind_flags & 0x0F, 7)
            self.assertGreaterEqual(line, 0)
            self.assertLessEqual(name_off + name_len, len(pool))
            self.assertLessEqual(sig_off + sig_len, len(pool))
            self.assertTrue(pool[name_off : name_off + name_len])

        # VA table.
        cursor = off_vas
        va_entries = []
        for _ in range(va_count):
            va_entries.append(struct.unpack_from("<IHHI", data, cursor))
            cursor += 12
        record_count = (off_strata - cursor) // 8
        va_records = [
            struct.unpack_from("<HHI", data, cursor + idx * 8)
            for idx in range(record_count)
        ]
        prev_va = -1
        for va_value, ref_count, reserved_int, ref_idx in va_entries:
            self.assertGreater(va_value, prev_va)
            prev_va = va_value
            self.assertEqual(reserved_int, 0)
            self.assertLessEqual(ref_idx + ref_count, record_count)
        for file_id, reserved_zero, line in va_records:
            self.assertLess(file_id, node_count)
            self.assertEqual(reserved_zero, 0)
            self.assertGreaterEqual(line, 0)

        # Strata coordinates.
        cursor = off_strata
        node_x = struct.unpack_from(f"<{node_count}f", data, cursor)
        cursor += node_count * 4
        node_y = struct.unpack_from(f"<{node_count}f", data, cursor)
        cursor += node_count * 4
        node_radius = struct.unpack_from(f"<{node_count}f", data, cursor)
        cursor += node_count * 4
        node_stratum = struct.unpack_from(f"<{node_count}H", data, cursor)
        cursor += node_count * 2
        self.assertLessEqual(cursor, len(data) + 3)
        for values in (node_x, node_y, node_radius):
            for value in values:
                self.assertTrue(math.isfinite(value))
                self.assertGreaterEqual(value, 0.0)
                self.assertLessEqual(value, 1.0)
        self.assertTrue(all(isinstance(s, int) and s >= 0 for s in node_stratum))

    def test_verabm25_round_trip(self) -> None:
        data = (self.out1 / "reveal-bm25.bin").read_bytes()
        header = struct.unpack_from("<8sHHIIIIII", data, 0)
        magic, schema, _flags, node_count, term_count, off_terms, off_postings, off_centrality, off_doc_lengths = header
        self.assertEqual(magic, VERABM25_MAGIC)
        self.assertEqual(schema, 1)
        self.assertEqual(node_count, self.summary["total_files"])
        offsets = [off_terms, off_postings, off_centrality, off_doc_lengths]
        self.assertTrue(all(o >= 64 and o % 4 == 0 for o in offsets))
        self.assertEqual(offsets, sorted(offsets))

        cursor = off_terms
        entries = []
        for _ in range(term_count):
            entries.append(struct.unpack_from("<IHHI", data, cursor))
            cursor += 12
        pool_start = cursor
        pool = data[pool_start:off_postings]
        term_bytes = []
        max_post_end = 0
        for str_off, str_len, post_count, post_idx in entries:
            raw = pool[str_off : str_off + str_len]
            self.assertTrue(raw)
            self.assertEqual(raw, raw.lower())
            term_bytes.append(raw)
            max_post_end = max(max_post_end, post_idx + post_count)
        self.assertEqual(term_bytes, sorted(term_bytes))

        postings_count = (off_centrality - off_postings) // 4
        self.assertGreater(postings_count, 0)
        self.assertLessEqual(max_post_end, postings_count)
        for idx in range(postings_count):
            file_id, field_mask, tf = struct.unpack_from("<HBB", data, off_postings + idx * 4)
            self.assertLess(file_id, node_count)
            self.assertGreater(field_mask, 0)
            self.assertGreater(tf, 0)

        centrality = struct.unpack_from(
            f"<{node_count * 4}f", data, off_centrality
        )
        for value in centrality:
            self.assertTrue(math.isfinite(value))
            self.assertGreaterEqual(value, 0.0)
            self.assertLessEqual(value, 1.0)
        doc_lengths = struct.unpack_from(f"<{node_count}H", data, off_doc_lengths)
        self.assertEqual(len(doc_lengths), node_count)
        self.assertTrue(all(length >= 0 for length in doc_lengths))


if __name__ == "__main__":
    unittest.main()
