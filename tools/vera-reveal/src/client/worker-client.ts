/**
 * Typed main-thread client for the VERA Reveal Web Worker RPC protocol.
 */

import type { CutPlaneResult } from "../engine/cut-plane";
import type { PathTraceResult } from "../engine/path-tracer";
import type { ProjectedGraph } from "../engine/projection";
import type { SalienceResult } from "../engine/salience";
import type { AtlasPacketOutput } from "../export/atlas-packet";
import type {
	ElkEdgeRouting,
	ElkLayoutAlgorithm,
	ElkLayoutDensity,
	FrontierSpec,
	NodeRef,
	NodeSelection,
	PacketScope,
	ProjectionOptions,
	RevealMetaFile,
	RevealWorkerRequest,
	RevealWorkerResponse,
	VirtualGroupMode,
} from "../shared/contracts";
import type { LaidOutSubgraph } from "../worker/elk-layout";
import type { EdgeDetailResult } from "../worker/reveal.worker";

/** Minimal Web Worker surface consumed by the client factory. */
export interface WorkerLike {
	/**
	 * Post a message to the Worker with optional transferables.
	 *
	 * @param message - Request payload.
	 * @param transfer - Transferable list.
	 */
	postMessage(message: unknown, transfer?: Transferable[]): void;
	/**
	 * Register a message event listener on the Worker.
	 *
	 * @param type - Event type ("message").
	 * @param listener - Event listener callback.
	 */
	addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

/** Optional layout strategy fields forwarded with `LAYOUT_ELK` requests. */
export interface LayoutElkClientOptions {
	/** Active ELK layout algorithm. */
	readonly algorithm?: ElkLayoutAlgorithm;
	/** Active virtual regrouping mode. */
	readonly groupMode?: VirtualGroupMode;
	/** Active spacing density preset. */
	readonly density?: ElkLayoutDensity;
	/** Active edge routing mode. */
	readonly edgeRouting?: ElkEdgeRouting;
	/** Active cut-plane partitions for swimlane grouping. */
	readonly cutPartitions?: readonly NodeSelection[];
	/** Optional radial focal node key. */
	readonly radialCenterKey?: string;
}

/** Typed RPC client bound to one Web Worker instance. */
export interface RevealWorkerClient {
	/**
	 * Initialize the Worker with parsed meta and transferred binary buffers.
	 *
	 * @param meta - Parsed reveal-meta.json document.
	 * @param graphBuf - Transferable VERATOP1 buffer.
	 * @param bm25Buf - Transferable VERABM25 buffer.
	 * @returns Initialization counts.
	 */
	initBundle(
		meta: RevealMetaFile,
		graphBuf: ArrayBuffer,
		bm25Buf: ArrayBuffer,
	): Promise<{
		readonly initialized: boolean;
		readonly nodeCount: number;
		readonly edgeCount: number;
		readonly termCount: number;
	}>;
	/**
	 * Request mixed-resolution frontier projection.
	 *
	 * @param frontier - Active frontier specification.
	 * @param options - Projection options.
	 * @returns Projected graph.
	 */
	projectFrontier(frontier: FrontierSpec, options: ProjectionOptions): Promise<ProjectedGraph>;
	/**
	 * Request BM25 + structural salience field scoring.
	 *
	 * @param query - Raw query string.
	 * @param includeTests - Whether test files participate.
	 * @param topK - Maximum number of top hits.
	 * @returns Salience result.
	 */
	searchSalience(query: string, includeTests: boolean, topK: number): Promise<SalienceResult>;
	/**
	 * Request single- or multi-subsystem cut-plane computation.
	 *
	 * @param partitions - Node partitions.
	 * @param unwrapFacades - Whether to unwrap facades.
	 * @param prunedSymbolIds - Optional virtually pruned symbol IDs.
	 * @returns Cut-plane result.
	 */
	computeCutPlane(
		partitions: readonly NodeSelection[],
		unwrapFacades: boolean,
		prunedSymbolIds?: readonly number[],
	): Promise<CutPlaneResult>;
	/**
	 * Request why-path tracing from A to B.
	 *
	 * @param from - Source node reference.
	 * @param to - Target node reference.
	 * @param maxHops - Maximum hops per path.
	 * @param maxPaths - Maximum paths returned.
	 * @param unwrapFacades - Whether to unwrap facades.
	 * @returns Path trace result.
	 */
	tracePaths(
		from: NodeRef,
		to: NodeRef,
		maxHops: number,
		maxPaths: number,
		unwrapFacades: boolean,
	): Promise<PathTraceResult>;
	/**
	 * Request exact edge detail between two nodes.
	 *
	 * @param src - Source node reference.
	 * @param dst - Destination node reference.
	 * @param unwrapFacades - Whether to unwrap facades.
	 * @returns Edge detail result.
	 */
	getEdgeDetail(src: NodeRef, dst: NodeRef, unwrapFacades: boolean): Promise<EdgeDetailResult>;
	/**
	 * Request off-thread ELK.js compound layout for the latest projected frontier.
	 *
	 * @param projectedHash - Deterministic frontier hash used as cache key.
	 * @param direction - Layout direction (`LR` or `TB`).
	 * @param showC4Ports - Whether C4 boundary ports are pinned to expanded C3 nodes.
	 * @param options - Optional algorithm, grouping, density, routing, and cut-plane options.
	 * @returns Laid-out subgraph with absolute geometry and routes.
	 */
	layoutElk(
		projectedHash: string,
		direction: "LR" | "TB",
		showC4Ports: boolean,
		options?: LayoutElkClientOptions,
	): Promise<LaidOutSubgraph>;
	/**
	 * Request a bounded deterministic Harness Atlas Packet from the Worker.
	 *
	 * @param scope - Active packet scope.
	 * @param maxTokens - Character budget ceiling for the packet.
	 * @returns Markdown packet, Mermaid diagram, and stats.
	 */
	buildAtlasPacket(scope: PacketScope, maxTokens: number): Promise<AtlasPacketOutput>;
}

interface PendingRequest {
	readonly resolve: (value: unknown) => void;
	readonly reject: (reason: unknown) => void;
}

/**
 * Create a typed RPC client facade over a Worker instance.
 *
 * @param worker - Worker instance implementing the minimal WorkerLike surface.
 * @returns Promise-based typed client.
 */
export function createRevealWorkerClient(worker: WorkerLike): RevealWorkerClient {
	const pending = new Map<number, PendingRequest>();
	let nextId = 1;
	worker.addEventListener("message", (event) => {
		const data = (event as MessageEvent<RevealWorkerResponse>).data;
		if (typeof data !== "object" || data === null) {
			return;
		}
		const request = pending.get(data.id);
		if (request === undefined) {
			return;
		}
		pending.delete(data.id);
		if (data.ok) {
			request.resolve(data.result);
		} else {
			request.reject(data.error);
		}
	});
	const dispatch = (
		build: (id: number) => RevealWorkerRequest,
		transfer: Transferable[],
	): Promise<unknown> =>
		new Promise((resolve, reject) => {
			const id = nextId;
			nextId += 1;
			pending.set(id, { resolve, reject });
			try {
				worker.postMessage(build(id), transfer);
			} catch (error) {
				pending.delete(id);
				reject(error);
			}
		});
	return {
		initBundle: async (meta, graphBuf, bm25Buf) =>
			(await dispatch(
				(id) => ({ id, type: "INIT_BUNDLE", meta, graphBuf, bm25Buf }),
				[graphBuf, bm25Buf],
			)) as {
				readonly initialized: boolean;
				readonly nodeCount: number;
				readonly edgeCount: number;
				readonly termCount: number;
			},
		projectFrontier: async (frontier, options) =>
			(await dispatch(
				(id) => ({ id, type: "PROJECT_FRONTIER", frontier, options }),
				[],
			)) as ProjectedGraph,
		searchSalience: async (query, includeTests, topK) =>
			(await dispatch(
				(id) => ({ id, type: "SEARCH_SALIENCE", query, includeTests, topK }),
				[],
			)) as SalienceResult,
		computeCutPlane: async (partitions, unwrapFacades, prunedSymbolIds) =>
			(await dispatch(
				(id) => ({
					id,
					type: "COMPUTE_CUT_PLANE",
					partitions,
					unwrapFacades,
					...(prunedSymbolIds !== undefined ? { prunedSymbolIds } : {}),
				}),
				[],
			)) as CutPlaneResult,
		tracePaths: async (from, to, maxHops, maxPaths, unwrapFacades) =>
			(await dispatch(
				(id) => ({
					id,
					type: "TRACE_PATHS",
					from,
					to,
					maxHops,
					maxPaths,
					unwrapFacades,
				}),
				[],
			)) as PathTraceResult,
		getEdgeDetail: async (src, dst, unwrapFacades) =>
			(await dispatch(
				(id) => ({ id, type: "GET_EDGE_DETAIL", src, dst, unwrapFacades }),
				[],
			)) as EdgeDetailResult,
		layoutElk: async (projectedHash, direction, showC4Ports, options) =>
			(await dispatch(
				(id) => ({
					id,
					type: "LAYOUT_ELK",
					projectedHash,
					direction,
					showC4Ports,
					...(options?.algorithm !== undefined ? { algorithm: options.algorithm } : {}),
					...(options?.groupMode !== undefined ? { groupMode: options.groupMode } : {}),
					...(options?.density !== undefined ? { density: options.density } : {}),
					...(options?.edgeRouting !== undefined
						? { edgeRouting: options.edgeRouting }
						: {}),
					...(options?.cutPartitions !== undefined
						? { cutPartitions: options.cutPartitions }
						: {}),
					...(options?.radialCenterKey !== undefined
						? { radialCenterKey: options.radialCenterKey }
						: {}),
				}),
				[],
			)) as LaidOutSubgraph,
		buildAtlasPacket: async (scope, maxTokens) =>
			(await dispatch(
				(id) => ({
					id,
					type: "BUILD_ATLAS_PACKET",
					scope,
					maxTokens,
				}),
				[],
			)) as AtlasPacketOutput,
	};
}
