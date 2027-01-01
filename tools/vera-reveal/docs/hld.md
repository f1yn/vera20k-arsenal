# VERA Reveal — High-Level Design (HLD)

## 1. Purpose, Thesis & Scope

**VERA Reveal** (`Mods/tools/vera-reveal/`) is a graph-first **Software Topography & HLD Architecture Workbench** built for reasoning about VERA20K's **2.3M+ SLOC / 4,300+ file** Rust codebase and systematically designing narrow, stable abstraction surfaces across subsystems.

### The Problem It Solves
- **Why ad-hoc exploration and blind agent swarms fail:** In a 57-crate, 34-subsystem, 2,837-prod-file Rust engine, neither raw `Cargo.toml` DAGs nor flat grep/search hits reveal *actual* coupling width. Agents handed a high-level goal without an exact architectural atlas hallucinate seams, violate `LAYER_RULES` / `CLIENT_LAYERS` / ECS ownership invariants, or stall on context overload.
- **What VERA Reveal delivers:**
  1. **What depends on what** — multi-scale dependency topography across **C1 → C2 → C3 → C4**.
  2. **The *Why*** — exact imported `pub` symbols, signatures, `pub use` facade origins, `&Simulation` / `&mut Simulation` borrows, and `architecture_guards` annotations on every edge.
  3. **The *Where*** — exact `rel_path:line` anchors, crate ownership, `transitive_rdeps` blast radius, monoliths, `sim-scale` markers, and `gamemd.exe` VAs.
  4. **Harness Atlas Packets** — deterministic, token-budgeted Markdown + Mermaid + File/Symbol Contract briefs exported directly from any graph slice or cut-plane for `.pi/plans/*.md` and planning harnesses.

### Out of Scope (Explicit Non-Goals)
- Not a live runtime match profiler (that is `$VERA20K_ROOT/tools/telemetry-dashboard`).
- Not an LLM chatbot or agent runtime (zero LLM calls, zero vector embedding servers).
- Not a Rust compiler replacement (`rust-analyzer` / `rustc` remain authoritative for typechecking and macro expansion; VERA Reveal operates deterministically over parsed source structure + Cargo manifests + architecture guards with explicit confidence flags on globs/re-exports).

---

## 2. End-to-End Architecture

```mermaid
flowchart LR
    subgraph Upstream["$VERA20K_ROOT (vera20k — Strictly Read-Only)"]
        Cargo["Cargo.toml (57 crates)"]
        Sqlite[".git/vera-index.sqlite\n(files, symbols, vas, uses, FTS)"]
        Guards["src/architecture_guards/*.rs\n(LAYER_RULES, CLIENT_LAYERS, ECS, POOL)"]
        SrcDocs["src/**/*.rs · docs/en/*.md\ndocs/stats/rust-grades.json"]
    end

    subgraph Indexer["Mods/tools/vera-reveal/indexer/ (Python 3.12 Stdlib)"]
        Export["export_reveal.py\nModule-Tree + Facade Resolver\n& Strata Precomputer"]
        Bridge["local_bridge.py\nLoopback 127.0.0.1 Dev Sidecar\n(refresh, git diff, local .rs)"]
    end

    subgraph Bundle["Deterministic Static Bundle (~6–8 MB)"]
        Meta["reveal-meta.json\nC1/C2/C3 tree, guards, grades, docs"]
        TopBin["reveal-graph.bin (VERATOP1)\nForward/Reverse CSR, syms, flags, strata"]
        Bm25Bin["reveal-bm25.bin (VERABM25)\nSorted multi-field postings + centrality"]
    end

    subgraph Vinext["vinext App (Vite + App Router + Route Handlers)"]
        API["/api/graph/* · /api/coupling · /api/source\n/api/diff · /api/refresh · /api/packet"]
        Port["GraphStore Port"]
        LocalGS["LocalRepoGraphStore\n(HTTP -> 127.0.0.1 bridge)"]
        StaticGS["StaticAssetGraphStore\n(env.ASSETS + commit-pinned GitHub raw)"]
        API --> Port
        Port --> LocalGS
        Port --> StaticGS
    end

    subgraph Browser["Browser Client (60–120 FPS Zero-DOM Viewport)"]
        Worker["Graph & Layout Web Worker\nTypedArray CSR + 6 Graph Operators\n+ Off-Thread ELK.js"]
        ViewA["View A: WebGL2 Stratified\nMacro Topography (5k+ nodes)"]
        ViewB["View B: HiDPI Canvas ELK\nCompound HLD Subgraph (C1–C4)"]
        Console["Flat CAD Console Shell\nSearch · Tree · Inspector · Cut-Plane · Export"]
        API --> Worker
        Worker --> ViewA
        Worker --> ViewB
        Console <--> Worker
    end

    Upstream --> Export
    Upstream -.-> Bridge
    Export --> Bundle
    Bundle --> StaticGS
    Bundle --> Bridge
    Bridge --> LocalGS
```

