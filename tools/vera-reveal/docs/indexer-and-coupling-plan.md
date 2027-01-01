# VERA Reveal — Read-Only Indexer & Coupling Resolution Plan

This document specifies how `Mods/tools/vera-reveal/indexer/` extracts the full multi-scale topography, resolved module-to-module coupling edges, `pub use` facade chains, architecture guards, and `VERATOP1` / `VERABM25` binary artifacts from `$VERA20K_ROOT` (`vera20k`) **with zero mutations to the parent repository**.

---

## 1. Strict Upstream Isolation Boundary

- **Location:** `Mods/tools/vera-reveal/indexer/` (one concern per module, Python 3.12+ stdlib only, zero pip dependencies):
  - `__init__.py` — `REVEAL_SCHEMA_VERSION = 1`, `VERATOP1`/`VERABM25` magics, `NodeGuardFlags` & `EdgeFlags` (`IntFlag`).
  - `guards.py` — read-only extractors for `CLIENT_LAYERS`/`LAYER_PINS`, `HOT_PARALLEL_ECS_MODULES`, `COLD_FRAME_ORCHESTRATORS`, `POOL_ENTRY_PINS`, `&Simulation`/`&mut Simulation` borrows, `rust-grades.json`, and `docs/en/**/*.md` references.
  - `snapshot.py` — read-only `code_index` / SQLite (`mode=ro`) loader with in-memory mtime overlay and prod-first dense `file_id` assignment.
  - `resolver.py` — recursive nested `use` expander and 3-pass module-tree + `#[path]` + `pub use` facade coupling resolver.
  - `strata.py` — deterministic topological stratum & nested domain/crate band coordinate solver.
  - `binary_pack.py` — 4-byte-aligned little-endian `VERATOP1` / `VERABM25` packers and atomic temp+rename writer (`write_bytes_atomic`).
  - `export_reveal.py` — CLI & `export_reveal_bundle()` entrypoint.
  - `local_bridge.py` — loopback-only (`127.0.0.1`) fail-closed dev HTTP sidecar.
  - `tests/` — hermetic `unittest` suites: `test_guards_and_snapshot.py`, `test_resolver.py`, `test_export_reveal.py`, `test_local_bridge.py`.
