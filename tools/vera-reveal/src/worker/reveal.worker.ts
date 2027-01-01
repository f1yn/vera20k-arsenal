/**
 * Dedicated VERA Reveal Web Worker RPC entrypoint.
 */

import { computeCutPlane, resolveNodeRefFileIds } from "../engine/cut-plane";
import { traceWhyPaths } from "../engine/path-tracer";
import { projectFrontier } from "../engine/projection";
import { computeElkSubgraphLayout, computeProjectedHash } from "./elk-layout";
import { buildHarnessAtlasPacket, type AtlasPacketOutput } from "../export/atlas-packet";
import { computeSalienceField } from "../engine/salience";
import { parseVeratop1 } from "../engine/veratop-reader";
import { parseVerabm25 } from "../engine/verabm25-reader";
import type { CutPlaneResult } from "../engine/cut-plane";
import type { PathTraceResult } from "../engine/path-tracer";
import type { ProjectedGraph } from "../engine/projection";
import type { SalienceResult } from "../engine/salience";
import type { ParsedVerabm25 } from "../engine/verabm25-reader";
import type { ParsedVeratop1 } from "../engine/veratop-reader";
import type {
	RevealMetaFile,
	RevealWorkerRequest,
	RevealWorkerResponse,
} from "../shared/contracts";
import { createRevealError, isRevealError } from "../shared/errors";
import type { RevealError } from "../shared/errors";

/** One detailed edge returned by GET_EDGE_DETAIL. */
export interface EdgeDetailEdge {
	/** Source dense file ID. */
	readonly srcFileId: number;
	/** Destination dense file ID. */
	readonly dstFileId: number;
	/** Edge flag bitmask. */
	readonly flags: number;
	/** Imported symbol IDs on the edge. */
	readonly symbolIds: readonly number[];
}

/** Result payload for GET_EDGE_DETAIL requests. */
export interface EdgeDetailResult {
	/** Matching edges between the requested nodes. */
	readonly edges: readonly EdgeDetailEdge[];
	/** Number of matched edges. */
	readonly totalEdges: number;
	/** Number of distinct symbol IDs across matched edges. */
	readonly totalSymbols: number;
}

/** Handler response envelope plus zero-copy transferables. */
export interface WorkerHandlerResult {
	/** Response message to post back to the main thread. */
	readonly response: RevealWorkerResponse;
	/** ArrayBuffers to transfer with postMessage. */
	readonly transfer: readonly ArrayBuffer[];
}

/** Worker request handler with synchronous CSR branches and async ELK layout. */
export interface RevealWorkerMessageHandler {
	/**
	 * Lay out a projected frontier through ELK.js.
	 *
	 * @param request - LAYOUT_ELK request carrying the frontier hash and toggles.
	 * @returns Promise resolving to the laid-out subgraph response envelope.
	 */
	(
		request: Extract<RevealWorkerRequest, { readonly type: "LAYOUT_ELK" }>,
	): Promise<WorkerHandlerResult>;
	/**
	 * Handle any synchronous Phase 2 CSR operator request.
	 *
	 * @param request - Synchronous Worker RPC request.
	 * @returns Response envelope plus transferred buffers.
	 */
	(request: Exclude<RevealWorkerRequest, { readonly type: "LAYOUT_ELK" }>): WorkerHandlerResult;
	/**
	 * Handle a generic Worker RPC request.
	 *
	 * @param request - Any Worker RPC request variant.
	 * @returns Response envelope (LAYOUT_ELK callers should use the async overload).
	 */
	(request: RevealWorkerRequest): WorkerHandlerResult;
}

interface WorkerProjectionState {
	readonly projected: ProjectedGraph;
	readonly c2Lens: "crates" | "subsystems";
	readonly hash: string;
}

interface WorkerState {
	meta: RevealMetaFile | null;
	graph: ParsedVeratop1 | null;
	bm25: ParsedVerabm25 | null;
	lastProjection: WorkerProjectionState | null;
	projectionsByHash: Map<string, WorkerProjectionState>;
}

interface WorkerScopeLike {
	readonly document?: unknown;
	readonly postMessage?: (message: unknown, transfer?: readonly Transferable[]) => void;
	readonly addEventListener?: (
		type: string,
		listener: (event: { readonly data: unknown }) => void,
	) => void;
}

function normalizeError(error: unknown): RevealError {
	if (isRevealError(error)) {
		return error;
	}
	if (error instanceof Error) {
		return createRevealError("SCHEMA_MISMATCH", error.message);
	}
	return createRevealError("SCHEMA_MISMATCH", "worker request failed");
}

