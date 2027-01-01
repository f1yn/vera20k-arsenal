# VERA Reveal — Normalized Contracts & Schemas

This document defines every interface boundary, JSON/binary artifact layout (`VERATOP1` / `VERABM25`), Web Worker RPC message, `GraphStore` port, HTTP API route, Harness Atlas Packet format, and configuration contract in VERA Reveal.

All browser and `vinext` runtime code is **strict TypeScript**; the offline/local indexer is **stdlib Python 3.12+**; all interchange artifacts are **language-neutral JSON and 4-byte-aligned little-endian binary**.

---

## 1. Binary Artifact Contracts (`assets/reveal/`)

Every build emits three atomic, commit-pinned files under `assets/reveal/` (total target **`~6–8 MB`**, comfortably under Cloudflare Workers Free's 25 MiB/file cap):

```text
assets/reveal/
├── reveal-meta.json     # Hierarchy tree, crates, subsystems, guards, grades, doc links (~450 KB raw / ~110 KB gz)
├── reveal-graph.bin     # VERATOP1: Forward/Reverse CSR, facade-unwrapped edges, C4 symbols, strata coords (~1.5–2.0 MB)
└── reveal-bm25.bin      # VERABM25: Sorted multi-field inverted index + node centrality scalars (~3.5–5.0 MB)
```

### 1.1 `reveal-meta.json` Schema

```ts
export interface RevealMetaFile {
  schema_version: 1;
  meta: {
    commit_sha: string;          // 40-char git HEAD SHA (or "unknown")
    branch: string;              // git branch name (or "detached")
    generated_utc: string;       // ISO-8601 UTC timestamp
    domain_count: number;        // C1 count (6)
    crate_count: number;         // C2 Cargo crate count (57)
    subsystem_count: number;     // C2 subsystem count (34)
    prod_file_count: number;     // C3 prod file count (2,837)
    test_file_count: number;     // C3 test file count (1,467)
    total_file_count: number;    // prod + test (4,304)
    edge_count: number;          // resolved C3->C3 edges
    pub_symbol_count: number;    // indexed C4 pub symbols
    va_count: number;            // unique indexed gamemd.exe VAs
    resolution_rate: number;     // fraction [0..1] of workspace `use` targets resolved to exact file_id
  };
  domains: DomainEntry[];        // C1 nodes (id = 0..D-1)
  crates: CrateEntry[];          // C2 Cargo crates (id = 0..K-1)
  subsystems: SubsystemEntry[];  // C2 subsystems (id = 0..S-1)
  client_layers: string[];       // Ordered 15-tier CLIENT_LAYERS names (Entry=0 .. I18n=14)
  layer_rules: Record<string, string[]>;
  docs: DocRefEntry[];           // Canonical docs/en/*.md paired onto crates/subsystems/files
  files: CompactFileRecord[];    // Dense file_id = 0..N-1 (prod files 0..P-1 first, test files P..N-1)
}

export interface DomainEntry {
  id: number;
  key: string;                   // e.g. "simulation", "rules-and-assets", "client-and-app"
  label: string;                 // e.g. "Simulation"
  stratum_min: number;
  stratum_max: number;
  prod_sloc: number;
  file_count: number;
}

export interface CrateEntry {
  id: number;
  package: string;               // e.g. "vera20k-sim-world"
  dir: string;                   // posix rel dir ("." for root)
  domain_id: number;
  stratum: number;               // topological DAG rank (0 = leaf util/values/storage)
  is_core: boolean;
  files: number;
  prod_sloc: number;
  test_sloc: number;
  unsafe_blocks: number;
  unwraps: number;
  deps: number[];                // direct workspace crate IDs
  rdeps: number[];               // direct reverse workspace crate IDs
  transitive_rdeps: number;      // precomputed downstream blast radius
}

export interface SubsystemEntry {
  id: number;
  name: string;                  // e.g. "sim/combat"
  title: string;                 // e.g. "Simulation · Combat & Weapons"
  domain_id: number;
  files: number;
  prod_sloc: number;
  test_sloc: number;
  grade?: {                      // Optional join from docs/stats/rust-grades.json
    overall: number;
    pillars: Record<string, number>;
  };
}

export interface DocRefEntry {
  id: number;
  rel_path: string;              // e.g. "docs/en/modding.md"
  title: string;
  crate_ids: number[];
  subsystem_ids: number[];
  file_ids: number[];
}

/**
 * Compact tuple per file_id (0..N-1). Production files occupy [0..prod_file_count),
 * test-only files occupy [prod_file_count..total_file_count) so prod-only slicing is O(1).
 */
export type CompactFileRecord = [
  relPath: string,               // 0: POSIX path relative to repo root
  crateId: number,               // 1: index into crates[]
  subsystemId: number,           // 2: index into subsystems[]
  domainId: number,              // 3: index into domains[]
  clientLayerId: number,         // 4: 0..14 index into client_layers[], or -1 if non-client
  prodSloc: number,              // 5
  testSloc: number,              // 6
  unsafeBlocks: number,          // 7
  prodUnwraps: number,           // 8
  guardFlags: number,            // 9: NodeGuardFlags bitmask (uint32)
  layerPinCount: number,         // 10: CLIENT_LAYERS LAYER_PINS debt count
  simMutFnCount: number,         // 11: pub fns taking &Simulation / &mut Simulation
  simScaleLines: number[],       // 12: 1-based line numbers
  docIds: number[],              // 13: paired DocRefEntry IDs
];
```

### 1.2 Bitmask Dictionaries (`NodeGuardFlags` & `EdgeFlags`)

```ts
export const NodeGuardFlags = {
  IS_TEST:                 1 << 0,
  IS_MONOLITH:             1 << 1,  // prod_sloc >= 2000
  HAS_LAYER_VIOLATION:     1 << 2,  // violates LAYER_RULES
  HAS_LAYER_PIN_DEBT:      1 << 3,  // listed in client_layers::LAYER_PINS
  IS_HOT_PARALLEL_ECS:     1 << 4,  // listed in ecs_ownership::HOT_PARALLEL_ECS_MODULES
  IS_COLD_ORCHESTRATOR:    1 << 5,  // listed in ecs_ownership::COLD_FRAME_ORCHESTRATORS
  IS_POOL_ENTRY_PIN:       1 << 6,  // listed in shared_state::POOL_ENTRY_PINS
  HAS_SIM_SCALE:           1 << 7,  // contains sim-scale deviation marker
  HAS_VA_ANCHOR:           1 << 8,  // cites >= 1 gamemd.exe VA
  EXPOSES_PUB_TRAIT:       1 << 9,  // defines >= 1 pub trait
  TAKES_SIM_MUT:           1 << 10, // defines >= 1 pub fn taking &mut Simulation
  IS_FACADE_REEXPORTER:    1 << 11, // re-exports pub symbols across modules/crates
  IS_PROTECTED_PATH:       1 << 12, // matches code_index protected path policy
} as const;

export const EdgeFlags = {
  CROSSES_CRATE:           1 << 0,
  CROSSES_SUBSYSTEM:       1 << 1,
  CROSSES_DOMAIN:          1 << 2,
  IS_LAYER_VIOLATION:      1 << 3,  // forbidden by LAYER_RULES
  IS_LAYER_PIN_DEBT:       1 << 4,  // upward CLIENT_LAYERS edge currently pinned
  USES_SIM_MUT_SYMBOL:     1 << 5,  // imports a &mut Simulation fn/type
  CROSSES_ECS_HOT:         1 << 6,  // touches a HOT_PARALLEL_ECS_MODULES boundary
  IS_FACADE_SYNTAX:        1 << 7,  // syntactic import via pub use facade
  IS_FACADE_UNWRAPPED:     1 << 8,  // resolved through pub use to defining file
  IS_GLOB_IMPORT:          1 << 9,  // `use path::*;` (lower specificity)
  IS_APPROX_MATCH:         1 << 10, // stem fallback where exact module path was macro-generated
  IMPORTS_TRAIT:           1 << 11, // imports >= 1 pub trait
} as const;
```

### 1.3 `reveal-graph.bin` Binary Layout (`VERATOP1`, Little-Endian, 4-Byte Aligned)

Designed for zero-copy `TypedArray` views directly over a transferred `ArrayBuffer` in the Web Worker:

| Offset | Size | Type | Field |
| --- | --- | --- | --- |
| `0` | 8 B | `char[8]` | Magic: `"VERATOP1"` |
| `8` | 2 B | `uint16` | `schema_version` (`1`) |
| `10` | 2 B | `uint16` | `flags` (bit 0 = includes test files) |
| `12` | 4 B | `uint32` | `node_count` (`N`, must equal `reveal-meta.json#files.length`) |
| `16` | 4 B | `uint32` | `edge_count` (`E`, syntactic CSR edge count) |
| `20` | 4 B | `uint32` | `unwrapped_edge_count` (`E_u`, facade-unwrapped CSR edge count) |
| `24` | 4 B | `uint32` | `symbol_count` (`M`, C4 `pub` symbol records) |
| `28` | 4 B | `uint32` | `va_count` (`V`, unique VA records) |
| `32` | 4 B | `uint32` | `off_fwd_csr` (byte offset of Forward CSR section) |
| `36` | 4 B | `uint32` | `off_rev_csr` (byte offset of Reverse CSR section) |
| `40` | 4 B | `uint32` | `off_unwrapped_csr` (byte offset of Facade-Unwrapped Forward+Reverse CSR) |
| `44` | 4 B | `uint32` | `off_symbols` (byte offset of C4 Symbol Table + UTF-8 string pool) |
| `48` | 4 B | `uint32` | `off_vas` (byte offset of sorted VA table + `(file_id, line)` records) |
| `52` | 4 B | `uint32` | `off_strata` (byte offset of precomputed Macro Topography coordinates) |
| `56` | 8 B | `uint8[8]` | Reserved (`0`, 64-byte header total) |

#### Section Layouts (all sections padded to 4-byte boundaries)
- **Forward CSR (`off_fwd_csr`):**
  - `row_ptr`: `uint32[N + 1]`
  - `dst_file`: `uint16[E]` (supports up to 65,535 files; padded to 4B)
  - `edge_flags`: `uint32[E]` (`EdgeFlags` bitmask)
  - `sym_slice_off`: `uint32[E + 1]` (index into `edge_sym_ids`)
  - `edge_sym_ids`: `uint32[TotalEdgeSyms]` (indices into C4 Symbol Table for exact *why* inspection)
- **Reverse CSR (`off_rev_csr`):**
  - `rev_row_ptr`: `uint32[N + 1]`
  - `src_file`: `uint16[E]`
  - `fwd_edge_idx`: `uint32[E]` (maps back to the exact forward edge slot so flags & symbols aren't duplicated)
- **Facade-Unwrapped CSR (`off_unwrapped_csr`):** Identical compact Forward + Reverse CSR structure for the unwrapped edge set (toggled in `< 1 ms` by swapping view pointers in the Worker).
- **C4 Symbol Table (`off_symbols`):**
  - Fixed 16-byte records (`M` entries): `<HHIIHH` = `(file_id: u16, kind_and_flags: u16, line: u32, name_off: u32, name_len: u16, sig_len: u16)` + `sig_off: uint32[M]` + UTF-8 string pool (names + normalized `pub` signatures).
  - `kind_and_flags`: bits `0..3` = kind (`fn=0, struct=1, enum=2, trait=3, type=4, const=5, static=6, mod=7`), bit `4` = `takes_sim_ref`, bit `5` = `takes_sim_mut`, bit `6` = `is_async_or_unsafe`.
- **VA Table (`off_vas`):** Identical sorted binary layout to `EVACOD01#va`: `12B <IHHI` entries `(va_u32, ref_count, 0, ref_idx)` + `8B <HHI` records `(file_id, 0, line)`.
- **Strata Coordinates (`off_strata`):**
  - `node_x`: `float32[N]` (normalized `[0..1]` topological stratum coordinate)
  - `node_y`: `float32[N]` (normalized `[0..1]` domain/crate band coordinate)
  - `node_radius`: `float32[N]` (precomputed log-SLOC visual radius)
  - `node_stratum`: `uint16[N]` (discrete stratum rank `0..L_max`)

### 1.4 `reveal-bm25.bin` Binary Layout (`VERABM25`, Little-Endian, 4-Byte Aligned)

- **Header (64 B):** Magic `"VERABM25"`, `schema_version = 1`, `node_count`, `term_count`, `off_terms`, `off_postings`, `off_centrality`, `off_doc_lengths`.
- **Sorted Term Dictionary (`off_terms`):** `12B <IHHI` entries `(str_off, str_len, post_count, post_idx)` + UTF-8 string pool, sorted by lowercase UTF-8 bytes for `O(log T)` exact & prefix lookup.
- **Postings Pool (`off_postings`):** `4B <HBB` records `(file_id: u16, field_mask: u8, tf_bucket: u8)` where `field_mask` bits encode `{VA=1, SYMBOL=2, PATH=4, FTS=8, DOC=16}` so multi-field BM25 runs in one linear sweep per matched token.
- **Per-Node Centrality & Seam Scalars (`off_centrality`):** `float32[N * 4]` interleaved `[fanInNorm, transRdepsNorm, boundaryScore, seamBoost]` for `< 1 ms` salience amplification.

---

## 2. Web Worker RPC Contract

All graph storage, operator math, BM25 search, and ELK.js layout live inside a single dedicated **VERA Reveal Web Worker** (`src/worker/reveal.worker.ts`). The main UI thread never holds full graph edge arrays.

```ts
export type RevealWorkerRequest =
  | { id: number; type: "INIT_BUNDLE"; meta: RevealMetaFile; graphBuf: ArrayBuffer; bm25Buf: ArrayBuffer }
  | { id: number; type: "PROJECT_FRONTIER"; frontier: FrontierSpec; options: ProjectionOptions }
  | { id: number; type: "SEARCH_SALIENCE"; query: string; includeTests: boolean; topK: number }
  | { id: number; type: "COMPUTE_CUT_PLANE"; partitions: NodeSelection[]; unwrapFacades: boolean; prunedSymbolIds?: number[] }
  | { id: number; type: "TRACE_PATHS"; from: NodeRef; to: NodeRef; maxHops: number; maxPaths: number; unwrapFacades: boolean }
  | { id: number; type: "LAYOUT_ELK"; projectedHash: string; direction: "LR" | "TB"; showC4Ports: boolean }
  | { id: number; type: "GET_EDGE_DETAIL"; src: NodeRef; dst: NodeRef; unwrapFacades: boolean }
  | { id: number; type: "BUILD_ATLAS_PACKET"; scope: PacketScope; maxTokens: number };

export interface FrontierSpec {
  c2Lens: "crates" | "subsystems";
  expandedC1: number[];         // Domain IDs expanded to C2
  expandedC2: number[];         // Crate or Subsystem IDs expanded to C3
  isolatedNodeIds?: NodeRef[];  // Optional Focus/Neighborhood filter
  hopRadius?: { up: number; down: number };
  includeTests: boolean;
}

export interface ProjectionOptions {
  unwrapFacades: boolean;
  minEdgeWeight: number;
  guardFilterMask?: number;
}
```

- **Zero-Copy Transfers:** `INIT_BUNDLE` transfers `graphBuf` and `bm25Buf` via `Transferable` (`postMessage(msg, [graphBuf, bm25Buf])`). `SEARCH_SALIENCE` returns a transferred `Float32Array` salience buffer directly uploadable to WebGL2 as a vertex attribute buffer!

---

## 3. `GraphStore` & `SourceFetcher` Ports (`vinext` Backend)

All `vinext` Route Handlers call strictly through two narrow ports so local dev and Cloudflare Workers Free deployment share 100% identical route logic:

```ts
export interface GraphStore {
  readonly mode: "local" | "static";
  getManifest(): Promise<RevealManifest>;
  getMeta(): Promise<RevealMetaFile>;
  getBinaryPart(part: "graph" | "bm25"): Promise<ArrayBuffer>;
  getGitDiff?(baseRef?: string): Promise<DiffOverlayPayload | null>;
  refresh?(): Promise<RefreshResult>;
}

export interface SourceFetcher {
  fetchWindow(input: {
    commitSha: string;
    relPath: string;
    line: number;
    radius: number; // clamped to [10..120]
  }): Promise<{ relPath: string; startLine: number; endLine: number; lines: string[]; commitSha: string }>;
}
```

Implementations:
1. **`StaticAssetGraphStore` + `GitHubRawSourceFetcher`** (Cloudflare Workers Free production): reads `env.ASSETS` (`reveal/*`) and fetches commit-pinned `https://raw.githubusercontent.com/YuriPlanet/vera20k/{commit_sha}/{rel_path}` with `caches.default` immutable caching (`max-age=31536000`) and strict allowlist verification against `reveal-meta.json#files`.
2. **`LocalRepoGraphStore` + `LocalBridgeSourceFetcher`** (local dev): calls `VERA_REVEAL_BRIDGE_URL` (default `http://127.0.0.1:9742`, started by `npm run dev`) over loopback HTTP. Keeps the `vinext` Worker bundle 100% free of Node `fs`/`child_process` imports.
3. **`MockGraphStore`** (CI/unit tests): deterministic in-memory synthetic graph fixtures (including a 5,000-node / 50,000-edge stress fixture).

---

## 4. `vinext` HTTP API Surface (`app/api/.../route.ts`)

| Route | Method | Query / Body | Response | Notes |
| --- | :---: | --- | --- | --- |
| `/api/graph/manifest` | `GET` | — | `RevealManifest` JSON | Commit SHA, branch, counts, `mode: "local" \| "static"`, `dirty` flag |
| `/api/graph/bundle/[part]` | `GET` | `part = meta \| graph \| bm25` | JSON or `application/octet-stream` | `ETag` + `Cache-Control: public, max-age=31536000, immutable` when `?sha=` matches |
| `/api/source` | `GET` | `path`, `line`, `radius` | Bounded source excerpt JSON | Strict path allowlist against indexed files; rejects `..`, absolute paths, >64 KiB |
| `/api/diff` | `GET` | `base?` (default `HEAD`) | `DiffOverlayPayload` JSON | Local mode only (`204` in static mode); reuses `code_index` read-only |
| `/api/refresh` | `POST` | `{ force?: boolean }` | `RefreshResult` JSON | Local mode only (`403` in static mode); runs incremental `export_reveal.py` |
| `/api/packet` | `POST` | `PacketRequest` JSON | `{ markdown, mermaid, stats }` | Deterministic server/worker-shared Harness Atlas Packet formatter |

---

## 5. Harness Atlas Packet Output Contract

Every exported Harness Atlas Packet MUST conform to this deterministic, token-bounded Markdown structure so planning harnesses (and `.pi/plans/*.md`) can ingest it without ambiguity:

1. **Provenance Header:** `commit_sha` (40 chars), `branch`, active C2 lens (`crates | subsystems`), facade-unwrap mode, node/edge counts, and explicit token/char budget ceiling (`max_chars`, default `24,000`).
2. **Section 1 — Focused Topography (`mermaid` `flowchart`):** Valid Mermaid graph of the active frontier/cut-plane using quoted labels (`id["Label"]`, zero HTML tags) and annotated coupling edge weights (`-->|"12 files · 5 syms"|`).
3. **Section 2 — Coupling Surface (What & Why):**
   - **Ingress Table** (external → interior): target `pub` symbol, defining `rel_path:line`, kind & seam flags (`&mut Sim`, `trait`, `LAYER_PIN`), external caller count, top callers.
   - **Egress Table** (interior → external): partitioned into *Foundation Vocabulary* vs *Stateful Coupling*.
   - *(When multi-subsystem cut-plane is active)* **Pairwise Coupling Matrix** showing directed symbol/file counts between every selected partition pair.
4. **Section 3 — Guard Invariants & Risks (Where):** Applicable `LAYER_RULES`, `CLIENT_LAYERS` pins, `HOT_PARALLEL_ECS_MODULES` / `COLD_FRAME_ORCHESTRATORS`, `POOL_ENTRY_PINS`, `sim-scale` lines, monoliths (`>= 2,000` prod SLOC), and unique `gamemd.exe` VAs in scope.
5. **Section 4 — Ranked Reading Order:** Top `K` (default `10`) files ordered by boundary coupling centrality, each with `(rel_path, crate, prod_sloc, fan_in, key_line_anchors)`.

---

## 6. Configuration Contract

| Variable | Default | Scope | Purpose |
| --- | --- | --- | --- |
| `VERA_REVEAL_MODE` | `"static"` (Workers) / `"local"` (dev) | Server | Selects `StaticAssetGraphStore` vs `LocalRepoGraphStore`. |
| `VERA_REVEAL_BRIDGE_URL` | `"http://127.0.0.1:9742"` | Local Dev | Loopback URL of `indexer/local_bridge.py` (loopback-only enforced). |
| `VERA_REVEAL_BRIDGE_TOKEN` | Ephemeral per-run secret | Local Dev | Shared bearer header between `vinext` local store and `local_bridge.py`. |
| `VERA20K_ROOT` | Configured upstream path (defaults to `../../..` inside `Mods/tools/vera-reveal`) | Indexer | Path to read-only `vera20k` repository root. |
| `VERA_REVEAL_GITHUB_REPO` | `"YuriPlanet/vera20k"` | Static | Repo slug for commit-pinned `raw.githubusercontent.com` C4 source fetches. |
| `VERA_REVEAL_DEFAULT_LANG` | `"en"` | UI | Default console UI language (`"en"` or `"zh-CN"`). |

---

## 7. Tagged Error Contract, Renderer Constants & vBEM / Toolchain Contracts

### 7.1 Tagged Narrowable Errors (`src/shared/errors.ts`)

```ts
export type RevealErrorCode =
	| "BAD_MAGIC"
	| "SCHEMA_MISMATCH"
	| "COUNT_MISMATCH"
	| "FORBIDDEN_PATH"
	| "MISSING_CREDENTIAL"
	| "BRIDGE_UNAVAILABLE";

export interface RevealError {
	/** Stable machine-readable error discriminant. */
	readonly code: RevealErrorCode;
	/** Human-readable diagnostic summary (never contains secrets/tokens). */
	readonly message: string;
	/** Optional safe structured metadata for debugging. */
	readonly details?: Readonly<Record<string, string | number | boolean>>;
}
```

Exported factory `createRevealError(...)` and type guard `isRevealError(value: unknown): value is RevealError` replace ad-hoc `Error` subclasses across Worker, API, and UI boundaries.

### 7.2 Normative Renderer & Layout Constants

| Constant | Value | Module | Purpose |
| --- | :---: | --- | --- |
| `NODE_INSTANCE_STRIDE_FLOATS` | `5` (`20 B`) | `src/render/topography-buffers.ts` | `(x, y, radius, domainId, guardFlags)` per instanced WebGL2 node |
| `ARC_INSTANCE_STRIDE_FLOATS` | `9` (`36 B`) | `src/render/topography-buffers.ts` | `(srcX, srcY, ctrlX, ctrlY, dstX, dstY, edgeFlags, srcId, dstId)` per instanced Bezier arc |
| `MAX_ELK_NODES` | `450` | `src/worker/elk-layout.ts` | Hard guardrail keeping off-thread ELK layered layout `< 400 ms` |
| `MAX_C4_PORTS_PER_NODE` | `12` | `src/worker/elk-layout.ts` | Maximum pinned C4 boundary ports per expanded C3 node (`+N more` overflow) |
| `ELK_LRU_CAPACITY` | `32` | `src/worker/elk-layout.ts` | Deterministic frontier-hash layout cache capacity |

### 7.3 Colocated vBEM (`vbem.dev`) SCSS Block Contract

- `src/styles/tokens.scss` defines global `:root` palette, typography, spacing, and z-index primitives plus base box/body reset only.
- Every UI component MUST colocate its own stylesheet in the same folder (`src/client/components/<Name>/<Name>.tsx` + `<Name>.scss`, imported directly by the component) and compile through `sass` (devDependency) into flat `0-1-0` single-class CSS selectors.
- Every component root block MUST namespace under `.reveal-<block>` and strictly preserve the **4-Part Block Structure**:
  1. `/* 1. Variance Properties */` — all local mutable and child-delegation `--*` custom properties (zero unused declarations).
  2. `/* 2. Static Properties */` — invariant layout/physics properties.
  3. `/* 3. Property Set */` — maps Part 1 `--*` variables to CSS execution properties.
  4. `/* 4. Elements, Delegation & Modifiers */` — Sass `&__element`, `&--modifier`, pseudo-states, and BEM Mixes reassign Part 1 `--*` variables only (zero `&.class` `0-2-0` doubling, zero deep descendant overrides).
- Parent blocks delegate sizing/density to shared primitives (such as `Pill` via `--set-pill-height`, `--set-pill-pad-x`, `--set-pill-font-size`, consumed by `.reveal-pill` via `var(--set-pill-*, <default>)`) instead of repeating multi-modifier chains across JSX.

### 7.4 Canonical Toolchain & Atomic `Makefile` Gates

- **Formatter:** `oxfmt` (`.oxfmtrc.json`, `"useTabs": true`).
- **Linter:** `oxlint` (`.oxlintrc.json`, strict TypeScript + React + correctness rules).
- **Typecheck / Unit Tests / Build:** `tsc --noEmit` · `vitest run` · `python3 -m unittest` · `vinext` (`vite build`) · `wrangler deploy --dry-run`.
- **Single-Invocation Enforcement (`INV-22`):** Multi-step verification gates live in `tools/vera-reveal/Makefile` (`test-indexer`, `verify-p2-t1`..`verify-p5-t4`, `check-all`) so every harness check runs as ONE atomic `make -C tools/vera-reveal <target>` invocation with zero `&&`, `;`, `||`, or `cd`.
