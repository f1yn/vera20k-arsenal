# VERA Reveal — Behavioral Specification, Graph Algebra & Hard Invariants

This document specifies the **non-negotiable invariants (`INV-01`–`INV-22`)**, the **exact mathematical definitions of all 6 graph operators**, the **deterministic strata coordinate algorithm**, the **rendering/memory/latency budgets** (5,000+ nodes / 50,000+ edges), and the **offline & Browser VL verification protocol**.

---

## 1. Hard Invariants

Every implementation, refactor, or CI gate MUST preserve the following invariants without exception:

| ID | Invariant | Verification Method |
| --- | --- | --- |
| **INV-01** | **Zero upstream mutation.** VERA Reveal (`Mods/tools/vera-reveal/`) MUST NEVER modify files inside `$VERA20K_ROOT` (`vera20k`), `$VERA20K_ROOT/tools/code_index.py`, `pr-assess`, `export-eva`, or `vera-eva`. Even `indexer/export_reveal.py` opens `.git/vera-index.sqlite` in **read-only mode** (`mode=ro`, or `--no-cache` in-memory scan when absent). | Unit test running `export_reveal.py` against a read-only (`chmod -R a-w`) fixture repo and asserting zero mutations. |
| **INV-02** | **Graph-first generality (zero subsystem silos).** All 6 graph operators ($\Pi_F$, $\sigma$, $N_{\pm k}$, $\partial$, $\text{Paths}$, $\Delta$) MUST operate solely on generic graph IDs, hierarchy pointers, and bitmask attributes — never branching on hardcoded crate/subsystem names. | Static audit + unit tests exercising cut-planes & path traces across arbitrary synthetic and multi-subsystem graphs. |
| **INV-03** | **Byte-deterministic exports.** Running `export_reveal.py` twice on the same commit with the same `--generated-utc` MUST emit byte-identical `reveal-meta.json`, `reveal-graph.bin`, and `reveal-bm25.bin`. | Determinism test hashing all 3 output files across repeated runs. |
| **INV-04** | **Zero-DOM live viewport.** Neither View A (Macro Topography) nor View B (Focused HLD Subgraph) may mount per-node or per-edge DOM/SVG elements during live interaction. Live rendering uses WebGL2 / HiDPI Canvas exclusively; SVG/Mermaid are generated on demand for export only. | Code review + DOM node count assertion (`< 250` DOM nodes total while rendering 5,000 graph nodes). |
| **INV-05** | **Hard 60 FPS frame budget at 5k/50k scale.** View A pan/zoom/hover/salience-update MUST stay `<= 8 ms/frame` (target `< 4 ms`) on a 5,000-node / 50,000-edge synthetic stress graph; View B pan/zoom MUST stay `<= 4 ms/frame` at 400 visible compound nodes. | Automated browser/headless perf benchmark on 5k/50k fixture. |
| **INV-06** | **Off-thread heavy work.** CSR binary parsing, frontier projection, BM25 salience scoring, cut-plane solving, path tracing, and ELK.js layout MUST run strictly inside the dedicated Web Worker — never blocking the UI main thread. | Architecture check verifying zero ELK/CSR imports in UI main-thread bundle. |
| **INV-07** | **Zero-ML deterministic search.** Search uses pure multi-field BM25 + deterministic centrality amplification (`< 1 ms` per query). Zero runtime LLM calls and zero vector embedding dependencies. | Dependency audit + deterministic query snapshot tests (tie-break by `(-salience, file_id)`). |
| **INV-08** | **Explicit edge provenance & confidence.** Every edge in `VERATOP1` MUST explicitly tag whether it is exact-resolved, `IS_GLOB_IMPORT`, `IS_APPROX_MATCH`, `IS_FACADE_SYNTAX`, or `IS_FACADE_UNWRAPPED`. The UI and Harness Atlas Packets MUST surface heuristic/glob edges distinctly from exact symbol edges. | Indexer round-trip test verifying bitmask fidelity on glob, facade, and exact imports. |
| **INV-09** | **Exact upward projection conservation.** In $\Pi_F(G)$, every C3→C3 edge $(u, v)$ with $\text{vis}(u) \neq \text{vis}(v)$ MUST contribute to exactly one projected bundle edge $(\text{vis}(u), \text{vis}(v))$, and every flag bit on the bundle MUST equal the bitwise OR of its constituent raw edges. | Property test checking edge-count & bitmask conservation across random mixed C1/C2/C3 frontiers. |
| **INV-10** | **Production-clean default, instant test inclusion.** Production files occupy dense `file_id ∈ [0, P)` and test files occupy `[P, N)`. When `includeTests === false` (default), all 6 operators ignore `file_id >= P` in `O(1)` range checks so test fixtures never distort production coupling. | Unit test asserting identical production cut-planes whether test files are present in the bundle or omitted. |
| **INV-11** | **No force-directed hairballs.** View A coordinates MUST be strictly deterministic from topological strata + nested containment bands. Identical graph inputs produce identical coordinates across reloads and platforms. | Coordinate determinism test across runs. |
| **INV-12** | **Strict path allowlist & loopback security.** `/api/source` MUST reject `..`, leading `/`, backslashes, or any path absent from `reveal-meta.json#files` (hard cap `65,536` bytes/file). `local_bridge.py` MUST bind strictly to `127.0.0.1`, reject non-loopback `Host`/`Origin`, and require the per-session `VERA_REVEAL_BRIDGE_TOKEN`. | Security unit tests on traversal attempts, unindexed paths, bad origins, and missing tokens. |
| **INV-13** | **Commit-pinned static source reads.** `StaticAssetGraphStore` MUST fetch C4 source excerpts pinned to the exact 40-char `reveal-meta.json#meta.commit_sha` (never floating `main`), guaranteeing line numbers match `VERATOP1` symbol/VA tables. | Unit test inspecting constructed raw GitHub URLs. |
| **INV-14** | **Web-standard `vinext` Worker bundle.** Server route handlers under `app/api/` MUST NOT import Node-only modules (`fs`, `child_process`, `sqlite3`, `path`). Local repo access flows strictly through `LocalRepoGraphStore` → loopback HTTP bridge. | Static bundle check (`wrangler deploy --dry-run` / `workerd` compatibility check). |
| **INV-15** | **Cloudflare Workers Free asset & RAM discipline.** Total static bundle under `assets/reveal/` MUST stay `< 12 MB` (largest file `< 8 MB`, far under 25 MiB limit) and static API route CPU MUST stay `< 5 ms/request`. | Build check asserting asset sizes + route micro-benchmark. |
| **INV-16** | **Bounded, valid Harness Atlas Packets.** Exported packets MUST obey `max_chars`, emit syntactically valid Mermaid (quoted labels, no raw HTML tags), and cite only indexed `rel_path:line` anchors and symbols. | Automated packet validator + Mermaid syntax check in tests. |
| **INV-17** | **Header & cross-file integrity fail-fast.** On load, the Worker MUST validate `VERATOP1` and `VERABM25` magic bytes, `schema_version === 1`, 4-byte alignment, and `header.node_count === meta.files.length`, failing loudly on mismatch. | Corrupted/mismatched fixture tests. |
| **INV-18** | **Clean i18n surface.** All user-facing console chrome strings route through a typed i18n dictionary (`en`, `zh-CN`) with zero hardcoded scattered UI prose; code identifiers, paths, and Mermaid exports stay canonical ASCII/UTF-8. | TypeScript exhaustiveness test asserting `zh-CN` covers 100% of `en` keys. |
| **INV-19** | **Browser VL visual & runtime verification gate (Phases 3–5).** No UI, WebGL2, or Canvas rendering phase is marked complete on text-only checks alone. Every rendering phase MUST pass live click-through + screenshot Vision-Language (VL) inspection in the Antigravity browser tool against real `$VERA20K_ROOT` VERA20K data (0 console/WebGL errors, DOM count `< 300`, verified visual legibility, contrast, and zero label clipping). | Antigravity browser tool session (never delegated to text-only workers) recording screenshots + console/FPS evidence. |
| **INV-20** | **Strict colocated vBEM (`vbem.dev`) 4-Part Block SCSS architecture.** Only `src/styles/tokens.scss` is global. Every component colocates its own `<Name>.scss` beside `<Name>.tsx`, compiled by `sass` to flat `0-1-0` single-class selectors (`.reveal-<block>`, `&__<element>`, `&--<modifier>`), enforcing the exact 4-part order (`1. Variance Properties` → `2. Static Properties` → `3. Property Set` → `4. Elements, Delegation & Modifiers`), parent-to-child `--*` delegation, zero dead variance vars, zero `&.class` doubling, and zero deep descendant overrides. | Automated repo-wide vBEM lint test (`tests/vbem-lint.test.ts`) scanning all component `.scss` files + colocation audit. |
| **INV-21** | **Formatting (`oxfmt` tabs), linting (`oxlint`), strict TS + TSDoc, factory composition & zero import-time side effects.** All TS/CSS/JSON formatting MUST pass `oxfmt --check .` with tabs (`"useTabs": true`); linting MUST pass `oxlint .`; exported TS declarations & interface members MUST carry TSDoc (`/** */`); factories/closures are preferred over class hierarchies; generated artifacts use atomic temp+rename writes; importing any Python or TS module MUST trigger zero network calls, file mutations, timers, sockets, watchers, or process spawns. | `oxfmt --check .`, `oxlint .`, `tsc --noEmit`, and import-safety tests. |
| **INV-22** | **Atomic non-chained verification gates (`Makefile`).** Every multi-step build, lint, format, or test check MUST be encapsulated in `tools/vera-reveal/Makefile` so harnesses execute a single atomic command (`make -C tools/vera-reveal <target>`) with zero shell chaining (`&&`, `;`, `||`) or directory shifts (`cd`). | Static audit of `.pi/plans/*.md` assertions + `make -C tools/vera-reveal check-all`. |

