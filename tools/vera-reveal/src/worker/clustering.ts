/**
 * Deterministic off-thread virtual grouping strategies for View B (INV-02, INV-06).
 *
 * Every strategy derives purely from graph structure, metadata, and node/edge flags;
 * zero crate/subsystem hardcoding and zero randomness.
 */

import type { ProjectedGraph, ProjectedNode } from "../engine/projection";
import { readSymbolRecord, type ParsedVeratop1 } from "../engine/veratop-reader";
import {
	EdgeFlags,
	NodeGuardFlags,
	type NodeSelection,
	type RevealMetaFile,
	type VirtualGroupMode,
} from "../shared/contracts";

export type { VirtualGroupMode } from "../shared/contracts";

/** One deterministic virtual compound container assigned to projected nodes. */
export interface VirtualGroupContainer {
	/** Stable container key (`cluster:k`, `swimlane:sk`, `swimlane:ext`, or `seam:*`). */
	readonly key: string;
	/** Human-readable container label rendered on the compound header. */
	readonly label: string;
	/** Deterministic sort order among sibling virtual containers. */
	readonly order: number;
	/** Projected node keys assigned to this container in deterministic order. */
	readonly nodeKeys: readonly string[];
}

/** Result of assigning every projected node to a virtual compound container. */
export interface VirtualGroupAssignment {
	/** Active virtual grouping mode. */
	readonly mode: VirtualGroupMode;
	/** Deterministic virtual containers in display order. */
	readonly containers: readonly VirtualGroupContainer[];
	/** Map from projected node key to owning virtual container key. */
	readonly nodeToContainer: ReadonlyMap<string, string>;
}

/** Options for deterministic weighted Louvain community detection. */
export interface LouvainClusterOptions {
	/** Optional metadata used to derive readable dominant crate/subsystem labels. */
	readonly meta?: RevealMetaFile;
	/** Lens used for dominant label prefixes (defaults to `crates`). */
	readonly c2Lens?: "crates" | "subsystems";
	/** Multiplier applied to edges touching `&mut Simulation` symbols (default 1). */
	readonly simMutWeight?: number;
	/** Modularity resolution parameter (default 1). */
	readonly resolution?: number;
	/** Maximum Louvain aggregation passes (default 32). */
	readonly maxPasses?: number;
}

type SeamBand = "seam:ingress" | "seam:boundary" | "seam:core" | "seam:foundation";

interface LocalMoveResult {
	readonly comm: Int32Array;
	readonly communityCount: number;
}

function addUndirectedWeight(
	adj: Map<number, number>[],
	left: number,
	right: number,
	weight: number,
): void {
	if (left === right || left < 0 || right < 0 || weight <= 0) {
		return;
	}
	const leftMap = adj[left];
	const rightMap = adj[right];
	if (leftMap === undefined || rightMap === undefined) {
		return;
	}
	leftMap.set(right, (leftMap.get(right) ?? 0) + weight);
	rightMap.set(left, (rightMap.get(left) ?? 0) + weight);
}

