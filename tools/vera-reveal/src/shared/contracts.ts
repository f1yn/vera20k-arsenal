/**
 * Normalized TypeScript contracts for VERA Reveal artifacts, ports, and Worker RPC.
 *
 * Source of truth: `docs/contracts.md` and `docs/spec-and-invariants.md`.
 */

import type { RevealError } from "./errors";

/** Current reveal artifact schema version. */
export const REVEAL_SCHEMA_VERSION = 1 as const;

/** Node-level guard bitmask dictionary (uint32). */
export const NodeGuardFlags = {
	/** File is a dedicated test module. */
	IS_TEST: 1 << 0,
	/** Production file has at least 2,000 SLOC. */
	IS_MONOLITH: 1 << 1,
	/** File violates LAYER_RULES. */
	HAS_LAYER_VIOLATION: 1 << 2,
	/** File appears in client_layers::LAYER_PINS. */
	HAS_LAYER_PIN_DEBT: 1 << 3,
	/** File appears in HOT_PARALLEL_ECS_MODULES. */
	IS_HOT_PARALLEL_ECS: 1 << 4,
	/** File appears in COLD_FRAME_ORCHESTRATORS. */
	IS_COLD_ORCHESTRATOR: 1 << 5,
	/** File appears in POOL_ENTRY_PINS. */
	IS_POOL_ENTRY_PIN: 1 << 6,
	/** File contains sim-scale deviation markers. */
	HAS_SIM_SCALE: 1 << 7,
	/** File cites at least one gamemd.exe virtual address. */
	HAS_VA_ANCHOR: 1 << 8,
	/** File defines at least one pub trait. */
	EXPOSES_PUB_TRAIT: 1 << 9,
	/** File defines at least one pub fn taking &mut Simulation. */
	TAKES_SIM_MUT: 1 << 10,
	/** File re-exports pub symbols across modules or crates. */
	IS_FACADE_REEXPORTER: 1 << 11,
	/** File matches the code_index protected path policy. */
	IS_PROTECTED_PATH: 1 << 12,
} as const;

/** Edge-level provenance and coupling bitmask dictionary (uint32). */
export const EdgeFlags = {
	/** Edge crosses a Cargo crate boundary. */
	CROSSES_CRATE: 1 << 0,
	/** Edge crosses a subsystem boundary. */
	CROSSES_SUBSYSTEM: 1 << 1,
	/** Edge crosses a C1 domain boundary. */
	CROSSES_DOMAIN: 1 << 2,
	/** Edge is forbidden by LAYER_RULES. */
	IS_LAYER_VIOLATION: 1 << 3,
	/** Edge is a pinned upward CLIENT_LAYERS debt edge. */
	IS_LAYER_PIN_DEBT: 1 << 4,
	/** Edge imports a symbol taking &mut Simulation. */
	USES_SIM_MUT_SYMBOL: 1 << 5,
	/** Edge touches a HOT_PARALLEL_ECS_MODULES boundary. */
	CROSSES_ECS_HOT: 1 << 6,
	/** Edge targets a pub use facade syntactically. */
	IS_FACADE_SYNTAX: 1 << 7,
	/** Edge was resolved through pub use to the defining file. */
	IS_FACADE_UNWRAPPED: 1 << 8,
	/** Edge comes from a glob import (`use path::*;`). */
	IS_GLOB_IMPORT: 1 << 9,
	/** Edge used a conservative stem fallback. */
	IS_APPROX_MATCH: 1 << 10,
	/** Edge imports at least one pub trait. */
	IMPORTS_TRAIT: 1 << 11,
} as const;

/** Summary metadata block stored under `reveal-meta.json#meta`. */
export interface RevealMetaSummary {
	/** 40-char git HEAD SHA of the indexed commit, or "unknown". */
	readonly commit_sha: string;
	/** Git branch name, or "detached". */
	readonly branch: string;
	/** ISO-8601 UTC export timestamp. */
	readonly generated_utc: string;
	/** Number of C1 domains (6). */
	readonly domain_count: number;
	/** Number of Cargo crates (C2 crate lens). */
	readonly crate_count: number;
	/** Number of canonical subsystems (C2 subsystem lens). */
	readonly subsystem_count: number;
	/** Number of production Rust files. */
	readonly prod_file_count: number;
	/** Number of test-only Rust files. */
	readonly test_file_count: number;
	/** Total production plus test Rust files. */
	readonly total_file_count: number;
	/** Number of resolved syntactic C3 -> C3 edges. */
	readonly edge_count: number;
	/** Number of indexed C4 pub symbol records. */
	readonly pub_symbol_count: number;
	/** Number of unique indexed gamemd.exe VAs. */
	readonly va_count: number;
	/** Fraction [0..1] of workspace use targets resolved exactly to a file. */
	readonly resolution_rate: number;
}