---

## 2. Exact Specification of the 6 Graph Operators

### 2.1 Operator 1 — Mixed-Resolution Frontier Projection ($\Pi_F(G)$)

Given `FrontierSpec` (`c2Lens ∈ {crates, subsystems}`, `expandedC1`, `expandedC2`, optional `isolatedNodeIds`, `includeTests`) and active CSR (`syntactic` or `unwrapped`):

1. **Ancestor Resolution $\text{vis}(f)$ for each active file $f \in [0, N_{\text{active}})$:**
   - Let $d = \text{domain}(f)$ (C1) and $c = \text{container}(f, \text{c2Lens})$ (C2).
   - If $d \notin \text{expandedC1}$ → $\text{vis}(f) = \text{C1}(d)$.
   - Else if $c \notin \text{expandedC2}$ → $\text{vis}(f) = \text{C2}(c)$.
   - Else → $\text{vis}(f) = \text{C3}(f)$.
2. **Edge Folding:**
   - Iterate every active edge $e = (u \to v)$:
     - Let $A = \text{vis}(u)$, $B = \text{vis}(v)$.
     - If $A = B$, skip (encapsulated internal edge).
     - Accumulate into bundle key $(A, B)$:
       - `rawEdgeCount += 1`
       - `flags |= edgeFlags[e]`
       - Add `edgeSymIds[e]` into a bounded unique symbol set (tracking exact `uniqueSymbolCount` + top-K symbol IDs for hover badges).