---

## 3. Core Graph Algebra ("Graph Is Everything")

Every capability in VERA Reveal reduces to **six pure, composable operators** executing inside the Web Worker over one canonical attributed multigraph $G = (V, E, H)$:

- **$V$ (Nodes):** Every C3 Rust file/module, nested inside a strict containment tree $H$ (`C1 Domain` → `C2 Crate` *and* parallel `C2 Subsystem` / `ClientLayer` grouping → `C3 File` → `C4 pub Symbol / VA`).
- **$E$ (Attributed Directed Edges):** Every resolved production import $(u \to v)$ carrying its imported `pub` symbol IDs, syntactic vs facade-unwrapped target, and a 32-bit coupling/guard bitmask.

| Operator | Signature | Architectural Question Answered | Target Latency |
| --- | --- | --- | :---: |
| **1. Frontier Projection** | $\Pi_F(G) \to G_F$ | Collapse/expand any mixed C1/C2/C3 frontier $F$ with exact upward edge aggregation | `< 2 ms` |
| **2. Salience Field** | $\sigma(q, G) \to [0, 1]^{\|V\|}$ | BM25 relevance × structural centrality (`fanIn`, `transRdeps`, boundary crossings, seam flags) | `< 1 ms` |
| **3. Neighborhood Slice** | $N_{\pm k}(S) \to G'$ | Induced subgraph around any seed set $S$ (search, click, brush) ± $k$ upstream/downstream hops | `< 2 ms` |
| **4. Generalized Cut-Plane** | $\partial(S_1, \dots, S_m)$ | Exact Ingress, Egress, and pairwise inter-subsystem coupling surface for **any** subset(s) of $V$ | `< 4 ms` |
| **5. Why-Path Tracer** | $\text{Paths}(A \leadsto B)$ | Shortest & widest dependency chains explaining *why* $A$ transitively depends on $B$, with symbols per hop | `< 5 ms` |
| **6. Diff Overlay** | $\Delta(\text{changed}) \to G$ | Projects working-tree / branch changes + transitive blast radius + newly crossed cut-planes | `< 5 ms` |

No subsystem (`sim`, `rules`, `map`, `render`, `ui`, `app`, `net`, `wasm-ext`, `relay`) receives special-case code paths. All domain-specific guards (`LAYER_RULES`, `CLIENT_LAYERS`, `HOT_PARALLEL_ECS_MODULES`, `POOL_ENTRY_PINS`, `&mut Simulation`, `sim-scale`, VAs) attach uniformly as queryable node/edge attributes.

---

## 4. Multi-Scale Abstraction Model (C1 → C2 → C3 → C4)

```mermaid
flowchart TB
    C1["C1 · System Context & Domains (6 Regions + External Surfaces)\nFoundation · Rules & Assets · Simulation · Networking · Presentation · Client & App"]
    C2["C2 · Containers (Live Dual-Lens Toggle)\nCargo Crate DAG (57 crates, 367 edges)  <-->  Subsystem Topology (34 subsystems + 15 CLIENT_LAYERS)"]
    C3["C3 · Components (2,837 Prod / 4,304+ Total Rust Modules)\nSLOC · Monoliths · Guards · VAs · sim-scale · Facade vs Direct Edges"]
    C4["C4 · Code Contracts (Boundary Ports on Expanded C3 Nodes + Inspector)\npub traits/structs/fns crossing active seams · &mut Simulation · gamemd.exe VAs"]

    C1 --> C2 --> C3 --> C4
```

