/**
 * Mixed-resolution frontier projection and neighborhood slicing operators (INV-09, INV-10).
 */

import type { FrontierSpec, NodeRef, ProjectionOptions, RevealMetaFile } from "../shared/contracts";
import type { ParsedVeratop1 } from "./veratop-reader";

/** One projected node at C1, C2, or C3 resolution. */
export interface ProjectedNode {
	/** Stable key (`c1:<id>`, `c2:<lens>:<id>`, `c3:<fileId>`). */
	readonly key: string;
	/** Projected abstraction level. */
	readonly level: 1 | 2 | 3;
	/** Dense ID within the level's table. */
	readonly id: number;
	/** Number of underlying active C3 files collapsed into this node. */
	readonly childCount: number;
}

/** One folded directed bundle edge between projected nodes. */
export interface ProjectedBundleEdge {
	/** Source projected node key. */
	readonly srcKey: string;
	/** Destination projected node key. */
	readonly dstKey: string;
	/** Source projected node index. */
	readonly src: number;
	/** Destination projected node index. */
	readonly dst: number;
	/** Number of constituent raw C3 edges folded into this bundle. */
	readonly rawEdgeCount: number;
	/** Bitwise OR of all constituent EdgeFlags. */
	readonly flags: number;
	/** Number of unique C4 symbol IDs imported across the bundle. */
	readonly uniqueSymbolCount: number;
	/** Bounded top-K unique symbol IDs for hover badges. */
	readonly topSymbolIds: readonly number[];
}

/** Result of projecting a mixed-resolution frontier. */
export interface ProjectedGraph {
	/** Projected nodes sorted deterministically by (level, id). */
	readonly nodes: readonly ProjectedNode[];
	/** Projected edges sorted deterministically by (src, dst). */
	readonly edges: readonly ProjectedBundleEdge[];
	/** Number of projected nodes. */
	readonly nodeCount: number;
	/** Number of projected bundle edges. */
	readonly edgeCount: number;
	/** Active dense file limit (production-only when includeTests is false). */
	readonly activeNodeLimit: number;
	/** Whether facade-unwrapped CSR edges were used. */
	readonly unwrapFacades: boolean;
}

/** One induced edge in a neighborhood slice. */
export interface NeighborhoodEdge {
	/** Source dense file ID. */
	readonly srcFileId: number;
	/** Destination dense file ID. */
	readonly dstFileId: number;
	/** Edge flag bitmask. */
	readonly flags: number;
	/** Imported symbol IDs on this edge. */
	readonly symbolIds: readonly number[];
}

/** Result of an upstream/downstream neighborhood slice N±k(S). */
export interface NeighborhoodSlice {
	/** Active seed file IDs. */
	readonly seedFileIds: readonly number[];
	/** Reached file IDs sorted ascending. */
	readonly nodes: readonly number[];
	/** Signed hop distance per reached file (negative upstream, positive downstream). */
	readonly distances: ReadonlyMap<number, number>;
	/** Induced edges whose endpoints both survive. */
	readonly edges: readonly NeighborhoodEdge[];
}

/** Options for neighborhood slicing. */
export interface NeighborhoodSliceOptions {
	/** Maximum upstream reverse-CSR hops (clamped to 0..3). */
	readonly up: number;
	/** Maximum downstream forward-CSR hops (clamped to 0..3). */
	readonly down: number;
	/** Whether test files participate (default true). */
	readonly includeTests?: boolean;
	/** Production file count used when includeTests is false. */
	readonly prodFileCount?: number;
	/** Whether to traverse facade-unwrapped edges. */
	readonly unwrapFacades?: boolean;
}

interface BundleAcc {
	readonly src: number;
	readonly dst: number;
	rawEdgeCount: number;
	flags: number;
	symbolSet: Set<number> | undefined;
}

const TOP_SYMBOL_LIMIT = 8;

function addSymbols(
	symbolSet: Set<number> | undefined,
	edgeSymIds: Uint32Array,
	start: number,
	end: number,
): Set<number> | undefined {
	if (end <= start) {
		return symbolSet;
	}
	const target = symbolSet ?? new Set<number>();
	for (let index = start; index < end; index += 1) {
		const symbolId = edgeSymIds[index];
		if (symbolId !== undefined) {
			target.add(symbolId);
		}
	}
	return target;
}

function keyForNodeRef(ref: NodeRef, frontier: FrontierSpec): string | null {
	if (ref.level === 1) {
		return `c1:${ref.id}`;
	}
	if (ref.level === 2) {
		return `c2:${ref.c2Lens ?? frontier.c2Lens}:${ref.id}`;
	}
	if (ref.level === 3) {
		return `c3:${ref.id}`;
	}
	return null;
}