3. **Optional Isolation Filter:** If `isolatedNodeIds` is set, retain only nodes in $N_{\pm k}(\text{isolatedNodeIds})$ and edges whose endpoints both survive.
4. **Determinism:** Sort projected nodes by `(level, id)` and projected bundles by `(srcKey, dstKey)`.

---

### 2.2 Operator 2 — Multi-Field BM25 + Structural Salience Field ($\sigma(q, G)$)

#### Query Parsing
1. Extract structured facets first (`crate:<x>`, `sub:<x>`, `domain:<x>`, `guard:<flag>`, `has:va`, `kind:<symkind>`), building a boolean candidate mask `M[file_id]`.
2. Remaining free-text tokens are split identically to `tools/code_index.py::_split_ident_tokens` (preserving hex VAs `0x00[4-8][0-9a-f]{5}` verbatim), deduplicated, capped at **8** query terms.

#### Multi-Field BM25 Scoring
For each query term $t$:
- Binary-search `VERABM25` dictionary for exact match (`matchWeight = 1.0`) and up to `32` prefix extensions (`matchWeight = 0.65`).
- For each posting `(file_id, field_mask, tf_bucket)` passing mask `M`:
  - Field boost:
    $$w_{\text{field}} = \max\bigl(6.0\cdot\mathbf{1}_{\text{VA}},\; 4.5\cdot\mathbf{1}_{\text{SYM}},\; 3.0\cdot\mathbf{1}_{\text{PATH}},\; 1.5\cdot\mathbf{1}_{\text{FTS}},\; 1.2\cdot\mathbf{1}_{\text{DOC}}\bigr)$$
  - IDF: $\text{idf}(t) = \ln\!\bigl(1 + \frac{N_{\text{active}} - \text{df}(t) + 0.5}{\text{df}(t) + 0.5}\bigr)$.
  - BM25 contribution: $\text{bm25}(f) \mathrel{+}= \text{matchWeight} \cdot w_{\text{field}} \cdot \text{idf}(t) \cdot \frac{\text{tf} \cdot (k_1 + 1)}{\text{tf} + k_1 (1 - b + b \cdot dl_f / \overline{dl})}$ with $k_1 = 1.2, b = 0.35$.