### Why Mixed-Resolution Focus + Context Beats Both Global Visibility Toggles and Rigid Mode Swaps
- **Global visibility toggling over one giant C1+C2+C3+C4 layout fails:** Packing 4,300+ C3 files and 48k C4 symbols into C1/C2 boxes distorts container geometry, blows up layered crossing minimization, and cripples frame rate.
- **Rigid global C1-only / C2-only / C3-only modes fail:** Real surface design constantly requires cross-level reasoning (e.g., keeping `Render`, `UI`, `App`, and `Rules` collapsed at C1/C2 while expanding `sim-world` and `sim-ext` — or `net` and `relay-protocol` — to C3 modules with C4 boundary ports).
- **Unified Solution:**
  - Every C1 and C2 node maintains `collapsed | expanded` state.
  - $\Pi_F(G)$ projects every C3→C3 edge up to its lowest visible ancestors $(\text{vis}(u), \text{vis}(v))$, folding parallel edges into one weighted **Coupling Bundle Edge**.
  - **C4 never spawns 48k floating nodes:** C4 symbols render strictly as **typed interface ports** on expanded C3 containers (filtered to active boundary crossings, cut-plane leaks, or search hits) plus full signatures in the Inspector.
  - **Top-Bar Presets** (`C1 Context`, `C2 Crates`, `C2 Subsystems`, `Full Topography`) apply declarative expansion frontiers in one click — giving instant global sweeps without sacrificing surgical mixed-resolution drill-down.

---

## 5. Two-Renderer Performance Pipeline (5k+ Nodes at 60–120 FPS)

Rendering performance is treated as a hard architectural invariant, not a post-MVP optimization. DOM/SVG nodes are banned from the live interactive viewport.

### View A — Macro Stratified Topography (WebGL2, Whole-Engine Atlas)
- **Purpose:** Observe all **2,837–5,000+ C3 files** and **30,000–50,000+ edges** simultaneously at **60–120 FPS** (`< 4 ms/frame`).
- **Deterministic Architectural Strata (Never Force-Directed):**
  - **Horizontal Stratum Axis (`X`):** Exact topological layer rank computed from the workspace crate DAG + `LAYER_RULES` + `CLIENT_LAYERS` (`L0` leaves `util`/`values`/`sim-storage` → `L1` `assets`/`rules`/`map` → `L2–L4` `sim` substrate/world/runtime/ext → `L5` `net`/`render`/`ui`/`audio` → `L6` `app` layers & `entry`).
  - **Vertical Band Axis (`Y`):** Deterministic C1 Domain → C2 Crate/Subsystem nested strip packing sized by $\log(1 + \text{prod\_sloc})$.
- **Visual Encoding:**
  - Node footprint = `prod_sloc` (with crisp monolith ring for `>= 2,000` SLOC).
  - Luminance / elevation = live **Search Salience** $\sigma(q, v)$ or selected metric lens (`fanIn`, `transRdeps`, `rust-grades`, `LAYER_PINS`).
  - **Instanced WebGL2 Spline Arcs:** Forward DAG edges render subtly in cool slate; cross-domain bridges in cyan; `&mut Simulation` / wide-state arcs in amber; `LAYER_RULES` / `LAYER_PINS` upward debt in crimson.
- **Direct Transition to View B:** Brush any region, click any C1/C2 container, or click **"Focus Subgraph (±1 hop)"** on search results to project that working set directly into View B.