function requireState(state: WorkerState): {
	meta: RevealMetaFile;
	graph: ParsedVeratop1;
	bm25: ParsedVerabm25;
} {
	if (state.meta === null || state.graph === null || state.bm25 === null) {
		throw createRevealError("BRIDGE_UNAVAILABLE", "worker bundle is not initialized");
	}
	return { meta: state.meta, graph: state.graph, bm25: state.bm25 };
}

function computeEdgeDetail(
	graph: ParsedVeratop1,
	meta: RevealMetaFile,
	request: Extract<RevealWorkerRequest, { type: "GET_EDGE_DETAIL" }>,
): EdgeDetailResult {
	const activeLimit = Math.min(meta.files.length, graph.nodeCount);
	const fromFiles = resolveNodeRefFileIds(request.src, meta, activeLimit);
	const toFiles = new Set(resolveNodeRefFileIds(request.dst, meta, activeLimit));
	const rowPtr = request.unwrapFacades ? graph.unwrappedRowPtr : graph.rowPtr;
	const dstFile = request.unwrapFacades ? graph.unwrappedDstFile : graph.dstFile;
	const edgeFlags = request.unwrapFacades ? graph.unwrappedEdgeFlags : graph.edgeFlags;
	const symSliceOff = request.unwrapFacades ? graph.unwrappedSymSliceOff : graph.symSliceOff;
	const edgeSymIds = request.unwrapFacades ? graph.unwrappedEdgeSymIds : graph.edgeSymIds;
	const edges: EdgeDetailEdge[] = [];
	const allSymbols = new Set<number>();
	for (const srcFileId of fromFiles) {
		const start = rowPtr[srcFileId] ?? 0;
		const end = rowPtr[srcFileId + 1] ?? start;
		for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
			const dstFileId = dstFile[edgeIndex] ?? 0;
			if (!toFiles.has(dstFileId)) {
				continue;
			}
			const symStart = symSliceOff[edgeIndex] ?? 0;
			const symEnd = symSliceOff[edgeIndex + 1] ?? symStart;
			const symbolIds: number[] = [];
			for (let symIndex = symStart; symIndex < symEnd; symIndex += 1) {
				const symbolId = edgeSymIds[symIndex];
				if (symbolId !== undefined) {
					symbolIds.push(symbolId);
					allSymbols.add(symbolId);
				}
			}
			edges.push({
				srcFileId,
				dstFileId,
				flags: edgeFlags[edgeIndex] ?? 0,
				symbolIds,
			});
		}
	}
	return { edges, totalEdges: edges.length, totalSymbols: allSymbols.size };
}

/**
 * Create a stateful synchronous message handler for all Worker RPC variants.
 *
 * @returns Handler accepting a RevealWorkerRequest and returning response plus transfers.
 */