#### Structural Salience Amplification (Highlighting What Matters)
Normalize $\text{bm25}_{\text{norm}}(f) = \text{bm25}(f) / (\text{bm25}(f) + 8.0)$ (or `1.0` if query contains only facet filters and no free text). Then apply precomputed structural scalars from `VERABM25#off_centrality`:

$$\text{salience}_{\text{raw}}(f) = \text{bm25}_{\text{norm}}(f) \times \Bigl(1 + 0.35 \cdot \text{fanInNorm}(f) + 0.40 \cdot \text{transRdepsNorm}(f) + 0.25 \cdot \text{boundaryScore}(f) + 0.20 \cdot \text{seamBoost}(f)\Bigr)$$

Normalize across non-zero hits to `salience[f] ∈ [0, 1]` (written into a `Float32Array(N)` transferred to WebGL2).
- **Container Rollup:** For any collapsed C1/C2 node $C$, `containerSalience(C) = max_{f ∈ C} salience[f]` and `containerHits(C) = count_{f ∈ C}(salience[f] > 0)`.
- **Edge Emphasis:** An edge $(u \to v)$ is classified as:
  - `HIT_INTERNAL` (`salience[u] > 0 && salience[v] > 0`) — bright spine
  - `HIT_BOUNDARY` (`(salience[u] > 0) !== (salience[v] > 0)`) — highlighted coupling river entering/exiting the query scope
  - `CONTEXT` (both `0`) — dimmed to 8–12% alpha

---

### 2.3 Operator 3 — Neighborhood Slice ($N_{\pm k}(S)$)

Given seed node set $S$ (expanded to underlying C3 file IDs, or evaluated at the active frontier $F$) and hop bounds `(up <= 3, down <= 3)`:
- Upstream BFS over **Reverse CSR** up to `up` hops.
- Downstream BFS over **Forward CSR** up to `down` hops.
- Returns induced subgraph + per-node hop distance `dist(v) ∈ [-up .. +down]` for layered coloring and blast-radius counting.

---

### 2.4 Operator 4 — Generalized Multi-Subsystem Cut-Plane ($\partial(S_1, \dots, S_m)$)

Given $m \ge 1$ disjoint user-selected partitions $S_1, \dots, S_m \subseteq V$ (each partition composed of any mix of C1 domains, C2 crates/subsystems, or C3 files) and optional `prunedSymbolIds`:

- Let $\text{part}(f) \in \{1..m\}$ if $f \in S_i$, else $0$ (Exterior $\bar{S}$).
- Scan all active edges $e = (u \to v)$ where $\text{part}(u) \neq \text{part}(v)$:
  - Exclude any imported symbols present in `prunedSymbolIds`; if an edge's entire symbol list is pruned (and it is not an unresolved glob), mark it virtually severed for What-If surface-width comparison.
  - Record directed crossings into:
    - **Single-Cut Summary** (when $m = 1$): `Ingress` ($0 \to 1$) and `Egress` ($1 \to 0$), separating Egress targets into *Foundation Vocabulary* (`stratum === 0` or `vera20k-values` / `vera20k-util` / `*-abi`) vs *Stateful Coupling*.
    - **Multi-Cut Pairwise Matrix** (when $m \ge 2$): $m \times m$ directed coupling table `(S_i → S_j)` + exterior column `(0 ↔ S_i)` reporting `(fileCrossings, uniquePubSymbols, simMutCount, layerPinCount, violationCount)`.
