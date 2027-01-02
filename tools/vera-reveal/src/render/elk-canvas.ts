/**
 * Zero-DOM HiDPI 2D Canvas renderer for View B (ELK.js compound HLD subgraphs).
 *
 * Renders nested C1/C2 containers, C3 module cards, pinned C4 boundary ports,
 * rounded orthogonal edge polylines, provenance dashes, and bundle badges at 60–120 FPS.
 */

import { EdgeFlags, NodeGuardFlags, type RevealMetaFile } from "../shared/contracts";
import type {
	LaidOutEdge,
	LaidOutNode,
	LaidOutPoint,
	LaidOutPort,
	LaidOutSubgraph,
} from "../worker/elk-layout";
import { createCamera2D, fitBounds, screenToWorld, worldToScreen, type Camera2D } from "./camera";

/** Discriminated hit target returned by `hitTestScreen`. */
export type SubgraphHit =
	| {
			/** Inline `+` / `−` header toggle button hit. */
			readonly kind: "toggle";
			/** Owning C1/C2 node. */
			readonly node: LaidOutNode;
	  }
	| {
			/** C4 boundary port pin hit. */
			readonly kind: "port";
			/** Hit port record. */
			readonly port: LaidOutPort;
			/** Owning C3 node. */
			readonly node: LaidOutNode;
	  }
	| {
			/** Compound or leaf node box hit. */
			readonly kind: "node";
			/** Hit node record. */
			readonly node: LaidOutNode;
	  }
	| {
			/** Orthogonal edge polyline hit. */
			readonly kind: "edge";
			/** Hit edge bundle record. */
			readonly edge: LaidOutEdge;
	  };

/** Visual selection and hover highlight state for View B. */
export interface SubgraphHighlightState {
	/** Currently hovered hit target, or null. */
	readonly hovered: SubgraphHit | null;
	/** Currently selected node key, or null. */
	readonly selectedNodeKey: string | null;
	/** Currently selected edge ID, or null. */
	readonly selectedEdgeId: string | null;
	/** Currently selected C4 port ID, or null. */
	readonly selectedPortId: string | null;
	/** Optional salience field for dimming/brightening nodes during search. */
	readonly salience: Float32Array | null;
	/** Whether a search query is active. */
	readonly hasSearch: boolean;
	/** Optional cut-plane partition map (projected nodeKey -> 0-based partition index). */
	readonly cutPartitionByNodeKey?: ReadonlyMap<string, number>;
	/** Optional set of virtually pruned C4 symbol IDs (dashes edges whose symbols are all pruned). */
	readonly prunedSymbolIds?: ReadonlySet<number>;
	/** Optional set of diff blast-radius file IDs (changed + downstream). */
	readonly diffFileIds?: ReadonlySet<number>;
	/** Optional subset of diff changed file IDs (depth 0). */
	readonly diffChangedFileIds?: ReadonlySet<number>;
	/** Optional projected keys of collapsed C2 downstream blast containers. */
	readonly diffDownstreamContainerKeys?: ReadonlySet<string>;
	/** Optional projected keys of collapsed C2 direct outbound dependency containers. */
	readonly diffUpstreamContainerKeys?: ReadonlySet<string>;
}

/** View B HiDPI Canvas renderer controller. */
export interface ElkSubgraphCanvasRenderer {
	/** Most recent frame render duration in milliseconds. */
	readonly lastFrameMs: number;
	/** Active camera state. */
	getCamera(): Camera2D;
	/** Update camera and schedule redraw. */
	setCamera(camera: Camera2D): void;
	/** Switch rendering palette between dark and light themes. */
	setTheme(theme: "dark" | "light"): void;
	/** Fit the entire laid-out subgraph cleanly in the viewport. */
	fitLayout(padding?: number): void;
	/** Set the laid-out subgraph and matching metadata. */
	setLayout(layout: LaidOutSubgraph | null, meta: RevealMetaFile | null): void;
	/** Update hover/selection/salience highlight state. */
	setHighlight(state: SubgraphHighlightState): void;
	/** Resize the HiDPI canvas to match container CSS dimensions. */
	resize(width: number, height: number, dpr?: number): void;
	/** Hit-test CSS screen coordinates against toggles, ports, nodes, and edges. */
	hitTestScreen(screenX: number, screenY: number): SubgraphHit | null;
	/** Render one immediate frame and return elapsed milliseconds. */
	renderNow(): number;
	/** Cancel pending frames and detach references. */
	destroy(): void;
}

interface ElkCanvasPalette {
	readonly bg: string;
	readonly dot: string;
	readonly c1Fill: string;
	readonly c2Fill: string;
	readonly c1Header: string;
	readonly c2Header: string;
	readonly containerStroke: string;
	readonly leafFill: string;
	readonly leafHoverFill: string;
	readonly leafSelectedFill: string;
	readonly leafDiffFill: string;
	readonly leafStroke: string;
	readonly focusStroke: string;
	readonly textStrong: string;
	readonly textPrimary: string;
	readonly textDim: string;
	readonly badgeInk: string;
	readonly toggleBg: string;
	readonly toggleStroke: string;
	readonly toggleHoverBg: string;
	readonly toggleExpandHoverBg: string;
	readonly toggleExpandStroke: string;
	readonly edgeLabelBg: string;
	readonly edgeLabelBorder: string;
	readonly edgeLabelFg: string;
	readonly domainColors: readonly string[];
	readonly partitionColors: readonly string[];
	readonly red: string;
	readonly amber: string;
	readonly violet: string;
	readonly teal: string;
	readonly cyan: string;
	readonly neutralEdge: string;
}