function localLouvainMove(
	adj: readonly Map<number, number>[],
	resolution: number,
	maxPasses: number,
): LocalMoveResult {
	const nodeCount = adj.length;
	const degree = new Float64Array(nodeCount);
	let totalDegree = 0;
	for (let node = 0; node < nodeCount; node += 1) {
		let sum = 0;
		for (const weight of adj[node]?.values() ?? []) {
			sum += weight;
		}
		degree[node] = sum;
		totalDegree += sum;
	}
	const comm = new Int32Array(nodeCount);
	const totalByCommunity = new Float64Array(nodeCount);
	for (let node = 0; node < nodeCount; node += 1) {
		comm[node] = node;
		totalByCommunity[node] = degree[node] ?? 0;
	}
	if (totalDegree <= 0) {
		return { comm, communityCount: nodeCount };
	}
	for (let pass = 0; pass < maxPasses; pass += 1) {
		let moved = false;
		for (let node = 0; node < nodeCount; node += 1) {
			const degreeNode = degree[node] ?? 0;
			if (degreeNode <= 0) {
				continue;
			}
			const current = comm[node] ?? node;
			totalByCommunity[current] = (totalByCommunity[current] ?? 0) - degreeNode;
			const neighborWeights = new Map<number, number>();
			for (const [neighbor, weight] of adj[node] ?? []) {
				if (neighbor === node) {
					continue;
				}
				const community = comm[neighbor] ?? neighbor;
				neighborWeights.set(community, (neighborWeights.get(community) ?? 0) + weight);
			}
			let bestCommunity = current;
			let bestGain =
				(neighborWeights.get(current) ?? 0) -
				(resolution * (totalByCommunity[current] ?? 0) * degreeNode) / totalDegree;
			const candidates = Array.from(neighborWeights.keys()).toSorted(
				(left, right) => left - right,
			);
			for (const candidate of candidates) {
				if (candidate === current) {
					continue;
				}
				const gain =
					(neighborWeights.get(candidate) ?? 0) -
					(resolution * (totalByCommunity[candidate] ?? 0) * degreeNode) / totalDegree;
				if (gain > bestGain + 1e-12) {
					bestGain = gain;
					bestCommunity = candidate;
				}
			}
			comm[node] = bestCommunity;
			totalByCommunity[bestCommunity] = (totalByCommunity[bestCommunity] ?? 0) + degreeNode;
			if (bestCommunity !== current) {
				moved = true;
			}
		}
		if (!moved) {
			break;
		}
	}
	const unique = new Set<number>();
	for (let node = 0; node < nodeCount; node += 1) {
		unique.add(comm[node] ?? node);
	}
	return { comm, communityCount: unique.size };
}

function prefixForNode(
	node: ProjectedNode,
	meta: RevealMetaFile | undefined,
	defaultLens: "crates" | "subsystems",
): string {
	if (meta === undefined) {
		return node.key;
	}
	const nodeLens = node.key.startsWith("c2:subsystems:")
		? "subsystems"
		: node.key.startsWith("c2:crates:")
			? "crates"
			: defaultLens;
	if (node.level === 1) {
		return meta.domains[node.id]?.key ?? `domain:${node.id}`;
	}
	if (node.level === 2) {
		if (nodeLens === "crates") {
			return meta.crates[node.id]?.package ?? `crate:${node.id}`;
		}
		return meta.subsystems[node.id]?.name ?? `subsystem:${node.id}`;
	}
	const record = meta.files[node.id];
	if (record === undefined) {
		return node.key;
	}
	if (nodeLens === "crates") {
		return meta.crates[record[1]]?.package ?? `crate:${record[1]}`;
	}
	return meta.subsystems[record[2]]?.name ?? `subsystem:${record[2]}`;
}

/**
 * Compute deterministic weighted Louvain communities over the projected graph.
 *
 * Edge weights are `rawEdgeCount + uniqueSymbolCount`, optionally scaled by
 * `simMutWeight` for `&mut Simulation` edges. Communities are returned as
 * `cluster:0..k-1` with readable `<dominant prefix> · <N> files` labels.
 *
 * @param projected - Projected mixed-resolution graph.
 * @param options - Optional metadata, lens, resolution, and weight emphasis.
 * @returns Virtual group assignment covering every projected node.
 */
