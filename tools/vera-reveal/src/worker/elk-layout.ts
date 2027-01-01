/**
 * Off-thread ELK.js compound layout for View B (INV-06).
 *
 * Owned strictly by `src/worker/`; the UI main thread never imports `elkjs`.
 */

import "./elk-worker-shim";
import ELK from "elkjs/lib/elk.bundled.js";
import type {
	ELK as ElkApi,
	ElkExtendedEdge,
	ElkNode,
	ElkPoint,
	ElkPort,
	LayoutOptions,
} from "elkjs/lib/elk-api";

import type { ProjectedBundleEdge, ProjectedGraph, ProjectedNode } from "../engine/projection";
import { readSymbolRecord } from "../engine/veratop-reader";
import type { ParsedVeratop1 } from "../engine/veratop-reader";
import type {
	ElkEdgeRouting,
	ElkLayoutAlgorithm,
	ElkLayoutDensity,
	NodeSelection,
	RevealMetaFile,
	VirtualGroupMode,
} from "../shared/contracts";
import { createRevealError, isRevealError } from "../shared/errors";
import {
	assignCutPlaneSwimlanes,
	assignSeamRoleGroups,
	computeLouvainClusters,
	type VirtualGroupAssignment,
} from "./clustering";

/** Hard ceiling on laid-out visible compound nodes to keep ELK under budget. */
export const MAX_ELK_NODES = 450;

/** Maximum C4 boundary ports pinned to one expanded C3 node. */
export const MAX_C4_PORTS_PER_NODE = 12;

/** Maximum number of deterministic frontier layouts retained in the LRU cache. */
export const ELK_LRU_CAPACITY = 32;

/** Supported layout flow directions. */
export type ElkLayoutDirection = "LR" | "TB";

/** Kind of virtual compound container (null for ordinary C1/C2/C3 nodes). */
export type VirtualNodeKind = "cluster" | "swimlane" | "seam";

/** Side of an expanded C3 node hosting one C4 boundary port. */
export type ElkPortSide = "LEFT" | "RIGHT";

/** Options for one deterministic off-thread ELK subgraph layout. */
export interface ElkLayoutOptions {
	/** Layout flow direction (`LR` maps to ELK RIGHT, `TB` to DOWN). */
	readonly direction: ElkLayoutDirection;
	/** Whether expanded C3 nodes expose pinned C4 boundary ports. */
	readonly showC4Ports: boolean;
	/** Optional client-provided deterministic frontier hash used as cache key. */
	readonly projectedHash?: string;
	/** Active C2 lens used to nest C3 files under parent containers. */
	readonly c2Lens?: "crates" | "subsystems";
	/** Parsed VERATOP1 graph used to decode C4 symbol names and seam flags. */
	readonly parsedGraph?: ParsedVeratop1;
	/** Off-thread ELK algorithm selector (default `layered`). */
	readonly algorithm?: ElkLayoutAlgorithm;
	/** Virtual grouping mode (default `hierarchy`). */
	readonly groupMode?: VirtualGroupMode;
	/** Layout spacing density preset (default `standard`). */
	readonly density?: ElkLayoutDensity;
	/** Explicit edge routing mode (defaults to `ORTHOGONAL` only for layered). */
	readonly edgeRouting?: ElkEdgeRouting;
	/** Active cut-plane partitions used by `groupMode: "cutplane"`. */
	readonly cutPartitions?: readonly NodeSelection[];
	/** Optional focal node key used by radial grouping/layout caching. */
	readonly radialCenterKey?: string;
}

/** Absolute 2D point in root layout coordinates. */
export interface LaidOutPoint {
	/** Horizontal coordinate in root layout space. */
	readonly x: number;
	/** Vertical coordinate in root layout space. */
	readonly y: number;
}

/** One C4 boundary interface port pinned to an expanded C3 node. */
export interface LaidOutPort {
	/** Stable ELK port identifier. */
	readonly id: string;
	/** Owning C3 node key. */
	readonly nodeKey: string;
	/** Dense C4 symbol ID from VERATOP1. */
	readonly symbolId: number;
	/** Decoded symbol name (or deterministic fallback when unavailable). */
	readonly name: string;
	/** Normalized `pub` signature. */
	readonly signature: string;
	/** Symbol kind ordinal (`0=fn`, `1=struct`, `2=enum`, `3=trait`, ...). */
	readonly kindCode: number;
	/** Symbol kind label (`fn`, `struct`, `enum`, `trait`, ...). */
	readonly kind: string;
	/** Whether the symbol takes `&mut Simulation`. */
	readonly takesSimMut: boolean;
	/** Whether the symbol takes `&Simulation`. */
	readonly takesSimRef: boolean;
	/** Boundary side hosting this port. */
	readonly side: ElkPortSide;
	/** Absolute root-space x coordinate of the port bounding box. */
	readonly x: number;
	/** Absolute root-space y coordinate of the port bounding box. */
	readonly y: number;
	/** Port box width. */
	readonly width: number;
	/** Port box height. */
	readonly height: number;
}

/** One laid-out compound or leaf node with absolute root-space geometry. */
export interface LaidOutNode {
	/** Stable node key matching `ProjectedNode.key` for projected leaves. */
	readonly key: string;
	/** Dense ID within the node's level table. */
	readonly id: number;
	/** Projected abstraction level (1 = domain, 2 = container, 3 = file). */
	readonly level: 1 | 2 | 3;
	/** Display label resolved from `reveal-meta.json`. */
	readonly label: string;
	/** Parent compound node key, or null for root-level nodes. */
	readonly parentKey: string | null;
	/** Absolute root-space x coordinate. */
	readonly x: number;
	/** Absolute root-space y coordinate. */
	readonly y: number;
	/** Box width in pixels. */
	readonly width: number;
	/** Box height in pixels. */
	readonly height: number;
	/** Number of underlying visible C3 files represented by this box. */
	readonly childCount: number;
	/** Whether this node is a compound container with visible children. */
	readonly isCompound: boolean;
	/** Pinned C4 ports owned by this node. */
	readonly ports: readonly LaidOutPort[];
	/** Count of additional crossing symbols hidden past `MAX_C4_PORTS_PER_NODE`. */
	readonly hiddenPortCount: number;
	/** Overflow badge text (e.g. `"+3 more"`), or null when all ports fit. */
	readonly overflowLabel: string | null;
	/** Virtual grouping container kind, or null for ordinary C1/C2/C3 nodes. */
	readonly virtualKind: VirtualNodeKind | null;
}