/** One C1 domain node record. */
export interface DomainEntry {
	/** Dense domain ID 0..D-1. */
	readonly id: number;
	/** Stable kebab-case domain key. */
	readonly key: string;
	/** Human-readable domain label. */
	readonly label: string;
	/** Minimum stratum rank present in the domain. */
	readonly stratum_min: number;
	/** Maximum stratum rank present in the domain. */
	readonly stratum_max: number;
	/** Sum of production SLOC in the domain. */
	readonly prod_sloc: number;
	/** Number of C3 files in the domain. */
	readonly file_count: number;
}

/** One C2 Cargo crate record. */
export interface CrateEntry {
	/** Dense crate ID 0..K-1. */
	readonly id: number;
	/** Cargo package name. */
	readonly package: string;
	/** Workspace-relative manifest directory ("." for root). */
	readonly dir: string;
	/** Owning C1 domain ID. */
	readonly domain_id: number;
	/** Topological DAG stratum rank (0 = leaf crate). */
	readonly stratum: number;
	/** Whether the crate is one of the core engine crates. */
	readonly is_core: boolean;
	/** Number of C3 files owned by the crate. */
	readonly files: number;
	/** Production SLOC owned by the crate. */
	readonly prod_sloc: number;
	/** Test SLOC owned by the crate. */
	readonly test_sloc: number;
	/** Production unsafe block count. */
	readonly unsafe_blocks: number;
	/** Production unwrap/expect call count. */
	readonly unwraps: number;
	/** Direct workspace dependency crate IDs. */
	readonly deps: readonly number[];
	/** Direct workspace reverse-dependency crate IDs. */
	readonly rdeps: readonly number[];
	/** Precomputed transitive downstream crate count. */
	readonly transitive_rdeps: number;
}

/** Optional engineering health grade joined from rust-grades.json. */
export interface SubsystemGrade {
	/** Weighted overall grade score in [0..100]. */
	readonly overall: number;
	/** Per-pillar scores keyed by pillar id. */
	readonly pillars: Readonly<Record<string, number>>;
}

/** One C2 subsystem record. */
export interface SubsystemEntry {
	/** Dense subsystem ID 0..S-1. */
	readonly id: number;
	/** Canonical subsystem identifier (e.g. "sim/combat"). */
	readonly name: string;
	/** Human-readable subsystem title. */
	readonly title: string;
	/** Owning C1 domain ID. */
	readonly domain_id: number;
	/** Number of C3 files in the subsystem. */
	readonly files: number;
	/** Production SLOC in the subsystem. */
	readonly prod_sloc: number;
	/** Test SLOC in the subsystem. */
	readonly test_sloc: number;
	/** Optional grade from docs/stats/rust-grades.json. */
	readonly grade?: SubsystemGrade;
}

/** One docs/en markdown document paired to crates, subsystems, and files. */
export interface DocRefEntry {
	/** Dense doc ID 0..D-1. */
	readonly id: number;
	/** Repository-relative markdown path. */
	readonly rel_path: string;
	/** Document title from the first H1 heading. */
	readonly title: string;
	/** Referenced crate IDs. */
	readonly crate_ids: readonly number[];
	/** Referenced subsystem IDs. */
	readonly subsystem_ids: readonly number[];
	/** Referenced C3 file IDs. */
	readonly file_ids: readonly number[];
}

/**
 * Compact tuple per dense C3 file ID.
 *
 * @remarks
 * Production files occupy `[0..prod_file_count)` and test files occupy
 * `[prod_file_count..total_file_count)` so production-only slicing is O(1).
 */
export type CompactFileRecord = [
	/* 0 */ relPath: string,
	/* 1 */ crateId: number,
	/* 2 */ subsystemId: number,
	/* 3 */ domainId: number,
	/* 4 */ clientLayerId: number,
	/* 5 */ prodSloc: number,
	/* 6 */ testSloc: number,
	/* 7 */ unsafeBlocks: number,
	/* 8 */ prodUnwraps: number,
	/* 9 */ guardFlags: number,
	/* 10 */ layerPinCount: number,
	/* 11 */ simMutFnCount: number,
	/* 12 */ simScaleLines: number[],
	/* 13 */ docIds: number[],
];