function isolateProjectedGraph(
	nodes: readonly ProjectedNode[],
	edges: readonly ProjectedBundleEdge[],
	frontier: FrontierSpec,
	unwrapFacades: boolean,
	activeNodeLimit: number,
): ProjectedGraph {
	const seeds: number[] = [];
	const indexByKey = new Map<string, number>();
	for (let index = 0; index < nodes.length; index += 1) {
		const node = nodes[index];
		if (node !== undefined) {
			indexByKey.set(node.key, index);
		}
	}
	for (const ref of frontier.isolatedNodeIds ?? []) {
		const key = keyForNodeRef(ref, frontier);
		if (key === null) {
			continue;
		}
		const index = indexByKey.get(key);
		if (index !== undefined) {
			seeds.push(index);
		}
	}
	const nodeCount = nodes.length;
	const forward: number[][] = Array.from({ length: nodeCount }, () => []);
	const reverse: number[][] = Array.from({ length: nodeCount }, () => []);
	for (const edge of edges) {
		forward[edge.src]?.push(edge.dst);
		reverse[edge.dst]?.push(edge.src);
	}
	const up = Math.max(0, Math.min(3, Math.trunc(frontier.hopRadius?.up ?? 0)));
	const down = Math.max(0, Math.min(3, Math.trunc(frontier.hopRadius?.down ?? 0)));
	const keep = new Uint8Array(nodeCount);
	const queue: number[] = [];
	for (const seed of seeds) {
		keep[seed] = 1;
		queue.push(seed);
	}
	let cursor = 0;
	const upstreamDist = new Map<number, number>();
	while (cursor < queue.length) {
		const current = queue[cursor];
		cursor += 1;
		if (current === undefined) {
			continue;
		}
		const dist = upstreamDist.get(current) ?? 0;
		if (dist >= up) {
			continue;
		}
		for (const neighbor of reverse[current] ?? []) {
			if (keep[neighbor] !== 1) {
				keep[neighbor] = 1;
				upstreamDist.set(neighbor, dist + 1);
				queue.push(neighbor);
			}
		}
	}
	const downstreamQueue = seeds.slice();
	cursor = 0;
	const downstreamDist = new Map<number, number>();
	while (cursor < downstreamQueue.length) {
		const current = downstreamQueue[cursor];
		cursor += 1;
		if (current === undefined) {
			continue;
		}
		const dist = downstreamDist.get(current) ?? 0;
		if (dist >= down) {
			continue;
		}
		for (const neighbor of forward[current] ?? []) {
			if (keep[neighbor] !== 1) {
				keep[neighbor] = 1;
				downstreamDist.set(neighbor, dist + 1);
				downstreamQueue.push(neighbor);
			}
		}
	}
	const newIndex = new Int32Array(nodeCount).fill(-1);
	const keptNodes: ProjectedNode[] = [];
	for (let oldIndex = 0; oldIndex < nodeCount; oldIndex += 1) {
		if (keep[oldIndex] === 1) {
			const node = nodes[oldIndex];
			if (node !== undefined) {
				newIndex[oldIndex] = keptNodes.length;
				keptNodes.push(node);
			}
		}
	}
	const keptEdges: ProjectedBundleEdge[] = [];
	for (const edge of edges) {
		const newSrc = newIndex[edge.src] ?? -1;
		const newDst = newIndex[edge.dst] ?? -1;
		if (newSrc < 0 || newDst < 0) {
			continue;
		}
		keptEdges.push({ ...edge, src: newSrc, dst: newDst });
	}
	return {
		nodes: keptNodes,
		edges: keptEdges,
		nodeCount: keptNodes.length,
		edgeCount: keptEdges.length,
		activeNodeLimit,
		unwrapFacades,
	};
}

/**
 * Project a mixed-resolution C1/C2/C3 frontier over a parsed VERATOP1 graph.
 *
 * @param parsed - Parsed VERATOP1 artifact.
 * @param meta - Matching reveal-meta.json document.
 * @param frontier - Frontier expansion and test-inclusion specification.
 * @param options - Projection options (facade unwrap, min weight, guard filter).
 * @returns Deterministic projected graph with exact edge conservation (INV-09).
 */
