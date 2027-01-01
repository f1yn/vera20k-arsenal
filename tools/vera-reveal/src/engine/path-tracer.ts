/**
 * Why-Path tracer and working-tree diffuse overlay operators (spec sections 2.5-2.6).
 */

import type { NodeRef, RevealMetaFile } from "../shared/contracts";
import { resolveNodeRefFileIds } from "./cut-plane";
import type { ParsedVeratop1 } from "./veratop-reader";

/** One annotated dependency hop along a path. */
export interface PathHop {
	/** Source dense file ID. */
	readonly srcFileId: number;
	/** Destination dense file ID. */
	readonly dstFileId: number;
	/** Edge flag bitmask. */
	readonly flags: number;
	/** Imported symbol IDs on this hop. */
	readonly symbolIds: readonly number[];
	/** Number of unique symbols imported on this hop. */
	readonly uniqueSymbolCount: number;
}

/** One Why-Path trace result. */
export interface WhyPath {
	/** Path class that produced this chain. */
	readonly kind: "shortest" | "widest";
	/** Ordered dense file IDs from source to target. */
	readonly fileIds: readonly number[];
	/** Annotated hop edges between consecutive file IDs. */
	readonly hops: readonly PathHop[];
	/** Minimum per-hop unique symbol count (Infinity for zero-hop). */
	readonly bottleneckUniqueSymbols: number;
}

/** Options for traceWhyPaths. */
export interface PathTraceOptions {
	/** Maximum hops per path (default 6). */
	readonly maxHops?: number;
	/** Maximum paths emitted per class (default 8). */
	readonly maxPaths?: number;
	/** Whether to use facade-unwrapped edges. */
	readonly unwrapFacades?: boolean;
	/** Whether test files participate (default true). */
	readonly includeTests?: boolean;
}

/** Result of tracing dependency paths between two nodes. */
export interface PathTraceResult {
	/** Resolved source file IDs. */
	readonly fromFiles: readonly number[];
	/** Resolved target file IDs. */
	readonly toFiles: readonly number[];
	/** Shortest-path DAG results ordered deterministically. */
	readonly shortestPaths: readonly WhyPath[];
	/** Widest/bottleneck path results ordered by bottleneck desc. */
	readonly widestPaths: readonly WhyPath[];
	/** Combined distinct paths capped at maxPaths. */
	readonly paths: readonly WhyPath[];
}

/** Options for applyDiffOverlay. */
export interface DiffOverlayOptions {
	/** Whether test files participate (default true). */
	readonly includeTests?: boolean;
	/** Whether to trace facade-unwrapped reverse edges. */
	readonly unwrapFacades?: boolean;
}

/** One node in the diff blast-radius overlay. */
export interface DiffOverlayNode {
	/** Dense C3 file ID. */
	readonly fileId: number;
	/** Repository-relative path. */
	readonly relPath: string;
	/** Blast-radius role. */
	readonly role: "changed" | "reverse-importer" | "downstream";
	/** Reverse hop distance from the nearest changed file. */
	readonly depth: number;
}

/** One edge in the diff blast-radius overlay. */
export interface DiffOverlayEdge {
	/** Source dense file ID. */
	readonly srcFileId: number;
	/** Destination dense file ID. */
	readonly dstFileId: number;
	/** Edge flag bitmask. */
	readonly flags: number;
}

/** Result of projecting a local working-tree diff overlay. */
export interface DiffOverlayResult {
	/** Changed dense file IDs sorted ascending. */
	readonly changedFileIds: readonly number[];
	/** Direct 1-hop reverse importers sorted ascending. */
	readonly reverseImporterIds: readonly number[];
	/** Transitive downstream files beyond 1 hop sorted ascending. */
	readonly downstreamFileIds: readonly number[];
	/** Distinct crates touched by downstream files sorted ascending. */
	readonly downstreamCrateIds: readonly number[];
	/** Overlay nodes sorted by (depth, fileId). */
	readonly nodes: readonly DiffOverlayNode[];
	/** Overlay edges between reachable files sorted by (src, dst). */
	readonly edges: readonly DiffOverlayEdge[];
}

interface HeapItem {
	readonly bottleneck: number;
	readonly node: number;
}