### View B — Focused HLD Compound Subgraph (Off-Thread ELK.js + HiDPI Canvas 2D/WebGL2)
- **Purpose:** Crisp, nested, Mermaid-grade orthogonal HLD architecture diagrams for C1, C2, and focused mixed-resolution C3+C4 working sets (`10–400` visible nodes).
- **Off-Thread Layout:** Runs `elkjs` (`layered` algorithm, `ORTHOGONAL` edge routing, compound hierarchy, `FIXED_SIDE` C4 ports) inside the Web Worker with deterministic LRU caching keyed by frontier + filter hash (`20–180 ms` off-thread; UI thread never drops frames).
- **Zero-DOM Live Canvas:** Renders boxes, nested headers, orthogonal polylines, C4 port pins, and edge badges onto a HiDPI `<canvas>` with an R-tree / quadtree spatial index for `< 0.2 ms` pointer hit-testing and 60–120 FPS pan/zoom.
- **Lossless Export:** Generates clean **SVG**, **Mermaid `flowchart`**, and **Harness Atlas Packets** directly from the Worker's exact laid-out geometry and edge tables.

---

## 6. Search as Topographic Steering Wheel

Search is the primary navigation control for a 2M+ SLOC codebase. Every keystroke runs deterministic multi-field BM25 (`< 1 ms`) over `reveal-bm25.bin` in the Worker:

1. **Multi-Field Coverage:** `gamemd.exe` VAs (`6.0×`), `pub` symbols (`4.5×`), crate/subsystem/path stems (`3.0×`), split code identifiers + doc comments (`1.5×`), and `docs/en/*.md` titles/headings paired to referenced crates/files (`1.2×`).
2. **Salience Amplification:** Raw BM25 scores are multiplied by structural centrality (`fanIn`, `transitive_rdeps`, boundary crossings, seam flags). On a broad query like `"sim"`, the graph does *not* light up 800 files uniformly — it elevates the load-bearing **architectural ridge lines** (`sim-world`, `sim-runtime`, `sim-base`, `sim-ext`, `combat-core`) and illuminates **cross-boundary coupling rivers** entering and leaving `"sim"`, while receding unrelated context to 15% opacity.
3. **Structured Facets:** Composable deterministic filters (`crate:`, `sub:`, `domain:`, `guard:sim-mut`, `guard:ecs-hot`, `guard:layer-pin`, `guard:monolith`, `guard:sim-scale`, `has:va`, `kind:trait`).
4. **Search-to-Graph Actions:**
   - **Live Emphasize** (continuous salience field across View A & View B)
   - **Isolate Subgraph (`±0` / `±1` / `±2` hops)** (auto-projects top salient hits into View B ELK diagram)
   - **Promote to Cut-Plane** (measures the exact coupling surface of the matched node set)

---

## 7. Generalized Multi-Subsystem Cut-Plane, Path Tracer & Harness Atlas Packets

### 7.1 Cut-Plane Workbench ($\partial(S_1, \dots, S_m)$)
Works identically across **any** set of crates, subsystems, or C3 files (e.g., `sim/*`, `rules ↔ map`, `app/presentation ↔ render ↔ ui`, `net ↔ relay-protocol`, `crates/wasm-ext ↔ sim/ext_modules`):
- **Single Cut-Plane $\partial(S)$:** Exact **Ingress** ($\bar{S} \to S$) and **Egress** ($S \to \bar{S}$) edges, ranked by **widest leaking `pub` symbols**, partitioning outbound deps into *Clean Vocabulary Foundations* vs *Stateful Coupling*.
- **Multi-Subsystem Cut Matrix $\partial(S_1, \dots, S_m)$:** Select 2+ subsystems simultaneously to inspect pairwise coupling widths, bidirectional tension, and shared bottleneck hubs across all selected boundaries.
- **Virtual Seam Pruning (What-If Mode):** Temporarily mark any `pub` symbol or module as *"abstracted behind trait/port"* in memory to preview the exact surface-width drop before modifying code.

### 7.2 Why-Path Tracer ($\text{Paths}(A \leadsto B)$)
Select any source `A` and target `B` (at C2 or C3) to compute shortest and highest-bandwidth transitive dependency chains from `A` to `B`, showing the exact crossing files and `pub` symbols at every hop — answering *"why does `A` still pull in `B`?"*.