export function projectFrontier(
	parsed: ParsedVeratop1,
	meta: RevealMetaFile,
	frontier: FrontierSpec,
	options: ProjectionOptions,
): ProjectedGraph {
	const activeNodeLimit = frontier.includeTests
		? Math.min(meta.files.length, parsed.nodeCount)
		: Math.min(meta.meta.prod_file_count, parsed.nodeCount);
	const expandedC1 = new Set(frontier.expandedC1);
	const expandedC2 = new Set(frontier.expandedC2);
	const guardMask = options.guardFilterMask;
	const domainCount = Math.max(meta.domains.length, 1);
	const containerCount =
		frontier.c2Lens === "crates"
			? Math.max(meta.crates.length, 1)
			: Math.max(meta.subsystems.length, 1);
	const visLevel = new Uint8Array(activeNodeLimit);
	const visId = new Int32Array(activeNodeLimit);
	const c1Counts = new Uint32Array(domainCount);
	const c2Counts = new Uint32Array(containerCount);
	const c3Present = new Uint8Array(activeNodeLimit);
	let allC3 = true;
	for (let fileId = 0; fileId < activeNodeLimit; fileId += 1) {
		const record = meta.files[fileId];
		if (record === undefined) {
			continue;
		}
		if (guardMask !== undefined && guardMask !== 0 && (record[9] & guardMask) === 0) {
			continue;
		}
		const domainId = record[3];
		if (!expandedC1.has(domainId)) {
			visLevel[fileId] = 1;
			visId[fileId] = domainId;
			c1Counts[domainId] = (c1Counts[domainId] ?? 0) + 1;
			allC3 = false;
			continue;
		}
		const containerId = frontier.c2Lens === "crates" ? record[1] : record[2];
		if (!expandedC2.has(containerId)) {
			visLevel[fileId] = 2;
			visId[fileId] = containerId;
			c2Counts[containerId] = (c2Counts[containerId] ?? 0) + 1;
			allC3 = false;
			continue;
		}
		visLevel[fileId] = 3;
		visId[fileId] = fileId;
		c3Present[fileId] = 1;
	}
	const nodes: ProjectedNode[] = [];
	const c1Index = new Int32Array(domainCount).fill(-1);
	const c2Index = new Int32Array(containerCount).fill(-1);
	const fileNodeIndex = new Int32Array(activeNodeLimit).fill(-1);
	for (let id = 0; id < domainCount; id += 1) {
		const count = c1Counts[id] ?? 0;
		if (count > 0) {
			c1Index[id] = nodes.length;
			nodes.push({ key: `c1:${id}`, level: 1, id, childCount: count });
		}
	}
	for (let id = 0; id < containerCount; id += 1) {
		const count = c2Counts[id] ?? 0;
		if (count > 0) {
			c2Index[id] = nodes.length;
			nodes.push({
				key: `c2:${frontier.c2Lens}:${id}`,
				level: 2,
				id,
				childCount: count,
			});
		}
	}
	for (let fileId = 0; fileId < activeNodeLimit; fileId += 1) {
		if (c3Present[fileId] === 1) {
			fileNodeIndex[fileId] = nodes.length;
			nodes.push({ key: `c3:${fileId}`, level: 3, id: fileId, childCount: 1 });
		}
	}
	for (let fileId = 0; fileId < activeNodeLimit; fileId += 1) {
		const level = visLevel[fileId] ?? 0;
		if (level === 1) {
			fileNodeIndex[fileId] = c1Index[visId[fileId] ?? 0] ?? -1;
		} else if (level === 2) {
			fileNodeIndex[fileId] = c2Index[visId[fileId] ?? 0] ?? -1;
		}
	}

	const rowPtr = options.unwrapFacades ? parsed.unwrappedRowPtr : parsed.rowPtr;
	const dstFile = options.unwrapFacades ? parsed.unwrappedDstFile : parsed.dstFile;
	const edgeFlags = options.unwrapFacades ? parsed.unwrappedEdgeFlags : parsed.edgeFlags;
	const symSliceOff = options.unwrapFacades ? parsed.unwrappedSymSliceOff : parsed.symSliceOff;
	const edgeSymIds = options.unwrapFacades ? parsed.unwrappedEdgeSymIds : parsed.edgeSymIds;
	const minWeight = Math.max(1, Math.trunc(options.minEdgeWeight || 1));
	const edges: ProjectedBundleEdge[] = [];
	const pushEdge = (
		src: number,
		dst: number,
		rawEdgeCount: number,
		flags: number,
		symbolSet: Set<number> | undefined,
	): void => {
		if (rawEdgeCount < minWeight) {
			return;
		}
		const srcNode = nodes[src];
		const dstNode = nodes[dst];
		if (srcNode === undefined || dstNode === undefined) {
			return;
		}
		let topSymbolIds: number[] = [];
		if (symbolSet !== undefined) {
			topSymbolIds = Array.from(symbolSet).slice(0, TOP_SYMBOL_LIMIT);
			topSymbolIds.sort((left, right) => left - right);
		}
		edges.push({
			srcKey: srcNode.key,
			dstKey: dstNode.key,
			src,
			dst,
			rawEdgeCount,
			flags,
			uniqueSymbolCount: symbolSet?.size ?? 0,
			topSymbolIds,
		});
	};
	if (allC3) {
		let curSrc = -1;
		let curDst = -1;
		let curCount = 0;
		let curFlags = 0;
		let curSymbolSet: Set<number> | undefined;
		const flush = (): void => {
			if (curSrc >= 0) {
				pushEdge(curSrc, curDst, curCount, curFlags, curSymbolSet);
			}
			curSrc = -1;
			curDst = -1;
			curCount = 0;
			curFlags = 0;
			curSymbolSet = undefined;
		};
		for (let srcFile = 0; srcFile < activeNodeLimit; srcFile += 1) {
			const srcNode = fileNodeIndex[srcFile] ?? -1;
			if (srcNode < 0) {
				continue;
			}
			const start = rowPtr[srcFile] ?? 0;
			const end = rowPtr[srcFile + 1] ?? start;
			for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
				const dstFileId = dstFile[edgeIndex] ?? 0;
				if (dstFileId >= activeNodeLimit) {
					continue;
				}
				const dstNode = fileNodeIndex[dstFileId] ?? -1;
				if (dstNode < 0 || dstNode === srcNode) {
					continue;
				}
				const symStart = symSliceOff[edgeIndex] ?? 0;
				const symEnd = symSliceOff[edgeIndex + 1] ?? symStart;
				if (srcNode === curSrc && dstNode === curDst) {
					curCount += 1;
					curFlags |= edgeFlags[edgeIndex] ?? 0;
					curSymbolSet = addSymbols(curSymbolSet, edgeSymIds, symStart, symEnd);
				} else {
					flush();
					curSrc = srcNode;
					curDst = dstNode;
					curCount = 1;
					curFlags = edgeFlags[edgeIndex] ?? 0;
					curSymbolSet = addSymbols(undefined, edgeSymIds, symStart, symEnd);
				}
			}
		}
		flush();
	} else {
		const nodeCount = nodes.length;
		const bundles = new Map<number, BundleAcc>();
		for (let srcFile = 0; srcFile < activeNodeLimit; srcFile += 1) {
			const srcNode = fileNodeIndex[srcFile] ?? -1;
			if (srcNode < 0) {
				continue;
			}
			const start = rowPtr[srcFile] ?? 0;
			const end = rowPtr[srcFile + 1] ?? start;
			for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
				const dstFileId = dstFile[edgeIndex] ?? 0;
				if (dstFileId >= activeNodeLimit) {
					continue;
				}
				const dstNode = fileNodeIndex[dstFileId] ?? -1;
				if (dstNode < 0 || dstNode === srcNode) {
					continue;
				}
				const bundleKey = srcNode * nodeCount + dstNode;
				let accumulator = bundles.get(bundleKey);
				if (accumulator === undefined) {
					accumulator = {
						src: srcNode,
						dst: dstNode,
						rawEdgeCount: 0,
						flags: 0,
						symbolSet: undefined,
					};
					bundles.set(bundleKey, accumulator);
				}
				accumulator.rawEdgeCount += 1;
				accumulator.flags |= edgeFlags[edgeIndex] ?? 0;
				const symStart = symSliceOff[edgeIndex] ?? 0;
				const symEnd = symSliceOff[edgeIndex + 1] ?? symStart;
				accumulator.symbolSet = addSymbols(
					accumulator.symbolSet,
					edgeSymIds,
					symStart,
					symEnd,
				);
			}
		}
		for (const accumulator of bundles.values()) {
			pushEdge(
				accumulator.src,
				accumulator.dst,
				accumulator.rawEdgeCount,
				accumulator.flags,
				accumulator.symbolSet,
			);
		}
		edges.sort((left, right) => left.src - right.src || left.dst - right.dst);
	}
	const projected: ProjectedGraph = {
		nodes,
		edges,
		nodeCount: nodes.length,
		edgeCount: edges.length,
		activeNodeLimit,
		unwrapFacades: options.unwrapFacades,
	};
	if (frontier.isolatedNodeIds !== undefined && frontier.isolatedNodeIds.length > 0) {
		return isolateProjectedGraph(
			nodes,
			edges,
			frontier,
			options.unwrapFacades,
			activeNodeLimit,
		);
	}
	return projected;
}