function heapPush(heap: HeapItem[], item: HeapItem): void {
	heap.push(item);
	let index = heap.length - 1;
	while (index > 0) {
		const parent = (index - 1) >> 1;
		const parentItem = heap[parent];
		const currentItem = heap[index];
		if (parentItem === undefined || currentItem === undefined) {
			break;
		}
		if (parentItem.bottleneck >= currentItem.bottleneck) {
			break;
		}
		heap[parent] = currentItem;
		heap[index] = parentItem;
		index = parent;
	}
}

function heapPop(heap: HeapItem[]): HeapItem | undefined {
	const first = heap[0];
	const last = heap.pop();
	if (first === undefined || last === undefined) {
		return first;
	}
	if (heap.length === 0) {
		return first;
	}
	heap[0] = last;
	let index = 0;
	while (true) {
		const left = index * 2 + 1;
		const right = left + 1;
		let largest = index;
		const largestItem = heap[largest];
		const leftItem = heap[left];
		const rightItem = heap[right];
		if (
			leftItem !== undefined &&
			leftItem.bottleneck > (largestItem?.bottleneck ?? -Infinity)
		) {
			largest = left;
		}
		const newLargestItem = heap[largest];
		if (
			rightItem !== undefined &&
			rightItem.bottleneck > (newLargestItem?.bottleneck ?? -Infinity)
		) {
			largest = right;
		}
		if (largest === index) {
			break;
		}
		const indexItem = heap[index];
		const swapItem = heap[largest];
		if (indexItem === undefined || swapItem === undefined) {
			break;
		}
		heap[index] = swapItem;
		heap[largest] = indexItem;
		index = largest;
	}
	return first;
}

/**
 * Trace shortest and widest dependency chains from A to B.
 *
 * @param parsed - Parsed VERATOP1 artifact.
 * @param meta - Matching reveal-meta.json document.
 * @param from - Source NodeRef A.
 * @param to - Target NodeRef B.
 * @param options - Hop/path caps and facade/test options.
 * @returns Shortest paths, widest paths, and combined distinct paths.
 */