export function computeLouvainClusters(
	projected: ProjectedGraph,
	options: LouvainClusterOptions = {},
): VirtualGroupAssignment {
	const nodes = projected.nodes;
	const nodeCount = nodes.length;
	const empty: VirtualGroupAssignment = {
		mode: "clusters",
		containers: [],
		nodeToContainer: new Map<string, string>(),
	};
	if (nodeCount === 0) {
		return empty;
	}
	const resolution =
		options.resolution !== undefined &&
		Number.isFinite(options.resolution) &&
		options.resolution > 0
			? options.resolution
			: 1;
	const simMutWeight =
		options.simMutWeight !== undefined &&
		Number.isFinite(options.simMutWeight) &&
		options.simMutWeight > 0
			? options.simMutWeight
			: 1;
	const maxPasses =
		options.maxPasses !== undefined && Number.isFinite(options.maxPasses)
			? Math.max(1, Math.trunc(options.maxPasses))
			: 32;

	let adj: Map<number, number>[] = Array.from({ length: nodeCount }, () => new Map());
	for (const edge of projected.edges) {
		const baseWeight = Math.max(1, edge.rawEdgeCount) + Math.max(0, edge.uniqueSymbolCount);
		const factor = (edge.flags & EdgeFlags.USES_SIM_MUT_SYMBOL) !== 0 ? simMutWeight : 1;
		addUndirectedWeight(adj, edge.src, edge.dst, baseWeight * factor);
	}
	const originalToCurrent = new Int32Array(nodeCount);
	for (let index = 0; index < nodeCount; index += 1) {
		originalToCurrent[index] = index;
	}
	for (let level = 0; level < maxPasses; level += 1) {
		if (adj.length <= 1) {
			break;
		}
		const result = localLouvainMove(adj, resolution, maxPasses);
		const communities = Array.from(new Set(result.comm)).toSorted(
			(left, right) => left - right,
		);
		if (communities.length >= adj.length) {
			break;
		}
		const remap = new Map<number, number>();
		for (let index = 0; index < communities.length; index += 1) {
			const community = communities[index];
			if (community !== undefined) {
				remap.set(community, index);
			}
		}
		for (let index = 0; index < nodeCount; index += 1) {
			const current = originalToCurrent[index] ?? index;
			const community = result.comm[current] ?? current;
			originalToCurrent[index] = remap.get(community) ?? 0;
		}
		const nextAdj: Map<number, number>[] = Array.from(
			{ length: communities.length },
			() => new Map(),
		);
		for (let node = 0; node < adj.length; node += 1) {
			const community = result.comm[node] ?? node;
			const mapped = remap.get(community) ?? 0;
			for (const [neighbor, weight] of adj[node] ?? []) {
				const neighborCommunity = result.comm[neighbor] ?? neighbor;
				const neighborMapped = remap.get(neighborCommunity) ?? 0;
				const map = nextAdj[mapped];
				if (map !== undefined) {
					map.set(neighborMapped, (map.get(neighborMapped) ?? 0) + weight);
				}
			}
		}
		adj = nextAdj;
	}

	const firstNodeByCluster = new Map<number, number>();
	for (let index = 0; index < nodeCount; index += 1) {
		const cluster = originalToCurrent[index] ?? 0;
		if (!firstNodeByCluster.has(cluster)) {
			firstNodeByCluster.set(cluster, index);
		}
	}
	const orderedClusters = Array.from(firstNodeByCluster.entries())
		.toSorted((left, right) => left[1] - right[1] || left[0] - right[0])
		.map((entry) => entry[0]);
	const finalIndex = new Map<number, number>();
	for (let index = 0; index < orderedClusters.length; index += 1) {
		const cluster = orderedClusters[index];
		if (cluster !== undefined) {
			finalIndex.set(cluster, index);
		}
	}
	const clusterCount = orderedClusters.length;
	const fileCounts = Array.from({ length: clusterCount }, () => 0);
	const prefixWeights: Map<string, number>[] = Array.from(
		{ length: clusterCount },
		() => new Map<string, number>(),
	);
	const nodeKeysByCluster: string[][] = Array.from({ length: clusterCount }, () => []);
	const nodeToContainer = new Map<string, string>();
	const lens = options.c2Lens ?? "crates";
	for (let index = 0; index < nodeCount; index += 1) {
		const node = nodes[index];
		if (node === undefined) {
			continue;
		}
		const clusterIndex = finalIndex.get(originalToCurrent[index] ?? 0) ?? 0;
		const files = Math.max(1, node.childCount);
		fileCounts[clusterIndex] = (fileCounts[clusterIndex] ?? 0) + files;
		const prefix = prefixForNode(node, options.meta, lens);
		const weightsMap = prefixWeights[clusterIndex];
		if (weightsMap !== undefined) {
			weightsMap.set(prefix, (weightsMap.get(prefix) ?? 0) + files);
		}
		nodeKeysByCluster[clusterIndex]?.push(node.key);
		const containerKey = `cluster:${clusterIndex}`;
		nodeToContainer.set(node.key, containerKey);
	}
	const containers: VirtualGroupContainer[] = [];
	for (let clusterIndex = 0; clusterIndex < clusterCount; clusterIndex += 1) {
		const weightsMap = prefixWeights[clusterIndex];
		let dominant = `cluster-${clusterIndex}`;
		let dominantWeight = -1;
		if (weightsMap !== undefined) {
			const entries = Array.from(weightsMap.entries()).toSorted(
				(left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
			);
			const first = entries[0];
			if (first !== undefined) {
				dominant = first[0];
				dominantWeight = first[1];
			}
		}
		void dominantWeight;
		const files = fileCounts[clusterIndex] ?? 0;
		containers.push({
			key: `cluster:${clusterIndex}`,
			label: `${dominant} · ${files} files`,
			order: clusterIndex,
			nodeKeys: nodeKeysByCluster[clusterIndex] ?? [],
		});
	}
	return { mode: "clusters", containers, nodeToContainer };
}

function nodeRefMatchesProjectedNode(
	ref: NodeSelection["nodeIds"][number],
	node: ProjectedNode,
	c2Lens: "crates" | "subsystems",
	meta: RevealMetaFile | undefined,
): boolean {
	const nodeLens = node.key.startsWith("c2:subsystems:")
		? "subsystems"
		: node.key.startsWith("c2:crates:")
			? "crates"
			: c2Lens;
	if (ref.level === 1) {
		if (node.level === 1) {
			return ref.id === node.id;
		}
		if (meta === undefined) {
			return false;
		}
		if (node.level === 2) {
			const entry = nodeLens === "crates" ? meta.crates[node.id] : meta.subsystems[node.id];
			return entry?.domain_id === ref.id;
		}
		return meta.files[node.id]?.[3] === ref.id;
	}
	if (ref.level === 2) {
		const refLens = ref.c2Lens ?? c2Lens;
		if (node.level === 2) {
			return refLens === nodeLens && ref.id === node.id;
		}
		if (node.level === 3 && meta !== undefined) {
			const record = meta.files[node.id];
			if (record === undefined) {
				return false;
			}
			const containerId = refLens === "crates" ? record[1] : record[2];
			return containerId === ref.id;
		}
		return false;
	}
	if (ref.level === 3) {
		if (node.level === 3) {
			return ref.id === node.id;
		}
		if (meta !== undefined && node.level === 2) {
			const record = meta.files[ref.id];
			if (record === undefined) {
				return false;
			}
			const containerId = nodeLens === "crates" ? record[1] : record[2];
			return containerId === node.id;
		}
		return false;
	}
	return false;
}

/**
 * Assign visible projected nodes into cut-plane swimlane containers
 * (`swimlane:s1..sm`, `swimlane:ext`).
 *
 * @param projected - Projected graph to regroup.
 * @param cutPartitions - Active named cut-plane partitions.
 * @param c2Lens - Active C2 container lens.
 * @param meta - Optional metadata enabling containment resolution for collapsed/expanded mismatches.
 * @returns Virtual group assignment with one container per partition plus `Ext`.
 */
export function assignCutPlaneSwimlanes(
	projected: ProjectedGraph,
	cutPartitions: readonly NodeSelection[],
	c2Lens: "crates" | "subsystems",
	meta?: RevealMetaFile,
): VirtualGroupAssignment {
	const containers: VirtualGroupContainer[] = [];
	const nodeKeysByPartition: string[][] = cutPartitions.map(() => []);
	const extNodeKeys: string[] = [];
	const nodeToContainer = new Map<string, string>();
	for (const node of projected.nodes) {
		let assigned = -1;
		for (let partitionIndex = 0; partitionIndex < cutPartitions.length; partitionIndex += 1) {
			const partition = cutPartitions[partitionIndex];
			if (
				partition !== undefined &&
				partition.nodeIds.some((ref) =>
					nodeRefMatchesProjectedNode(ref, node, c2Lens, meta),
				)
			) {
				assigned = partitionIndex;
				break;
			}
		}
		if (assigned >= 0) {
			const containerKey = `swimlane:s${assigned + 1}`;
			nodeKeysByPartition[assigned]?.push(node.key);
			nodeToContainer.set(node.key, containerKey);
		} else {
			extNodeKeys.push(node.key);
			nodeToContainer.set(node.key, "swimlane:ext");
		}
	}
	for (let partitionIndex = 0; partitionIndex < cutPartitions.length; partitionIndex += 1) {
		const partition = cutPartitions[partitionIndex];
		containers.push({
			key: `swimlane:s${partitionIndex + 1}`,
			label: partition?.label ?? `S${partitionIndex + 1}`,
			order: partitionIndex,
			nodeKeys: nodeKeysByPartition[partitionIndex] ?? [],
		});
	}
	containers.push({
		key: "swimlane:ext",
		label: "Ext",
		order: cutPartitions.length,
		nodeKeys: extNodeKeys,
	});
	return { mode: "cutplane", containers, nodeToContainer };
}

/**
 * Assign visible projected nodes into four deterministic seam-role bands:
 * `seam:ingress`, `seam:boundary`, `seam:core`, `seam:foundation`.
 *
 * @param projected - Projected graph to classify.
 * @param meta - Loaded metadata used for guard-flag, crate-core, and stratum derivation.
 * @param parsedGraph - Optional parsed VERATOP1 graph used to detect pub trait owners.
 * @returns Virtual group assignment covering every projected node.
 */
export function assignSeamRoleGroups(
	projected: ProjectedGraph,
	meta: RevealMetaFile,
	parsedGraph?: ParsedVeratop1 | null,
): VirtualGroupAssignment {
	const crateFlags = new Map<number, number>();
	const subsystemFlags = new Map<number, number>();
	const domainFlags = new Map<number, number>();
	const crateCore = new Map<number, boolean>();
	const crateStratum = new Map<number, number>();
	const domainHasCore = new Map<number, boolean>();
	const domainAllFoundation = new Map<number, boolean>();
	for (const crate of meta.crates) {
		crateCore.set(crate.id, crate.is_core);
		crateStratum.set(crate.id, crate.stratum);
		domainHasCore.set(
			crate.domain_id,
			(domainHasCore.get(crate.domain_id) ?? false) || crate.is_core,
		);
		const foundation = crate.stratum === 0 && !crate.is_core;
		domainAllFoundation.set(
			crate.domain_id,
			(domainAllFoundation.get(crate.domain_id) ?? true) && foundation,
		);
	}
	const traitFileIds = new Set<number>();
	if (parsedGraph !== undefined && parsedGraph !== null) {
		for (let index = 0; index < parsedGraph.symbolCount; index += 1) {
			const record = readSymbolRecord(parsedGraph, index);
			if ((record.kindAndFlags & 0x0f) === 3) {
				traitFileIds.add(record.fileId);
			}
		}
	}
	for (let index = 0; index < meta.files.length; index += 1) {
		const record = meta.files[index];
		if (record === undefined) {
			continue;
		}
		let flags = record[9];
		if (traitFileIds.has(index)) {
			flags |= NodeGuardFlags.EXPOSES_PUB_TRAIT;
		}
		crateFlags.set(record[1], (crateFlags.get(record[1]) ?? 0) | flags);
		subsystemFlags.set(record[2], (subsystemFlags.get(record[2]) ?? 0) | flags);
		domainFlags.set(record[3], (domainFlags.get(record[3]) ?? 0) | flags);
	}

	const nodeCount = projected.nodes.length;
	const inDegree = new Int32Array(nodeCount);
	const outDegree = new Int32Array(nodeCount);
	for (const edge of projected.edges) {
		if (edge.src === edge.dst) {
			continue;
		}
		if (edge.src >= 0 && edge.src < nodeCount) {
			outDegree[edge.src] = (outDegree[edge.src] ?? 0) + 1;
		}
		if (edge.dst >= 0 && edge.dst < nodeCount) {
			inDegree[edge.dst] = (inDegree[edge.dst] ?? 0) + 1;
		}
	}
	const bandNodeKeys: Record<SeamBand, string[]> = {
		"seam:ingress": [],
		"seam:boundary": [],
		"seam:core": [],
		"seam:foundation": [],
	};
	const nodeToContainer = new Map<string, string>();
	const boundaryMask = NodeGuardFlags.EXPOSES_PUB_TRAIT | NodeGuardFlags.IS_FACADE_REEXPORTER;
	for (let index = 0; index < nodeCount; index += 1) {
		const node = projected.nodes[index];
		if (node === undefined) {
			continue;
		}
		const nodeLens = node.key.startsWith("c2:subsystems:")
			? "subsystems"
			: node.key.startsWith("c2:crates:")
				? "crates"
				: "crates";
		let flags = 0;
		let isCore = false;
		let isFoundation = false;
		if (node.level === 1) {
			flags = domainFlags.get(node.id) ?? 0;
			isCore = domainHasCore.get(node.id) === true;
			isFoundation = domainAllFoundation.get(node.id) === true;
		} else if (node.level === 2) {
			if (nodeLens === "subsystems") {
				flags = subsystemFlags.get(node.id) ?? 0;
			} else {
				flags = crateFlags.get(node.id) ?? 0;
				isCore = crateCore.get(node.id) === true;
				isFoundation = crateStratum.get(node.id) === 0 && !isCore;
			}
		} else {
			const record = meta.files[node.id];
			flags = record?.[9] ?? 0;
			if (traitFileIds.has(node.id)) {
				flags |= NodeGuardFlags.EXPOSES_PUB_TRAIT;
			}
			if (record !== undefined) {
				isCore = crateCore.get(record[1]) === true;
				isFoundation = crateStratum.get(record[1]) === 0 && !isCore;
			}
		}
		let band: SeamBand;
		if ((flags & boundaryMask) !== 0) {
			band = "seam:boundary";
		} else if ((inDegree[index] ?? 0) === 0 && (outDegree[index] ?? 0) > 0) {
			band = "seam:ingress";
		} else if (isCore) {
			band = "seam:core";
		} else if ((outDegree[index] ?? 0) === 0 || isFoundation) {
			band = "seam:foundation";
		} else {
			band = "seam:core";
		}
		bandNodeKeys[band].push(node.key);
		nodeToContainer.set(node.key, band);
	}
	const containers: VirtualGroupContainer[] = [
		{ key: "seam:ingress", label: "Ingress", order: 0, nodeKeys: bandNodeKeys["seam:ingress"] },
		{
			key: "seam:boundary",
			label: "Boundary",
			order: 1,
			nodeKeys: bandNodeKeys["seam:boundary"],
		},
		{ key: "seam:core", label: "Core", order: 2, nodeKeys: bandNodeKeys["seam:core"] },
		{
			key: "seam:foundation",
			label: "Foundation",
			order: 3,
			nodeKeys: bandNodeKeys["seam:foundation"],
		},
	];
	return { mode: "seam", containers, nodeToContainer };
}
