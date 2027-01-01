/**
 * Deterministic Mermaid `flowchart` exporter for laid-out View B subgraphs (INV-16).
 */

import type { ProjectedGraph } from "../engine/projection";
import type { RevealMetaFile } from "../shared/contracts";
import type { LaidOutEdge, LaidOutNode, LaidOutSubgraph } from "../worker/elk-layout";

/** Optional context accepted by the pure View B exporters. */
export interface SubgraphExportOptions {
	/** Optional reveal-meta.json document (reserved for caller context). */
	readonly meta?: RevealMetaFile | null;
}

function isLaidOutSubgraph(value: unknown): value is LaidOutSubgraph {
	return (
		typeof value === "object" &&
		value !== null &&
		"direction" in value &&
		"width" in value &&
		"height" in value &&
		"nodes" in value &&
		"edges" in value &&
		Array.isArray((value as { readonly nodes?: unknown }).nodes)
	);
}

function isRevealMetaFile(value: unknown): value is RevealMetaFile {
	return (
		typeof value === "object" &&
		value !== null &&
		"schema_version" in value &&
		"files" in value &&
		"meta" in value
	);
}

function extractMeta(
	value: RevealMetaFile | SubgraphExportOptions | null | undefined,
): RevealMetaFile | null {
	if (value === null || value === undefined) {
		return null;
	}
	if (isRevealMetaFile(value)) {
		return value;
	}
	return value.meta ?? null;
}

function resolveExportCall(
	first: LaidOutSubgraph | ProjectedGraph,
	second?: LaidOutSubgraph | RevealMetaFile | SubgraphExportOptions | null,
	third?: RevealMetaFile | SubgraphExportOptions | null,
): { readonly layout: LaidOutSubgraph; readonly meta: RevealMetaFile | null } {
	if (isLaidOutSubgraph(first)) {
		return {
			layout: first,
			meta: extractMeta(second as RevealMetaFile | SubgraphExportOptions | null | undefined),
		};
	}
	if (isLaidOutSubgraph(second)) {
		return { layout: second, meta: extractMeta(third) };
	}
	throw new Error("Subgraph export requires a LaidOutSubgraph");
}

function escapeMermaidLabel(value: string): string {
	return value
		.replace(/\r?\n/g, " ")
		.replace(/"/g, "#quot;")
		.replace(/</g, "#lt;")
		.replace(/>/g, "#gt;");
}

function quoteLabel(value: string): string {
	return `["${escapeMermaidLabel(value)}"]`;
}

function createNodeIdMap(nodes: readonly LaidOutNode[]): Map<string, string> {
	const map = new Map<string, string>();
	const used = new Set<string>();
	for (const node of nodes) {
		let base = node.key.replace(/[^A-Za-z0-9_]/g, "_");
		if (base === "" || /^[0-9]/.test(base)) {
			base = `n_${base}`;
		}
		let candidate = base;
		let suffix = 2;
		while (used.has(candidate)) {
			candidate = `${base}_${suffix}`;
			suffix += 1;
		}
		used.add(candidate);
		map.set(node.key, candidate);
	}
	return map;
}

function edgeWeightLabel(edge: LaidOutEdge): string {
	return `${edge.rawEdgeCount} files · ${edge.uniqueSymbolCount} syms`;
}

function appendNode(
	node: LaidOutNode,
	depth: number,
	childrenByParent: ReadonlyMap<string | null, readonly LaidOutNode[]>,
	idByKey: ReadonlyMap<string, string>,
	visited: Set<string>,
	lines: string[],
): void {
	if (visited.has(node.key)) {
		return;
	}
	visited.add(node.key);
	const id = idByKey.get(node.key) ?? node.key.replace(/[^A-Za-z0-9_]/g, "_");
	const indent = "  ".repeat(depth);
	if (node.isCompound) {
		lines.push(`${indent}subgraph ${id}${quoteLabel(node.label)}`);
		for (const child of childrenByParent.get(node.key) ?? []) {
			appendNode(child, depth + 1, childrenByParent, idByKey, visited, lines);
		}
		lines.push(`${indent}end`);
		return;
	}
	lines.push(`${indent}${id}${quoteLabel(node.label)}`);
}

/**
 * Export a laid-out View B subgraph as a deterministic Mermaid flowchart.
 *
 * @param layout - Laid-out subgraph with nested compound nodes and bundle edges.
 * @param metaOrOptions - Optional reveal-meta.json document or export options object.
 * @returns Valid Mermaid flowchart syntax with quoted labels and zero HTML tags.
 */
export function exportSubgraphToMermaid(
	layout: LaidOutSubgraph,
	metaOrOptions?: RevealMetaFile | SubgraphExportOptions | null,
): string;
/**
 * Export a laid-out View B subgraph as Mermaid, accepting an ignored projected graph
 * for callers that carry the full projection context.
 *
 * @param projected - Projected graph accompanying the layout.
 * @param layout - Laid-out subgraph with nested compound nodes and bundle edges.
 * @param metaOrOptions - Optional reveal-meta.json document or export options object.
 * @returns Valid Mermaid flowchart syntax with quoted labels and zero HTML tags.
 */
export function exportSubgraphToMermaid(
	projected: ProjectedGraph,
	layout: LaidOutSubgraph,
	metaOrOptions?: RevealMetaFile | SubgraphExportOptions | null,
): string;
export function exportSubgraphToMermaid(
	first: LaidOutSubgraph | ProjectedGraph,
	second?: LaidOutSubgraph | RevealMetaFile | SubgraphExportOptions | null,
	third?: RevealMetaFile | SubgraphExportOptions | null,
): string {
	const { layout } = resolveExportCall(first, second, third);
	const direction = layout.direction === "TB" ? "TB" : "LR";
	const lines: string[] = [`flowchart ${direction}`];
	if (layout.groupMode !== "hierarchy" || layout.algorithm !== "layered") {
		lines.push(`%% layout: ${layout.algorithm} | group: ${layout.groupMode}`);
	}
	const idByKey = createNodeIdMap(layout.nodes);
	const nodeKeys = new Set(layout.nodes.map((node) => node.key));
	const childrenByParent = new Map<string | null, LaidOutNode[]>();
	for (const node of layout.nodes) {
		const parentKey =
			node.parentKey !== null && nodeKeys.has(node.parentKey) ? node.parentKey : null;
		const group = childrenByParent.get(parentKey) ?? [];
		group.push(node);
		childrenByParent.set(parentKey, group);
	}
	const visited = new Set<string>();
	for (const root of childrenByParent.get(null) ?? []) {
		appendNode(root, 0, childrenByParent, idByKey, visited, lines);
	}
	for (const node of layout.nodes) {
		if (!visited.has(node.key)) {
			appendNode(node, 0, childrenByParent, idByKey, visited, lines);
		}
	}
	for (const edge of layout.edges) {
		const srcId = idByKey.get(edge.srcKey);
		const dstId = idByKey.get(edge.dstKey);
		if (srcId === undefined || dstId === undefined) {
			continue;
		}
		lines.push(`${srcId} -->|"${escapeMermaidLabel(edgeWeightLabel(edge))}"| ${dstId}`);
	}
	return `${lines.join("\n")}\n`;
}
