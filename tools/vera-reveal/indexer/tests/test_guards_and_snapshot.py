"""Hermetic tests for read-only snapshot loading and guard extractors."""

from __future__ import annotations

import json
import os
from pathlib import Path
import tempfile
import unittest

from indexer.guards import (
    CLIENT_LAYER_FALLBACK,
    classify_sim_borrow,
    extract_doc_refs,
    extract_guard_annotations,
    load_subsystem_grades,
)
from indexer.snapshot import load_repo_snapshot

_LAYER_ENUM_VARIANTS = "\n".join(f"    {name}," for name in CLIENT_LAYER_FALLBACK)


def _write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def _build_fixture(root: Path) -> None:
    _write(
        root / "Cargo.toml",
        "[package]\nname = \"vera20k\"\n\n"
        "[workspace]\nmembers = [\"crates/alpha\", \"crates/beta\"]\n",
    )
    _write(
        root / "crates" / "alpha" / "Cargo.toml",
        "[package]\nname = \"vera20k-alpha\"\nversion = \"0.1.0\"\n",
    )
    _write(
        root / "crates" / "alpha" / "src" / "lib.rs",
        "pub trait AlphaTrait {}\n"
        "pub fn resize(sim: &mut Simulation, other: &Simulation) {}\n"
        "pub fn plain() {}\n"
        "// sim-scale deviation marker\n"
        "pub const VA: u64 = 0x006F7CE0;\n"
        "#[cfg(test)]\nmod tests {\n    pub fn test_only() {}\n}\n",
    )
    _write(
        root / "crates" / "alpha" / "src" / "tests.rs",
        "pub fn helper() {}\n",
    )
    _write(
        root / "crates" / "beta" / "Cargo.toml",
        "[package]\nname = \"vera20k-beta\"\nversion = \"0.1.0\"\n\n"
        "[dependencies]\nvera20k-alpha = { path = \"../alpha\" }\n",
    )
    _write(
        root / "crates" / "beta" / "src" / "lib.rs",
        "use vera20k_alpha::AlphaTrait;\npub fn beta() {}\n",
    )
    _write(
        root / "src" / "rules" / "rules.rs",
        "pub fn rules() {}\n",
    )
    _write(
        root / "src" / "render" / "bar.rs",
        "pub fn bar() {}\n",
    )
    _write(
        root / "src" / "sim" / "foo.rs",
        "pub fn view() { let _ = crate::render::bar; }\n",
    )
    _write(
        root / "src" / "sim" / "world" / "world.rs",
        "pub fn world() {}\n",
    )
    _write(
        root / "src" / "app" / "frame.rs",
        "pub fn frame() {}\n",
    )
    _write(
        root / "src" / "app" / "frame" / "sub.rs",
        "pub fn sub() {}\n",
    )
    _write(
        root / "src" / "architecture_guards" / "mod.rs",
        "const LAYER_RULES: &[(&str, &[&str])] = &[\n"
        "    (\"sim\", &[\"render\", \"ui\"]),\n"
        "    (\"rules\", &[\"sim\"]),\n"
        "];\n",
    )
    _write(
        root / "src" / "architecture_guards" / "client_layers.rs",
        f"enum Layer {{\n{_LAYER_ENUM_VARIANTS}\n}}\n\n"
        "const CLIENT_LAYERS: &[(&str, Layer)] = &[\n"
        "    (\"app/\", Layer::Leaf),\n"
        "    (\"app/frame.rs\", Layer::Entry),\n"
        "    (\"app/frame/\", Layer::Presentation),\n"
        "];\n\n"
        "const LAYER_PINS: &[(&str, Layer, usize)] = &[\n"
        "    (\"app/frame.rs\", Layer::Input, 2),\n"
        "    (\"app/frame.rs\", Layer::Render, 1),\n"
        "];\n",
    )
    _write(
        root / "src" / "architecture_guards" / "ecs_ownership.rs",
        "const HOT_PARALLEL_ECS_MODULES: &[&str] = &[\n"
        "    \"sim/anim_class/parallel_anim.rs\",\n"
        "];\n"
        "const COLD_FRAME_ORCHESTRATORS: &[(&str, &str)] = &[\n"
        "    (\"sim/world/ice.rs\", \"ice\"),\n"
        "];\n",
    )
    _write(
        root / "src" / "architecture_guards" / "shared_state.rs",
        "const POOL_ENTRY_PINS: &[(&str, usize, &str)] = &[\n"
        "    (\"sim/base/lib.rs\", 1, \"re-exports the parallel module\"),\n"
        "];\n",
    )
    _write(
        root / "docs" / "stats" / "rust-grades.json",
        json.dumps(
            {
                "version": 1,
                "subsystems": {
                    "sim/world": {
                        "score": 88.5,
                        "pillars": {"engine_craft": 90},
                    }
                },
            }
        ),
    )
    _write(
        root / "docs" / "en" / "sample.md",
        "# Sample Guide\n\n"
        "## Coupling\n\n"
        "See `src/rules/rules.rs`, `vera20k-alpha`, and `sim/world`.\n",
    )


