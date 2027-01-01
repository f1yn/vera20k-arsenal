# VERA Reveal — Software Topography & HLD Design Map (`docs/`)

**VERA Reveal** (`Mods/tools/vera-reveal/`) is a high-performance, graph-first **Software Topography and High-Level Design (HLD) Atlas** for [YuriPlanet/vera20k](https://github.com/YuriPlanet/vera20k) (the open-source Rust reimplementation of *Command & Conquer: Red Alert 2 — Yuri's Revenge*).

It exists to answer three concrete architectural questions across a 2.3M+ SLOC Rust engine — and turn those answers into both a **60–120 FPS interactive design map** and **grounded Harness Atlas Packets** so planning ideations never stall from blind context:

1. **What depends on what** across **C1 (Domains/Context) → C2 (Crates & Subsystems) → C3 (Rust Modules/Files) → C4 (`pub` Contracts & VAs)**.
2. **The *Why*** behind every dependency: exact imported `pub` symbols and signatures, `pub use` facade re-exports, `&Simulation` / `&mut Simulation` god-object borrows vs narrow ECS/SoA views, and enforced `architecture_guards` boundaries.
3. **The *Where***: exact `rel_path:line` anchors, crate/subsystem ownership, transitive downstream blast radius (`transitive_rdeps`), monoliths, `sim-scale` deviations, `gamemd.exe` VAs, and multi-subsystem **Cut-Plane** surface width metrics.

---

## Document Map

| Document | Scope |
| --- | --- |
| [hld.md](hld.md) | Canonized High-Level Design: 6-operator graph algebra, C1–C4 mixed-resolution frontier, two-renderer performance pipeline (WebGL2 Stratified Topography + off-thread ELK.js Compound Subgraph), BM25 salience search steering wheel, generalized multi-subsystem cut-planes & path tracing, Harness Atlas Packets, `vinext` dual-mode `GraphStore` architecture, and CAD console UX. |
| [contracts.md](contracts.md) | Normalized interfaces and schemas: `reveal-meta.json`, 4-byte-aligned binary layouts (`VERATOP1` CSR graph + `VERABM25` multi-field search index), Web Worker zero-copy RPC protocol, `GraphStore` / `SourceFetcher` ports, `vinext` HTTP Route Handlers (`/api/*`), Harness Atlas Packet format, and configuration contract. |
| [spec-and-invariants.md](spec-and-invariants.md) | Non-negotiable system invariants (`INV-01`–`INV-22`), exact math for all 6 graph operators (frontier projection, BM25 + salience amplification, neighborhood slicing, multi-subsystem cut-planes, shortest/widest `Paths(A ⇝ B)`, diff overlay), deterministic strata layout, 5k-node / 50k-edge performance budgets, vBEM CSS rules, and offline + Browser VL verification protocol. |
| [indexer-and-coupling-plan.md](indexer-and-coupling-plan.md) | Dedicated plan for the read-only Python 3.12 stdlib coupling resolver (`indexer/export_reveal.py`) and local loopback bridge (`indexer/local_bridge.py`): zero-mutation integration with `$VERA20K_ROOT` (`tools/code_index.py`, `.git/vera-index.sqlite`, `src/architecture_guards/`), Rust module-tree & `pub use` facade resolution, guard extraction, and byte-determinism checks. |

---

## Grounding Baseline (Verified Against `$VERA20K_ROOT` `vera20k`)

All sizing, binary layout, resolution, and frame-time budgets in this folder are measured directly against `$VERA20K_ROOT` (`vera20k`, branch `feature/every-vera-answer-workflow`) at commit `ee97882252`:

- **Workspace & Container Scale (C1 / C2):**
  - **6** canonical architectural domains (`Simulation`, `Rules & Assets`, `Presentation & UI`, `Client & App`, `Networking & Platform`, `Foundation & Tooling` via `tools/code_stats.py#SUBSYSTEM_CATALOG`).
  - **57** workspace Cargo crates with **367** direct Cargo dependency edges (`21` under `src/sim/*`, `10` under `src/app/*`).
  - **34** canonical subsystems + **15** strict client layers (`src/architecture_guards/client_layers.rs`).
- **Component & Code Scale (C3 / C4):**
  - **4,304** Rust source files (**2,837** production + **1,467** test; designed to scale smoothly past **5,000+** files).
  - **2,300,613** total SLOC (**1,337,034** prod + **963,579** test) and **96** production monoliths (`>= 2,000` prod SLOC).
  - **35,635** production `pub` symbol definitions (**27,566** unique lowercase names; `48,561` total across all files/visibilities).
  - **33,461** production `gamemd.exe` VA references (**19,635** unique prod VAs; `36,713` total).
  - **46,664** parsed production `use` targets (`30,666 crate::`, `5,395 super::`, `219 self::`, plus `vera20k_*::` cross-crate imports) and **59** `sim-scale deviation` production files.
- **Documentation & Existing Index Scale:**
  - **310** canonical English Markdown pages under `docs/en/` + `docs/stats/rust-grades.json` (`147 KB`).
  - Existing local `.git/vera-index.sqlite` cache is **`37.86 MB`** (denormalized paths + FTS5 B-trees). Normalizing to integer-ID CSR and sorted binary postings collapses the complete VERA Reveal payload (`reveal-meta.json` + `reveal-graph.bin` + `reveal-bm25.bin`) to **`~6–8 MB`**, fitting cleanly in browser Worker RAM and Cloudflare Workers Free static assets (`env.ASSETS`).

---

## Core Design Principles

1. **Graph is everything.** Every feature — C1–C4 drill-down, BM25 salience emphasis, blast-radius analysis, single- or multi-subsystem Cut-Planes, `A ⇝ B` path tracing, and `git diff` overlays — is a pure, composable operator over one canonical attributed multigraph $G = (V, E, H)$. Zero hardcoded subsystem silos.
2. **No hairballs, no live DOM-SVG bottlenecks.** Force-directed layouts obscure architectural direction, and DOM/SVG collapses under 5k nodes. VERA Reveal pairs a **WebGL2 Stratified Macro Topography** (full codebase at 60–120 FPS) with an **off-thread ELK.js + HiDPI Canvas Focused HLD Subgraph** (Mermaid-grade orthogonal compound diagrams + lossless SVG/Mermaid export).
3. **Search is the topographic steering wheel.** Deterministic `< 1 ms` multi-field BM25 amplified by structural centrality highlights load-bearing ridge lines and cross-boundary coupling rivers even on broad queries like `"sim"`. Zero ML/embedding runtime dependencies.
4. **Mixed-resolution Focus + Context.** Architects freely mix collapsed C1/C2 containers with expanded C3 modules and C4 boundary ports in a single diagram, backed by `< 2 ms` dynamic upward edge projection — plus 1-click presets for instant global C1/C2 sweeps.
5. **Strictly read-only upstream isolation.** Lives in `Mods/tools/vera-reveal/`. Never mutates `$VERA20K_ROOT` (`vera20k`), `tools/code_index.py`, `pr-assess`, `export-eva`, or `vera-eva`.
6. **Dual-mode `vinext` parity.** Identical TypeScript runtime and `/api/*` surface serve both live local development (incremental refresh, `git diff` overlay, local `.rs` reads via loopback bridge) and static Cloudflare Workers Free deployments (`env.ASSETS` + commit-pinned GitHub raw reads) as a shareable engineering demonstration.
7. **Deterministic engineering discipline.** Tab-indented formatting via `oxfmt`, linting via `oxlint`, strict TypeScript with TSDoc on all exports, **vBEM** (`vbem.dev`) 4-Part Block CSS contracts, zero import-time side effects, and single-invocation atomic `Makefile` verification gates (`INV-20`–`INV-22`).