export function createWorkerMessageHandler(): RevealWorkerMessageHandler {
	const state: WorkerState = {
		meta: null,
		graph: null,
		bm25: null,
		lastProjection: null,
		projectionsByHash: new Map<string, WorkerProjectionState>(),
	};
	const handle = (
		request: RevealWorkerRequest,
	): WorkerHandlerResult | Promise<WorkerHandlerResult> => {
		try {
			switch (request.type) {
				case "INIT_BUNDLE": {
					const graph = parseVeratop1(request.graphBuf, request.meta.files.length);
					const bm25 = parseVerabm25(request.bm25Buf, request.meta.files.length);
					state.meta = request.meta;
					state.graph = graph;
					state.bm25 = bm25;
					return {
						response: {
							id: request.id,
							ok: true,
							result: {
								initialized: true,
								nodeCount: graph.nodeCount,
								edgeCount: graph.edgeCount,
								termCount: bm25.termCount,
							},
						},
						transfer: [],
					};
				}
				case "PROJECT_FRONTIER": {
					const { meta, graph } = requireState(state);
					const projected: ProjectedGraph = projectFrontier(
						graph,
						meta,
						request.frontier,
						request.options,
					);
					const hash = computeProjectedHash(projected, request.frontier.c2Lens);
					const projection: WorkerProjectionState = {
						projected,
						c2Lens: request.frontier.c2Lens,
						hash,
					};
					state.lastProjection = projection;
					state.projectionsByHash.delete(hash);
					state.projectionsByHash.set(hash, projection);
					if (state.projectionsByHash.size > 32) {
						const oldest = state.projectionsByHash.keys().next().value;
						if (oldest !== undefined) {
							state.projectionsByHash.delete(oldest);
						}
					}
					return {
						response: { id: request.id, ok: true, result: projected },
						transfer: [],
					};
				}
				case "SEARCH_SALIENCE": {
					const { meta, graph, bm25 } = requireState(state);
					const result: SalienceResult = computeSalienceField(
						bm25,
						meta,
						request.query,
						request.includeTests,
						request.topK,
						graph,
					);
					const buffer = result.salience.buffer as ArrayBuffer;
					return {
						response: { id: request.id, ok: true, result },
						transfer: [buffer],
					};
				}
				case "COMPUTE_CUT_PLANE": {
					const { meta, graph } = requireState(state);
					const result: CutPlaneResult = computeCutPlane(
						graph,
						meta,
						request.partitions,
						{
							unwrapFacades: request.unwrapFacades,
							includeTests: true,
							...(request.prunedSymbolIds !== undefined
								? { prunedSymbolIds: request.prunedSymbolIds }
								: {}),
						},
					);
					return {
						response: { id: request.id, ok: true, result },
						transfer: [],
					};
				}
				case "TRACE_PATHS": {
					const { meta, graph } = requireState(state);
					const result: PathTraceResult = traceWhyPaths(
						graph,
						meta,
						request.from,
						request.to,
						{
							maxHops: request.maxHops,
							maxPaths: request.maxPaths,
							unwrapFacades: request.unwrapFacades,
						},
					);
					return {
						response: { id: request.id, ok: true, result },
						transfer: [],
					};
				}
				case "GET_EDGE_DETAIL": {
					const { meta, graph } = requireState(state);
					const result = computeEdgeDetail(graph, meta, request);
					return {
						response: { id: request.id, ok: true, result },
						transfer: [],
					};
				}
				case "LAYOUT_ELK": {
					const { meta, graph } = requireState(state);
					const projection =
						(request.projectedHash !== ""
							? state.projectionsByHash.get(request.projectedHash)
							: undefined) ?? state.lastProjection;
					if (projection === null) {
						throw createRevealError(
							"BRIDGE_UNAVAILABLE",
							"worker has no projected frontier available for ELK layout",
						);
					}
					return computeElkSubgraphLayout(projection.projected, meta, {
						direction: request.direction,
						showC4Ports: request.showC4Ports,
						projectedHash:
							request.projectedHash !== "" ? request.projectedHash : projection.hash,
						c2Lens: projection.c2Lens,
						parsedGraph: graph,
						...(request.algorithm !== undefined
							? { algorithm: request.algorithm }
							: {}),
						...(request.groupMode !== undefined
							? { groupMode: request.groupMode }
							: {}),
						...(request.density !== undefined ? { density: request.density } : {}),
						...(request.edgeRouting !== undefined
							? { edgeRouting: request.edgeRouting }
							: {}),
						...(request.cutPartitions !== undefined
							? { cutPartitions: request.cutPartitions }
							: {}),
						...(request.radialCenterKey !== undefined
							? { radialCenterKey: request.radialCenterKey }
							: {}),
					}).then(
						(layout) => ({
							response: { id: request.id, ok: true, result: layout },
							transfer: [],
						}),
						(error: unknown) => ({
							response: { id: request.id, ok: false, error: normalizeError(error) },
							transfer: [],
						}),
					);
				}
				case "BUILD_ATLAS_PACKET": {
					const { meta, graph } = requireState(state);
					const packet: AtlasPacketOutput = buildHarnessAtlasPacket({
						meta,
						parsed: graph,
						scope: request.scope,
						maxChars: request.maxTokens > 0 ? request.maxTokens : 60_000,
						c2Lens: state.lastProjection?.c2Lens ?? "crates",
						projected: state.lastProjection?.projected ?? null,
					});
					return {
						response: { id: request.id, ok: true, result: packet },
						transfer: [],
					};
				}
				default: {
					const exhaustive: never = request;
					throw createRevealError(
						"SCHEMA_MISMATCH",
						`unknown worker request type: ${(exhaustive as { type?: unknown }).type === undefined ? "null" : "invalid"}`,
					);
				}
			}
		} catch (error) {
			return {
				response: { id: request.id, ok: false, error: normalizeError(error) },
				transfer: [],
			};
		}
	};
	return handle as unknown as RevealWorkerMessageHandler;
}

function installWorkerRuntime(): void {
	const scope = globalThis as unknown as WorkerScopeLike;
	if (
		typeof scope.postMessage !== "function" ||
		typeof scope.addEventListener !== "function" ||
		scope.document !== undefined
	) {
		return;
	}
	const handler = createWorkerMessageHandler();
	const postMessage = scope.postMessage.bind(scope);
	const addEventListener = scope.addEventListener.bind(scope);
	addEventListener("message", (event) => {
		const request = event.data as Partial<RevealWorkerRequest> | null;
		if (request === null || typeof request !== "object" || typeof request.type !== "string") {
			return;
		}
		void Promise.resolve(handler(request as RevealWorkerRequest)).then((result) => {
			postMessage(result.response, [...result.transfer]);
		});
	});
}

installWorkerRuntime();