- **Leak Ranking & Surface Width Score:**
  - Group crossing edges by target `symbol_id` and rank bottlenecks by:
    $$\text{LeakWeight}(\text{sym}) = \text{externalCallerFiles}(\text{sym}) \times \bigl(1 + 2\cdot\mathbf{1}_{\text{simMut}} + 1.5\cdot\mathbf{1}_{\text{layerPin}} + 3\cdot\mathbf{1}_{\text{layerViolation}}\bigr)$$
  - Surface Width Summary: `{ ingressFiles, ingressSymbols, egressCrates, egressSymbols, simMutEntryPoints, layerPinDebt, layerViolations, virtualReductionPct }`.

---

### 2.5 Operator 5 — Why-Path Tracer ($\text{Paths}(A \leadsto B)$)

Given source set $A$ and target set $B$ (single C2/C3 node or container):
1. **Shortest Paths:** BFS from $A$ on Forward CSR (and reverse BFS from $B$ on Reverse CSR) to extract the shortest-path DAG (`minHops <= maxHops`, default `maxHops = 6`) in $O(V + E)$.
2. **Widest / Bottleneck Paths:** Modified Dijkstra/max-min capacity search maximizing bottleneck edge weight (`uniquePubSymbols`) to surface the *heaviest* coupling chain (often more informative than the shortest hop chain).
3. Emit up to `maxPaths` (default `8`) distinct simple paths, annotating every hop $(u_i \to u_{i+1})$ with its top crossing `pub` symbols and edge flags.

---

### 2.6 Operator 6 — Working-Tree Diff Overlay ($\Delta(\text{changed})$)

In local mode, `/api/diff` supplies changed Rust paths (and optional `pr-assess` alerts). The Worker maps paths to `file_id`s, computes 1-hop reverse-importers + transitive downstream crates via Reverse CSR, and projects a red/amber blast-radius overlay directly onto both View A and View B.

---

## 3. Deterministic Stratified Topography Coordinates (View A)

Computed once at index time (`VERATOP1#off_strata`) so View A opens instantaneously with zero layout jitter:

1. **Crate Topological Stratum (`stratum ∈ [0..L]`):**
   - Compute longest path from zero-dep leaves in the 57-crate Cargo DAG (`vera20k-util`, `vera20k-values`, `vera20k-sim-storage`, `vera20k-sim-tracks` at stratum `0`; `vera20k` root at top stratum).
   - Within `vera20k` client crates, refine horizontal sub-rank using `CLIENT_LAYERS` (15 tiers from `I18n`/`Audio`/`Ui`/`Render` → `Leaf` → `Match` → ... → `Entry`).
2. **Domain & Container Vertical Banding (`Y`):**
   - Order the 6 C1 domains deterministically by median stratum & coupling affinity to minimize cross-band arc length.
   - Within each `(stratum, domain)` cell, pack C2 crates/subsystems as contiguous rectangular sub-bands sized proportionally to $\sum \log_2(8 + \text{prod\_sloc})$.
   - Within each C2 sub-band, place C3 files deterministically on a Hilbert / Morton or sorted-SLOC grid so monoliths and high-fan-in hubs occupy predictable landmarks.
3. **Edge Bundling in WebGL2:**
   - Control points of quadratic/cubic arcs route through container centroids (`C2_src → midpoint_arc → C2_dst`) with gentle curvature proportional to stratum distance — keeping 50,000 arcs legible without hairball crossing noise.

---

## 4. Performance & Resource Budgets

| Metric | Hard Ceiling | Target | Measurement Condition |
| --- | :---: | :---: | --- |
| Indexer build (cold / warm) | `< 6.0 s` / `< 2.5 s` | `< 3.0 s` / `< 1.5 s` | Live `$VERA20K_ROOT` (`4,304` files, `ee97882252`) |
| Static bundle total size | `< 12 MB` | `~6–8 MB` | `reveal-meta.json` + `VERATOP1` + `VERABM25` |
| Worker binary parse & init | `< 60 ms` | `< 30 ms` | Zero-copy `TypedArray` view init |
| $\Pi_F(G)$ frontier projection | `< 5 ms` | `< 2 ms` | 5,000 nodes, 50,000 edges |
| $\sigma(q, G)$ BM25 + salience | `< 3 ms` | `< 1 ms` | Broad query (`"sim"`) + specific symbol |
| $\partial(S_1, \dots, S_m)$ cut-plane | `< 10 ms` | `< 4 ms` | Multi-subsystem 4-way partition |
| ELK.js View B layout (Worker) | `< 400 ms` | `20–180 ms` | 50–300 visible compound nodes |
| View A WebGL2 frame time | `<= 8 ms` (120Hz: `8.3ms`) | `< 4 ms` | 5,000 nodes + 50,000 arcs pan/zoom |
| View B Canvas frame time | `<= 4 ms` | `< 2 ms` | 400 compound nodes + C4 ports pan/zoom |
| Live DOM node count | `< 300` | `< 180` | Entire console shell while graph active |