export function traceWhyPaths(
	parsed: ParsedVeratop1,
	meta: RevealMetaFile,
	from: NodeRef,
	to: NodeRef,
	options?: PathTraceOptions,
): PathTraceResult {
	const includeTests = options?.includeTests ?? true;
	const activeLimit = includeTests
		? Math.min(meta.files.length, parsed.nodeCount)
		: Math.min(meta.meta.prod_file_count, parsed.nodeCount);
	const maxHops = Math.max(0, Math.min(32, Math.trunc(options?.maxHops ?? 6)));
	const maxPaths = Math.max(0, Math.trunc(options?.maxPaths ?? 8));
	const unwrap = options?.unwrapFacades ?? false;
	const fromFiles = resolveNodeRefFileIds(from, meta, activeLimit);
	const toFiles = resolveNodeRefFileIds(to, meta, activeLimit);
	const rowPtr = unwrap ? parsed.unwrappedRowPtr : parsed.rowPtr;
	const dstFile = unwrap ? parsed.unwrappedDstFile : parsed.dstFile;
	const edgeFlags = unwrap ? parsed.unwrappedEdgeFlags : parsed.edgeFlags;
	const symSliceOff = unwrap ? parsed.unwrappedSymSliceOff : parsed.symSliceOff;
	const edgeSymIds = unwrap ? parsed.unwrappedEdgeSymIds : parsed.edgeSymIds;
	const edgeLookup = new Map<number, number>();
	const nodeCount = parsed.nodeCount;
	for (let src = 0; src < activeLimit; src += 1) {
		const start = rowPtr[src] ?? 0;
		const end = rowPtr[src + 1] ?? start;
		for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
			const dst = dstFile[edgeIndex] ?? 0;
			if (dst >= activeLimit) {
				continue;
			}
			const key = src * nodeCount + dst;
			if (!edgeLookup.has(key)) {
				edgeLookup.set(key, edgeIndex);
			}
		}
	}
	const findEdgeIndex = (src: number, dst: number): number | undefined => {
		const direct = edgeLookup.get(src * nodeCount + dst);
		if (direct !== undefined) {
			return direct;
		}
		const start = rowPtr[src] ?? 0;
		const end = rowPtr[src + 1] ?? start;
		for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
			if ((dstFile[edgeIndex] ?? -1) === dst) {
				return edgeIndex;
			}
		}
		return undefined;
	};
	const makeHop = (src: number, dst: number): PathHop | null => {
		const edgeIndex = findEdgeIndex(src, dst);
		if (edgeIndex === undefined) {
			return null;
		}
		const symStart = symSliceOff[edgeIndex] ?? 0;
		const symEnd = symSliceOff[edgeIndex + 1] ?? symStart;
		const symbolIds: number[] = [];
		for (let symIndex = symStart; symIndex < symEnd; symIndex += 1) {
			const symbolId = edgeSymIds[symIndex];
			if (symbolId !== undefined) {
				symbolIds.push(symbolId);
			}
		}
		return {
			srcFileId: src,
			dstFileId: dst,
			flags: edgeFlags[edgeIndex] ?? 0,
			symbolIds,
			uniqueSymbolCount: new Set(symbolIds).size,
		};
	};
	const buildPath = (kind: "shortest" | "widest", fileIds: readonly number[]): WhyPath | null => {
		const hops: PathHop[] = [];
		let bottleneck = Number.POSITIVE_INFINITY;
		for (let index = 0; index + 1 < fileIds.length; index += 1) {
			const src = fileIds[index];
			const dst = fileIds[index + 1];
			if (src === undefined || dst === undefined) {
				return null;
			}
			const hop = makeHop(src, dst);
			if (hop === null) {
				return null;
			}
			hops.push(hop);
			bottleneck = Math.min(bottleneck, hop.uniqueSymbolCount);
		}
		if (hops.length === 0) {
			bottleneck = 0;
		}
		return {
			kind,
			fileIds,
			hops,
			bottleneckUniqueSymbols: bottleneck,
		};
	};

	// Shortest paths via multi-source BFS DAG.
	const distances = new Int32Array(activeLimit).fill(-1);
	const predecessors: (number[] | undefined)[] = Array.from(
		{ length: activeLimit },
		() => undefined,
	);
	const queue: number[] = [];
	for (const source of fromFiles) {
		if (source >= 0 && source < activeLimit && distances[source] !== 0) {
			distances[source] = 0;
			queue.push(source);
		}
	}
	let head = 0;
	while (head < queue.length) {
		const current = queue[head];
		head += 1;
		if (current === undefined) {
			continue;
		}
		const currentDist = distances[current] ?? 0;
		if (currentDist >= maxHops) {
			continue;
		}
		const start = rowPtr[current] ?? 0;
		const end = rowPtr[current + 1] ?? start;
		for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
			const neighbor = dstFile[edgeIndex] ?? 0;
			if (neighbor >= activeLimit) {
				continue;
			}
			const neighborDist = distances[neighbor] ?? -1;
			if (neighborDist === -1) {
				distances[neighbor] = currentDist + 1;
				predecessors[neighbor] = [current];
				queue.push(neighbor);
			} else if (neighborDist === currentDist + 1) {
				const list = predecessors[neighbor];
				if (list !== undefined && !list.includes(current)) {
					list.push(current);
				}
			}
		}
	}
	let minTargetDist = Number.POSITIVE_INFINITY;
	for (const target of toFiles) {
		const distance = distances[target] ?? -1;
		if (distance > 0 && distance <= maxHops && distance < minTargetDist) {
			minTargetDist = distance;
		}
	}
	const shortestPaths: WhyPath[] = [];
	const shortestTargets = toFiles
		.filter((target) => (distances[target] ?? -1) === minTargetDist)
		.toSorted((left, right) => left - right);
	const collectShortest = (node: number, reversed: number[]): void => {
		if (shortestPaths.length >= maxPaths) {
			return;
		}
		const distance = distances[node] ?? 0;
		if (distance === 0) {
			const fileIds = reversed.toReversed();
			const path = buildPath("shortest", fileIds);
			if (path !== null) {
				shortestPaths.push(path);
			}
			return;
		}
		const preds = (predecessors[node] ?? []).toSorted((left, right) => left - right);
		for (const pred of preds) {
			if (shortestPaths.length >= maxPaths) {
				return;
			}
			collectShortest(pred, [...reversed, pred]);
		}
	};
	if (minTargetDist !== Number.POSITIVE_INFINITY) {
		for (const target of shortestTargets) {
			if (shortestPaths.length >= maxPaths) {
				break;
			}
			collectShortest(target, [target]);
		}
	}
	// Widest/bottleneck paths via max-min Dijkstra.
	const bestBottleneck = new Float64Array(activeLimit).fill(-1);
	const bestHops = new Int32Array(activeLimit);
	const previous = new Int32Array(activeLimit).fill(-1);
	const visited = new Uint8Array(activeLimit);
	const heap: HeapItem[] = [];
	for (const source of fromFiles) {
		if (source >= 0 && source < activeLimit) {
			bestBottleneck[source] = Number.POSITIVE_INFINITY;
			bestHops[source] = 0;
			previous[source] = -1;
			heapPush(heap, { bottleneck: Number.POSITIVE_INFINITY, node: source });
		}
	}
	while (heap.length > 0) {
		const item = heapPop(heap);
		if (item === undefined) {
			break;
		}
		const current = item.node;
		if (visited[current] === 1) {
			continue;
		}
		visited[current] = 1;
		const hops = bestHops[current] ?? 0;
		if (hops >= maxHops) {
			continue;
		}
		const currentBottleneck = bestBottleneck[current] ?? -1;
		const start = rowPtr[current] ?? 0;
		const end = rowPtr[current + 1] ?? start;
		for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
			const neighbor = dstFile[edgeIndex] ?? 0;
			if (neighbor >= activeLimit || visited[neighbor] === 1) {
				continue;
			}
			const symStart = symSliceOff[edgeIndex] ?? 0;
			const symEnd = symSliceOff[edgeIndex + 1] ?? symStart;
			const edgeWeight = symEnd - symStart;
			const candidateBottleneck = Math.min(currentBottleneck, edgeWeight);
			const candidateHops = hops + 1;
			const existingBottleneck = bestBottleneck[neighbor] ?? -1;
			const existingHops = bestHops[neighbor] ?? 0;
			if (
				candidateBottleneck > existingBottleneck ||
				(candidateBottleneck === existingBottleneck &&
					(candidateHops < existingHops || (existingHops === 0 && candidateHops > 0)))
			) {
				bestBottleneck[neighbor] = candidateBottleneck;
				bestHops[neighbor] = candidateHops;
				previous[neighbor] = current;
				heapPush(heap, { bottleneck: candidateBottleneck, node: neighbor });
			}
		}
	}
	const widestPaths: WhyPath[] = [];
	const seenPaths = new Set<string>();
	for (const target of toFiles) {
		if (widestPaths.length >= maxPaths) {
			break;
		}
		if ((bestHops[target] ?? 0) <= 0 || (bestBottleneck[target] ?? -1) < 0) {
			continue;
		}
		const chain: number[] = [];
		let cursor = target;
		let guard = 0;
		while (cursor !== -1 && guard <= maxHops + 1) {
			chain.push(cursor);
			const next = previous[cursor] ?? -1;
			if (next === cursor) {
				break;
			}
			cursor = next;
			guard += 1;
		}
		const orderedChain = chain.toReversed();
		const path = buildPath("widest", orderedChain);
		if (path === null) {
			continue;
		}
		const key = orderedChain.join(",");
		if (seenPaths.has(key)) {
			continue;
		}
		seenPaths.add(key);
		widestPaths.push(path);
	}
	widestPaths.sort(
		(left, right) =>
			right.bottleneckUniqueSymbols - left.bottleneckUniqueSymbols ||
			left.hops.length - right.hops.length ||
			(left.fileIds[0] ?? 0) - (right.fileIds[0] ?? 0),
	);
	const combined: WhyPath[] = [];
	const combinedKeys = new Set<string>();
	for (const path of [...shortestPaths, ...widestPaths]) {
		if (combined.length >= maxPaths) {
			break;
		}
		const key = path.fileIds.join(",");
		if (combinedKeys.has(key)) {
			continue;
		}
		combinedKeys.add(key);
		combined.push(path);
	}
	return {
		fromFiles,
		toFiles,
		shortestPaths,
		widestPaths,
		paths: combined,
	};
}