def _chmod_tree(root: Path, *, writable: bool) -> None:
    if writable:
        os.chmod(root, 0o755)
    for dirpath, dirnames, filenames in os.walk(root):
        if dirpath != str(root):
            os.chmod(dirpath, 0o755 if writable else 0o555)
        if dirpath == str(root):
            os.chmod(dirpath, 0o755 if writable else 0o555)
        for name in filenames:
            os.chmod(os.path.join(dirpath, name), 0o644 if writable else 0o444)
        del dirnames


def _all_paths(root: Path) -> set[str]:
    return {
        str(p.relative_to(root))
        for p in root.rglob("*")
    }


class GuardAndSnapshotTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "repo"
        self.root.mkdir()
        _build_fixture(self.root)

    def tearDown(self) -> None:
        _chmod_tree(self.root, writable=True)
        self._tmp.cleanup()

    def test_guard_extractors(self) -> None:
        guards = extract_guard_annotations(self.root)
        self.assertEqual(guards.layer_rules["sim"], ("render", "ui"))
        self.assertEqual(guards.client_layer_names, CLIENT_LAYER_FALLBACK)
        # Longest-prefix matching: app/frame.rs is Entry even though app/ also matches.
        self.assertEqual(guards.client_layer_of("src/app/frame.rs"), 0)
        self.assertEqual(guards.client_layer_of("src/app/frame/sub.rs"), 5)
        self.assertEqual(guards.client_layer_of("src/rules/rules.rs"), -1)
        self.assertEqual(guards.layer_pin_count("src/app/frame.rs"), 3)
        self.assertIn("src/sim/anim_class/parallel_anim.rs", guards.hot_parallel_ecs)
        self.assertIn("src/sim/world/ice.rs", guards.cold_frame_orchestrators)
        self.assertEqual(guards.pool_entry_pins.get("src/sim/base/lib.rs"), 1)

    def test_classify_sim_borrow(self) -> None:
        self.assertEqual(classify_sim_borrow("pub fn f(sim: &mut Simulation)"), (True, True))
        self.assertEqual(classify_sim_borrow("pub fn f(sim: &Simulation)"), (True, False))
        self.assertEqual(classify_sim_borrow("pub fn f(sim: &mut crate::sim::Simulation)"), (True, True))
        self.assertEqual(classify_sim_borrow("pub fn f(value: u32)"), (False, False))

    def test_grades_and_docs(self) -> None:
        grades = load_subsystem_grades(self.root)
        self.assertEqual(grades["sim/world"]["overall"], 88.5)
        self.assertEqual(grades["sim/world"]["pillars"], {"engine_craft": 90.0})
        refs = extract_doc_refs(
            self.root,
            crate_names={"vera20k-alpha", "vera20k-beta"},
            sub_names={"sim/world", "rules"},
            rel_paths={"src/rules/rules.rs"},
        )
        self.assertEqual(len(refs), 1)
        doc = refs[0]
        self.assertEqual(doc.rel_path, "docs/en/sample.md")
        self.assertEqual(doc.title, "Sample Guide")
        self.assertEqual(doc.headings, ("Sample Guide", "Coupling"))
        self.assertEqual(doc.crate_names, ("vera20k-alpha",))
        self.assertEqual(doc.subsystem_names, ("rules", "sim/world"))
        self.assertEqual(doc.file_paths, ("src/rules/rules.rs",))

    def test_snapshot_read_only_dense_ids_and_flags(self) -> None:
        before = _all_paths(self.root)
        _chmod_tree(self.root, writable=False)
        try:
            snap = load_repo_snapshot(self.root)
            after = _all_paths(self.root)
        finally:
            _chmod_tree(self.root, writable=True)
        self.assertEqual(before, after, "snapshot must not create or mutate files upstream")
        self.assertFalse(snap.upstream_available)
        self.assertTrue(all(not f.rel_path.endswith("__pycache__") for f in snap.files))

        self.assertEqual(snap.prod_file_count, 8)
        self.assertEqual(snap.test_file_count, 5)
        self.assertEqual(len(snap.files), snap.prod_file_count + snap.test_file_count)
        prod_paths = [f.rel_path for f in snap.files[: snap.prod_file_count]]
        test_paths = [f.rel_path for f in snap.files[snap.prod_file_count :]]
        self.assertEqual(prod_paths, sorted(prod_paths))
        self.assertEqual(test_paths, sorted(test_paths))
        self.assertTrue(all(not f.is_test for f in snap.files[: snap.prod_file_count]))
        self.assertTrue(all(f.is_test for f in snap.files[snap.prod_file_count :]))

        alpha = next(f for f in snap.files if f.rel_path == "crates/alpha/src/lib.rs")
        self.assertEqual(alpha.file_id, next(i for i, f in enumerate(snap.files) if f.rel_path == alpha.rel_path))
        names = {s.name: s for s in alpha.symbols}
        self.assertEqual(names["AlphaTrait"].kind, "trait")
        self.assertTrue(names["resize"].takes_sim_ref)
        self.assertTrue(names["resize"].takes_sim_mut)
        self.assertNotIn("test_only", names)
        self.assertIn("0x006F7CE0", [v[0] for v in alpha.vas])
        self.assertEqual(alpha.sim_scale_lines, (4,))
        self.assertEqual(alpha.fts_tokens.split().count("alpha"), 1)

        frame = next(f for f in snap.files if f.rel_path == "src/app/frame.rs")
        self.assertEqual(frame.client_layer_id, 0)
        self.assertEqual(frame.layer_pin_count, 3)

        sim_foo = next(f for f in snap.files if f.rel_path == "src/sim/foo.rs")
        self.assertIn("sim->render", sim_foo.layer_violations)
        self.assertEqual(sim_foo.domain_id, 0)
        world = next(f for f in snap.files if f.rel_path == "src/sim/world/world.rs")
        self.assertEqual(world.subsystem, "sim/world")

        self.assertEqual(snap.crates["vera20k-alpha"].stratum, 0)
        self.assertEqual(snap.crates["vera20k-beta"].stratum, 1)
        self.assertEqual(snap.crates["vera20k-beta"].transitive_rdeps, 0)
        self.assertEqual(snap.crates["vera20k-alpha"].transitive_rdeps, 1)
        self.assertIn("sim/world", snap.subsystem_titles)

    def test_include_tests_false(self) -> None:
        snap = load_repo_snapshot(self.root, include_tests=False)
        self.assertEqual(snap.test_file_count, 0)
        self.assertTrue(all(not f.is_test for f in snap.files))


if __name__ == "__main__":
    unittest.main()
