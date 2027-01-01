"""Hermetic tests for the 3-pass Rust module-tree and coupling resolver."""

from __future__ import annotations

from pathlib import Path
import tempfile
import unittest

from indexer import EdgeFlags
from indexer.guards import extract_guard_annotations
from indexer.resolver import expand_nested_use, resolve_coupling_graph
from indexer.snapshot import load_repo_snapshot


def _write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def _crate(root: Path, name: str, deps: list[str] | None = None) -> Path:
    pkg = f"vera20k-{name}"
    dep_lines = "".join(f'{d} = {{ path = "../{d}" }}\n' for d in (deps or []))
    manifest = f'[package]\nname = "{pkg}"\nversion = "0.1.0"\n\n[dependencies]\n{dep_lines}'
    crate_dir = root / "crates" / name
    _write(crate_dir / "Cargo.toml", manifest)
    return crate_dir


def _build_fixture(root: Path) -> None:
    _write(
        root / "Cargo.toml",
        '[package]\nname = "vera20k"\nversion = "0.1.0"\n\n'
        '[workspace]\nmembers = ["crates/alpha", "crates/beta", "crates/gamma", '
        '"crates/consumer", "crates/cyclic"]\n',
    )
    _write(root / "src" / "lib.rs", "pub mod sim;\npub mod render;\n")
    _write(root / "src" / "sim" / "mod.rs", "pub mod foo;\n")
    _write(
        root / "src" / "sim" / "foo.rs",
        "use crate::render::bar::bar;\npub fn foo() { let _ = bar(); }\n",
    )
    _write(root / "src" / "render" / "mod.rs", "pub mod bar;\n")
    _write(root / "src" / "render" / "bar.rs", "pub fn bar() {}\n")
    _write(
        root / "src" / "architecture_guards" / "mod.rs",
        "const LAYER_RULES: &[(&str, &[&str])] = &[\n"
        '    ("sim", &["render", "ui"]),\n'
        "];\n",
    )

    alpha = _crate(root, "alpha")
    _write(alpha / "src" / "lib.rs", "pub fn alpha() {}\n")

    beta = _crate(root, "beta")
    _write(
        beta / "src" / "lib.rs",
        "pub mod inner;\npub mod prelude;\n"
        "pub use crate::inner::Foo;\n"
        "pub use crate::inner::*;\n"
        "pub use crate::prelude::PreludeFoo;\n"
        "pub use crate::prelude::BetaTrait;\n",
    )
    _write(
        beta / "src" / "inner.rs",
        "pub struct Foo;\npub trait BetaTrait {}\n"
        "pub fn boom(sim: &mut Simulation) {}\npub fn plain() {}\n",
    )
    _write(
        beta / "src" / "prelude.rs",
        "pub use crate::inner::Foo as PreludeFoo;\n"
        "pub use crate::inner::BetaTrait;\n",
    )

    gamma = _crate(root, "gamma")
    _write(gamma / "src" / "lib.rs", '#[path = "split/other.rs"]\npub mod other;\n')
    _write(gamma / "src" / "split" / "other.rs", "pub fn thing() {}\n")

    cyclic = _crate(root, "cyclic")
    _write(cyclic / "src" / "lib.rs", "pub mod a;\npub mod b;\n")
    _write(cyclic / "src" / "a.rs", "pub use crate::b::Thing;\n")
    _write(cyclic / "src" / "b.rs", "pub use crate::a::Thing;\n")

    consumer = _crate(root, "consumer")
    _write(
        consumer / "src" / "lib.rs",
        "pub mod local;\npub mod sub;\npub mod extra;\n"
        "use crate::local::LocalThing;\n"
        "use vera20k_alpha::alpha;\n"
        "use vera20k_beta::*;\n"
        "use vera20k_beta::Foo;\n"
        "use vera20k_beta::PreludeFoo;\n"
        "use vera20k_beta::BetaTrait;\n"
        "use vera20k_beta::boom;\n"
        "use vera20k_gamma::other::thing;\n"
        "use vera20k_cyclic::a::Thing;\n",
    )
    _write(
        consumer / "src" / "extra.rs",
        "use vera20k_gamma::split::other::thing;\n",
    )
    _write(
        consumer / "src" / "local.rs",
        "pub struct LocalThing;\npub fn sim_user(sim: &mut Simulation) {}\n",
    )
    _write(
        consumer / "src" / "sub" / "mod.rs",
        "pub mod helper;\n"
        "use super::local::LocalThing;\n"
        "use self::helper::h;\n",
    )
    _write(consumer / "src" / "sub" / "helper.rs", "pub fn h() {}\n")


class ResolverTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "repo"
        self.root.mkdir()
        _build_fixture(self.root)
        self.snapshot = load_repo_snapshot(self.root)
        self.guards = extract_guard_annotations(self.root)
        self.resolution = resolve_coupling_graph(self.root, self.snapshot, self.guards)
        self.rel_to_id = {f.rel_path: f.file_id for f in self.snapshot.files}

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _edges_by_path(self, edges) -> dict[tuple[str, str], object]:
        out = {}
        for edge in edges:
            src = self.snapshot.files[edge.src_file_id].rel_path
            dst = self.snapshot.files[edge.dst_file_id].rel_path
            out[(src, dst)] = edge
        return out

    def test_expand_nested_use(self) -> None:
        self.assertEqual(
            expand_nested_use("crate::a::{b::{X, Y as Z}, c::*}"),
            ["crate::a::b::X", "crate::a::b::Y", "crate::a::c::*"],
        )
        self.assertEqual(
            expand_nested_use("crate::a::{self, b}"),
            ["crate::a", "crate::a::b"],
        )
        self.assertEqual(
            expand_nested_use("vera20k_sim::sim::*"),
            ["vera20k_sim::sim::*"],
        )

    def test_module_tree_path_attribute_and_facade_edges(self) -> None:
        syn = self._edges_by_path(self.resolution.syntactic_edges)
        unw = self._edges_by_path(self.resolution.unwrapped_edges)
        consumer_lib = "crates/consumer/src/lib.rs"
        beta_lib = "crates/beta/src/lib.rs"
        beta_inner = "crates/beta/src/inner.rs"

        foo_syn = syn[(consumer_lib, beta_lib)]
        self.assertTrue(int(foo_syn.flags) & int(EdgeFlags.IS_FACADE_SYNTAX))
        self.assertTrue(int(foo_syn.flags) & int(EdgeFlags.CROSSES_CRATE))

        foo_unw = unw[(consumer_lib, beta_inner)]
        self.assertTrue(int(foo_unw.flags) & int(EdgeFlags.IS_FACADE_UNWRAPPED))
        foo_symbol_ids = {
            s.symbol_id for s in self.snapshot.files[self.rel_to_id[beta_inner]].symbols if s.name == "Foo"
        }
        self.assertTrue(foo_symbol_ids)
        self.assertTrue(foo_symbol_ids.intersection(foo_unw.symbol_ids))

        boom_unw = unw[(consumer_lib, beta_inner)]
        self.assertTrue(int(boom_unw.flags) & int(EdgeFlags.USES_SIM_MUT_SYMBOL))
        self.assertTrue(int(boom_unw.flags) & int(EdgeFlags.IMPORTS_TRAIT))

        glob_syn = syn[(consumer_lib, beta_lib)]
        self.assertTrue(int(glob_syn.flags) & int(EdgeFlags.IS_GLOB_IMPORT))

        # #[path = "split/other.rs"] module resolves through the module tree.
        gamma_edge = unw[(consumer_lib, "crates/gamma/src/split/other.rs")]
        self.assertFalse(int(gamma_edge.flags) & int(EdgeFlags.IS_APPROX_MATCH))

        # Conservative fallback emits IS_APPROX_MATCH for the same edge.
        approx_edge = syn[("crates/consumer/src/extra.rs", "crates/gamma/src/split/other.rs")]
        self.assertTrue(int(approx_edge.flags) & int(EdgeFlags.IS_APPROX_MATCH))

    def test_super_self_and_layer_violation_flags(self) -> None:
        syn = self._edges_by_path(self.resolution.syntactic_edges)
        unw = self._edges_by_path(self.resolution.unwrapped_edges)
        sub_mod = "crates/consumer/src/sub/mod.rs"
        local = "crates/consumer/src/local.rs"
        helper = "crates/consumer/src/sub/helper.rs"
        self.assertIn((sub_mod, local), unw)
        self.assertIn((sub_mod, helper), syn)
        self.assertIn((sub_mod, helper), unw)
        layer_edge = unw[("src/sim/foo.rs", "src/render/bar.rs")]
        self.assertTrue(int(layer_edge.flags) & int(EdgeFlags.IS_LAYER_VIOLATION))

    def test_cycle_protection_and_resolution_rate(self) -> None:
        self.assertGreater(self.resolution.total_workspace_uses, 0)
        self.assertGreater(self.resolution.exact_resolved, 0)
        self.assertLess(self.resolution.exact_resolved, self.resolution.total_workspace_uses)
        self.assertGreater(self.resolution.resolution_rate, 0.5)
        self.assertLess(self.resolution.resolution_rate, 1.0)
        self.assertIn(self.rel_to_id["crates/beta/src/lib.rs"], self.resolution.facade_files)


if __name__ == "__main__":
    unittest.main()