/**
 * Project a working-tree diff into a reverse-CSR blast-radius overlay.
 *
 * @param parsed - Parsed VERATOP1 artifact.
 * @param meta - Matching reveal-meta.json document.
 * @param changedPaths - Repository-relative changed paths.
 * @param options - Optional facade/test filters.
 * @returns Overlay nodes, reverse importers, downstream crates, and edges.
 */
export function applyDiffOverlay(
	parsed: ParsedVeratop1,
	meta: RevealMetaFile,
	changedPaths: readonly string[],
	options?: DiffOverlayOptions,
): DiffOverlayResult {
	const includeTests = options?.includeTests ?? true;
	const activeLimit = includeTests
		? Math.min(meta.files.length, parsed.nodeCount)
		: Math.min(meta.meta.prod_file_count, parsed.nodeCount);
	const relToId = new Map<string, number>();
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		const record = meta.files[fileId];
		if (record !== undefined) {
			relToId.set(record[0], fileId);
		}
	}
	const changedSet = new Set<number>();
	for (const path of changedPaths) {
		const normalized = path.replaceAll("\\", "/");
		const fileId = relToId.get(normalized);
		if (fileId !== undefined) {
			changedSet.add(fileId);
		}
	}
	const changedFileIds = Array.from(changedSet).toSorted((left, right) => left - right);
	const unwrap = options?.unwrapFacades ?? false;
	const revRowPtr = unwrap ? parsed.unwrappedRevRowPtr : parsed.revRowPtr;
	const srcFile = unwrap ? parsed.unwrappedSrcFile : parsed.srcFile;
	const rowPtr = unwrap ? parsed.unwrappedRowPtr : parsed.rowPtr;
	const dstFile = unwrap ? parsed.unwrappedDstFile : parsed.dstFile;
	const edgeFlags = unwrap ? parsed.unwrappedEdgeFlags : parsed.edgeFlags;
	const distances = new Int32Array(activeLimit).fill(-1);
	const queue = changedFileIds.slice();
	for (const fileId of changedFileIds) {
		if (fileId >= 0 && fileId < activeLimit) {
			distances[fileId] = 0;
		}
	}
	let head = 0;
	while (head < queue.length) {
		const current = queue[head];
		head += 1;
		if (current === undefined) {
			continue;
		}
		const currentDist = distances[current] ?? 0;
		const start = revRowPtr[current] ?? 0;
		const end = revRowPtr[current + 1] ?? start;
		for (let index = start; index < end; index += 1) {
			const importer = srcFile[index] ?? 0;
			if (importer >= activeLimit) {
				continue;
			}
			if ((distances[importer] ?? -1) === -1) {
				distances[importer] = currentDist + 1;
				queue.push(importer);
			}
		}
	}
	const nodes: DiffOverlayNode[] = [];
	const reverseImporters: number[] = [];
	const downstreamFiles: number[] = [];
	const downstreamCrates = new Set<number>();
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		const depth = distances[fileId] ?? -1;
		if (depth < 0) {
			continue;
		}
		const record = meta.files[fileId];
		if (record === undefined) {
			continue;
		}
		const role = depth === 0 ? "changed" : depth === 1 ? "reverse-importer" : "downstream";
		nodes.push({ fileId, relPath: record[0], role, depth });
		if (depth === 1) {
			reverseImporters.push(fileId);
			downstreamCrates.add(record[1]);
		} else if (depth > 1) {
			downstreamFiles.push(fileId);
			downstreamCrates.add(record[1]);
		}
	}
	nodes.sort((left, right) => left.depth - right.depth || left.fileId - right.fileId);
	reverseImporters.sort((left, right) => left - right);
	downstreamFiles.sort((left, right) => left - right);
	const reachable = new Uint8Array(activeLimit);
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		if ((distances[fileId] ?? -1) >= 0) {
			reachable[fileId] = 1;
		}
	}
	const edges: DiffOverlayEdge[] = [];
	for (let src = 0; src < activeLimit; src += 1) {
		if (reachable[src] !== 1) {
			continue;
		}
		const start = rowPtr[src] ?? 0;
		const end = rowPtr[src + 1] ?? start;
		for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
			const dst = dstFile[edgeIndex] ?? 0;
			if (dst >= activeLimit || reachable[dst] !== 1) {
				continue;
			}
			edges.push({
				srcFileId: src,
				dstFileId: dst,
				flags: edgeFlags[edgeIndex] ?? 0,
			});
		}
	}
	return {
		changedFileIds,
		reverseImporterIds: reverseImporters,
		downstreamFileIds: downstreamFiles,
		downstreamCrateIds: Array.from(downstreamCrates).toSorted((left, right) => left - right),
		nodes,
		edges,
	};
}