/** One orthogonal routed bundle edge between two projected nodes. */
export interface LaidOutEdge {
	/** Stable ELK edge identifier. */
	readonly id: string;
	/** Source projected node key. */
	readonly srcKey: string;
	/** Destination projected node key. */
	readonly dstKey: string;
	/** Source projected node index. */
	readonly src: number;
	/** Destination projected node index. */
	readonly dst: number;
	/** Number of constituent C3 edges folded into this bundle. */
	readonly rawEdgeCount: number;
	/** Bitwise OR of constituent `EdgeFlags`. */
	readonly flags: number;
	/** Number of unique imported C4 symbol IDs. */
	readonly uniqueSymbolCount: number;
	/** Bounded top-K symbol IDs carried by the projected bundle. */
	readonly topSymbolIds: readonly number[];
	/** First routed point in absolute root coordinates. */
	readonly start: LaidOutPoint;
	/** Last routed point in absolute root coordinates. */
	readonly end: LaidOutPoint;
	/** Orthogonal bend points between start and end. */
	readonly bendPoints: readonly LaidOutPoint[];
	/** Full polyline (`[start, ...bendPoints, end]`) in absolute root coordinates. */
	readonly points: readonly LaidOutPoint[];
	/** Human-readable bundle weight label (e.g. `"12 files · 5 syms"`). */
	readonly label: string;
}

/** Complete deterministic laid-out View B subgraph returned to the main thread. */
export interface LaidOutSubgraph {
	/** Deterministic frontier cache hash used for this layout. */
	readonly projectedHash: string;
	/** Active C2 lens used for nesting. */
	readonly c2Lens: "crates" | "subsystems";
	/** Requested layout direction. */
	readonly direction: ElkLayoutDirection;
	/** Whether C4 boundary ports were requested. */
	readonly showC4Ports: boolean;
	/** Resolved ELK layout algorithm. */
	readonly algorithm: ElkLayoutAlgorithm;
	/** Resolved virtual grouping mode. */
	readonly groupMode: VirtualGroupMode;
	/** Resolved layout spacing density. */
	readonly density: ElkLayoutDensity;
	/** Resolved edge routing mode. */
	readonly edgeRouting: ElkEdgeRouting;
	/** Root layout width in pixels. */
	readonly width: number;
	/** Root layout height in pixels. */
	readonly height: number;
	/** Laid-out compound and leaf nodes in deterministic parent-first order. */
	readonly nodes: readonly LaidOutNode[];
	/** All pinned C4 ports flattened in node order. */
	readonly ports: readonly LaidOutPort[];
	/** Orthogonal routed bundle edges in deterministic projected order. */
	readonly edges: readonly LaidOutEdge[];
	/** Number of laid-out nodes. */
	readonly nodeCount: number;
	/** Number of pinned C4 ports. */
	readonly portCount: number;
	/** Number of routed bundle edges. */
	readonly edgeCount: number;
	/** Whether the `MAX_ELK_NODES` guardrail dropped projected nodes. */
	readonly truncated: boolean;
	/** Number of projected nodes omitted by the guardrail. */
	readonly omittedNodeCount: number;
}

interface PlannedPort {
	readonly id: string;
	readonly symbolId: number;
	readonly name: string;
	readonly signature: string;
	readonly kindCode: number;
	readonly kind: string;
	readonly takesSimMut: boolean;
	readonly takesSimRef: boolean;
	readonly side: ElkPortSide;
}

interface TreeNode {
	readonly key: string;
	readonly id: number;
	readonly level: 1 | 2 | 3;
	readonly label: string;
	readonly parentKey: string | null;
	readonly projected: ProjectedNode | null;
	readonly virtualKind: VirtualNodeKind | null;
	readonly children: TreeNode[];
	ports: PlannedPort[];
	hiddenPortCount: number;
	childCount: number;
}

interface BuiltTree {
	readonly roots: TreeNode[];
	readonly ordered: TreeNode[];
	readonly byKey: Map<string, TreeNode>;
}

interface KeptProjection {
	readonly tree: BuiltTree;
	readonly omittedNodeCount: number;
}

interface EdgePlan {
	readonly id: string;
	readonly bundle: ProjectedBundleEdge;
}

const ROOT_ID = "root";
const PORT_WIDTH = 10;
const PORT_HEIGHT = 10;
const C1_LEAF_WIDTH = 260;
const C1_LEAF_HEIGHT = 120;
const C2_LEAF_WIDTH = 220;
const C2_LEAF_HEIGHT = 92;
const C3_LEAF_WIDTH = 210;
const C3_LEAF_HEIGHT = 84;
const KIND_NAMES = ["fn", "struct", "enum", "trait", "type", "const", "static", "mod"] as const;

const ALGORITHM_IDS: Readonly<Record<ElkLayoutAlgorithm, string>> = {
	layered: "org.eclipse.elk.layered",
	stress: "org.eclipse.elk.stress",
	radial: "org.eclipse.elk.radial",
	force: "org.eclipse.elk.force",
	compact: "org.eclipse.elk.rectpacking",
};

interface DensitySpacing {
	readonly nodeNode: number;
	readonly componentComponent: number;
	readonly betweenLayers: number;
	readonly padding: number;
}

function spacingForDensity(density: ElkLayoutDensity): DensitySpacing {
	if (density === "compact") {
		return { nodeNode: 22, componentComponent: 30, betweenLayers: 40, padding: 14 };
	}
	if (density === "spacious") {
		return { nodeNode: 56, componentComponent: 72, betweenLayers: 96, padding: 36 };
	}
	return { nodeNode: 36, componentComponent: 48, betweenLayers: 64, padding: 24 };
}

function resolveAlgorithm(options: ElkLayoutOptions): ElkLayoutAlgorithm {
	return options.algorithm ?? "layered";
}

function resolveEdgeRouting(
	algorithm: ElkLayoutAlgorithm,
	options: ElkLayoutOptions,
): ElkEdgeRouting {
	if (options.edgeRouting !== undefined) {
		return options.edgeRouting;
	}
	return algorithm === "layered" ? "ORTHOGONAL" : "POLYLINE";
}