### 7.3 Harness Atlas Packet Exporter
One-click export turns the current focus subgraph, cut-plane, or path trace into a compact, deterministic Markdown brief (matching `.pi/plans/*.md` discipline) containing:
1. Focused Mermaid C1/C2/C3 diagram
2. *What & Why* Ingress/Egress Coupling Contract tables (`pub` signatures, seam flags, caller counts)
3. *Where* Anchors & Guard Invariants (`rel_path:line`, crate, `transitive_rdeps`, `LAYER_RULES`, `CLIENT_LAYERS`, ECS/Pool pins, `sim-scale`, VAs, monoliths)
4. Ranked Minimal Reading Order for a planning harness (top files + line windows by coupling centrality)

---

## 8. `vinext` Dual-Mode Runtime (`GraphStore` Port)

VERA Reveal runs on **`vinext`** (Vite + Next.js App Router / Route Handlers) with a strict port separating local-repo iteration from hosted Cloudflare Workers Free demonstration:

- **`StaticAssetGraphStore` (Cloudflare Workers Free / Hosted Demo):** Reads `reveal-meta.json`, `reveal-graph.bin`, and `reveal-bm25.bin` from `env.ASSETS` (total `~6–8 MB`), and fetches bounded C4 Rust source windows from commit-pinned `raw.githubusercontent.com/{commit_sha}/{rel_path}` with `caches.default` immutable edge caching. Zero Node APIs, zero external DBs, **$0/month**.
- **`LocalRepoGraphStore` (Local Development in `Mods/tools/vera-reveal/`):** Connects `vinext`'s Route Handlers over loopback (`127.0.0.1`) to a tiny Python stdlib sidecar (`indexer/local_bridge.py`) launched alongside `npm run dev`. This keeps the `vinext` Worker bundle **100% Web-standard** (`workerd`-clean, zero `child_process`/`fs` leaks) while enabling `< 1.5 s` incremental `POST /api/refresh`, live `git diff` overlays, and zero-network local `.rs` source inspection.

---

## 9. Console UX & Visual System

Inspired by the disciplined dark-slate typography and console density of `$VERA20K_ROOT/tools/telemetry-dashboard` while stripping all decorative blur/starfield bloat:

- **Flat CAD Aesthetic:** `#070b18` ground, `#0d1426` panels, `1px solid rgba(160, 196, 255, 0.14)` hairlines, crisp system Latin+CJK font stack (`"Segoe UI", "PingFang SC", ...`) + tabular monospace for metrics, paths, signatures, and VAs.
- **Data-Only Semantic Palette:** Blue/slate (`#6fb7ff`) normal DAG · Green/teal (`#54e8b0`) clean value/narrow ECS seams · Violet (`#a884ff`) `pub trait` & Wasm ABI boundaries · Amber (`#ffca74`) `&mut Simulation` / `sim-scale` / monolith hotspots · Red (`#ff7a8a`) `LAYER_RULES` violations & `LAYER_PINS` debt.
- **Colocated vBEM SCSS Architecture (`vbem.dev`, `INV-20`):** Only `src/styles/tokens.scss` holds global `:root` tokens and base reset. Every component owns a colocated folder (`src/client/components/<Name>/<Name>.tsx` + `<Name>.scss`), compiled via `sass` (devDependency) into flat `0-1-0` single-class selectors (`&__element`, `&--modifier`), using **BEM Mixing** and **parent-to-child `--*` variable delegation** with the strict **4-Part Block Structure**:
  1. *Variance Properties* — all local `--*` mutable and delegation variables declared first.
  2. *Static Properties* — invariant layout and structural CSS.
  3. *Property Set* — maps Part 1 `--*` variables to CSS execution properties.
  4. *Elements, Delegation & Modifiers* — state/pseudo/modifier selectors ONLY reassign Part 1 `--*` variables (zero hardcoded layout rewrites, zero deep descendant overrides).
