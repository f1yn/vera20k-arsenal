/**
 * Deterministic standalone SVG exporter for laid-out View B subgraphs (INV-16).
 */

import type { ProjectedGraph } from "../engine/projection";
import { EdgeFlags, NodeGuardFlags, type RevealMetaFile } from "../shared/contracts";
import type {
	LaidOutEdge,
	LaidOutNode,
	LaidOutPoint,
	LaidOutPort,
	LaidOutSubgraph,
} from "../worker/elk-layout";

/** Optional context accepted by the pure View B exporters. */
export interface SubgraphExportOptions {
	/** Optional reveal-meta.json document used for domain accents and guard badges. */
	readonly meta?: RevealMetaFile | null;
}

const DOMAIN_COLORS = ["#6fb7ff", "#54e8b0", "#a884ff", "#8ea6da", "#ffca74", "#85c7c7"] as const;

const FONT_SANS = '"Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
const FONT_MONO = 'ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace';

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function formatNumber(value: number): string {
	if (!Number.isFinite(value) || Object.is(value, -0)) {
		return "0";
	}
	return String(value);
}

function formatSloc(value: number): string {
	const rounded = Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0));
	return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function edgeWeightLabel(edge: LaidOutEdge): string {
	return `${edge.rawEdgeCount} files · ${edge.uniqueSymbolCount} syms`;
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

function domainIdForNode(node: LaidOutNode, meta: RevealMetaFile | null): number {
	if (meta === null) {
		return Math.abs(node.id) % DOMAIN_COLORS.length;
	}
	if (node.level === 1) {
		return node.id;
	}
	if (node.level === 3) {
		return meta.files[node.id]?.[3] ?? 0;
	}
	if (node.key.includes(":crates:")) {
		return meta.crates[node.id]?.domain_id ?? 0;
	}
	return meta.subsystems[node.id]?.domain_id ?? 0;
}

function accentColorForNode(node: LaidOutNode, meta: RevealMetaFile | null): string {
	const domainId = domainIdForNode(node, meta);
	return DOMAIN_COLORS[domainId % DOMAIN_COLORS.length] ?? "#6fb7ff";
}

function edgeColor(flags: number): string {
	if ((flags & (EdgeFlags.IS_LAYER_VIOLATION | EdgeFlags.IS_LAYER_PIN_DEBT)) !== 0) {
		return "#ff7a8a";
	}
	if ((flags & EdgeFlags.USES_SIM_MUT_SYMBOL) !== 0) {
		return "#ffca74";
	}
	if ((flags & EdgeFlags.IMPORTS_TRAIT) !== 0) {
		return "#a884ff";
	}
	if ((flags & EdgeFlags.CROSSES_ECS_HOT) !== 0) {
		return "#54e8b0";
	}
	if ((flags & EdgeFlags.CROSSES_DOMAIN) !== 0) {
		return "#6fb7ff";
	}
	return "#5c80b0";
}

function portColor(port: LaidOutPort): string {
	if (port.takesSimMut) {
		return "#ffca74";
	}
	if (port.kind === "trait") {
		return "#a884ff";
	}
	if (port.takesSimRef) {
		return "#6fb7ff";
	}
	return "#54e8b0";
}

function edgeStrokeWidth(edge: LaidOutEdge): number {
	return Math.min(2.2, 0.9 + Math.log2(1 + edge.rawEdgeCount) * 0.24);
}

function edgeMidpoint(points: readonly LaidOutPoint[]): LaidOutPoint {
	if (points.length === 0) {
		return { x: 0, y: 0 };
	}
	if (points.length === 1) {
		return points[0] ?? { x: 0, y: 0 };
	}
	let bestLength = -1;
	let midpoint: LaidOutPoint = points[0] ?? { x: 0, y: 0 };
	for (let index = 1; index < points.length; index += 1) {
		const start = points[index - 1];
		const end = points[index];
		if (start === undefined || end === undefined) {
			continue;
		}
		const length = Math.hypot(end.x - start.x, end.y - start.y);
		if (length > bestLength) {
			bestLength = length;
			midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
		}
	}
	return midpoint;
}

function arrowheadPoints(points: readonly LaidOutPoint[], size: number): string {
	if (points.length < 2) {
		return "";
	}
	const end = points[points.length - 1];
	const previous = points[points.length - 2];
	if (end === undefined || previous === undefined) {
		return "";
	}
	const dx = end.x - previous.x;
	const dy = end.y - previous.y;
	const length = Math.hypot(dx, dy);
	if (length < 0.001) {
		return "";
	}
	const ux = dx / length;
	const uy = dy / length;
	const px = -uy;
	const py = ux;
	const leftX = end.x - ux * size + px * (size * 0.55);
	const leftY = end.y - uy * size + py * (size * 0.55);
	const rightX = end.x - ux * size - px * (size * 0.55);
	const rightY = end.y - uy * size - py * (size * 0.55);
	return `${formatNumber(end.x)},${formatNumber(end.y)} ${formatNumber(leftX)},${formatNumber(leftY)} ${formatNumber(rightX)},${formatNumber(rightY)}`;
}

function polylinePoints(points: readonly LaidOutPoint[]): string {
	return points.map((point) => `${formatNumber(point.x)},${formatNumber(point.y)}`).join(" ");
}

function virtualContainerAccent(node: LaidOutNode): string {
	if (node.virtualKind === "swimlane") {
		const match = /^swimlane:s(\d+)$/.exec(node.key);
		if (match?.[1] !== undefined) {
			const partitionPalette = ["#54e8b0", "#a884ff", "#ffca74", "#6fb7ff"] as const;
			const idx = Math.max(0, Number.parseInt(match[1], 10) - 1);
			return partitionPalette[idx % partitionPalette.length] ?? "#54e8b0";
		}
		return "#8ea6c6";
	}
	if (node.virtualKind === "seam") {
		if (node.key === "seam:ingress") {
			return "#6fb7ff";
		}
		if (node.key === "seam:boundary") {
			return "#a884ff";
		}
		if (node.key === "seam:core") {
			return "#ffca74";
		}
		return "#54e8b0";
	}
	return "#54e8b0";
}

function renderCompoundNode(node: LaidOutNode, meta: RevealMetaFile | null, lines: string[]): void {
	const isVirtual = node.virtualKind !== null;
	const accent = isVirtual ? virtualContainerAccent(node) : accentColorForNode(node, meta);
	const headerHeight = 24;
	const virtualAttr = isVirtual
		? ` data-virtual-kind="${escapeXml(node.virtualKind ?? "")}"`
		: "";
	const stroke = isVirtual ? accent : "rgba(160, 196, 255, 0.3)";
	const dashAttr = node.virtualKind === "cluster" ? ' stroke-dasharray="6 4"' : "";
	lines.push(
		`\t<g data-node-key="${escapeXml(node.key)}" data-level="${node.level}" data-compound="true"${virtualAttr}>`,
	);
	lines.push(
		`\t\t<rect x="${formatNumber(node.x)}" y="${formatNumber(node.y)}" width="${formatNumber(node.width)}" height="${formatNumber(node.height)}" rx="4" fill="${node.level === 1 || isVirtual ? "rgba(12, 20, 38, 0.8)" : "rgba(17, 27, 51, 0.88)"}" stroke="${stroke}" stroke-width="${isVirtual ? "1.3" : "1.1"}"${dashAttr}/>`,
	);
	lines.push(
		`\t\t<rect x="${formatNumber(node.x + 1)}" y="${formatNumber(node.y + 1)}" width="${formatNumber(Math.max(0, node.width - 2))}" height="${headerHeight - 1}" fill="${node.level === 1 || isVirtual ? "rgba(16, 27, 51, 0.92)" : "rgba(21, 34, 62, 0.92)"}"/>`,
	);
	lines.push(
		`\t\t<rect x="${formatNumber(node.x)}" y="${formatNumber(node.y)}" width="3" height="${headerHeight}" fill="${accent}"/>`,
	);
	lines.push(
		`\t\t<text x="${formatNumber(node.x + 10)}" y="${formatNumber(node.y + 15.5)}" fill="${node.level === 1 || isVirtual ? accent : "#dce7f8"}" font-family="${escapeXml(node.level === 1 || isVirtual ? FONT_SANS : FONT_MONO)}" font-size="${node.level === 1 || isVirtual ? "10.5" : "10"}" font-weight="${node.level === 1 || isVirtual ? "700" : "600"}">${escapeXml(node.label)}</text>`,
	);
	if (!isVirtual) {
		const toggleSize = 15;
		const toggleX = node.x + node.width - toggleSize - 6;
		const toggleY = node.y + 4.5;
		lines.push(
			`\t\t<rect x="${formatNumber(toggleX)}" y="${formatNumber(toggleY)}" width="${toggleSize}" height="${toggleSize}" fill="rgba(10, 16, 32, 0.9)" stroke="rgba(160, 196, 255, 0.35)" stroke-width="1"/>`,
		);
		lines.push(
			`\t\t<text x="${formatNumber(toggleX + toggleSize / 2)}" y="${formatNumber(toggleY + 11.5)}" text-anchor="middle" fill="#f0f6ff" font-family="${escapeXml(FONT_MONO)}" font-size="11" font-weight="700">−</text>`,
		);
	}
	lines.push("\t</g>");
}

function renderLeafNode(node: LaidOutNode, meta: RevealMetaFile | null, lines: string[]): void {
	const accent = accentColorForNode(node, meta);
	const fileRecord = node.level === 3 && meta !== null ? meta.files[node.id] : undefined;
	const guardFlags = fileRecord?.[9] ?? 0;
	const isMonolith = (guardFlags & NodeGuardFlags.IS_MONOLITH) !== 0;
	const isSimMut = (guardFlags & NodeGuardFlags.TAKES_SIM_MUT) !== 0;
	const isViolation =
		(guardFlags & (NodeGuardFlags.HAS_LAYER_VIOLATION | NodeGuardFlags.HAS_LAYER_PIN_DEBT)) !==
		0;
	const stroke = isViolation
		? "#ff7a8a"
		: isSimMut || isMonolith
			? "#ffca74"
			: "rgba(160, 196, 255, 0.34)";
	let subline = `${node.childCount} files`;
	if (node.level === 3 && fileRecord !== undefined) {
		subline = `${formatSloc(fileRecord[5])} SLOC`;
		if (isMonolith) {
			subline += " · MONO";
		}
		if (isSimMut) {
			subline += " · &mut Sim";
		}
	}
	lines.push(
		`\t<g data-node-key="${escapeXml(node.key)}" data-level="${node.level}" data-compound="false">`,
	);
	lines.push(
		`\t\t<rect x="${formatNumber(node.x)}" y="${formatNumber(node.y)}" width="${formatNumber(node.width)}" height="${formatNumber(node.height)}" rx="4" fill="#101a32" stroke="${stroke}" stroke-width="1.1"/>`,
	);
	lines.push(
		`\t\t<rect x="${formatNumber(node.x)}" y="${formatNumber(node.y + 3)}" width="3" height="${formatNumber(Math.max(4, node.height - 6))}" fill="${accent}"/>`,
	);
	lines.push(
		`\t\t<text x="${formatNumber(node.x + 9)}" y="${formatNumber(node.y + 16)}" fill="#dce7f8" font-family="${escapeXml(node.level === 3 ? FONT_MONO : FONT_SANS)}" font-size="${node.level === 3 ? "10" : "10.5"}" font-weight="600">${escapeXml(node.label)}</text>`,
	);
	lines.push(
		`\t\t<text x="${formatNumber(node.x + 9)}" y="${formatNumber(node.y + 30)}" fill="#8ea6c6" font-family="${escapeXml(FONT_MONO)}" font-size="9" font-weight="400">${escapeXml(subline)}</text>`,
	);
	if (node.overflowLabel !== null && node.overflowLabel !== "") {
		lines.push(
			`\t\t<text x="${formatNumber(node.x + 9)}" y="${formatNumber(node.y + node.height - 6)}" fill="#a884ff" font-family="${escapeXml(FONT_MONO)}" font-size="8.5" font-weight="600">${escapeXml(node.overflowLabel)}</text>`,
		);
	}
	if (node.level !== 3) {
		const toggleSize = 15;
		const toggleX = node.x + node.width - toggleSize - 6;
		const toggleY = node.y + 4.5;
		lines.push(
			`\t\t<rect x="${formatNumber(toggleX)}" y="${formatNumber(toggleY)}" width="${toggleSize}" height="${toggleSize}" fill="rgba(10, 16, 32, 0.9)" stroke="rgba(84, 232, 176, 0.5)" stroke-width="1"/>`,
		);
		lines.push(
			`\t\t<text x="${formatNumber(toggleX + toggleSize / 2)}" y="${formatNumber(toggleY + 11.5)}" text-anchor="middle" fill="#54e8b0" font-family="${escapeXml(FONT_MONO)}" font-size="11" font-weight="700">+</text>`,
		);
	}
	lines.push("\t</g>");
}

function renderEdge(edge: LaidOutEdge, lines: string[]): void {
	const color = edgeColor(edge.flags);
	const approx = (edge.flags & (EdgeFlags.IS_GLOB_IMPORT | EdgeFlags.IS_APPROX_MATCH)) !== 0;
	const points = polylinePoints(edge.points);
	const dashAttribute = approx ? ' stroke-dasharray="5 4"' : "";
	const label = edgeWeightLabel(edge);
	const badgeWidth = Math.max(24, label.length * 5.4 + 8);
	const midpoint = edgeMidpoint(edge.points);
	const arrow = arrowheadPoints(edge.points, 6);
	lines.push(
		`\t<g data-edge-id="${escapeXml(edge.id)}" data-src-key="${escapeXml(edge.srcKey)}" data-dst-key="${escapeXml(edge.dstKey)}" data-raw-edges="${edge.rawEdgeCount}" data-symbols="${edge.uniqueSymbolCount}">`,
	);
	lines.push(
		`\t\t<polyline points="${points}" fill="none" stroke="${color}" stroke-width="${formatNumber(edgeStrokeWidth(edge))}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.68"${dashAttribute}/>`,
	);
	if (arrow !== "") {
		lines.push(`\t\t<polygon points="${arrow}" fill="${color}" fill-opacity="0.8"/>`);
	}
	lines.push(
		`\t\t<rect x="${formatNumber(midpoint.x - badgeWidth / 2)}" y="${formatNumber(midpoint.y - 7)}" width="${formatNumber(badgeWidth)}" height="14" rx="2" fill="rgba(7, 11, 24, 0.92)" stroke="rgba(160, 196, 255, 0.25)" stroke-width="1"/>`,
	);
	lines.push(
		`\t\t<text x="${formatNumber(midpoint.x)}" y="${formatNumber(midpoint.y + 3)}" text-anchor="middle" fill="#9fd8ff" font-family="${escapeXml(FONT_MONO)}" font-size="9" font-weight="500">${escapeXml(label)}</text>`,
	);
	lines.push("\t</g>");
}

function renderPort(port: LaidOutPort, lines: string[]): void {
	const color = portColor(port);
	const labelX = port.side === "LEFT" ? port.x - 4 : port.x + port.width + 4;
	const textAnchor = port.side === "LEFT" ? "end" : "start";
	lines.push(
		`\t<g data-port-id="${escapeXml(port.id)}" data-owner-key="${escapeXml(port.nodeKey)}" data-symbol-id="${port.symbolId}" data-symbol-kind="${escapeXml(port.kind)}" data-side="${port.side}">`,
	);
	lines.push(
		`\t\t<rect x="${formatNumber(port.x)}" y="${formatNumber(port.y)}" width="${formatNumber(port.width)}" height="${formatNumber(port.height)}" fill="#070b18" stroke="${color}" stroke-width="1.2"/>`,
	);
	lines.push(
		`\t\t<text x="${formatNumber(labelX)}" y="${formatNumber(port.y + port.height / 2 + 3)}" text-anchor="${textAnchor}" fill="${color}" font-family="${escapeXml(FONT_MONO)}" font-size="8.5" font-weight="500">${escapeXml(port.name)}</text>`,
	);
	lines.push("\t</g>");
}

function computeCanvasBounds(layout: LaidOutSubgraph): { width: number; height: number } {
	let width = Number.isFinite(layout.width) ? layout.width : 0;
	let height = Number.isFinite(layout.height) ? layout.height : 0;
	for (const node of layout.nodes) {
		width = Math.max(width, node.x + node.width);
		height = Math.max(height, node.y + node.height);
	}
	for (const port of layout.ports) {
		width = Math.max(width, port.x + port.width);
		height = Math.max(height, port.y + port.height);
	}
	return { width: Math.max(1, width), height: Math.max(1, height) };
}

/**
 * Export a laid-out View B subgraph as a standalone deterministic SVG document.
 *
 * @param layout - Laid-out subgraph with absolute box geometry and routed edges.
 * @param metaOrOptions - Optional reveal-meta.json document or export options object.
 * @returns Well-formed standalone SVG XML string with XML-escaped labels.
 */
export function exportSubgraphToSvg(
	layout: LaidOutSubgraph,
	metaOrOptions?: RevealMetaFile | SubgraphExportOptions | null,
): string;
/**
 * Export a laid-out View B subgraph as SVG, accepting an ignored projected graph
 * for callers that carry the full projection context.
 *
 * @param projected - Projected graph accompanying the layout.
 * @param layout - Laid-out subgraph with absolute box geometry and routed edges.
 * @param metaOrOptions - Optional reveal-meta.json document or export options object.
 * @returns Well-formed standalone SVG XML string with XML-escaped labels.
 */
export function exportSubgraphToSvg(
	projected: ProjectedGraph,
	layout: LaidOutSubgraph,
	metaOrOptions?: RevealMetaFile | SubgraphExportOptions | null,
): string;
export function exportSubgraphToSvg(
	first: LaidOutSubgraph | ProjectedGraph,
	second?: LaidOutSubgraph | RevealMetaFile | SubgraphExportOptions | null,
	third?: RevealMetaFile | SubgraphExportOptions | null,
): string {
	const { layout, meta } = resolveExportCall(first, second, third);
	const { width, height } = computeCanvasBounds(layout);
	const lines: string[] = [];
	lines.push(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${formatNumber(width)} ${formatNumber(height)}" width="${formatNumber(width)}" height="${formatNumber(height)}" role="img" aria-label="VERA Reveal View B subgraph" data-direction="${escapeXml(layout.direction)}" data-algorithm="${escapeXml(layout.algorithm)}" data-group-mode="${escapeXml(layout.groupMode)}" data-edge-routing="${escapeXml(layout.edgeRouting)}">`,
	);
	lines.push(
		`\t<rect x="0" y="0" width="${formatNumber(width)}" height="${formatNumber(height)}" fill="#070b18"/>`,
	);
	lines.push('\t<g data-layer="containers">');
	for (const node of layout.nodes) {
		if (node.isCompound) {
			renderCompoundNode(node, meta, lines);
		}
	}
	lines.push("\t</g>");
	lines.push('\t<g data-layer="edges">');
	for (const edge of layout.edges) {
		renderEdge(edge, lines);
	}
	lines.push("\t</g>");
	lines.push('\t<g data-layer="nodes">');
	for (const node of layout.nodes) {
		if (!node.isCompound) {
			renderLeafNode(node, meta, lines);
		}
	}
	lines.push("\t</g>");
	lines.push('\t<g data-layer="ports">');
	for (const port of layout.ports) {
		renderPort(port, lines);
	}
	lines.push("\t</g>");
	lines.push("</svg>");
	return lines.join("\n");
}