function buildRootLayoutOptions(
	algorithm: ElkLayoutAlgorithm,
	direction: ElkLayoutDirection,
	density: ElkLayoutDensity,
	edgeRouting: ElkEdgeRouting,
	radialCenterKey: string | undefined,
): LayoutOptions {
	const spacing = spacingForDensity(density);
	const options: LayoutOptions = {
		"elk.algorithm": ALGORITHM_IDS[algorithm],
		"elk.edgeRouting": edgeRouting,
		"elk.hierarchyHandling": "INCLUDE_CHILDREN",
		"elk.direction": direction === "LR" ? "RIGHT" : "DOWN",
		"elk.spacing.nodeNode": String(spacing.nodeNode),
		"elk.spacing.componentComponent": String(spacing.componentComponent),
		"elk.padding": `[top=${spacing.padding},left=${spacing.padding},bottom=${spacing.padding},right=${spacing.padding}]`,
	};
	if (algorithm === "layered") {
		options["elk.layered.spacing.nodeNodeBetweenLayers"] = String(spacing.betweenLayers);
		options["elk.layered.crossingMinimization.strategy"] = "LAYER_SWEEP";
		options["elk.layered.nodePlacement.strategy"] = "BRANDES_KOEPF";
	}
	if (algorithm === "stress") {
		options["elk.stress.desiredEdgeLength"] = String(
			density === "compact" ? 260 : density === "spacious" ? 420 : 340,
		);
		options["elk.stress.iterationLimit"] = "120";
	}
	if (algorithm === "force") {
		options["elk.force.iterations"] = "300";
	}
	if (algorithm === "radial") {
		options["elk.radial.radius"] = String(
			density === "compact" ? 180 : density === "spacious" ? 280 : 220,
		);
		if (radialCenterKey !== undefined) {
			options["elk.radial.centerOnRoot"] = "true";
		}
	}
	if (algorithm === "compact") {
		options["elk.rectpacking.widthApproximation.targetWidth"] = String(
			spacing.betweenLayers * 8,
		);
	}
	return options;
}

function cutPartitionsCacheKey(partitions: readonly NodeSelection[] | undefined): string {
	if (partitions === undefined || partitions.length === 0) {
		return "";
	}
	return hashText(
		partitions
			.map(
				(partition) =>
					`${partition.label ?? ""}:${partition.nodeIds
						.map((ref) => `${ref.level}:${ref.id}:${ref.c2Lens ?? ""}`)
						.join(",")}`,
			)
			.join(";"),
	);
}

const layoutCache = new Map<string, LaidOutSubgraph>();
let sharedElk: ElkApi | null = null;

function getElk(): ElkApi {
	if (sharedElk === null) {
		sharedElk = new ELK();
	}
	return sharedElk;
}

function finiteOr(value: number | undefined, fallback: number): number {
	return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function hashText(value: string): string {
	let hashA = 0x811c9dc5;
	let hashB = 0x9e3779b9;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		hashA = Math.imul(hashA ^ code, 0x01000193) >>> 0;
		hashB = Math.imul(hashB ^ code, 0x85ebca6b) >>> 0;
	}
	return `${hashA.toString(16).padStart(8, "0")}${hashB.toString(16).padStart(8, "0")}`;
}

/**
 * Compute a deterministic 64-bit hex digest for a projected graph.
 *
 * @param projected - Projected mixed-resolution graph.
 * @param c2Lens - Active C2 lens participating in the key.
 * @returns Deterministic 16-character lowercase hex digest.
 */
export function computeProjectedHash(
	projected: ProjectedGraph,
	c2Lens: "crates" | "subsystems",
): string {
	const parts: string[] = [
		c2Lens,
		`${projected.nodeCount}:${projected.edgeCount}:${projected.activeNodeLimit}`,
		projected.unwrapFacades ? "1" : "0",
	];
	for (const node of projected.nodes) {
		parts.push(`${node.key}/${node.level}/${node.id}/${node.childCount}`);
	}
	for (const edge of projected.edges) {
		parts.push(
			`${edge.srcKey}>${edge.dstKey}/${edge.rawEdgeCount}/${edge.flags}/${edge.uniqueSymbolCount}/${edge.topSymbolIds.join(",")}`,
		);
	}
	return hashText(parts.join("|"));
}

/**
 * Clear the deterministic layout LRU cache (test/diagnostic helper).
 */
export function clearElkLayoutCache(): void {
	layoutCache.clear();
}

/**
 * Read the current number of cached layouts.
 *
 * @returns Current LRU cache occupancy (at most `ELK_LRU_CAPACITY`).
 */
export function getElkLayoutCacheSize(): number {
	return layoutCache.size;
}

function readCache(key: string): LaidOutSubgraph | undefined {
	const existing = layoutCache.get(key);
	if (existing === undefined) {
		return undefined;
	}
	layoutCache.delete(key);
	layoutCache.set(key, existing);
	return existing;
}

function writeCache(key: string, value: LaidOutSubgraph): void {
	if (layoutCache.has(key)) {
		layoutCache.delete(key);
	}
	layoutCache.set(key, value);
	while (layoutCache.size > ELK_LRU_CAPACITY) {
		const oldest = layoutCache.keys().next().value;
		if (oldest === undefined) {
			break;
		}
		layoutCache.delete(oldest);
	}
}

function resolveC2Lens(
	projected: ProjectedGraph,
	options: ElkLayoutOptions,
): "crates" | "subsystems" {
	if (options.c2Lens !== undefined) {
		return options.c2Lens;
	}
	for (const node of projected.nodes) {
		if (node.level === 2) {
			if (node.key.startsWith("c2:subsystems:")) {
				return "subsystems";
			}
			if (node.key.startsWith("c2:crates:")) {
				return "crates";
			}
		}
	}
	return "crates";
}

function domainForContainer(
	meta: RevealMetaFile,
	lens: "crates" | "subsystems",
	containerId: number,
): number {
	const entry = lens === "crates" ? meta.crates[containerId] : meta.subsystems[containerId];
	return entry?.domain_id ?? 0;
}

function labelForContainer(
	meta: RevealMetaFile,
	lens: "crates" | "subsystems",
	containerId: number,
): string {
	const entry = lens === "crates" ? meta.crates[containerId] : meta.subsystems[containerId];
	if (entry === undefined) {
		return `c2:${lens}:${containerId}`;
	}
	if ("package" in entry) {
		return entry.package;
	}
	return entry.title !== "" ? entry.title : entry.name;
}

function createTreeNode(
	key: string,
	id: number,
	level: 1 | 2 | 3,
	label: string,
	parentKey: string | null,
	projected: ProjectedNode | null,
	virtualKind: VirtualNodeKind | null = null,
): TreeNode {
	return {
		key,
		id,
		level,
		label,
		parentKey,
		projected,
		virtualKind,
		children: [],
		ports: [],
		hiddenPortCount: 0,
		childCount: projected?.childCount ?? (level === 3 ? 1 : 0),
	};
}

function labelForProjectedNode(
	node: ProjectedNode,
	meta: RevealMetaFile,
	lens: "crates" | "subsystems",
): string {
	if (node.level === 3) {
		return meta.files[node.id]?.[0] ?? node.key;
	}
	if (node.level === 2) {
		const nodeLens = node.key.startsWith("c2:subsystems:")
			? "subsystems"
			: node.key.startsWith("c2:crates:")
				? "crates"
				: lens;
		return labelForContainer(meta, nodeLens, node.id);
	}
	return meta.domains[node.id]?.label ?? `c1:${node.id}`;
}