- **Workspace Geometry:** Compact top command bar (`View A/B` · Frontier Presets · `⌘K` Search · Live Counters · `EN / 中文` toggle · `Export Atlas Packet`) + collapsible left topography/cut-plane rail + dominant full-bleed canvas + right contextual *What / Why / Where* Inspector drawer.

---

## 10. Phased Delivery & Execution Routing Plan

All verification gates run as single atomic `make -C tools/vera-reveal <target>` commands (`oxfmt --check`, `oxlint`, `tsc --noEmit`, `vitest`, `unittest`, `vinext` build, `wrangler deploy --dry-run`) with zero shell chaining (`INV-21`, `INV-22`). Mechanical/deterministic tasks route to **DeepSeek 4.1 Flash (`/enact`)**; GLSL shaders, HiDPI Canvas, vBEM visual UX, and mandatory live Browser VL gates route to **Hydrogen / Helium (Antigravity VL + Browser)**.

| Phase | Scope & Deliverables | Execution Routing | Verification Gate |
| --- | --- | --- | --- |
| **Phase 1** | `Makefile`, read-only Python indexer (`guards.py`, `snapshot.py`, `resolver.py`, `strata.py`, `binary_pack.py`, `export_reveal.py`), `VERATOP1`/`VERABM25` writers, loopback `local_bridge.py` | Tasks 1–4: **DeepSeek 4.1 Flash** | `make -C tools/vera-reveal test-indexer` (`>= 90%` resolution rate, byte-determinism, fail-closed security) |
| **Phase 2** | `vinext` scaffold, `oxfmt`/`oxlint` (tabs), `AGENTS.md`, `RevealError` & contracts, dual-mode `GraphStore`/`SourceFetcher` API routes, zero-copy CSR readers, all 6 graph operators, Web Worker RPC & `scripts/dev-local.mjs` | Tasks 1–5: **DeepSeek 4.1 Flash** | `make -C tools/vera-reveal verify-p2-t5` (5k/50k parse `< 60 ms`, $\Pi_F < 5\text{ ms}$, $\sigma < 3\text{ ms}$, $\partial < 10\text{ ms}$, `vinext` build clean) |
| **Phase 3** | Camera/quadtree + `topography-buffers.ts` VBO packer (T1), WebGL2 SDF/arc shaders (T2), vBEM CAD console shell/search/rail (T3), 5k/50k perf & vBEM lint tests (T4), Browser VL Gate (T5) | T1, T4: **DeepSeek 4.1 Flash** · T2, T3: **Hydrogen / Helium** · T5: **Helium VL + Browser (Mandatory)** | `make -C tools/vera-reveal verify-p3-t4` + live `1440×900` Browser VL check (`0` errors, DOM `< 300`, `"sim"` ridge-line clarity) |
| **Phase 4** | Off-thread Worker ELK.js layout + 32-entry LRU (`MAX_ELK_NODES = 450`, `MAX_C4_PORTS_PER_NODE = 12`) (T1), View B HiDPI Canvas renderer (T2), vBEM Right Inspector + `/api/source` (T3), SVG & Mermaid exporters (T4), Browser VL Gate (T5) | T1, T4: **DeepSeek 4.1 Flash** · T2, T3: **Hydrogen / Helium** · T5: **Helium VL + Browser (Mandatory)** | `make -C tools/vera-reveal verify-p4-t4` + live `1440×900` Browser VL check (orthogonal routing, C4 ports, zero clipping, SVG) |
| **Phase 5** | vBEM Multi-Subsystem Cut-Plane + visual arc highlight pass (T1), Path Tracer & Refresh/Diff plumbing (T2), Harness Atlas Packet engine + `/api/packet` (T3), vBEM Packet Export Modal (T4), `EN / 中文` i18n + `README.md` (T5), Final Browser VL Gate (T6) | T2, T3, T5: **DeepSeek 4.1 Flash** · T1, T4: **Hydrogen / Helium** · T6: **Helium VL + Browser (Mandatory)** | `make -C tools/vera-reveal check-all` (incl. `wrangler deploy --dry-run`) + live `1440×900` Browser VL check (Cut-Plane, Paths, Modal, `中文`) |