- **Read-Only Contract (`INV-01`):**
  - Imports `tools.code_index`, `tools.code_stats`, and `tools.group_tests` read-only by adding `VERA20K_ROOT` to `sys.path`.
  - Opens `VERA20K_ROOT/.git/vera-index.sqlite` strictly via URI `file:<path>?mode=ro&immutable=0` (read-only SQLite connection; never writes WAL/journal/schema changes to `vera20k`'s cache!).
  - If `.git/vera-index.sqlite` is absent or stale (file mtime/size differs from disk), overlays only changed files in an in-memory copy — leaving `vera20k`'s `.git/` directory completely untouched.
  - Never modifies `$VERA20K_ROOT/tools/code_index.py`, `pr-assess`, `export-eva`, or `vera-eva`.

---

## 2. Exact Rust Module-Tree & Coupling Resolver

`code_index.py` already parses all **46,664** production `use` targets (`30,666 crate::`, `5,395 super::`, `219 self::`, plus `vera20k_*::`). Simply matching raw path stems cannot accurately link `crate::...` or `super::...` imports across 57 crates. `export_reveal.py` adds a deterministic 3-pass resolver:

### Pass 1 — Per-Crate Logical Module Tree Construction
For each of the 57 workspace crates (entry root from `Cargo.toml` `[lib] path`, `[[bin]] path`, and `group_tests.py`):
1. Map crate lib name (hyphens → underscores, e.g. `vera20k-sim-world` → `vera20k_sim_world`) to its root `file_id`.
2. Recursively walk module declarations in stripped production source (`_strip_comments_and_strings` + `_partition_inline_test_blocks` reused from `code_index.py`):
   - `mod foo;` → resolves `foo.rs` or `foo/mod.rs` relative to current file's directory (following Rust 2018+ module file rules).
   - `#[path = "..."] mod foo;` → resolves explicit relative path (critical for VERA20K's split crates like `src/app/*_layer/lib.rs`, `src/sim/*_crate/lib.rs`, and `src/core_lib.rs`!).
   - Inline `mod foo { ... }` → registers logical namespace prefix pointing to the enclosing `file_id`.
3. Output two lookup tables:
   - `crate_mod_to_file[(crate_ident, logical_mod_path)] -> file_id`
   - `file_to_logical_mod[file_id] -> (crate_ident, logical_mod_path)`

### Pass 2 — `pub use` Facade Re-Export Table
Scan stripped production code for `pub use <path>;` (and `pub(crate) use`):
- Record `reexport[(owner_file_id, exported_name)] -> (target_crate_ident, target_path, is_glob)`.
- Specifically captures VERA20K's major facade crates (`vera20k-core/src/core_lib.rs`, `vera20k-sim/src/sim/lib.rs`, `src/lib.rs`, and `mod.rs` barrels) so Pass 3 can follow re-export chains up to `MAX_REEXPORT_DEPTH = 6` (cycle-guarded).

### Pass 3 — Import Resolution & Dual Edge Emission (Syntactic vs Facade-Unwrapped)
For every production (and optionally test) file `src_file_id` and every expanded `use` path (handling nested braces like `use crate::foo::{bar::{A, B}, C as D};` cleanly — improving on single-level brace splitting):

1. **Normalize root:**
   - `crate::...` → `(src_crate_ident, rest)`
   - `super::...` → climb `file_to_logical_mod[src_file_id]` one segment per `super::`
   - `self::...` → append to `file_to_logical_mod[src_file_id]`
   - `vera20k_<x>::...` → `(vera20k_<x>, rest)` (only workspace crates; external crates like `std`, `serde`, `winit`, `rayon` are ignored as workspace edges and optionally counted as external-dep metadata)
2. **Longest-prefix module resolution:**
   - Walk prefixes of `(target_crate, segments)` from longest to shortest against `crate_mod_to_file` to find the syntactic `dst_file_id` and remaining `leaf_item` (`*` sets `IS_GLOB_IMPORT`).
   - Match `leaf_item` against `symbols` defined in `dst_file_id` to attach exact `symbol_id`s.
3. **Facade Unwrapping:**
   - If `(dst_file_id, leaf_item)` hits the Pass 2 re-export table (or a `pub use <other_crate>::*` barrel), follow the re-export chain to `origin_file_id` and `origin_symbol_id`.
   - Emit:
     - **Syntactic edge** `(src_file_id → dst_file_id)` tagged `IS_FACADE_SYNTAX` (when a re-export was traversed).
     - **Unwrapped edge** `(src_file_id → origin_file_id)` tagged `IS_FACADE_UNWRAPPED`.
4. **Fallback & Accuracy Telemetry:**
   - Any workspace `use` that fails exact module-tree resolution (e.g. macro-generated `mod` or `include!`) attempts conservative stem resolution within the target crate and sets `IS_APPROX_MATCH`.
   - Record exact `meta.resolution_rate = exact_resolved / total_workspace_uses` in `reveal-meta.json` (target **`>= 0.90`** on live VERA20K).

---

## 3. Architecture Guard, Seam & Doc Enrichment Extractors

All guard extractors read `VERA20K_ROOT/src/architecture_guards/` live using deterministic regex/AST-light parsers (zero Rust toolchain invocation required):

| Source File in `$VERA20K_ROOT` | Extracted Signals | Attached To |
| --- | --- | --- |
| `src/architecture_guards/mod.rs` | `LAYER_RULES` matrix, `FROZEN_EXCEPTIONS`, pinned frame adapters, raw INI walk pins | `meta.layer_rules`, `NodeGuardFlags.HAS_LAYER_VIOLATION`, `EdgeFlags.IS_LAYER_VIOLATION` |
| `src/architecture_guards/client_layers.rs` | `Layer` enum (15 tiers), `CLIENT_LAYERS` longest-prefix mapping, `LAYER_PINS` per-file upward pin counts | `file.clientLayerId`, `file.layerPinCount`, `NodeGuardFlags.HAS_LAYER_PIN_DEBT`, `EdgeFlags.IS_LAYER_PIN_DEBT` |
| `src/architecture_guards/ecs_ownership.rs` | `HOT_PARALLEL_ECS_MODULES`, `COLD_FRAME_ORCHESTRATORS` | `NodeGuardFlags.IS_HOT_PARALLEL_ECS`, `IS_COLD_ORCHESTRATOR`, `EdgeFlags.CROSSES_ECS_HOT` |
| `src/architecture_guards/shared_state.rs` | `POOL_ENTRY_PINS` | `NodeGuardFlags.IS_POOL_ENTRY_PIN` |
| `symbols` table (`sig` column) | `pub trait` definitions; `pub fn` parameters matching `&\s*(?:mut\s+)?(?:[a-z_]+::)*Simulation\b` | `symbol.kind_and_flags`, `file.simMutFnCount`, `NodeGuardFlags.TAKES_SIM_MUT`, `EdgeFlags.USES_SIM_MUT_SYMBOL` |
| `docs/stats/rust-grades.json` | Per-subsystem engineering health grade & 5 pillar scores | `subsystems[].grade` |
| `docs/en/**/*.md` | Doc title, headings (`#..###`), and explicit citations of `src/...`, crate names, or `pub` symbols | `meta.docs[]`, `file.docIds`, `VERABM25` `DOC` field postings |

---

## 4. Local Loopback Bridge (`indexer/local_bridge.py`)

A ~150-line Python 3.12 stdlib `ThreadingHTTPServer` bound strictly to `127.0.0.1` (default port `9742`, auto-started alongside `vinext dev` via `npm run dev`):

- **Endpoints:**
  - `GET /health` → `{ ok, commit_sha, dirty }`
  - `GET /bundle/{meta|graph|bm25}` → serves cached VERA Reveal bundle from `Mods/tools/vera-reveal/.cache/reveal/` (building automatically on first boot if absent)
  - `POST /refresh` → runs incremental `export_reveal.py` (`< 1.5 s` warm) and atomically swaps cached files
  - `GET /source?path=&line=&radius=` → validates `path` against `reveal-meta.json#files` allowlist, reads directly from `VERA20K_ROOT/<path>` (capped at 64 KiB)
  - `GET /diff?base=HEAD` → runs `git -C VERA20K_ROOT diff --name-only` + `code_index.assess_changes(..., use_cache=False)` read-only and returns changed `file_id`s + risk tier + alerts
- **Security Invariants (`INV-12`):**
  - Refuses any non-loopback bind address.
  - Requires `X-Vera-Reveal-Token: <ephemeral_token>` generated at `npm run dev` startup (never exposed to browser JS — only used server-to-server by `vinext`'s `LocalRepoGraphStore`).
  - Rejects all path traversal (`..`, symlinks escaping `VERA20K_ROOT`, unindexed paths).

---

## 5. Build, Verification & Static Deploy Flow (Atomic Non-Chained Targets)

All multi-step verification runs through single atomic `Makefile` targets (`INV-22`, zero `&&` chaining):

```sh
# 1. Generate deterministic static bundle from $VERA20K_ROOT (read-only)
make -C tools/vera-reveal export-local

# 2. Local live-repo development (starts local_bridge.py + vinext dev via scripts/dev-local.mjs)
npm --prefix tools/vera-reveal run dev

# 3. Full offline gate (Python unittest, oxfmt --check, oxlint, tsc, vitest, vinext build, wrangler dry-run)
make -C tools/vera-reveal check-all

# 4. Optional hosted showcase deploy to Cloudflare Workers Free
make -C tools/vera-reveal deploy
```