function virtualKindForKey(key: string): VirtualNodeKind {
	if (key.startsWith("cluster:")) {
		return "cluster";
	}
	if (key.startsWith("swimlane:")) {
		return "swimlane";
	}
	return "seam";
}

function buildTree(
	keptNodes: readonly ProjectedNode[],
	meta: RevealMetaFile,
	lens: "crates" | "subsystems",
	virtual: VirtualGroupAssignment | null = null,
): BuiltTree {
	const projectedByKey = new Map<string, ProjectedNode>();
	for (const node of keptNodes) {
		projectedByKey.set(node.key, node);
	}
	const roots: TreeNode[] = [];
	const ordered: TreeNode[] = [];
	const byKey = new Map<string, TreeNode>();
	if (virtual !== null && virtual.mode !== "hierarchy") {
		const sortedContainers = virtual.containers.toSorted(
			(left, right) => left.order - right.order || left.key.localeCompare(right.key),
		);
		let nextVirtualId = 0;
		for (const container of sortedContainers) {
			const childNodes = keptNodes
				.filter((node) => virtual.nodeToContainer.get(node.key) === container.key)
				.toSorted((left, right) => left.level - right.level || left.id - right.id);
			if (childNodes.length === 0) {
				continue;
			}
			const containerNode = createTreeNode(
				container.key,
				nextVirtualId,
				2,
				container.label,
				null,
				null,
				virtualKindForKey(container.key),
			);
			nextVirtualId += 1;
			roots.push(containerNode);
			byKey.set(container.key, containerNode);
			ordered.push(containerNode);
			for (const node of childNodes) {
				const childNode = createTreeNode(
					node.key,
					node.id,
					node.level,
					labelForProjectedNode(node, meta, lens),
					container.key,
					node,
				);
				containerNode.children.push(childNode);
				byKey.set(childNode.key, childNode);
				ordered.push(childNode);
			}
		}
		for (const node of keptNodes) {
			if (byKey.has(node.key)) {
				continue;
			}
			const orphan = createTreeNode(
				node.key,
				node.id,
				node.level,
				labelForProjectedNode(node, meta, lens),
				null,
				node,
			);
			roots.push(orphan);
			byKey.set(orphan.key, orphan);
			ordered.push(orphan);
		}
	} else {
		const domainIds = new Set<number>();
		const containerIdsByDomain = new Map<number, Set<number>>();
		const filesByContainer = new Map<string, ProjectedNode[]>();

		for (const node of keptNodes) {
			if (node.level === 1) {
				domainIds.add(node.id);
				continue;
			}
			if (node.level === 2) {
				const domainId = domainForContainer(meta, lens, node.id);
				domainIds.add(domainId);
				let containerSet = containerIdsByDomain.get(domainId);
				if (containerSet === undefined) {
					containerSet = new Set<number>();
					containerIdsByDomain.set(domainId, containerSet);
				}
				containerSet.add(node.id);
				continue;
			}
			const record = meta.files[node.id];
			if (record === undefined) {
				continue;
			}
			const domainId = record[3];
			const containerId = lens === "crates" ? record[1] : record[2];
			domainIds.add(domainId);
			let containerSet = containerIdsByDomain.get(domainId);
			if (containerSet === undefined) {
				containerSet = new Set<number>();
				containerIdsByDomain.set(domainId, containerSet);
			}
			containerSet.add(containerId);
			const containerKey = `c2:${lens}:${containerId}`;
			let fileList = filesByContainer.get(containerKey);
			if (fileList === undefined) {
				fileList = [];
				filesByContainer.set(containerKey, fileList);
			}
			fileList.push(node);
		}

		const sortedDomains = Array.from(domainIds).toSorted((left, right) => left - right);
		for (const domainId of sortedDomains) {
			const domainKey = `c1:${domainId}`;
			const domainLabel = meta.domains[domainId]?.label ?? domainKey;
			const domainNode = createTreeNode(
				domainKey,
				domainId,
				1,
				domainLabel,
				null,
				projectedByKey.get(domainKey) ?? null,
			);
			roots.push(domainNode);
			byKey.set(domainKey, domainNode);
			ordered.push(domainNode);

			const containerSet = containerIdsByDomain.get(domainId);
			const sortedContainers = Array.from(containerSet ?? []).toSorted(
				(left, right) => left - right,
			);
			for (const containerId of sortedContainers) {
				const containerKey = `c2:${lens}:${containerId}`;
				const containerNode = createTreeNode(
					containerKey,
					containerId,
					2,
					labelForContainer(meta, lens, containerId),
					domainKey,
					projectedByKey.get(containerKey) ?? null,
				);
				domainNode.children.push(containerNode);
				byKey.set(containerKey, containerNode);
				ordered.push(containerNode);

				const files = (filesByContainer.get(containerKey) ?? []).toSorted(
					(left, right) => left.id - right.id,
				);
				for (const fileNode of files) {
					const relPath = meta.files[fileNode.id]?.[0] ?? fileNode.key;
					const c3Node = createTreeNode(
						fileNode.key,
						fileNode.id,
						3,
						relPath,
						containerKey,
						fileNode,
					);
					containerNode.children.push(c3Node);
					byKey.set(c3Node.key, c3Node);
					ordered.push(c3Node);
				}
			}
		}
	}

	for (let index = ordered.length - 1; index >= 0; index -= 1) {
		const node = ordered[index];
		if (node !== undefined && node.children.length > 0) {
			let childCount = 0;
			for (const child of node.children) {
				childCount += child.childCount;
			}
			node.childCount = childCount;
		}
	}
	return { roots, ordered, byKey };
}

function buildVirtualAssignment(
	projected: ProjectedGraph,
	keptNodes: readonly ProjectedNode[],
	meta: RevealMetaFile,
	lens: "crates" | "subsystems",
	options: ElkLayoutOptions,
): VirtualGroupAssignment | null {
	const mode = options.groupMode ?? "hierarchy";
	if (mode === "hierarchy") {
		return null;
	}
	const edges = projected.edges.filter(
		(edge) => edge.src < keptNodes.length && edge.dst < keptNodes.length,
	);
	const truncated: ProjectedGraph = {
		...projected,
		nodes: keptNodes,
		edges,
		nodeCount: keptNodes.length,
		edgeCount: edges.length,
	};
	if (mode === "clusters") {
		return computeLouvainClusters(truncated, { meta, c2Lens: lens });
	}
	if (mode === "cutplane") {
		return assignCutPlaneSwimlanes(truncated, options.cutPartitions ?? [], lens, meta);
	}
	return assignSeamRoleGroups(truncated, meta, options.parsedGraph ?? null);
}