/**
 * Slice an upstream/downstream neighborhood around seed files via BFS over CSR.
 *
 * @param parsed - Parsed VERATOP1 artifact.
 * @param seedFileIds - Seed dense file IDs S.
 * @param options - Hop bounds and active/test filters.
 * @returns Reached nodes, signed hop distances, and induced edges.
 */
export function sliceNeighborhood(
	parsed: ParsedVeratop1,
	seedFileIds: readonly number[],
	options: NeighborhoodSliceOptions,
): NeighborhoodSlice {
	const includeTests = options.includeTests ?? true;
	const activeLimit = includeTests
		? parsed.nodeCount
		: Math.min(options.prodFileCount ?? parsed.nodeCount, parsed.nodeCount);
	const up = Math.max(0, Math.min(3, Math.trunc(options.up)));
	const down = Math.max(0, Math.min(3, Math.trunc(options.down)));
	const unwrap = options.unwrapFacades ?? false;
	const rowPtr = unwrap ? parsed.unwrappedRowPtr : parsed.rowPtr;
	const dstFile = unwrap ? parsed.unwrappedDstFile : parsed.dstFile;
	const revRowPtr = unwrap ? parsed.unwrappedRevRowPtr : parsed.revRowPtr;
	const srcFile = unwrap ? parsed.unwrappedSrcFile : parsed.srcFile;
	const edgeFlags = unwrap ? parsed.unwrappedEdgeFlags : parsed.edgeFlags;
	const symSliceOff = unwrap ? parsed.unwrappedSymSliceOff : parsed.symSliceOff;
	const edgeSymIds = unwrap ? parsed.unwrappedEdgeSymIds : parsed.edgeSymIds;
	const distances = new Map<number, number>();
	const seeds: number[] = [];
	for (const seed of seedFileIds) {
		if (seed >= 0 && seed < activeLimit && !distances.has(seed)) {
			distances.set(seed, 0);
			seeds.push(seed);
		}
	}
	const upstreamQueue: { fileId: number; hops: number }[] = seeds.map((fileId) => ({
		fileId,
		hops: 0,
	}));
	let cursor = 0;
	while (cursor < upstreamQueue.length) {
		const current = upstreamQueue[cursor];
		cursor += 1;
		if (current === undefined || current.hops >= up) {
			continue;
		}
		const start = revRowPtr[current.fileId] ?? 0;
		const end = revRowPtr[current.fileId + 1] ?? start;
		for (let index = start; index < end; index += 1) {
			const neighbor = srcFile[index];
			if (neighbor === undefined || neighbor >= activeLimit || distances.has(neighbor)) {
				continue;
			}
			distances.set(neighbor, -(current.hops + 1));
			upstreamQueue.push({ fileId: neighbor, hops: current.hops + 1 });
		}
	}
	const downstreamQueue: { fileId: number; hops: number }[] = seeds.map((fileId) => ({
		fileId,
		hops: 0,
	}));
	cursor = 0;
	while (cursor < downstreamQueue.length) {
		const current = downstreamQueue[cursor];
		cursor += 1;
		if (current === undefined || current.hops >= down) {
			continue;
		}
		const start = rowPtr[current.fileId] ?? 0;
		const end = rowPtr[current.fileId + 1] ?? start;
		for (let index = start; index < end; index += 1) {
			const neighbor = dstFile[index];
			if (neighbor === undefined || neighbor >= activeLimit || distances.has(neighbor)) {
				continue;
			}
			distances.set(neighbor, current.hops + 1);
			downstreamQueue.push({ fileId: neighbor, hops: current.hops + 1 });
		}
	}
	const nodes = Array.from(distances.keys()).toSorted((left, right) => left - right);
	const nodeSet = new Set(nodes);
	const edges: NeighborhoodEdge[] = [];
	for (const src of nodes) {
		const start = rowPtr[src] ?? 0;
		const end = rowPtr[src + 1] ?? start;
		for (let index = start; index < end; index += 1) {
			const dst = dstFile[index];
			if (dst === undefined || !nodeSet.has(dst)) {
				continue;
			}
			const symStart = symSliceOff[index] ?? 0;
			const symEnd = symSliceOff[index + 1] ?? symStart;
			const symbolIds: number[] = [];
			for (let symIndex = symStart; symIndex < symEnd; symIndex += 1) {
				const symbolId = edgeSymIds[symIndex];
				if (symbolId !== undefined) {
					symbolIds.push(symbolId);
				}
			}
			edges.push({
				srcFileId: src,
				dstFileId: dst,
				flags: edgeFlags[index] ?? 0,
				symbolIds,
			});
		}
	}
	return {
		seedFileIds: seeds,
		nodes,
		distances,
		edges,
	};
}