/** Complete `reveal-meta.json` payload. */
export interface RevealMetaFile {
	/** Reveal artifact schema version (1). */
	readonly schema_version: 1;
	/** Top-level summary counts and provenance. */
	readonly meta: RevealMetaSummary;
	/** C1 domain records. */
	readonly domains: readonly DomainEntry[];
	/** C2 Cargo crate records. */
	readonly crates: readonly CrateEntry[];
	/** C2 subsystem records. */
	readonly subsystems: readonly SubsystemEntry[];
	/** Ordered 15-tier CLIENT_LAYERS names. */
	readonly client_layers: readonly string[];
	/** LAYER_RULES matrix: source layer -> forbidden target layers. */
	readonly layer_rules: Readonly<Record<string, readonly string[]>>;
	/** Paired canonical docs/en references. */
	readonly docs: readonly DocRefEntry[];
	/** Dense C3 file records indexed by file_id. */
	readonly files: readonly CompactFileRecord[];
}

/** Count block exposed by `/api/graph/manifest`. */
export interface RevealManifestCounts {
	/** Domain count. */
	readonly domains: number;
	/** Cargo crate count. */
	readonly crates: number;
	/** Subsystem count. */
	readonly subsystems: number;
	/** Production file count. */
	readonly prod_files: number;
	/** Test file count. */
	readonly test_files: number;
	/** Total file count. */
	readonly total_files: number;
	/** Resolved syntactic edge count. */
	readonly edges: number;
	/** Indexed symbol count. */
	readonly symbols: number;
	/** Indexed VA count. */
	readonly vas: number;
}

/** Manifest response contract returned by `GraphStore.getManifest()`. */
export interface RevealManifest {
	/** Runtime mode serving the bundle. */
	readonly mode: "local" | "static";
	/** 40-char commit SHA of the pinned bundle. */
	readonly commit_sha: string;
	/** Branch name of the bundle. */
	readonly branch: string;
	/** Whether the local upstream working tree has changes. */
	readonly dirty: boolean;
	/** Key bundle counts. */
	readonly counts: RevealManifestCounts;
}

/** Generic graph node reference across abstraction levels. */
export interface NodeRef {
	/** Abstraction level: 1=domain, 2=container, 3=file, 4=symbol. */
	readonly level: 1 | 2 | 3 | 4;
	/** Dense ID within the level's table. */
	readonly id: number;
	/** Container lens when `level` is 2. */
	readonly c2Lens?: "crates" | "subsystems";
}

/** A named node selection for cut-plane and packet scopes. */
export interface NodeSelection {
	/** Optional display label for the partition. */
	readonly label?: string;
	/** Explicit node references included in the partition. */
	readonly nodeIds: readonly NodeRef[];
}

/** Upstream/downstream hop bounds for neighborhood slices. */
export interface HopRadius {
	/** Maximum upstream reverse-CSR hops (0..3). */
	readonly up: number;
	/** Maximum downstream forward-CSR hops (0..3). */
	readonly down: number;
}

/** Mixed-resolution frontier expansion specification. */
export interface FrontierSpec {
	/** Active C2 container lens. */
	readonly c2Lens: "crates" | "subsystems";
	/** C1 domain IDs expanded to their C2 children. */
	readonly expandedC1: readonly number[];
	/** C2 container IDs expanded to C3 files. */
	readonly expandedC2: readonly number[];
	/** Optional seed filter for neighborhood restriction. */
	readonly isolatedNodeIds?: readonly NodeRef[];
	/** Optional hop radius around isolated seeds. */
	readonly hopRadius?: HopRadius;
	/** Whether test files participate in the active graph. */
	readonly includeTests: boolean;
}

/** Edge folding and filtering options for frontier projection. */
export interface ProjectionOptions {
	/** Whether to swap to the facade-unwrapped CSR edge view. */
	readonly unwrapFacades: boolean;
	/** Minimum folded bundle edge weight retained in output. */
	readonly minEdgeWeight: number;
	/** Optional bitmask filter on NodeGuardFlags. */
	readonly guardFilterMask?: number;
}

/** Supported off-thread ELK layout algorithms. */
export type ElkLayoutAlgorithm = "layered" | "stress" | "radial" | "force" | "compact";

/** Supported layout spacing density presets. */
export type ElkLayoutDensity = "compact" | "standard" | "spacious";

/** Supported routed edge styles. */
export type ElkEdgeRouting = "ORTHOGONAL" | "POLYLINE";

/** Supported virtual regrouping modes for View B. */
export type VirtualGroupMode = "hierarchy" | "clusters" | "cutplane" | "seam";