function selectKeptProjection(
	projected: ProjectedGraph,
	meta: RevealMetaFile,
	lens: "crates" | "subsystems",
	options: ElkLayoutOptions,
): KeptProjection {
	const totalProjected = projected.nodes.length;
	let keptNodes = projected.nodes.slice(0, MAX_ELK_NODES);
	let virtual = buildVirtualAssignment(projected, keptNodes, meta, lens, options);
	let tree = buildTree(keptNodes, meta, lens, virtual);
	while (tree.ordered.length > MAX_ELK_NODES && keptNodes.length > 0) {
		keptNodes = keptNodes.slice(0, -1);
		virtual = buildVirtualAssignment(projected, keptNodes, meta, lens, options);
		tree = buildTree(keptNodes, meta, lens, virtual);
	}
	return { tree, omittedNodeCount: totalProjected - keptNodes.length };
}

function planNodePorts(
	node: TreeNode,
	keptEdges: readonly ProjectedBundleEdge[],
	parsedGraph: ParsedVeratop1 | undefined,
	showC4Ports: boolean,
): void {
	if (!showC4Ports || node.level !== 3) {
		return;
	}
	const weights = new Map<number, { inWeight: number; outWeight: number }>();
	for (const edge of keptEdges) {
		const isSource = edge.srcKey === node.key;
		const isTarget = edge.dstKey === node.key;
		if (!isSource && !isTarget) {
			continue;
		}
		for (const symbolId of edge.topSymbolIds) {
			let entry = weights.get(symbolId);
			if (entry === undefined) {
				entry = { inWeight: 0, outWeight: 0 };
				weights.set(symbolId, entry);
			}
			if (isTarget) {
				entry.inWeight += edge.rawEdgeCount;
			}
			if (isSource) {
				entry.outWeight += edge.rawEdgeCount;
			}
		}
	}
	if (weights.size === 0) {
		return;
	}
	const ranked = Array.from(weights.entries()).toSorted(
		(left, right) =>
			right[1].inWeight + right[1].outWeight - (left[1].inWeight + left[1].outWeight) ||
			left[0] - right[0],
	);
	const selected = ranked.slice(0, MAX_C4_PORTS_PER_NODE);
	const planned: PlannedPort[] = [];
	for (const [symbolId, weight] of selected) {
		let name = `sym_${symbolId}`;
		let signature = "";
		let kindCode = 0;
		let takesSimRef = false;
		let takesSimMut = false;
		if (parsedGraph !== undefined && symbolId >= 0 && symbolId < parsedGraph.symbolCount) {
			const record = readSymbolRecord(parsedGraph, symbolId);
			name = record.name;
			signature = record.signature;
			kindCode = record.kindAndFlags & 0xf;
			takesSimRef = (record.kindAndFlags & (1 << 4)) !== 0;
			takesSimMut = (record.kindAndFlags & (1 << 5)) !== 0;
		}
		const side: ElkPortSide = weight.inWeight > weight.outWeight ? "LEFT" : "RIGHT";
		planned.push({
			id: `${node.key}:p${symbolId}`,
			symbolId,
			name,
			signature,
			kindCode,
			kind: KIND_NAMES[kindCode] ?? "fn",
			takesSimMut,
			takesSimRef,
			side,
		});
	}
	node.ports = planned;
	node.hiddenPortCount = ranked.length - selected.length;
}

function planPorts(
	tree: BuiltTree,
	keptEdges: readonly ProjectedBundleEdge[],
	options: ElkLayoutOptions,
): void {
	for (const node of tree.ordered) {
		planNodePorts(node, keptEdges, options.parsedGraph, options.showC4Ports);
	}
}

function buildElkNode(node: TreeNode): ElkNode {
	const isCompound = node.children.length > 0;
	const layoutOptions: LayoutOptions = {};
	let width: number | undefined;
	let height: number | undefined;
	if (isCompound) {
		layoutOptions["elk.padding"] =
			node.level === 1
				? "[top=44,left=20,bottom=20,right=20]"
				: "[top=36,left=16,bottom=16,right=16]";
	} else if (node.level === 1) {
		width = C1_LEAF_WIDTH;
		height = C1_LEAF_HEIGHT;
	} else if (node.level === 2) {
		width = C2_LEAF_WIDTH;
		height = C2_LEAF_HEIGHT;
	} else {
		width = C3_LEAF_WIDTH;
		height = C3_LEAF_HEIGHT;
	}
	if (node.ports.length > 0) {
		layoutOptions["elk.portConstraints"] = "FIXED_SIDE";
	}
	const elkNode: ElkNode = { id: node.key };
	if (width !== undefined) {
		elkNode.width = width;
	}
	if (height !== undefined) {
		elkNode.height = height;
	}
	if (Object.keys(layoutOptions).length > 0) {
		elkNode.layoutOptions = layoutOptions;
	}
	if (node.children.length > 0) {
		elkNode.children = node.children.map(buildElkNode);
	}
	if (node.ports.length > 0) {
		elkNode.ports = node.ports.map((port) => ({
			id: port.id,
			width: PORT_WIDTH,
			height: PORT_HEIGHT,
			layoutOptions: {
				"elk.port.side": port.side === "LEFT" ? "WEST" : "EAST",
			},
		}));
	}
	return elkNode;
}

function findPort(
	node: TreeNode | undefined,
	side: ElkPortSide,
	edge: ProjectedBundleEdge,
): PlannedPort | undefined {
	if (node === undefined || node.ports.length === 0) {
		return undefined;
	}
	for (const symbolId of edge.topSymbolIds) {
		const match = node.ports.find((port) => port.side === side && port.symbolId === symbolId);
		if (match !== undefined) {
			return match;
		}
	}
	return undefined;
}