const DARK_PALETTE: ElkCanvasPalette = {
	bg: "#070b18",
	dot: "rgba(160, 196, 255, 0.08)",
	c1Fill: "rgba(12, 20, 38, 0.8)",
	c2Fill: "rgba(17, 27, 51, 0.88)",
	c1Header: "rgba(16, 27, 51, 0.92)",
	c2Header: "rgba(21, 34, 62, 0.92)",
	containerStroke: "rgba(160, 196, 255, 0.3)",
	leafFill: "#101a32",
	leafHoverFill: "#162442",
	leafSelectedFill: "#1b2c4f",
	leafDiffFill: "#2a1830",
	leafStroke: "rgba(160, 196, 255, 0.34)",
	focusStroke: "#f0f6ff",
	textStrong: "#f0f6ff",
	textPrimary: "#dce7f8",
	textDim: "#8ea6c6",
	badgeInk: "#070b18",
	toggleBg: "rgba(10, 16, 32, 0.9)",
	toggleStroke: "rgba(160, 196, 255, 0.35)",
	toggleHoverBg: "rgba(111, 183, 255, 0.24)",
	toggleExpandHoverBg: "rgba(84, 232, 176, 0.24)",
	toggleExpandStroke: "rgba(84, 232, 176, 0.5)",
	edgeLabelBg: "rgba(7, 11, 24, 0.92)",
	edgeLabelBorder: "rgba(160, 196, 255, 0.25)",
	edgeLabelFg: "#9fd8ff",
	domainColors: [
		"#6fb7ff", // Simulation
		"#54e8b0", // Rules & Assets
		"#a884ff", // Presentation & UI
		"#8ea6da", // Client & App
		"#ffca74", // Networking & Platform
		"#85c7c7", // Foundation & Tooling
	],
	partitionColors: ["#54e8b0", "#a884ff", "#ffca74", "#6fb7ff"],
	red: "#ff7a8a",
	amber: "#ffca74",
	violet: "#a884ff",
	teal: "#54e8b0",
	cyan: "#6fb7ff",
	neutralEdge: "#5c80b0",
};

const LIGHT_PALETTE: ElkCanvasPalette = {
	bg: "#f3f6fb",
	dot: "rgba(15, 23, 42, 0.08)",
	c1Fill: "rgba(255, 255, 255, 0.88)",
	c2Fill: "rgba(241, 245, 249, 0.94)",
	c1Header: "rgba(235, 241, 248, 0.96)",
	c2Header: "rgba(226, 232, 240, 0.92)",
	containerStroke: "rgba(15, 23, 42, 0.22)",
	leafFill: "#ffffff",
	leafHoverFill: "#f1f5f9",
	leafSelectedFill: "#e0ecff",
	leafDiffFill: "#ffe4e6",
	leafStroke: "rgba(15, 23, 42, 0.22)",
	focusStroke: "#0f172a",
	textStrong: "#0f172a",
	textPrimary: "#1e293b",
	textDim: "#475569",
	badgeInk: "#ffffff",
	toggleBg: "rgba(255, 255, 255, 0.96)",
	toggleStroke: "rgba(15, 23, 42, 0.28)",
	toggleHoverBg: "rgba(29, 78, 216, 0.14)",
	toggleExpandHoverBg: "rgba(4, 120, 87, 0.14)",
	toggleExpandStroke: "rgba(4, 120, 87, 0.45)",
	edgeLabelBg: "rgba(255, 255, 255, 0.96)",
	edgeLabelBorder: "rgba(15, 23, 42, 0.2)",
	edgeLabelFg: "#1e40af",
	domainColors: [
		"#1d4ed8", // Simulation
		"#047857", // Rules & Assets
		"#6d28d9", // Presentation & UI
		"#475569", // Client & App
		"#b45309", // Networking & Platform
		"#0f766e", // Foundation & Tooling
	],
	partitionColors: ["#047857", "#6d28d9", "#b45309", "#1d4ed8"],
	red: "#be123c",
	amber: "#b45309",
	violet: "#6d28d9",
	teal: "#047857",
	cyan: "#1d4ed8",
	neutralEdge: "#64748b",
};

const HEADER_HEIGHT = 24;
const TOGGLE_SIZE = 15;