/** Full View B layout configuration contract. */
export interface ElkLayoutConfig {
	/** Active ELK layout algorithm. */
	readonly algorithm: ElkLayoutAlgorithm;
	/** Active virtual grouping mode. */
	readonly groupMode: VirtualGroupMode;
	/** Layout flow direction. */
	readonly direction: "LR" | "TB";
	/** Layout spacing density. */
	readonly density: ElkLayoutDensity;
	/** Edge routing mode. */
	readonly edgeRouting: ElkEdgeRouting;
	/** Whether C4 boundary ports are rendered. */
	readonly showC4Ports: boolean;
}

/** Scope selector for Harness Atlas Packet export. */
export interface PacketScope {
	/** Source slice kind for the packet. */
	readonly kind: "frontier" | "cutplane" | "paths" | "selection";
	/** Node references included in the packet scope. */
	readonly nodeIds: readonly NodeRef[];
	/** Optional display label for the packet title. */
	readonly label?: string;
}

/** Discriminated union of all Web Worker request messages. */
export type RevealWorkerRequest =
	| {
			/** Monotonic request ID for response correlation. */
			readonly id: number;
			/** Transfer-initialize the Worker with bundle buffers. */
			readonly type: "INIT_BUNDLE";
			/** Parsed reveal-meta.json document. */
			readonly meta: RevealMetaFile;
			/** Transferable VERATOP1 buffer. */
			readonly graphBuf: ArrayBuffer;
			/** Transferable VERABM25 buffer. */
			readonly bm25Buf: ArrayBuffer;
	  }
	| {
			/** Monotonic request ID for response correlation. */
			readonly id: number;
			/** Project the active mixed-resolution frontier. */
			readonly type: "PROJECT_FRONTIER";
			/** Active frontier specification. */
			readonly frontier: FrontierSpec;
			/** Projection options. */
			readonly options: ProjectionOptions;
	  }
	| {
			/** Monotonic request ID for response correlation. */
			readonly id: number;
			/** Compute BM25 + structural salience field. */
			readonly type: "SEARCH_SALIENCE";
			/** Raw user query including optional facets. */
			readonly query: string;
			/** Whether test files participate in scoring. */
			readonly includeTests: boolean;
			/** Maximum number of top hits returned. */
			readonly topK: number;
	  }
	| {
			/** Monotonic request ID for response correlation. */
			readonly id: number;
			/** Compute a single or multi-subsystem cut-plane. */
			readonly type: "COMPUTE_CUT_PLANE";
			/** Disjoint user-selected partitions. */
			readonly partitions: readonly NodeSelection[];
			/** Whether to unwrap pub use facades. */
			readonly unwrapFacades: boolean;
			/** Optional symbol IDs virtually pruned for What-If analysis. */
			readonly prunedSymbolIds?: readonly number[];
	  }
	| {
			/** Monotonic request ID for response correlation. */
			readonly id: number;
			/** Trace shortest and widest dependency paths. */
			readonly type: "TRACE_PATHS";
			/** Source node reference A. */
			readonly from: NodeRef;
			/** Target node reference B. */
			readonly to: NodeRef;
			/** Maximum hops per path. */
			readonly maxHops: number;
			/** Maximum number of paths returned. */
			readonly maxPaths: number;
			/** Whether to unwrap pub use facades. */
			readonly unwrapFacades: boolean;
	  }
	| {
			/** Monotonic request ID for response correlation. */
			readonly id: number;
			/** Layout a projected frontier with ELK.js in the Worker. */
			readonly type: "LAYOUT_ELK";
			/** Deterministic frontier hash cache key. */
			readonly projectedHash: string;
			/** Graph layout direction. */
			readonly direction: "LR" | "TB";
			/** Whether C4 boundary ports are shown. */
			readonly showC4Ports: boolean;
			/** Optional ELK layout algorithm selector. */
			readonly algorithm?: ElkLayoutAlgorithm;
			/** Optional virtual grouping mode. */
			readonly groupMode?: VirtualGroupMode;
			/** Optional layout spacing density. */
			readonly density?: ElkLayoutDensity;
			/** Optional edge routing mode. */
			readonly edgeRouting?: ElkEdgeRouting;
			/** Optional cut-plane partitions used by `groupMode: "cutplane"`. */
			readonly cutPartitions?: readonly NodeSelection[];
			/** Optional focal node key used by radial layouts. */
			readonly radialCenterKey?: string;
	  }
	| {
			/** Monotonic request ID for response correlation. */
			readonly id: number;
			/** Fetch exact edge detail between two nodes. */
			readonly type: "GET_EDGE_DETAIL";
			/** Source node reference. */
			readonly src: NodeRef;
			/** Destination node reference. */
			readonly dst: NodeRef;
			/** Whether to unwrap pub use facades. */
			readonly unwrapFacades: boolean;
	  }
	| {
			/** Monotonic request ID for response correlation. */
			readonly id: number;
			/** Build a bounded Harness Atlas Packet Markdown brief. */
			readonly type: "BUILD_ATLAS_PACKET";
			/** Active packet scope. */
			readonly scope: PacketScope;
			/** Maximum token budget for the packet. */
			readonly maxTokens: number;
	  };