function buildElkGraph(
	tree: BuiltTree,
	keptEdges: readonly ProjectedBundleEdge[],
	direction: ElkLayoutDirection,
	algorithm: ElkLayoutAlgorithm,
	density: ElkLayoutDensity,
	edgeRouting: ElkEdgeRouting,
	radialCenterKey: string | undefined,
): { graph: ElkNode; edgePlans: EdgePlan[] } {
	const flattenForFlatAlgorithm = algorithm !== "layered";
	const leafKeys = new Set<string>();
	const leafChildren: ElkNode[] = [];
	if (flattenForFlatAlgorithm) {
		for (const node of tree.ordered) {
			if (node.children.length === 0) {
				leafKeys.add(node.key);
				leafChildren.push(buildElkNode(node));
			}
		}
	}
	const edgePlans: EdgePlan[] = [];
	const elkEdges: ElkExtendedEdge[] = [];
	for (const bundle of keptEdges) {
		const srcNode = tree.byKey.get(bundle.srcKey);
		const dstNode = tree.byKey.get(bundle.dstKey);
		if (srcNode === undefined || dstNode === undefined || srcNode.key === dstNode.key) {
			continue;
		}
		if (flattenForFlatAlgorithm && (!leafKeys.has(srcNode.key) || !leafKeys.has(dstNode.key))) {
			continue;
		}
		const srcPort = findPort(srcNode, "RIGHT", bundle);
		const dstPort = findPort(dstNode, "LEFT", bundle);
		const id = `e:${edgePlans.length}`;
		edgePlans.push({ id, bundle });
		elkEdges.push({
			id,
			sources: [srcPort !== undefined ? srcPort.id : srcNode.key],
			targets: [dstPort !== undefined ? dstPort.id : dstNode.key],
		});
	}
	const safeRadialCenterKey =
		flattenForFlatAlgorithm && radialCenterKey !== undefined && !leafKeys.has(radialCenterKey)
			? undefined
			: radialCenterKey;
	let edgesForElk: ElkExtendedEdge[] = elkEdges;
	if (algorithm === "radial" && elkEdges.length > 0 && leafChildren.length > 0) {
		// ELK Radial requires a strict tree; pass a deterministic BFS spanning tree
		// for node positioning while keeping all original edges in `edgePlans`.
		const adj = new Map<string, { edge: ElkExtendedEdge; neighbor: string }[]>();
		for (const plan of edgePlans) {
			const edge = elkEdges[Number(plan.id.slice(2))];
			if (edge === undefined) {
				continue;
			}
			const s = plan.bundle.srcKey;
			const d = plan.bundle.dstKey;
			const ls = adj.get(s) ?? [];
			ls.push({ edge, neighbor: d });
			adj.set(s, ls);
			const ld = adj.get(d) ?? [];
			ld.push({ edge, neighbor: s });
			adj.set(d, ld);
		}
		const orderedRoots: string[] = [];
		if (safeRadialCenterKey !== undefined && leafKeys.has(safeRadialCenterKey)) {
			orderedRoots.push(safeRadialCenterKey);
		}
		const byDegree = Array.from(leafKeys).toSorted(
			(a, b) => (adj.get(b)?.length ?? 0) - (adj.get(a)?.length ?? 0) || a.localeCompare(b),
		);
		for (const k of byDegree) {
			if (!orderedRoots.includes(k)) {
				orderedRoots.push(k);
			}
		}
		const visited = new Set<string>();
		const treeEdges: ElkExtendedEdge[] = [];
		for (const rootKey of orderedRoots) {
			if (visited.has(rootKey)) {
				continue;
			}
			visited.add(rootKey);
			const queue: string[] = [rootKey];
			while (queue.length > 0) {
				const cur = queue.shift();
				if (cur === undefined) {
					break;
				}
				for (const item of adj.get(cur) ?? []) {
					if (!visited.has(item.neighbor)) {
						visited.add(item.neighbor);
						treeEdges.push(item.edge);
						queue.push(item.neighbor);
					}
				}
			}
		}
		edgesForElk = treeEdges;
	}
	const rootOptions = buildRootLayoutOptions(
		algorithm,
		direction,
		density,
		edgeRouting,
		safeRadialCenterKey,
	);
	const graph: ElkNode = {
		id: ROOT_ID,
		layoutOptions: rootOptions,
		children: flattenForFlatAlgorithm ? leafChildren : tree.roots.map(buildElkNode),
	};
	if (edgesForElk.length > 0) {
		graph.edges = edgesForElk;
	}
	return { graph, edgePlans };
}

function resolveFlatNodeOverlaps(tree: BuiltTree, index: RawLayoutIndex, minGap: number): boolean {
	const leaves: {
		key: string;
		cx: number;
		cy: number;
		halfW: number;
		halfH: number;
		raw: ElkNode;
	}[] = [];
	for (const node of tree.ordered) {
		if (node.children.length > 0) {
			continue;
		}
		const offset = index.absOffsets.get(node.key);
		const raw = index.rawNodes.get(node.key);
		if (offset === undefined || raw === undefined) {
			continue;
		}
		const halfW = finiteOr(raw.width, C2_LEAF_WIDTH) / 2;
		const halfH = finiteOr(raw.height, C2_LEAF_HEIGHT) / 2;
		leaves.push({
			key: node.key,
			cx: offset.x + halfW,
			cy: offset.y + halfH,
			halfW,
			halfH,
			raw,
		});
	}
	let movedAny = false;
	const goldenAngle = 2.399963229728653;
	for (let iter = 0; iter < 60; iter += 1) {
		let movedInPass = false;
		for (let i = 0; i < leaves.length; i += 1) {
			const a = leaves[i];
			if (a === undefined) {
				continue;
			}
			for (let j = i + 1; j < leaves.length; j += 1) {
				const b = leaves[j];
				if (b === undefined) {
					continue;
				}
				const dx = b.cx - a.cx;
				const dy = b.cy - a.cy;
				const reqX = a.halfW + b.halfW + minGap;
				const reqY = a.halfH + b.halfH + minGap;
				const overlapX = reqX - Math.abs(dx);
				const overlapY = reqY - Math.abs(dy);
				if (overlapX <= 0 || overlapY <= 0) {
					continue;
				}
				movedInPass = true;
				movedAny = true;
				if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
					// Exact coincidence (e.g. disconnected radial trees at 0,0):
					// fan out deterministically with golden angle.
					const angle = (i * 13 + j * 7) * goldenAngle;
					const pushX = Math.cos(angle) * (reqX * 0.55);
					const pushY = Math.sin(angle) * (reqY * 0.55);
					a.cx -= pushX;
					a.cy -= pushY;
					b.cx += pushX;
					b.cy += pushY;
				} else if (overlapX < overlapY) {
					const sign = dx >= 0 ? 1 : -1;
					const shift = overlapX * 0.5 + 0.5;
					a.cx -= sign * shift;
					b.cx += sign * shift;
				} else {
					const sign = dy >= 0 ? 1 : -1;
					const shift = overlapY * 0.5 + 0.5;
					a.cy -= sign * shift;
					b.cy += sign * shift;
				}
			}
		}
		if (!movedInPass) {
			break;
		}
	}
	if (!movedAny) {
		return false;
	}
	for (const leaf of leaves) {
		const nextX = leaf.cx - leaf.halfW;
		const nextY = leaf.cy - leaf.halfH;
		index.absOffsets.set(leaf.key, { x: nextX, y: nextY });
		index.rawNodes.set(leaf.key, { ...leaf.raw, x: nextX, y: nextY });
	}
	return true;
}