---

## 5. Offline Verification & Stress-Benchmark Protocol

Before any phase is marked complete, the automated test suite MUST pass completely offline:

1. **Indexer Correctness & Determinism (`unittest`):**
   - Synthetic multi-crate Rust fixture covering `crate::`, `super::`, `self::`, `#[path = "..."]`, `pub use` facade chains, globs (`*`), `&mut Simulation`, `LAYER_RULES`, `CLIENT_LAYERS`, `HOT_PARALLEL_ECS_MODULES`, `sim-scale`, and VAs.
   - Read-only fixture check (`INV-01`) + byte-determinism check (`INV-03`).
   - Live `$VERA20K_ROOT` validation asserting `>= 90%` exact resolution rate on non-stdlib workspace `use` targets.
2. **Worker Graph Algebra Suite (`vitest`):**
   - Round-trip parsing of `VERATOP1` and `VERABM25` binary buffers.
   - Property tests for edge conservation (`INV-09`), production-only isolation (`INV-10`), multi-subsystem cut-plane accuracy, virtual seam pruning, and `Paths(A ⇝ B)`.
   - Golden search queries (`"sim"`, `"EntityStore"`, `"ModuleSource"`, `"0x006F7CE0"`, `"guard:ecs-hot"`, `"guard:layer-pin"`) asserting top salient crates/files and deterministic tie-breaking.
3. **5,000-Node / 50,000-Edge Synthetic Stress Benchmark:**
   - Deterministic generator creating 5,000 C3 nodes, 80 crates, 6 domains, 50,000 edges, and 60,000 symbols.
   - Verifies Worker init, projection, salience, cut-plane, and WebGL2 frame timings stay strictly within Section 4 budgets.
4. **Security, Style & Static Parity Checks:**
   - Traversal/unindexed path rejection on `/api/source` (`INV-12`), loopback + token enforcement on `local_bridge.py`, `oxfmt --check .` (tabs) + `oxlint .` (`INV-21`), automated vBEM 4-Part Block structural check on `src/styles/*.css` (`INV-20`), and `wrangler` dry-run verifying zero Node imports in the `vinext` Worker bundle (`INV-14`) — all invoked via single atomic `make -C tools/vera-reveal check-all` (`INV-22`).
5. **Browser VL Visual & Runtime Verification Gate (`INV-19`, Antigravity Browser Tool — Phases 3–5):**
   - Run live `npm run dev` against the real `$VERA20K_ROOT` VERA20K bundle (`4,304` files / `57` crates) and inspect in a real Chromium viewport (`1440×900`) via the Antigravity browser tool (never delegated to text-only workers):
     - **Runtime checks:** `0` uncaught console errors, `0` failed `/api/*` network requests, `0` WebGL shader/context errors, live DOM node count `< 300` (`document.querySelectorAll('*').length`), and observed smooth pan/zoom telemetry (`>= 60 FPS` target).
     - **VL Visual Rubric (inspected directly on captured screenshots):**
       - *Phase 3 (View A):* Strata columns (`L0..Lmax`) and C1/C2 bands are distinct; bundled arcs are legible without turning into opaque mud; typing `"sim"` visibly elevates structural ridge lines and cross-boundary coupling rivers while receding unrelated context.
       - *Phase 4 (View B):* Nested C1/C2/C3 boxes and headers have zero text clipping or overlap; orthogonal edges route cleanly around headers; C4 boundary ports are legible and aligned; Right Inspector + C4 Rust source excerpt + exported SVG render cleanly with high dark-slate contrast.
       - *Phase 5 (Workbench & i18n):* Multi-subsystem Cut-Plane pairwise matrix, Virtual Seam Pruning delta, `Paths(A ⇝ B)` highlight, Harness Atlas Packet modal, and `中文` (`zh-CN`) locale render with crisp CJK typography, zero overflow, and clean contrast.