/** Successful Web Worker response envelope. */
export interface RevealWorkerSuccess {
	/** Matching request ID. */
	readonly id: number;
	/** Success discriminant. */
	readonly ok: true;
	/** Response payload for the request type. */
	readonly result: unknown;
	/** Optional zero-copy transferable buffers. */
	readonly transfer?: readonly ArrayBuffer[];
}

/** Failed Web Worker response envelope. */
export interface RevealWorkerFailure {
	/** Matching request ID. */
	readonly id: number;
	/** Failure discriminant. */
	readonly ok: false;
	/** Tagged error describing the failure. */
	readonly error: RevealError;
}

/** Discriminated union of all Web Worker response messages. */
export type RevealWorkerResponse = RevealWorkerSuccess | RevealWorkerFailure;

/** One alert entry in a local diff overlay payload. */
export interface DiffAlert {
	/** Alert kind (e.g. "unsafe", "layer"). */
	readonly kind: string;
	/** Severity level (high/medium/low). */
	readonly severity: string;
	/** Repository-relative file path. */
	readonly file: string;
	/** Human-readable alert description. */
	readonly message: string;
}

/** Working-tree diff overlay payload returned by `/api/diff`. */
export interface DiffOverlayPayload {
	/** Base git ref used for the diff. */
	readonly base: string;
	/** Changed repository-relative paths. */
	readonly changed_paths: readonly string[];
	/** Mapped dense file IDs for changed paths. */
	readonly changed_file_ids: readonly number[];
	/** Overall risk tier label. */
	readonly risk_tier: string;
	/** Structured risk alerts. */
	readonly alerts: readonly DiffAlert[];
}

/** Result returned by `/api/refresh` in local mode. */
export interface RefreshResult {
	/** Whether the refresh succeeded. */
	readonly ok: boolean;
	/** Export timestamp after refresh. */
	readonly generated_utc?: string;
	/** Total indexed file count after refresh. */
	readonly total_files?: number;
	/** Resolved edge count after refresh. */
	readonly edge_count?: number;
	/** Exact resolution rate after refresh. */
	readonly resolution_rate?: number;
}

/** Input request for fetching a bounded Rust source window. */
export interface SourceWindowRequest {
	/** 40-char commit SHA pin. */
	readonly commitSha: string;
	/** Repository-relative Rust path. */
	readonly relPath: string;
	/** 1-based center line number. */
	readonly line: number;
	/** Radius clamped to [10..120]. */
	readonly radius: number;
}

/** Bounded Rust source window returned by a SourceFetcher. */
export interface SourceWindow {
	/** Repository-relative Rust path. */
	readonly relPath: string;
	/** First returned 1-based line number. */
	readonly startLine: number;
	/** Last returned 1-based line number. */
	readonly endLine: number;
	/** Returned source lines (without trailing newlines). */
	readonly lines: readonly string[];
	/** 40-char commit SHA the window was read at. */
	readonly commitSha: string;
}

/** Narrow backend port abstracting local and static bundle sources. */
export interface GraphStore {
	/** Active store mode. */
	readonly mode: "local" | "static";
	/** Return manifest metadata for the active bundle. */
	getManifest(): Promise<RevealManifest>;
	/** Return the parsed reveal-meta.json document. */
	getMeta(): Promise<RevealMetaFile>;
	/** Return raw VERATOP1 or VERABM25 bytes. */
	getBinaryPart(part: "graph" | "bm25"): Promise<ArrayBuffer>;
	/** Optional local-only git diff overlay loader. */
	getGitDiff?(baseRef?: string): Promise<DiffOverlayPayload | null>;
	/** Optional local-only bundle refresh trigger. */
	refresh?(): Promise<RefreshResult>;
}

/** Narrow backend port abstracting bounded Rust source excerpt reads. */
export interface SourceFetcher {
	/**
	 * Fetch a bounded, allowlisted source excerpt.
	 *
	 * @param input - Commit-pinned source window request.
	 * @returns Bounded source window with line numbers.
	 */
	fetchWindow(input: SourceWindowRequest): Promise<SourceWindow>;
}