function populateCompoundBounds(tree: BuiltTree, index: RawLayoutIndex): void {
	// Walk post-order (reverse parent-first order) so child bounds exist before parent.
	for (let i = tree.ordered.length - 1; i >= 0; i -= 1) {
		const node = tree.ordered[i];
		if (node === undefined || node.children.length === 0) {
			continue;
		}
		let minX = Number.POSITIVE_INFINITY;
		let minY = Number.POSITIVE_INFINITY;
		let maxX = Number.NEGATIVE_INFINITY;
		let maxY = Number.NEGATIVE_INFINITY;
		for (const child of node.children) {
			const offset = index.absOffsets.get(child.key);
			const raw = index.rawNodes.get(child.key);
			if (offset === undefined || raw === undefined) {
				continue;
			}
			const w = finiteOr(raw.width, 0);
			const h = finiteOr(raw.height, 0);
			if (offset.x < minX) {
				minX = offset.x;
			}
			if (offset.y < minY) {
				minY = offset.y;
			}
			if (offset.x + w > maxX) {
				maxX = offset.x + w;
			}
			if (offset.y + h > maxY) {
				maxY = offset.y + h;
			}
		}
		if (!Number.isFinite(minX)) {
			continue;
		}
		const padTop = node.level === 1 ? 44 : 36;
		const padSide = 16;
		const padBottom = 16;
		const x = minX - padSide;
		const y = minY - padTop;
		const width = Math.max(120, maxX - minX + padSide * 2);
		const height = Math.max(60, maxY - minY + padTop + padBottom);
		index.absOffsets.set(node.key, { x, y });
		index.rawNodes.set(node.key, { id: node.key, x, y, width, height });
	}
}

interface RawLayoutIndex {
	readonly absOffsets: Map<string, ElkPoint>;
	readonly rawNodes: Map<string, ElkNode>;
	readonly rawEdges: Map<string, ElkExtendedEdge>;
}

function indexRawLayout(root: ElkNode): RawLayoutIndex {
	const absOffsets = new Map<string, ElkPoint>();
	const rawNodes = new Map<string, ElkNode>();
	const rawEdges = new Map<string, ElkExtendedEdge>();
	function walk(node: ElkNode, parentX: number, parentY: number): void {
		const localX = finiteOr(node.x, 0);
		const localY = finiteOr(node.y, 0);
		const absX = parentX + localX;
		const absY = parentY + localY;
		absOffsets.set(node.id, { x: absX, y: absY });
		rawNodes.set(node.id, node);
		for (const child of node.children ?? []) {
			walk(child, absX, absY);
		}
		for (const edge of node.edges ?? []) {
			rawEdges.set(edge.id, edge);
		}
	}
	walk(root, 0, 0);
	return { absOffsets, rawNodes, rawEdges };
}

function offsetPoint(point: ElkPoint, offset: ElkPoint): LaidOutPoint {
	return {
		x: finiteOr(point.x, 0) + offset.x,
		y: finiteOr(point.y, 0) + offset.y,
	};
}

function routePoints(rawEdge: ElkExtendedEdge | undefined, offset: ElkPoint): LaidOutPoint[] {
	const points: LaidOutPoint[] = [];
	for (const section of rawEdge?.sections ?? []) {
		const ordered: ElkPoint[] = [
			section.startPoint,
			...(section.bendPoints ?? []),
			section.endPoint,
		];
		for (const point of ordered) {
			const absolute = offsetPoint(point, offset);
			const previous = points[points.length - 1];
			if (
				previous !== undefined &&
				Math.abs(previous.x - absolute.x) < 1e-6 &&
				Math.abs(previous.y - absolute.y) < 1e-6
			) {
				continue;
			}
			points.push(absolute);
		}
	}
	return points;
}

function fallbackRoute(
	srcOffset: ElkPoint | undefined,
	srcNode: ElkNode | undefined,
	dstOffset: ElkPoint | undefined,
	dstNode: ElkNode | undefined,
): LaidOutPoint[] {
	const srcX = srcOffset?.x ?? 0;
	const srcY = srcOffset?.y ?? 0;
	const srcWidth = finiteOr(srcNode?.width, C3_LEAF_WIDTH);
	const srcHeight = finiteOr(srcNode?.height, C3_LEAF_HEIGHT);
	const dstX = dstOffset?.x ?? srcX + srcWidth + 80;
	const dstY = dstOffset?.y ?? srcY;
	const dstHeight = finiteOr(dstNode?.height, C3_LEAF_HEIGHT);
	return [
		{ x: srcX + srcWidth, y: srcY + srcHeight / 2 },
		{ x: dstX, y: dstY + dstHeight / 2 },
	];
}

function toLaidOutNodes(
	tree: BuiltTree,
	index: RawLayoutIndex,
): { nodes: LaidOutNode[]; ports: LaidOutPort[] } {
	const nodes: LaidOutNode[] = [];
	const allPorts: LaidOutPort[] = [];
	for (const treeNode of tree.ordered) {
		const rawNode = index.rawNodes.get(treeNode.key);
		const offset = index.absOffsets.get(treeNode.key) ?? { x: 0, y: 0 };
		const fallbackWidth =
			treeNode.level === 1
				? C1_LEAF_WIDTH
				: treeNode.level === 2
					? C2_LEAF_WIDTH
					: C3_LEAF_WIDTH;
		const fallbackHeight =
			treeNode.level === 1
				? C1_LEAF_HEIGHT
				: treeNode.level === 2
					? C2_LEAF_HEIGHT
					: C3_LEAF_HEIGHT;
		const rawPortsById = new Map<string, ElkPort>();
		for (const rawPort of rawNode?.ports ?? []) {
			rawPortsById.set(rawPort.id, rawPort);
		}
		const laidOutPorts: LaidOutPort[] = [];
		for (const planned of treeNode.ports) {
			const rawPort = rawPortsById.get(planned.id);
			const portX = offset.x + finiteOr(rawPort?.x, 0);
			const portY = offset.y + finiteOr(rawPort?.y, 0);
			const port: LaidOutPort = {
				id: planned.id,
				nodeKey: treeNode.key,
				symbolId: planned.symbolId,
				name: planned.name,
				signature: planned.signature,
				kindCode: planned.kindCode,
				kind: planned.kind,
				takesSimMut: planned.takesSimMut,
				takesSimRef: planned.takesSimRef,
				side: planned.side,
				x: portX,
				y: portY,
				width: finiteOr(rawPort?.width, PORT_WIDTH),
				height: finiteOr(rawPort?.height, PORT_HEIGHT),
			};
			laidOutPorts.push(port);
			allPorts.push(port);
		}
		nodes.push({
			key: treeNode.key,
			id: treeNode.id,
			level: treeNode.level,
			label: treeNode.label,
			parentKey: treeNode.parentKey,
			x: finiteOr(offset.x, 0),
			y: finiteOr(offset.y, 0),
			width: Math.max(1, finiteOr(rawNode?.width, fallbackWidth)),
			height: Math.max(1, finiteOr(rawNode?.height, fallbackHeight)),
			childCount: treeNode.childCount,
			isCompound: treeNode.children.length > 0,
			ports: laidOutPorts,
			hiddenPortCount: treeNode.hiddenPortCount,
			overflowLabel:
				treeNode.hiddenPortCount > 0 ? `+${treeNode.hiddenPortCount} more` : null,
			virtualKind: treeNode.virtualKind,
		});
	}
	return { nodes, ports: allPorts };
}