function domainIdForNode(node: LaidOutNode, meta: RevealMetaFile | null): number {
	if (meta === null) {
		return 0;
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

function accentColorForNode(
	node: LaidOutNode,
	meta: RevealMetaFile | null,
	palette: ElkCanvasPalette,
): string {
	const d = domainIdForNode(node, meta);
	return palette.domainColors[d] ?? palette.cyan;
}

function edgeColor(flags: number, palette: ElkCanvasPalette): string {
	if ((flags & (EdgeFlags.IS_LAYER_VIOLATION | EdgeFlags.IS_LAYER_PIN_DEBT)) !== 0) {
		return palette.red;
	}
	if ((flags & EdgeFlags.USES_SIM_MUT_SYMBOL) !== 0) {
		return palette.amber;
	}
	if ((flags & EdgeFlags.IMPORTS_TRAIT) !== 0) {
		return palette.violet;
	}
	if ((flags & EdgeFlags.CROSSES_ECS_HOT) !== 0) {
		return palette.teal;
	}
	if ((flags & EdgeFlags.CROSSES_DOMAIN) !== 0) {
		return palette.cyan;
	}
	return palette.neutralEdge;
}

function portColor(port: LaidOutPort, palette: ElkCanvasPalette): string {
	if (port.takesSimMut) {
		return palette.amber;
	}
	if (port.kind === "trait") {
		return palette.violet;
	}
	if (port.takesSimRef) {
		return palette.cyan;
	}
	return palette.teal;
}

function virtualAccentColor(node: LaidOutNode, palette: ElkCanvasPalette): string {
	if (node.virtualKind === "swimlane") {
		const match = /^swimlane:s(\d+)$/.exec(node.key);
		if (match?.[1] !== undefined) {
			const idx = Math.max(0, Number.parseInt(match[1], 10) - 1);
			return palette.partitionColors[idx % palette.partitionColors.length] ?? palette.teal;
		}
		return palette.textDim;
	}
	if (node.virtualKind === "seam") {
		if (node.key === "seam:ingress") {
			return palette.cyan;
		}
		if (node.key === "seam:boundary") {
			return palette.violet;
		}
		if (node.key === "seam:core") {
			return palette.amber;
		}
		return palette.teal;
	}
	return palette.teal;
}

function toggleRectForNode(node: LaidOutNode): { x: number; y: number; size: number } | null {
	if (node.level === 3 || node.virtualKind !== null) {
		return null;
	}
	return {
		x: node.x + node.width - TOGGLE_SIZE - 6,
		y: node.y + 4.5,
		size: TOGGLE_SIZE,
	};
}

function pointToSegmentDistSq(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number,
): number {
	const abx = bx - ax;
	const aby = by - ay;
	const lenSq = abx * abx + aby * aby;
	if (lenSq <= 0.0001) {
		const dx = px - ax;
		const dy = py - ay;
		return dx * dx + dy * dy;
	}
	const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
	const cx = ax + abx * t;
	const cy = ay + aby * t;
	const dx = px - cx;
	const dy = py - cy;
	return dx * dx + dy * dy;
}

function traceRoundedPolyline(
	ctx: CanvasRenderingContext2D,
	pts: readonly LaidOutPoint[],
	radius: number,
): void {
	if (pts.length < 2) {
		return;
	}
	const first = pts[0];
	if (first === undefined) {
		return;
	}
	ctx.beginPath();
	ctx.moveTo(first.x, first.y);
	for (let i = 1; i < pts.length - 1; i += 1) {
		const prev = pts[i - 1];
		const curr = pts[i];
		const next = pts[i + 1];
		if (prev === undefined || curr === undefined || next === undefined) {
			continue;
		}
		const dx1 = curr.x - prev.x;
		const dy1 = curr.y - prev.y;
		const dx2 = next.x - curr.x;
		const dy2 = next.y - curr.y;
		const len1 = Math.hypot(dx1, dy1);
		const len2 = Math.hypot(dx2, dy2);
		const r = Math.min(radius, len1 * 0.45, len2 * 0.45);
		if (r < 0.5) {
			ctx.lineTo(curr.x, curr.y);
			continue;
		}
		const p1x = curr.x - (dx1 / len1) * r;
		const p1y = curr.y - (dy1 / len1) * r;
		const p2x = curr.x + (dx2 / len2) * r;
		const p2y = curr.y + (dy2 / len2) * r;
		ctx.lineTo(p1x, p1y);
		ctx.quadraticCurveTo(curr.x, curr.y, p2x, p2y);
	}
	const last = pts[pts.length - 1];
	if (last !== undefined) {
		ctx.lineTo(last.x, last.y);
	}
}

function edgeMidpoint(pts: readonly LaidOutPoint[]): LaidOutPoint {
	if (pts.length === 0) {
		return { x: 0, y: 0 };
	}
	if (pts.length === 1) {
		return pts[0] ?? { x: 0, y: 0 };
	}
	let bestLen = -1;
	let mid: LaidOutPoint = pts[0] ?? { x: 0, y: 0 };
	for (let i = 1; i < pts.length; i += 1) {
		const a = pts[i - 1];
		const b = pts[i];
		if (a === undefined || b === undefined) {
			continue;
		}
		const len = Math.hypot(b.x - a.x, b.y - a.y);
		if (len > bestLen) {
			bestLen = len;
			mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
		}
	}
	return mid;
}

function drawRoundedRect(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	h: number,
	r: number,
): void {
	const safeR = Math.max(0, Math.min(r, w / 2, h / 2));
	ctx.beginPath();
	ctx.moveTo(x + safeR, y);
	ctx.lineTo(x + w - safeR, y);
	ctx.quadraticCurveTo(x + w, y, x + w, y + safeR);
	ctx.lineTo(x + w, y + h - safeR);
	ctx.quadraticCurveTo(x + w, y + h, x + w - safeR, y + h);
	ctx.lineTo(x + safeR, y + h);
	ctx.quadraticCurveTo(x, y + h, x, y + h - safeR);
	ctx.lineTo(x, y + safeR);
	ctx.quadraticCurveTo(x, y, x + safeR, y);
	ctx.closePath();
}

function drawArrowhead(
	ctx: CanvasRenderingContext2D,
	pts: readonly LaidOutPoint[],
	size: number,
	color: string,
): void {
	if (pts.length < 2) {
		return;
	}
	const end = pts[pts.length - 1];
	const prev = pts[pts.length - 2];
	if (end === undefined || prev === undefined) {
		return;
	}
	const dx = end.x - prev.x;
	const dy = end.y - prev.y;
	const len = Math.hypot(dx, dy);
	if (len < 0.001) {
		return;
	}
	const ux = dx / len;
	const uy = dy / len;
	const px = -uy;
	const py = ux;
	ctx.fillStyle = color;
	ctx.beginPath();
	ctx.moveTo(end.x, end.y);
	ctx.lineTo(end.x - ux * size + px * (size * 0.55), end.y - uy * size + py * (size * 0.55));
	ctx.lineTo(end.x - ux * size - px * (size * 0.55), end.y - uy * size - py * (size * 0.55));
	ctx.closePath();
	ctx.fill();
}

/**
 * Create a HiDPI 2D Canvas renderer for ELK-laid-out compound HLD subgraphs.
 *
 * @param canvas - Target `<canvas>` element.
 * @returns ElkSubgraphCanvasRenderer controller with deterministic cleanup.
 */
export function createElkSubgraphCanvasRenderer(
	canvas: HTMLCanvasElement,
): ElkSubgraphCanvasRenderer {
	const ctx = canvas.getContext("2d");
	if (ctx === null) {
		throw new Error("2D Canvas context unavailable for ELK subgraph");
	}
	let dpr = 1;
	let camera = createCamera2D({
		centerX: 400,
		centerY: 260,
		zoom: 1,
		viewportWidth: Math.max(1, canvas.clientWidth || 800),
		viewportHeight: Math.max(1, canvas.clientHeight || 600),
	});
	let layout: LaidOutSubgraph | null = null;
	let meta: RevealMetaFile | null = null;
	let nodeByKey = new Map<string, LaidOutNode>();
	let highlight: SubgraphHighlightState = {
		hovered: null,
		selectedNodeKey: null,
		selectedEdgeId: null,
		selectedPortId: null,
		salience: null,
		hasSearch: false,
	};
	let rafHandle: number | null = null;
	let lastFrameMs = 0;
	let destroyed = false;
	let theme: "dark" | "light" = "dark";

	const renderNow = (): number => {
		if (destroyed) {
			return 0;
		}
		const palette = theme === "light" ? LIGHT_PALETTE : DARK_PALETTE;
		const t0 = performance.now();
		const w = camera.viewportWidth;
		const h = camera.viewportHeight;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.fillStyle = palette.bg;
		ctx.fillRect(0, 0, w, h);

		// Subtle blueprint dot grid locked to world coordinates.
		const gridStep = camera.zoom < 0.55 ? 80 : 40;
		const tl = screenToWorld(camera, 0, 0);
		const br = screenToWorld(camera, w, h);
		const startX = Math.floor(tl.x / gridStep) * gridStep;
		const startY = Math.floor(tl.y / gridStep) * gridStep;
		ctx.fillStyle = palette.dot;
		for (let gx = startX; gx <= br.x; gx += gridStep) {
			for (let gy = startY; gy <= br.y; gy += gridStep) {
				const s = worldToScreen(camera, gx, gy);
				ctx.fillRect(Math.round(s.x), Math.round(s.y), 1, 1);
			}
		}

		if (layout === null) {
			lastFrameMs = performance.now() - t0;
			return lastFrameMs;
		}

		// Enter world transform space.
		ctx.save();
		ctx.translate(w / 2, h / 2);
		ctx.scale(camera.zoom, camera.zoom);
		ctx.translate(-camera.centerX, -camera.centerY);

		const hoveredNodeKey =
			highlight.hovered?.kind === "node" ||
			highlight.hovered?.kind === "toggle" ||
			highlight.hovered?.kind === "port"
				? highlight.hovered.node.key
				: null;
		const hoveredEdgeId = highlight.hovered?.kind === "edge" ? highlight.hovered.edge.id : null;
		const focusEdgeId = hoveredEdgeId ?? highlight.selectedEdgeId;
		const focusNodeKey = hoveredNodeKey ?? highlight.selectedNodeKey;
		const hasFocus = focusEdgeId !== null || focusNodeKey !== null;
		const cutMap = highlight.cutPartitionByNodeKey;
		const hasCut = cutMap !== undefined && cutMap.size > 0;
		const prunedSet = highlight.prunedSymbolIds;
		const diffAll = highlight.diffFileIds;
		const diffChanged = highlight.diffChangedFileIds;
		const diffDownstreamContainers = highlight.diffDownstreamContainerKeys;
		const diffUpstreamContainers = highlight.diffUpstreamContainerKeys;

		// Pass 1: Compound C1/C2/virtual container boxes (parent-first order already guaranteed).
		for (const node of layout.nodes) {
			if (!node.isCompound) {
				continue;
			}
			const isVirtual = node.virtualKind !== null;
			const accent = isVirtual
				? virtualAccentColor(node, palette)
				: accentColorForNode(node, meta, palette);
			const isSelected = highlight.selectedNodeKey === node.key;
			const isHovered = hoveredNodeKey === node.key;
			const cutPart = cutMap?.get(node.key);
			const cutColor =
				cutPart !== undefined
					? (palette.partitionColors[cutPart % palette.partitionColors.length] ??
						palette.teal)
					: null;
			drawRoundedRect(ctx, node.x, node.y, node.width, node.height, 4);
			ctx.fillStyle = node.level === 1 || isVirtual ? palette.c1Fill : palette.c2Fill;
			ctx.fill();
			ctx.lineWidth =
				isSelected || isHovered || cutColor !== null
					? 2 / Math.sqrt(camera.zoom)
					: isVirtual
						? 1.4 / Math.sqrt(camera.zoom)
						: 1.1 / Math.sqrt(camera.zoom);
			ctx.strokeStyle = isSelected
				? palette.focusStroke
				: cutColor !== null
					? cutColor
					: isHovered || (isVirtual && node.virtualKind !== "cluster")
						? accent
						: isVirtual && node.virtualKind === "cluster"
							? accent
							: palette.containerStroke;
			if (node.virtualKind === "cluster") {
				ctx.setLineDash([6 / Math.sqrt(camera.zoom), 4 / Math.sqrt(camera.zoom)]);
			}
			ctx.stroke();
			if (node.virtualKind === "cluster") {
				ctx.setLineDash([]);
			}

			// Container header strip.
			ctx.fillStyle = node.level === 1 || isVirtual ? palette.c1Header : palette.c2Header;
			ctx.fillRect(node.x + 1, node.y + 1, Math.max(0, node.width - 2), HEADER_HEIGHT - 1);
			ctx.fillStyle = accent;
			ctx.fillRect(node.x, node.y, 3, HEADER_HEIGHT);

			ctx.font =
				node.level === 1 || isVirtual
					? '700 10.5px "VERA Noto Sans", "Noto Sans", "PingFang SC", sans-serif'
					: "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
			ctx.fillStyle = node.level === 1 || isVirtual ? accent : palette.textPrimary;
			const labelText = node.level === 1 || isVirtual ? node.label.toUpperCase() : node.label;
			ctx.fillText(
				labelText,
				node.x + 10,
				node.y + 15.5,
				Math.max(20, node.width - (isVirtual ? 20 : 54)),
			);

			// Collapse button (−).
			const toggle = toggleRectForNode(node);
			if (toggle !== null) {
				ctx.fillStyle =
					highlight.hovered?.kind === "toggle" && highlight.hovered.node.key === node.key
						? palette.toggleHoverBg
						: palette.toggleBg;
				ctx.strokeStyle = palette.toggleStroke;
				ctx.lineWidth = 1;
				ctx.fillRect(toggle.x, toggle.y, toggle.size, toggle.size);
				ctx.strokeRect(toggle.x, toggle.y, toggle.size, toggle.size);
				ctx.fillStyle = palette.textStrong;
				ctx.font = "700 11px ui-monospace, monospace";
				ctx.textAlign = "center";
				ctx.fillText("−", toggle.x + toggle.size / 2, toggle.y + 11.5);
				ctx.textAlign = "left";
			}
		}

		// Pass 2: Orthogonal rounded-corner edge bundles.
		const showEdgeLabels = camera.zoom >= 0.62;
		let hoveredEdgeLabel: { readonly edge: LaidOutEdge; readonly color: string } | null = null;
		for (const edge of layout.edges) {
			const isSelected = highlight.selectedEdgeId === edge.id;
			const isHovered = hoveredEdgeId === edge.id;
			const isIncident =
				focusNodeKey !== null &&
				(edge.srcKey === focusNodeKey || edge.dstKey === focusNodeKey);
			const srcCut = cutMap?.get(edge.srcKey);
			const dstCut = cutMap?.get(edge.dstKey);
			const isCutCrossing =
				hasCut && srcCut !== dstCut && (srcCut !== undefined || dstCut !== undefined);
			const isPruned =
				isCutCrossing &&
				prunedSet !== undefined &&
				prunedSet.size > 0 &&
				edge.topSymbolIds.length > 0 &&
				edge.topSymbolIds.every((id) => prunedSet.has(id));
			const active = isSelected || isHovered || isIncident || isCutCrossing;
			const color =
				isSelected || isHovered
					? palette.focusStroke
					: isPruned
						? palette.violet
						: isCutCrossing
							? srcCut === undefined
								? palette.teal
								: dstCut === undefined
									? palette.amber
									: palette.cyan
							: edgeColor(edge.flags, palette);
			const alpha = isPruned ? 0.42 : hasFocus || hasCut ? (active ? 0.95 : 0.14) : 0.72;
			const approx =
				isPruned ||
				(edge.flags & (EdgeFlags.IS_GLOB_IMPORT | EdgeFlags.IS_APPROX_MATCH)) !== 0;

			ctx.save();
			ctx.globalAlpha = alpha;
			ctx.strokeStyle = color;
			ctx.lineWidth = active
				? 2.1
				: Math.min(2.2, 0.9 + Math.log2(1 + edge.rawEdgeCount) * 0.24);
			if (approx) {
				ctx.setLineDash([5, 4]);
			}
			traceRoundedPolyline(ctx, edge.points, layout.edgeRouting === "POLYLINE" ? 1 : 6);
			ctx.stroke();
			ctx.setLineDash([]);
			drawArrowhead(ctx, edge.points, active ? 7.5 : 6, color);

			if ((showEdgeLabels || active) && edge.label !== "") {
				if (isHovered) {
					hoveredEdgeLabel = { edge, color };
				} else {
					const mid = edgeMidpoint(edge.points);
					ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
					const tw = ctx.measureText(edge.label).width + 8;
					ctx.fillStyle = palette.edgeLabelBg;
					ctx.strokeStyle = active ? color : palette.edgeLabelBorder;
					ctx.lineWidth = 1;
					ctx.fillRect(mid.x - tw / 2, mid.y - 7, tw, 14);
					ctx.strokeRect(mid.x - tw / 2, mid.y - 7, tw, 14);
					ctx.fillStyle = active ? palette.textStrong : palette.edgeLabelFg;
					ctx.textAlign = "center";
					ctx.fillText(edge.label, mid.x, mid.y + 3);
					ctx.textAlign = "left";
				}
			}
			ctx.restore();
		}

		// Pass 3: Leaf nodes (collapsed C1/C2 summaries & C3 Rust modules).
		for (const node of layout.nodes) {
			if (node.isCompound) {
				continue;
			}
			const accent = accentColorForNode(node, meta, palette);
			const isSelected = highlight.selectedNodeKey === node.key;
			const isHovered = hoveredNodeKey === node.key;
			const cutPart = cutMap?.get(node.key);
			const cutColor =
				cutPart !== undefined
					? (palette.partitionColors[cutPart % palette.partitionColors.length] ??
						palette.teal)
					: null;
			const isDiffChanged = node.level === 3 && diffChanged?.has(node.id) === true;
			const isDiffDownstream =
				(node.level === 3 && !isDiffChanged && diffAll?.has(node.id) === true) ||
				(node.level === 2 && diffDownstreamContainers?.has(node.key) === true);
			const isDiffUpstreamDep =
				node.level === 2 &&
				!isDiffDownstream &&
				diffUpstreamContainers?.has(node.key) === true;
			const fileRec = node.level === 3 && meta !== null ? meta.files[node.id] : undefined;
			const guardFlags = fileRec?.[9] ?? 0;
			const isMonolith = (guardFlags & NodeGuardFlags.IS_MONOLITH) !== 0;
			const isSimMut = (guardFlags & NodeGuardFlags.TAKES_SIM_MUT) !== 0;
			const isViolation =
				(guardFlags &
					(NodeGuardFlags.HAS_LAYER_VIOLATION | NodeGuardFlags.HAS_LAYER_PIN_DEBT)) !==
				0;
			const sal =
				node.level === 3 && highlight.hasSearch && highlight.salience !== null
					? (highlight.salience[node.id] ?? 0)
					: 1;
			const alpha = highlight.hasSearch && node.level === 3 && sal <= 0.004 ? 0.28 : 1;

			ctx.save();
			ctx.globalAlpha = alpha;
			drawRoundedRect(ctx, node.x, node.y, node.width, node.height, 4);
			ctx.fillStyle = isDiffChanged
				? palette.leafDiffFill
				: isSelected
					? palette.leafSelectedFill
					: isHovered
						? palette.leafHoverFill
						: palette.leafFill;
			ctx.fill();
			ctx.lineWidth =
				isSelected ||
				isHovered ||
				cutColor !== null ||
				isDiffChanged ||
				isDiffDownstream ||
				isDiffUpstreamDep
					? 2
					: 1.1;
			ctx.strokeStyle = isSelected
				? palette.focusStroke
				: cutColor !== null
					? cutColor
					: isDiffChanged
						? palette.red
						: isDiffDownstream
							? palette.amber
							: isDiffUpstreamDep
								? palette.cyan
								: isViolation
									? palette.red
									: isSimMut || isMonolith
										? palette.amber
										: isHovered
											? accent
											: palette.leafStroke;
			ctx.stroke();

			if (cutPart !== undefined && cutColor !== null) {
				const tag = `S${cutPart + 1}`;
				ctx.fillStyle = cutColor;
				ctx.fillRect(node.x + node.width - 20, node.y - 8, 20, 12);
				ctx.fillStyle = palette.badgeInk;
				ctx.font = "700 8px ui-monospace, monospace";
				ctx.textAlign = "center";
				ctx.fillText(tag, node.x + node.width - 10, node.y + 0.5);
				ctx.textAlign = "left";
			}
			if (isDiffChanged || isDiffDownstream || isDiffUpstreamDep) {
				const tag = isDiffChanged ? "DIFF" : isDiffDownstream ? "BLAST" : "DEP";
				const tagWidth = isDiffChanged ? 24 : isDiffDownstream ? 32 : 22;
				const tagX = node.x + node.width - tagWidth - 2;
				ctx.fillStyle = isDiffChanged
					? palette.red
					: isDiffDownstream
						? palette.amber
						: palette.cyan;
				ctx.fillRect(tagX, node.y + node.height + 2, tagWidth, 12);
				ctx.fillStyle = palette.badgeInk;
				ctx.font = "700 8px ui-monospace, monospace";
				ctx.textAlign = "center";
				ctx.fillText(tag, tagX + tagWidth / 2, node.y + node.height + 10.5);
				ctx.textAlign = "left";
			}

			// Left accent stripe.
			ctx.fillStyle = accent;
			ctx.fillRect(node.x, node.y + 3, 3, Math.max(4, node.height - 6));

			// Title text.
			ctx.font =
				node.level === 3
					? "600 10px ui-monospace, SFMono-Regular, Menlo, monospace"
					: '600 10.5px "VERA Noto Sans", "Noto Sans", "PingFang SC", sans-serif';
			ctx.fillStyle = isSelected || isHovered ? palette.textStrong : palette.textPrimary;
			const rightReserve = node.level === 3 ? 10 : 28;
			ctx.fillText(
				node.label,
				node.x + 9,
				node.y + 16,
				Math.max(20, node.width - rightReserve - 6),
			);

			// Secondary metrics line.
			ctx.font = "400 9px ui-monospace, SFMono-Regular, Menlo, monospace";
			ctx.fillStyle = palette.textDim;
			let subline = `${node.childCount} files`;
			if (node.level === 3 && fileRec !== undefined) {
				subline = `${fileRec[5].toLocaleString()} SLOC`;
				if (isMonolith) {
					subline += " · MONO";
				}
				if (isSimMut) {
					subline += " · &mut Sim";
				}
			}
			ctx.fillText(subline, node.x + 9, node.y + 30, Math.max(20, node.width - 16));

			// Overflow badge for capped C4 ports.
			if (node.overflowLabel !== null && node.overflowLabel !== "") {
				ctx.font = "600 8.5px ui-monospace, monospace";
				ctx.fillStyle = palette.violet;
				ctx.fillText(node.overflowLabel, node.x + 9, node.y + node.height - 6);
			}

			// Expand (+) toggle button for collapsed C1/C2 cards.
			const toggle = toggleRectForNode(node);
			if (toggle !== null) {
				ctx.fillStyle =
					highlight.hovered?.kind === "toggle" && highlight.hovered.node.key === node.key
						? palette.toggleExpandHoverBg
						: palette.toggleBg;
				ctx.strokeStyle = palette.toggleExpandStroke;
				ctx.lineWidth = 1;
				ctx.fillRect(toggle.x, toggle.y, toggle.size, toggle.size);
				ctx.strokeRect(toggle.x, toggle.y, toggle.size, toggle.size);
				ctx.fillStyle = palette.teal;
				ctx.font = "700 11px ui-monospace, monospace";
				ctx.textAlign = "center";
				ctx.fillText("+", toggle.x + toggle.size / 2, toggle.y + 11.5);
				ctx.textAlign = "left";
			}
			ctx.restore();
		}

		// Pass 4: C4 boundary interface ports pinned on expanded C3 nodes.
		const showPortLabels = camera.zoom >= 0.72;
		for (const port of layout.ports) {
			const isSelected = highlight.selectedPortId === port.id;
			const isHovered =
				highlight.hovered?.kind === "port" && highlight.hovered.port.id === port.id;
			const color = isSelected ? palette.focusStroke : portColor(port, palette);
			ctx.fillStyle = isSelected || isHovered ? color : palette.bg;
			ctx.strokeStyle = color;
			ctx.lineWidth = isSelected || isHovered ? 1.8 : 1.2;
			ctx.fillRect(port.x, port.y, port.width, port.height);
			ctx.strokeRect(port.x, port.y, port.width, port.height);

			if (showPortLabels || isSelected || isHovered) {
				ctx.font = "500 8.5px ui-monospace, SFMono-Regular, Menlo, monospace";
				ctx.fillStyle = isSelected || isHovered ? palette.textStrong : color;
				if (port.side === "LEFT") {
					ctx.textAlign = "right";
					ctx.fillText(port.name, port.x - 4, port.y + port.height / 2 + 3, 120);
				} else {
					ctx.textAlign = "left";
					ctx.fillText(
						port.name,
						port.x + port.width + 4,
						port.y + port.height / 2 + 3,
						120,
					);
				}
				ctx.textAlign = "left";
			}
		}

		// Pass 5: Draw the hovered edge label above all nodes, edges, and ports.
		if (hoveredEdgeLabel !== null) {
			const { edge, color } = hoveredEdgeLabel;
			const mid = edgeMidpoint(edge.points);
			ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
			const tw = ctx.measureText(edge.label).width + 8;
			ctx.fillStyle = palette.edgeLabelBg;
			ctx.strokeStyle = color;
			ctx.lineWidth = 1;
			ctx.fillRect(mid.x - tw / 2, mid.y - 7, tw, 14);
			ctx.strokeRect(mid.x - tw / 2, mid.y - 7, tw, 14);
			ctx.fillStyle = palette.textStrong;
			ctx.textAlign = "center";
			ctx.fillText(edge.label, mid.x, mid.y + 3);
			ctx.textAlign = "left";
		}

		ctx.restore();
		lastFrameMs = performance.now() - t0;
		return lastFrameMs;
	};

	const scheduleDraw = (): void => {
		if (destroyed || rafHandle !== null) {
			return;
		}
		rafHandle = window.requestAnimationFrame(() => {
			rafHandle = null;
			renderNow();
		});
	};

	return {
		get lastFrameMs(): number {
			return lastFrameMs;
		},
		getCamera(): Camera2D {
			return camera;
		},
		setCamera(next: Camera2D): void {
			camera = next;
			scheduleDraw();
		},
		setTheme(nextTheme: "dark" | "light"): void {
			theme = nextTheme;
			scheduleDraw();
		},
		fitLayout(padding = 48): void {
			if (layout === null || layout.nodes.length === 0) {
				return;
			}
			let minX = Number.POSITIVE_INFINITY;
			let minY = Number.POSITIVE_INFINITY;
			let maxX = Number.NEGATIVE_INFINITY;
			let maxY = Number.NEGATIVE_INFINITY;
			for (const node of layout.nodes) {
				if (node.x < minX) {
					minX = node.x;
				}
				if (node.y < minY) {
					minY = node.y;
				}
				if (node.x + node.width > maxX) {
					maxX = node.x + node.width;
				}
				if (node.y + node.height > maxY) {
					maxY = node.y + node.height;
				}
			}
			camera = fitBounds(
				{
					minX: minX - 16,
					minY: minY - 40,
					maxX: Math.max(minX + 120, maxX + 16),
					maxY: Math.max(minY + 80, maxY + 24),
				},
				camera.viewportWidth,
				camera.viewportHeight,
				padding,
			);
			scheduleDraw();
		},
		setLayout(nextLayout: LaidOutSubgraph | null, nextMeta: RevealMetaFile | null): void {
			layout = nextLayout;
			meta = nextMeta;
			nodeByKey = new Map<string, LaidOutNode>();
			if (nextLayout !== null) {
				for (const node of nextLayout.nodes) {
					nodeByKey.set(node.key, node);
				}
			}
			scheduleDraw();
		},
		setHighlight(next: SubgraphHighlightState): void {
			highlight = next;
			scheduleDraw();
		},
		resize(width: number, height: number, nextDpr = window.devicePixelRatio || 1): void {
			const safeW = Math.max(1, Math.floor(width));
			const safeH = Math.max(1, Math.floor(height));
			dpr = Math.max(1, Math.min(2, nextDpr));
			canvas.width = Math.floor(safeW * dpr);
			canvas.height = Math.floor(safeH * dpr);
			canvas.style.width = `${safeW}px`;
			canvas.style.height = `${safeH}px`;
			camera = createCamera2D({ ...camera, viewportWidth: safeW, viewportHeight: safeH });
			scheduleDraw();
		},
		hitTestScreen(screenX: number, screenY: number): SubgraphHit | null {
			if (layout === null) {
				return null;
			}
			const world = screenToWorld(camera, screenX, screenY);
			const wx = world.x;
			const wy = world.y;
			// 1. Toggle buttons (topmost).
			for (let i = layout.nodes.length - 1; i >= 0; i -= 1) {
				const node = layout.nodes[i];
				if (node === undefined) {
					continue;
				}
				const toggle = toggleRectForNode(node);
				if (
					toggle !== null &&
					wx >= toggle.x - 2 &&
					wx <= toggle.x + toggle.size + 2 &&
					wy >= toggle.y - 2 &&
					wy <= toggle.y + toggle.size + 2
				) {
					return { kind: "toggle", node };
				}
			}
			// 2. C4 boundary ports.
			const portPad = Math.max(4, 6 / camera.zoom);
			for (const port of layout.ports) {
				if (
					wx >= port.x - portPad &&
					wx <= port.x + port.width + portPad &&
					wy >= port.y - portPad &&
					wy <= port.y + port.height + portPad
				) {
					const owner = nodeByKey.get(port.nodeKey);
					if (owner !== undefined) {
						return { kind: "port", port, node: owner };
					}
				}
			}
			// 3. Leaf nodes first, then compound headers/bodies.
			for (let i = layout.nodes.length - 1; i >= 0; i -= 1) {
				const node = layout.nodes[i];
				if (node === undefined || node.isCompound) {
					continue;
				}
				if (
					wx >= node.x &&
					wx <= node.x + node.width &&
					wy >= node.y &&
					wy <= node.y + node.height
				) {
					return { kind: "node", node };
				}
			}
			// 4. Orthogonal edge polylines (before compound container bodies so edges stay clickable!).
			const maxEdgeDist = 7 / camera.zoom;
			const maxEdgeDistSq = maxEdgeDist * maxEdgeDist;
			let bestEdge: LaidOutEdge | null = null;
			let bestDistSq = maxEdgeDistSq;
			for (const edge of layout.edges) {
				for (let i = 1; i < edge.points.length; i += 1) {
					const a = edge.points[i - 1];
					const b = edge.points[i];
					if (a === undefined || b === undefined) {
						continue;
					}
					const dSq = pointToSegmentDistSq(wx, wy, a.x, a.y, b.x, b.y);
					if (dSq <= bestDistSq) {
						bestDistSq = dSq;
						bestEdge = edge;
					}
				}
			}
			if (bestEdge !== null) {
				return { kind: "edge", edge: bestEdge };
			}
			// 5. Compound container header bars / bodies.
			for (let i = layout.nodes.length - 1; i >= 0; i -= 1) {
				const node = layout.nodes[i];
				if (node === undefined || !node.isCompound) {
					continue;
				}
				if (
					wx >= node.x &&
					wx <= node.x + node.width &&
					wy >= node.y &&
					wy <= node.y + node.height
				) {
					return { kind: "node", node };
				}
			}
			return null;
		},
		renderNow,
		destroy(): void {
			if (destroyed) {
				return;
			}
			destroyed = true;
			if (rafHandle !== null) {
				window.cancelAnimationFrame(rafHandle);
				rafHandle = null;
			}
		},
	};
}