function toLaidOutEdges(
	edgePlans: readonly EdgePlan[],
	index: RawLayoutIndex,
	forceDirectRoutes: boolean,
): LaidOutEdge[] {
	const edges: LaidOutEdge[] = [];
	for (const plan of edgePlans) {
		const { bundle } = plan;
		const rawEdge = index.rawEdges.get(plan.id);
		const containerId = rawEdge?.container ?? ROOT_ID;
		const containerOffset = index.absOffsets.get(containerId) ?? { x: 0, y: 0 };
		let points = forceDirectRoutes ? [] : routePoints(rawEdge, containerOffset);
		if (points.length < 2) {
			points = fallbackRoute(
				index.absOffsets.get(bundle.srcKey),
				index.rawNodes.get(bundle.srcKey),
				index.absOffsets.get(bundle.dstKey),
				index.rawNodes.get(bundle.dstKey),
			);
		}
		const start = points[0] ?? { x: 0, y: 0 };
		const end = points[points.length - 1] ?? start;
		const bendPoints = points.length > 2 ? points.slice(1, -1) : [];
		edges.push({
			id: plan.id,
			srcKey: bundle.srcKey,
			dstKey: bundle.dstKey,
			src: bundle.src,
			dst: bundle.dst,
			rawEdgeCount: bundle.rawEdgeCount,
			flags: bundle.flags,
			uniqueSymbolCount: bundle.uniqueSymbolCount,
			topSymbolIds: [...bundle.topSymbolIds],
			start,
			end,
			bendPoints,
			points,
			label: `${bundle.rawEdgeCount} files · ${bundle.uniqueSymbolCount} syms`,
		});
	}
	return edges;
}

function computeRootSize(
	laidOut: ElkNode,
	nodes: readonly LaidOutNode[],
): { width: number; height: number } {
	let width = finiteOr(laidOut.width, 0);
	let height = finiteOr(laidOut.height, 0);
	if (width <= 0 || height <= 0) {
		for (const node of nodes) {
			if (node.parentKey === null) {
				width = Math.max(width, node.x + node.width);
				height = Math.max(height, node.y + node.height);
			}
		}
	}
	return { width: Math.max(1, width), height: Math.max(1, height) };
}

async function layoutSubgraph(
	projected: ProjectedGraph,
	meta: RevealMetaFile,
	options: ElkLayoutOptions,
	resolvedHash: string,
	lens: "crates" | "subsystems",
): Promise<LaidOutSubgraph> {
	const algorithm = resolveAlgorithm(options);
	const groupMode = options.groupMode ?? "hierarchy";
	const density = options.density ?? "standard";
	const edgeRouting = resolveEdgeRouting(algorithm, options);
	const { tree, omittedNodeCount } = selectKeptProjection(projected, meta, lens, options);
	const keptKeys = new Set(tree.byKey.keys());
	const keptEdges = projected.edges.filter(
		(edge) => keptKeys.has(edge.srcKey) && keptKeys.has(edge.dstKey),
	);
	planPorts(tree, keptEdges, options);
	const { graph, edgePlans } = buildElkGraph(
		tree,
		keptEdges,
		options.direction,
		algorithm,
		density,
		edgeRouting,
		options.radialCenterKey,
	);
	let laidOut: ElkNode;
	try {
		laidOut = await getElk().layout(graph);
	} catch (error) {
		if (isRevealError(error)) {
			throw error;
		}
		const message = error instanceof Error ? error.message : "unknown layout failure";
		throw createRevealError("SCHEMA_MISMATCH", `ELK layout failed: ${message}`);
	}
	const index = indexRawLayout(laidOut);
	let shiftedFlatLeaves = false;
	if (algorithm !== "layered") {
		const minGap = density === "compact" ? 28 : density === "spacious" ? 68 : 44;
		shiftedFlatLeaves = resolveFlatNodeOverlaps(tree, index, minGap);
		populateCompoundBounds(tree, index);
	}
	const { nodes, ports } = toLaidOutNodes(tree, index);
	const edges = toLaidOutEdges(edgePlans, index, algorithm !== "layered" && shiftedFlatLeaves);
	const rootSize = computeRootSize(laidOut, nodes);
	return {
		projectedHash: resolvedHash,
		c2Lens: lens,
		direction: options.direction,
		showC4Ports: options.showC4Ports,
		algorithm,
		groupMode,
		density,
		edgeRouting,
		width: rootSize.width,
		height: rootSize.height,
		nodes,
		ports,
		edges,
		nodeCount: nodes.length,
		portCount: ports.length,
		edgeCount: edges.length,
		truncated: omittedNodeCount > 0,
		omittedNodeCount,
	};
}

/**
 * Compute a deterministic off-thread ELK.js compound layout for a projected frontier.
 *
 * @param projected - Mixed-resolution projected graph to translate into nested ELK nodes.
 * @param meta - Matching reveal-meta.json document.
 * @param options - Layout direction, C4 port toggle, optional hash/lens/parsed graph.
 * @returns Laid-out subgraph with absolute node geometry, C4 ports, and orthogonal edges.
 * @throws RevealError when ELK fails to lay out the compound graph.
 */
export async function computeElkSubgraphLayout(
	projected: ProjectedGraph,
	meta: RevealMetaFile,
	options: ElkLayoutOptions,
): Promise<LaidOutSubgraph> {
	const lens = resolveC2Lens(projected, options);
	const digest = computeProjectedHash(projected, lens);
	const resolvedHash = options.projectedHash ?? digest;
	const algorithm = resolveAlgorithm(options);
	const groupMode = options.groupMode ?? "hierarchy";
	const density = options.density ?? "standard";
	const edgeRouting = resolveEdgeRouting(algorithm, options);
	const cutKey = cutPartitionsCacheKey(options.cutPartitions);
	const radialKey = options.radialCenterKey ?? "";
	const cacheKey = `${resolvedHash}|${digest}|${options.direction}|${options.showC4Ports ? "1" : "0"}|${algorithm}|${groupMode}|${density}|${edgeRouting}|${cutKey}|${radialKey}`;
	const cached = readCache(cacheKey);
	if (cached !== undefined) {
		return cached;
	}
	const result = await layoutSubgraph(projected, meta, options, resolvedHash, lens);
	writeCache(cacheKey, result);
	return result;
}
