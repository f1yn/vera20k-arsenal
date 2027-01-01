/**
 * Zero-DOM WebGL2 instanced strata renderer + HiDPI 2D overlay canvas for View A.
 *
 * Uses an RGBA8 data texture lookup for O(1) live search salience, selection,
 * and hover updates without re-packing 50,000+ Bezier arc instances.
 */

import type { ParsedVeratop1 } from "../engine/veratop-reader";
import { EdgeFlags, NodeGuardFlags, type RevealMetaFile } from "../shared/contracts";
import {
	createCamera2D,
	fitBounds,
	screenToWorld,
	worldToScreen,
	type Bounds2D,
	type Camera2D,
	type Point2D,
} from "./camera";
import { createSpatialQuadtree, type SpatialPoint, type SpatialQuadtree } from "./quadtree";
import {
	ARC_INSTANCE_STRIDE_BYTES,
	NODE_INSTANCE_STRIDE_BYTES,
	NODE_INSTANCE_STRIDE_FLOATS,
	packArcInstanceBuffers,
	packNodeInstanceBuffers,
} from "./topography-buffers";

/** World-space horizontal span corresponding to normalized strata X in [0, 1]. */
export const WORLD_WIDTH = 1600;
/** World-space vertical span corresponding to normalized strata Y in [0, 1]. */
export const WORLD_HEIGHT = 1000;
/** Fixed segment count along each instanced quadratic Bezier arc ribbon. */
export const ARC_SEGMENTS = 12;
/** Width of the RGBA8 state texture (supports up to 256 * 256 = 65,536 nodes). */
export const STATE_TEX_WIDTH = 256;

/** Edge visual emphasis tier under a search salience field. */
export type EdgeEmphasis = "CONTEXT" | "HIT_BOUNDARY" | "HIT_INTERNAL";

/** One C1/C2 label band computed deterministically from strata coordinates. */
export interface StrataBandLabel {
	/** Stable identifier. */
	readonly id: number;
	/** Display label text. */
	readonly label: string;
	/** Minimum world X. */
	readonly minX: number;
	/** Maximum world X. */
	readonly maxX: number;
	/** Minimum world Y. */
	readonly minY: number;
	/** Maximum world Y. */
	readonly maxY: number;
	/** Node count inside the band. */
	readonly count: number;
	/** Domain ID for semantic color accent. */
	readonly domainId: number;
}

/** One discrete vertical stratum column guide. */
export interface StratumColumnGuide {
	/** Stratum rank (0..Lmax). */
	readonly stratum: number;
	/** Mean world X position. */
	readonly x: number;
	/** File count assigned to this stratum. */
	readonly count: number;
}

/** Optional live overlay state uploaded to the GPU RGBA8 state texture. */
export interface TopographyHighlightState {
	/** Normalized Float32Array(N) salience field from SEARCH_SALIENCE (or null). */
	readonly salience: Float32Array | null;
	/** Whether a search query or facet filter is currently active. */
	readonly hasSearch: boolean;
	/** Currently hovered dense file ID, or null. */
	readonly hoveredFileId: number | null;
	/** Currently selected dense file ID, or null. */
	readonly selectedFileId: number | null;
	/** Rectangularly brushed dense file IDs. */
	readonly brushedFileIds: ReadonlySet<number>;
	/** Optional active guard filter bitmask (0 = show all). */
	readonly guardFilterMask: number;
	/** Active brush marquee in CSS screen coordinates, or null. */
	readonly brushRect: {
		readonly x0: number;
		readonly y0: number;
		readonly x1: number;
		readonly y1: number;
	} | null;
	/** Optional set of diff-modified file IDs. */
	readonly diffFileIds?: ReadonlySet<number>;
	/** Optional cut-plane partition membership map (fileId -> 0-based partition index). */
	readonly cutPartitionByFile?: ReadonlyMap<number, number>;
}

/** Immutable snapshot of active topography data uploaded to WebGL2. */
export interface TopographySceneInput {
	/** Parsed VERATOP1 graph artifact. */
	readonly parsed: ParsedVeratop1;
	/** Matching reveal-meta.json document. */
	readonly meta: RevealMetaFile;
	/** Whether test files are included. */
	readonly includeTests: boolean;
	/** Whether facade-unwrapped arcs are displayed. */
	readonly unwrapFacades: boolean;
	/** Active C2 container lens for overlay band labels. */
	readonly c2Lens: "crates" | "subsystems";
}

/** Live WebGL2 topography renderer controller. */
export interface WebGlTopographyRenderer {
	/** Most recent CPU+draw frame time in milliseconds. */
	readonly lastFrameMs: number;
	/** Active instanced node count. */
	readonly nodeCount: number;
	/** Active instanced arc count. */
	readonly arcCount: number;
	/** Active camera state. */
	getCamera(): Camera2D;
	/** Set camera and schedule redraw. */
	setCamera(camera: Camera2D): void;
	/** Switch rendering palette between dark and light themes. */
	setTheme(theme: "dark" | "light"): void;
	/** Fit entire world strata cleanly inside the current viewport. */
	fitWorld(padding?: number): void;
	/** Upload a new graph scene (buffers + quadtree + band labels). */
	setScene(input: TopographySceneInput): void;
	/** Update the GPU salience/selection/hover state texture in O(N). */
	setHighlight(state: TopographyHighlightState): void;
	/** Resize canvases for current CSS container size and DPR. */
	resize(width: number, height: number, dpr?: number): void;
	/** Pick the nearest visible node at CSS screen coordinates. */
	pickAtScreen(screenX: number, screenY: number, maxPixelDist?: number): number | null;
	/** Return all visible node IDs inside a CSS screen-space rectangle. */
	queryBrushScreen(x0: number, y0: number, x1: number, y1: number): number[];
	/** Render one immediate frame and return elapsed milliseconds. */
	renderNow(): number;
	/** Dispose all WebGL2 programs, VAOs, VBOs, textures, and listeners. */
	destroy(): void;
}

/** Vertex shader for instanced quadratic Bezier arc ribbons. */
export const ARC_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_strip;
layout(location = 1) in vec2 a_src;
layout(location = 2) in vec2 a_ctrl;
layout(location = 3) in vec2 a_dst;
layout(location = 4) in float a_edgeFlags;
layout(location = 5) in float a_srcId;
layout(location = 6) in float a_dstId;

uniform vec2 u_viewport;
uniform vec2 u_cameraCenter;
uniform float u_zoom;
uniform float u_worldWidth;
uniform float u_worldHeight;
uniform sampler2D u_stateTex;
uniform float u_hasSearch;
uniform float u_activeGuardMask;
uniform float u_hoveredId;
uniform float u_selectedId;
uniform float u_isLight;

out vec4 v_color;
out float v_side;

vec2 toScreen(vec2 worldPos) {
	return (worldPos - u_cameraCenter) * u_zoom + u_viewport * 0.5;
}

vec4 fetchNodeState(float id) {
	int idx = int(id + 0.5);
	int tx = idx & 255;
	int ty = idx >> 8;
	return texelFetch(u_stateTex, ivec2(tx, ty), 0);
}

void main() {
	float t = a_strip.x;
	float side = a_strip.y;
	v_side = side;

	vec2 srcW = a_src * vec2(u_worldWidth, u_worldHeight);
	vec2 dstW = a_dst * vec2(u_worldWidth, u_worldHeight);
	vec2 ctrlW = a_ctrl * vec2(u_worldWidth, u_worldHeight);

	// Gentle perpendicular lift so intra-crate and collinear arcs stay visually distinct.
	vec2 chord = dstW - srcW;
	float chordLen = length(chord);
	vec2 mid = (srcW + dstW) * 0.5;
	vec2 perp = chordLen > 0.001 ? vec2(-chord.y, chord.x) / chordLen : vec2(0.0, 1.0);
	float archLift = min(chordLen * 0.14, 96.0);
	vec2 blendedCtrl = mix(mid + perp * archLift, ctrlW, 0.45);

	float omt = 1.0 - t;
	vec2 posW = omt * omt * srcW + 2.0 * omt * t * blendedCtrl + t * t * dstW;
	vec2 tanW = 2.0 * omt * (blendedCtrl - srcW) + 2.0 * t * (dstW - blendedCtrl);

	vec2 pS = toScreen(posW);
	float tanLen = length(tanW);
	vec2 normalS = tanLen > 0.0001 ? vec2(-tanW.y, tanW.x) / tanLen : vec2(0.0, 1.0);

	vec4 stSrc = fetchNodeState(a_srcId);
	vec4 stDst = fetchNodeState(a_dstId);
	float salSrc = stSrc.r;
	float salDst = stDst.r;
	float flagsSrc = stSrc.g;
	float flagsDst = stDst.g;
	float passGuard = (u_activeGuardMask < 0.5) || (stSrc.b > 0.5 && stDst.b > 0.5) ? 1.0 : 0.0;

	int ef = int(a_edgeFlags + 0.5);
	bool isViolation = (ef & 8) != 0;
	bool isPinDebt = (ef & 16) != 0;
	bool isSimMut = (ef & 32) != 0;
	bool isEcsHot = (ef & 64) != 0;
	bool isCrossDomain = (ef & 4) != 0;
	bool isTrait = (ef & 2048) != 0;

	bool srcFocused = (u_hoveredId >= 0.0 && abs(a_srcId - u_hoveredId) < 0.25) ||
		(u_selectedId >= 0.0 && abs(a_srcId - u_selectedId) < 0.25);
	bool dstFocused = (u_hoveredId >= 0.0 && abs(a_dstId - u_hoveredId) < 0.25) ||
		(u_selectedId >= 0.0 && abs(a_dstId - u_selectedId) < 0.25);
	bool isIncident = srcFocused || dstFocused;
	bool isBrushed = (flagsSrc > 0.2 && flagsDst > 0.2);

	bool isLight = u_isLight > 0.5;
	vec3 rgb = isLight ? vec3(0.114, 0.306, 0.847) : vec3(0.435, 0.718, 1.0);
	if (isViolation || isPinDebt) {
		rgb = isLight ? vec3(0.745, 0.071, 0.235) : vec3(1.0, 0.478, 0.541);
	} else if (isSimMut) {
		rgb = isLight ? vec3(0.706, 0.325, 0.035) : vec3(1.0, 0.792, 0.455);
	} else if (isTrait) {
		rgb = isLight ? vec3(0.427, 0.157, 0.851) : vec3(0.659, 0.518, 1.0);
	} else if (isEcsHot) {
		rgb = isLight ? vec3(0.016, 0.471, 0.341) : vec3(0.329, 0.910, 0.690);
	} else if (isCrossDomain) {
		rgb = isLight ? vec3(0.114, 0.306, 0.847) : vec3(0.435, 0.718, 1.0);
	} else {
		rgb = isLight ? vec3(0.392, 0.455, 0.545) : vec3(0.35, 0.51, 0.72);
	}

	float alpha = isLight ? 0.024 : 0.014;
	float halfWidthPx = 0.42;

	if (isViolation || isPinDebt) {
		alpha = isLight ? 0.34 : 0.24;
		halfWidthPx = 0.82;
	} else if (isSimMut) {
		alpha = isLight ? 0.14 : 0.085;
		halfWidthPx = 0.6;
	} else if (isCrossDomain) {
		alpha = isLight ? 0.036 : 0.022;
		halfWidthPx = 0.46;
	}

	if (u_hasSearch > 0.5) {
		bool srcHit = salSrc > 0.004;
		bool dstHit = salDst > 0.004;
		if (srcHit && dstHit) {
			float strength = max(salSrc, salDst);
			alpha = mix(0.1, 0.42, strength);
			halfWidthPx = mix(0.5, 0.95, strength);
			if (!isViolation && !isPinDebt && !isSimMut) {
				rgb = isLight
					? mix(vec3(0.18, 0.36, 0.78), vec3(0.06, 0.16, 0.42), strength)
					: mix(vec3(0.32, 0.58, 0.92), vec3(0.72, 0.92, 1.0), strength);
			}
		} else if (srcHit || dstHit) {
			float strength = max(salSrc, salDst);
			alpha = mix(0.045, 0.22, strength);
			halfWidthPx = mix(0.42, 0.74, strength);
		} else {
			alpha = isLight ? 0.008 : 0.005;
			halfWidthPx = 0.38;
		}
	}

	if (isBrushed) {
		alpha = max(alpha, 0.46);
		halfWidthPx = max(halfWidthPx, 1.0);
	}

	if (isIncident) {
		rgb = srcFocused
			? (isLight ? vec3(0.114, 0.306, 0.847) : vec3(0.435, 0.85, 1.0))
			: (isLight ? vec3(0.016, 0.471, 0.341) : vec3(0.329, 0.910, 0.690));
		if (isViolation || isPinDebt) {
			rgb = isLight ? vec3(0.745, 0.071, 0.235) : vec3(1.0, 0.478, 0.541);
		}
		alpha = 0.9;
		halfWidthPx = 1.65;
	}

	alpha *= passGuard;

	vec2 finalScreen = pS + normalS * (side * halfWidthPx);
	vec2 ndc = (finalScreen / u_viewport) * 2.0 - 1.0;
	gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
	v_color = vec4(rgb, alpha);
}
`;

/** Fragment shader for soft-edged instanced Bezier arc ribbons. */
export const ARC_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec4 v_color;
in float v_side;
out vec4 outColor;

void main() {
	float edgeFade = 1.0 - smoothstep(0.45, 1.0, abs(v_side));
	float a = v_color.a * edgeFade;
	if (a < 0.004) {
		discard;
	}
	outColor = vec4(v_color.rgb * a, a);
}
`;

/** Vertex shader for instanced SDF node discs and guard rings. */
export const NODE_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec2 a_pos;
layout(location = 2) in float a_radius;
layout(location = 3) in float a_domainId;
layout(location = 4) in float a_guardFlags;

uniform vec2 u_viewport;
uniform vec2 u_cameraCenter;
uniform float u_zoom;
uniform float u_worldWidth;
uniform float u_worldHeight;
uniform sampler2D u_stateTex;
uniform float u_hasSearch;
uniform float u_activeGuardMask;
uniform float u_hoveredId;
uniform float u_selectedId;
uniform float u_isLight;

out vec2 v_local;
out vec4 v_fill;
out vec4 v_ring;
out float v_ringWidth;
out float v_alpha;

vec3 domainColor(int d, bool isLight) {
	if (isLight) {
		if (d == 0) return vec3(0.114, 0.306, 0.847); // Simulation — cobalt
		if (d == 1) return vec3(0.016, 0.471, 0.341); // Rules & Assets — emerald
		if (d == 2) return vec3(0.427, 0.157, 0.851); // Presentation & UI — violet
		if (d == 3) return vec3(0.278, 0.333, 0.412); // Client & App — slate
		if (d == 4) return vec3(0.706, 0.325, 0.035); // Networking & Platform — amber
		return vec3(0.059, 0.463, 0.431);             // Foundation & Tooling — teal
	}
	if (d == 0) return vec3(0.435, 0.718, 1.0);   // Simulation — cool sky blue
	if (d == 1) return vec3(0.329, 0.910, 0.690); // Rules & Assets — teal
	if (d == 2) return vec3(0.659, 0.518, 1.0);   // Presentation & UI — violet
	if (d == 3) return vec3(0.557, 0.651, 0.855); // Client & App — slate steel
	if (d == 4) return vec3(1.0, 0.792, 0.455);   // Networking & Platform — amber
	return vec3(0.52, 0.78, 0.78);                // Foundation & Tooling — sage cyan
}

void main() {
	float nodeId = float(gl_InstanceID);
	int idx = gl_InstanceID;
	vec4 st = texelFetch(u_stateTex, ivec2(idx & 255, idx >> 8), 0);
	float salience = st.r;
	bool isBrushed = st.g > 0.2;
	bool isDiff = st.a > 0.5;
	bool passGuard = (u_activeGuardMask < 0.5) || (st.b > 0.5);

	int gf = int(a_guardFlags + 0.5);
	bool isMonolith = (gf & 2) != 0;
	bool isViolation = (gf & 4) != 0;
	bool isPinDebt = (gf & 8) != 0;
	bool isEcsHot = (gf & 16) != 0;
	bool exposesTrait = (gf & 512) != 0;
	bool takesSimMut = (gf & 1024) != 0;

	bool isHovered = u_hoveredId >= 0.0 && abs(nodeId - u_hoveredId) < 0.25;
	bool isSelected = u_selectedId >= 0.0 && abs(nodeId - u_selectedId) < 0.25;

	float basePx = clamp(a_radius * (1.15 + u_zoom * 1.65), 1.45, 11.5);
	if (u_hasSearch > 0.5 && salience > 0.004) {
		basePx += mix(0.5, 2.8, salience);
	}
	if (isMonolith) {
		basePx += 1.1;
	}
	if (isHovered || isSelected) {
		basePx += 2.6;
	}

	float quadPx = basePx + 2.5;
	vec2 worldPos = a_pos * vec2(u_worldWidth, u_worldHeight);
	vec2 centerS = (worldPos - u_cameraCenter) * u_zoom + u_viewport * 0.5;
	vec2 posS = centerS + a_corner * quadPx;
	vec2 ndc = (posS / u_viewport) * 2.0 - 1.0;
	gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
	v_local = a_corner * (quadPx / basePx);

	bool isLight = u_isLight > 0.5;
	vec3 focusInk = isLight ? vec3(0.059, 0.090, 0.165) : vec3(0.941, 0.965, 1.0);
	vec3 fillRgb = domainColor(int(a_domainId + 0.5), isLight);
	float alpha = isLight ? 0.9 : 0.86;
	vec3 ringRgb = vec3(0.0);
	float ringWidth = 0.0;

	if (isViolation || isPinDebt) {
		ringRgb = isLight ? vec3(0.745, 0.071, 0.235) : vec3(1.0, 0.478, 0.541);
		ringWidth = 0.34;
	} else if (takesSimMut) {
		ringRgb = isLight ? vec3(0.706, 0.325, 0.035) : vec3(1.0, 0.792, 0.455);
		ringWidth = 0.28;
	} else if (isMonolith) {
		ringRgb = isLight ? vec3(0.706, 0.325, 0.035) : vec3(1.0, 0.792, 0.455);
		ringWidth = 0.26;
	} else if (exposesTrait) {
		ringRgb = isLight ? vec3(0.427, 0.157, 0.851) : vec3(0.659, 0.518, 1.0);
		ringWidth = 0.26;
	} else if (isEcsHot) {
		ringRgb = isLight ? vec3(0.016, 0.471, 0.341) : vec3(0.329, 0.910, 0.690);
		ringWidth = 0.28;
	}

	if (u_hasSearch > 0.5) {
		if (salience > 0.004) {
			fillRgb = mix(fillRgb, focusInk, salience * 0.42);
			alpha = mix(0.62, 1.0, salience);
			if (salience > 0.5) {
				ringRgb = mix(
					isLight ? vec3(0.114, 0.306, 0.847) : vec3(0.435, 0.718, 1.0),
					focusInk,
					salience
				);
				ringWidth = max(ringWidth, 0.32);
			}
		} else {
			alpha = 0.16;
			ringWidth = 0.0;
		}
	}

	if (!passGuard) {
		alpha *= 0.18;
		ringWidth = 0.0;
	}

	if (isDiff) {
		ringRgb = isLight ? vec3(0.745, 0.071, 0.235) : vec3(1.0, 0.478, 0.541);
		ringWidth = 0.4;
		alpha = 1.0;
	}

	if (isBrushed) {
		ringRgb = isLight ? vec3(0.016, 0.471, 0.341) : vec3(0.329, 0.910, 0.690);
		ringWidth = 0.36;
		alpha = 1.0;
	}

	if (isHovered || isSelected) {
		fillRgb = mix(fillRgb, focusInk, 0.25);
		ringRgb = focusInk;
		ringWidth = 0.38;
		alpha = 1.0;
	}

	v_fill = vec4(fillRgb, 1.0);
	v_ring = vec4(ringRgb, ringWidth > 0.0 ? 1.0 : 0.0);
	v_ringWidth = ringWidth;
	v_alpha = alpha;
}
`;

/** Fragment shader rendering crisp anti-aliased SDF node discs and rings. */
export const NODE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_local;
in vec4 v_fill;
in vec4 v_ring;
in float v_ringWidth;
in float v_alpha;
out vec4 outColor;

void main() {
	float dist = length(v_local);
	float aa = max(fwidth(dist), 0.08);
	float outerMask = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, dist);
	if (outerMask < 0.01 || v_alpha < 0.01) {
		discard;
	}
	vec3 rgb = v_fill.rgb;
	if (v_ring.a > 0.5 && v_ringWidth > 0.0) {
		float innerEdge = 1.0 - v_ringWidth;
		float ringMask = smoothstep(innerEdge - aa, innerEdge + aa, dist);
		rgb = mix(rgb, v_ring.rgb, ringMask);
	}
	float a = outerMask * v_alpha;
	outColor = vec4(rgb * a, a);
}
`;

const DOMAIN_HEX_COLORS_DARK = [
	"#6fb7ff",
	"#54e8b0",
	"#a884ff",
	"#8ea6da",
	"#ffca74",
	"#85c7c7",
] as const;

const DOMAIN_HEX_COLORS_LIGHT = [
	"#1d4ed8",
	"#047857",
	"#6d28d9",
	"#475569",
	"#b45309",
	"#0f766e",
] as const;

const PARTITION_HEX_COLORS_DARK = ["#54e8b0", "#a884ff", "#ffca74", "#6fb7ff"] as const;
const PARTITION_HEX_COLORS_LIGHT = ["#047857", "#6d28d9", "#b45309", "#1d4ed8"] as const;

/**
 * Classify an edge's visual emphasis tier under a salience field.
 *
 * @param srcSalience - Source node salience in [0, 1].
 * @param dstSalience - Destination node salience in [0, 1].
 * @param threshold - Minimum hit threshold (default 0.004).
 * @returns Visual emphasis category.
 */
export function classifyEdgeEmphasis(
	srcSalience: number,
	dstSalience: number,
	threshold = 0.004,
): EdgeEmphasis {
	const srcHit = srcSalience > threshold;
	const dstHit = dstSalience > threshold;
	if (srcHit && dstHit) {
		return "HIT_INTERNAL";
	}
	if (srcHit || dstHit) {
		return "HIT_BOUNDARY";
	}
	return "CONTEXT";
}

/**
 * Compute deterministic stratum column guides from VERATOP1 coordinates.
 *
 * @param parsed - Parsed VERATOP1 artifact.
 * @param activeLimit - Dense active file limit.
 * @returns Sorted stratum guides with mean world X positions.
 */
export function computeStratumColumns(
	parsed: ParsedVeratop1,
	activeLimit: number,
): StratumColumnGuide[] {
	const sums = new Map<number, { sumX: number; count: number }>();
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		const stratum = parsed.nodeStratum[fileId] ?? 0;
		const worldX = (parsed.nodeX[fileId] ?? 0) * WORLD_WIDTH;
		const prev = sums.get(stratum);
		if (prev === undefined) {
			sums.set(stratum, { sumX: worldX, count: 1 });
		} else {
			prev.sumX += worldX;
			prev.count += 1;
		}
	}
	const out: StratumColumnGuide[] = [];
	for (const [stratum, acc] of sums.entries()) {
		out.push({ stratum, x: acc.sumX / acc.count, count: acc.count });
	}
	out.sort((left, right) => left.stratum - right.stratum);
	return out;
}

/**
 * Compute deterministic bounding bands for C1 domains and C2 containers.
 *
 * @param parsed - Parsed VERATOP1 artifact.
 * @param meta - Matching reveal-meta.json document.
 * @param activeLimit - Dense active file limit.
 * @param c2Lens - Active C2 lens ("crates" or "subsystems").
 * @returns Grouped domain and container band labels.
 */
export function computeStrataBands(
	parsed: ParsedVeratop1,
	meta: RevealMetaFile,
	activeLimit: number,
	c2Lens: "crates" | "subsystems",
): { readonly domains: StrataBandLabel[]; readonly containers: StrataBandLabel[] } {
	interface Acc {
		label: string;
		minX: number;
		maxX: number;
		minY: number;
		maxY: number;
		count: number;
		domainId: number;
	}
	const domMap = new Map<number, Acc>();
	const conMap = new Map<number, Acc>();
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		const record = meta.files[fileId];
		if (record === undefined) {
			continue;
		}
		const wx = (parsed.nodeX[fileId] ?? 0) * WORLD_WIDTH;
		const wy = (parsed.nodeY[fileId] ?? 0) * WORLD_HEIGHT;
		const domainId = record[3];
		const domainEntry = meta.domains[domainId];
		if (domainEntry !== undefined) {
			const acc = domMap.get(domainId);
			if (acc === undefined) {
				domMap.set(domainId, {
					label: domainEntry.label,
					minX: wx,
					maxX: wx,
					minY: wy,
					maxY: wy,
					count: 1,
					domainId,
				});
			} else {
				acc.minX = Math.min(acc.minX, wx);
				acc.maxX = Math.max(acc.maxX, wx);
				acc.minY = Math.min(acc.minY, wy);
				acc.maxY = Math.max(acc.maxY, wy);
				acc.count += 1;
			}
		}
		const containerId = c2Lens === "crates" ? record[1] : record[2];
		const containerLabel =
			c2Lens === "crates"
				? (meta.crates[containerId]?.package ?? `crate:${containerId}`)
				: (meta.subsystems[containerId]?.name ?? `sub:${containerId}`);
		const cAcc = conMap.get(containerId);
		if (cAcc === undefined) {
			conMap.set(containerId, {
				label: containerLabel,
				minX: wx,
				maxX: wx,
				minY: wy,
				maxY: wy,
				count: 1,
				domainId,
			});
		} else {
			cAcc.minX = Math.min(cAcc.minX, wx);
			cAcc.maxX = Math.max(cAcc.maxX, wx);
			cAcc.minY = Math.min(cAcc.minY, wy);
			cAcc.maxY = Math.max(cAcc.maxY, wy);
			cAcc.count += 1;
		}
	}
	const domains: StrataBandLabel[] = [];
	for (const [id, acc] of domMap.entries()) {
		domains.push({ id, ...acc });
	}
	domains.sort((a, b) => a.minY - b.minY || a.id - b.id);
	const containers: StrataBandLabel[] = [];
	for (const [id, acc] of conMap.entries()) {
		containers.push({ id, ...acc });
	}
	containers.sort((a, b) => b.count - a.count || a.id - b.id);
	return { domains, containers };
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
	const shader = gl.createShader(type);
	if (shader === null) {
		throw new Error("Failed to allocate WebGL2 shader");
	}
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		const info = gl.getShaderInfoLog(shader) ?? "unknown compile error";
		gl.deleteShader(shader);
		throw new Error(`WebGL2 shader compile failed: ${info}`);
	}
	return shader;
}

function createProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
	const vert = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
	const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
	const program = gl.createProgram();
	if (program === null) {
		gl.deleteShader(vert);
		gl.deleteShader(frag);
		throw new Error("Failed to allocate WebGL2 program");
	}
	gl.attachShader(program, vert);
	gl.attachShader(program, frag);
	gl.linkProgram(program);
	gl.deleteShader(vert);
	gl.deleteShader(frag);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
		const info = gl.getProgramInfoLog(program) ?? "unknown link error";
		gl.deleteProgram(program);
		throw new Error(`WebGL2 program link failed: ${info}`);
	}
	return program;
}

function buildArcStripVertices(segments: number): Float32Array {
	const out = new Float32Array((segments + 1) * 4);
	for (let i = 0; i <= segments; i += 1) {
		const t = i / segments;
		const offset = i * 4;
		out[offset] = t;
		out[offset + 1] = -1;
		out[offset + 2] = t;
		out[offset + 3] = 1;
	}
	return out;
}

function getUniformLoc(
	gl: WebGL2RenderingContext,
	program: WebGLProgram,
	name: string,
): WebGLUniformLocation | null {
	return gl.getUniformLocation(program, name);
}

interface UniformSet {
	readonly viewport: WebGLUniformLocation | null;
	readonly cameraCenter: WebGLUniformLocation | null;
	readonly zoom: WebGLUniformLocation | null;
	readonly worldWidth: WebGLUniformLocation | null;
	readonly worldHeight: WebGLUniformLocation | null;
	readonly stateTex: WebGLUniformLocation | null;
	readonly hasSearch: WebGLUniformLocation | null;
	readonly activeGuardMask: WebGLUniformLocation | null;
	readonly hoveredId: WebGLUniformLocation | null;
	readonly selectedId: WebGLUniformLocation | null;
	readonly isLight: WebGLUniformLocation | null;
}

function readUniforms(gl: WebGL2RenderingContext, program: WebGLProgram): UniformSet {
	return {
		viewport: getUniformLoc(gl, program, "u_viewport"),
		cameraCenter: getUniformLoc(gl, program, "u_cameraCenter"),
		zoom: getUniformLoc(gl, program, "u_zoom"),
		worldWidth: getUniformLoc(gl, program, "u_worldWidth"),
		worldHeight: getUniformLoc(gl, program, "u_worldHeight"),
		stateTex: getUniformLoc(gl, program, "u_stateTex"),
		hasSearch: getUniformLoc(gl, program, "u_hasSearch"),
		activeGuardMask: getUniformLoc(gl, program, "u_activeGuardMask"),
		hoveredId: getUniformLoc(gl, program, "u_hoveredId"),
		selectedId: getUniformLoc(gl, program, "u_selectedId"),
		isLight: getUniformLoc(gl, program, "u_isLight"),
	};
}

function applySharedUniforms(
	gl: WebGL2RenderingContext,
	uniforms: UniformSet,
	camera: Camera2D,
	highlight: TopographyHighlightState,
	isLight: boolean,
): void {
	gl.uniform2f(uniforms.viewport, camera.viewportWidth, camera.viewportHeight);
	gl.uniform2f(uniforms.cameraCenter, camera.centerX, camera.centerY);
	gl.uniform1f(uniforms.zoom, camera.zoom);
	gl.uniform1f(uniforms.worldWidth, WORLD_WIDTH);
	gl.uniform1f(uniforms.worldHeight, WORLD_HEIGHT);
	gl.uniform1i(uniforms.stateTex, 0);
	gl.uniform1f(uniforms.hasSearch, highlight.hasSearch ? 1 : 0);
	gl.uniform1f(uniforms.activeGuardMask, highlight.guardFilterMask > 0 ? 1 : 0);
	gl.uniform1f(uniforms.hoveredId, highlight.hoveredFileId ?? -1);
	gl.uniform1f(uniforms.selectedId, highlight.selectedFileId ?? -1);
	gl.uniform1f(uniforms.isLight, isLight ? 1 : 0);
}

function drawBadgeList(
	ctx: CanvasRenderingContext2D,
	guardFlags: number,
	x: number,
	y: number,
	isLight: boolean,
): void {
	const amber = isLight ? "#b45309" : "#ffca74";
	const teal = isLight ? "#047857" : "#54e8b0";
	const red = isLight ? "#be123c" : "#ff7a8a";
	const violet = isLight ? "#6d28d9" : "#a884ff";
	const cyan = isLight ? "#1d4ed8" : "#6fb7ff";
	const pills: { label: string; color: string }[] = [];
	if ((guardFlags & NodeGuardFlags.IS_MONOLITH) !== 0) {
		pills.push({ label: "MONOLITH", color: amber });
	}
	if ((guardFlags & NodeGuardFlags.TAKES_SIM_MUT) !== 0) {
		pills.push({ label: "&mut Sim", color: amber });
	}
	if ((guardFlags & NodeGuardFlags.IS_HOT_PARALLEL_ECS) !== 0) {
		pills.push({ label: "ECS HOT", color: teal });
	}
	if ((guardFlags & NodeGuardFlags.HAS_LAYER_VIOLATION) !== 0) {
		pills.push({ label: "LAYER VIOL", color: red });
	}
	if ((guardFlags & NodeGuardFlags.HAS_LAYER_PIN_DEBT) !== 0) {
		pills.push({ label: "LAYER PIN", color: red });
	}
	if ((guardFlags & NodeGuardFlags.EXPOSES_PUB_TRAIT) !== 0) {
		pills.push({ label: "TRAIT", color: violet });
	}
	if ((guardFlags & NodeGuardFlags.HAS_VA_ANCHOR) !== 0) {
		pills.push({ label: "VA", color: cyan });
	}
	let cursorX = x;
	ctx.font = "600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
	for (const pill of pills.slice(0, 4)) {
		const width = ctx.measureText(pill.label).width + 8;
		ctx.fillStyle = isLight ? "rgba(255, 255, 255, 0.94)" : "rgba(13, 20, 38, 0.9)";
		ctx.strokeStyle = pill.color;
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.rect(cursorX, y, width, 14);
		ctx.fill();
		ctx.stroke();
		ctx.fillStyle = pill.color;
		ctx.fillText(pill.label, cursorX + 4, y + 10);
		cursorX += width + 4;
	}
}

/**
 * Create a WebGL2 instanced strata renderer bound to a WebGL2 canvas and 2D overlay canvas.
 *
 * @param canvas - Primary WebGL2 rendering canvas.
 * @param overlayCanvas - Companion HiDPI 2D overlay canvas for guides, labels, and tooltips.
 * @returns WebGlTopographyRenderer controller with deterministic cleanup.
 */
export function createWebGlTopographyRenderer(
	canvas: HTMLCanvasElement,
	overlayCanvas: HTMLCanvasElement,
): WebGlTopographyRenderer {
	const gl = canvas.getContext("webgl2", {
		alpha: false,
		antialias: true,
		depth: false,
		premultipliedAlpha: true,
		powerPreference: "high-performance",
	});
	if (gl === null) {
		throw new Error("WebGL2 context unavailable");
	}
	const overlayCtx = overlayCanvas.getContext("2d");
	if (overlayCtx === null) {
		throw new Error("2D overlay context unavailable");
	}

	const arcProgram = createProgram(gl, ARC_VERTEX_SHADER, ARC_FRAGMENT_SHADER);
	const nodeProgram = createProgram(gl, NODE_VERTEX_SHADER, NODE_FRAGMENT_SHADER);
	const arcUniforms = readUniforms(gl, arcProgram);
	const nodeUniforms = readUniforms(gl, nodeProgram);

	const arcVao = gl.createVertexArray();
	const nodeVao = gl.createVertexArray();
	const arcStripBuf = gl.createBuffer();
	const arcInstanceBuf = gl.createBuffer();
	const nodeCornerBuf = gl.createBuffer();
	const nodeInstanceBuf = gl.createBuffer();
	const stateTex = gl.createTexture();
	if (
		arcVao === null ||
		nodeVao === null ||
		arcStripBuf === null ||
		arcInstanceBuf === null ||
		nodeCornerBuf === null ||
		nodeInstanceBuf === null ||
		stateTex === null
	) {
		throw new Error("Failed to allocate WebGL2 buffers/textures");
	}

	const arcStripData = buildArcStripVertices(ARC_SEGMENTS);
	const nodeCornerData = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);

	gl.bindVertexArray(arcVao);
	gl.bindBuffer(gl.ARRAY_BUFFER, arcStripBuf);
	gl.bufferData(gl.ARRAY_BUFFER, arcStripData, gl.STATIC_DRAW);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);

	gl.bindBuffer(gl.ARRAY_BUFFER, arcInstanceBuf);
	gl.enableVertexAttribArray(1);
	gl.vertexAttribPointer(1, 2, gl.FLOAT, false, ARC_INSTANCE_STRIDE_BYTES, 0);
	gl.vertexAttribDivisor(1, 1);
	gl.enableVertexAttribArray(2);
	gl.vertexAttribPointer(2, 2, gl.FLOAT, false, ARC_INSTANCE_STRIDE_BYTES, 8);
	gl.vertexAttribDivisor(2, 1);
	gl.enableVertexAttribArray(3);
	gl.vertexAttribPointer(3, 2, gl.FLOAT, false, ARC_INSTANCE_STRIDE_BYTES, 16);
	gl.vertexAttribDivisor(3, 1);
	gl.enableVertexAttribArray(4);
	gl.vertexAttribPointer(4, 1, gl.FLOAT, false, ARC_INSTANCE_STRIDE_BYTES, 24);
	gl.vertexAttribDivisor(4, 1);
	gl.enableVertexAttribArray(5);
	gl.vertexAttribPointer(5, 1, gl.FLOAT, false, ARC_INSTANCE_STRIDE_BYTES, 28);
	gl.vertexAttribDivisor(5, 1);
	gl.enableVertexAttribArray(6);
	gl.vertexAttribPointer(6, 1, gl.FLOAT, false, ARC_INSTANCE_STRIDE_BYTES, 32);
	gl.vertexAttribDivisor(6, 1);

	gl.bindVertexArray(nodeVao);
	gl.bindBuffer(gl.ARRAY_BUFFER, nodeCornerBuf);
	gl.bufferData(gl.ARRAY_BUFFER, nodeCornerData, gl.STATIC_DRAW);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);

	gl.bindBuffer(gl.ARRAY_BUFFER, nodeInstanceBuf);
	gl.enableVertexAttribArray(1);
	gl.vertexAttribPointer(1, 2, gl.FLOAT, false, NODE_INSTANCE_STRIDE_BYTES, 0);
	gl.vertexAttribDivisor(1, 1);
	gl.enableVertexAttribArray(2);
	gl.vertexAttribPointer(2, 1, gl.FLOAT, false, NODE_INSTANCE_STRIDE_BYTES, 8);
	gl.vertexAttribDivisor(2, 1);
	gl.enableVertexAttribArray(3);
	gl.vertexAttribPointer(3, 1, gl.FLOAT, false, NODE_INSTANCE_STRIDE_BYTES, 12);
	gl.vertexAttribDivisor(3, 1);
	gl.enableVertexAttribArray(4);
	gl.vertexAttribPointer(4, 1, gl.FLOAT, false, NODE_INSTANCE_STRIDE_BYTES, 16);
	gl.vertexAttribDivisor(4, 1);
	gl.bindVertexArray(null);

	let stateTexHeight = 32;
	let stateTexBytes = new Uint8Array(STATE_TEX_WIDTH * stateTexHeight * 4);
	gl.activeTexture(gl.TEXTURE0);
	gl.bindTexture(gl.TEXTURE_2D, stateTex);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	gl.texImage2D(
		gl.TEXTURE_2D,
		0,
		gl.RGBA8,
		STATE_TEX_WIDTH,
		stateTexHeight,
		0,
		gl.RGBA,
		gl.UNSIGNED_BYTE,
		stateTexBytes,
	);

	let camera = createCamera2D({
		centerX: WORLD_WIDTH / 2,
		centerY: WORLD_HEIGHT / 2,
		zoom: 0.7,
		viewportWidth: Math.max(1, canvas.clientWidth || 1000),
		viewportHeight: Math.max(1, canvas.clientHeight || 700),
	});
	let dpr = 1;
	let activeNodeCount = 0;
	let activeArcCount = 0;
	let lastFrameMs = 0;
	let scene: TopographySceneInput | null = null;
	let quadtree: SpatialQuadtree | null = null;
	let strataColumns: StratumColumnGuide[] = [];
	let domainBands: StrataBandLabel[] = [];
	let containerBands: StrataBandLabel[] = [];
	let nodeWorldX = new Float32Array(0);
	let nodeWorldY = new Float32Array(0);
	let dataBounds: Bounds2D = { minX: 0, minY: 0, maxX: WORLD_WIDTH, maxY: WORLD_HEIGHT };
	let highlight: TopographyHighlightState = {
		salience: null,
		hasSearch: false,
		hoveredFileId: null,
		selectedFileId: null,
		brushedFileIds: new Set<number>(),
		guardFilterMask: 0,
		brushRect: null,
	};
	let rafHandle: number | null = null;
	let destroyed = false;
	let theme: "dark" | "light" = "dark";

	const ensureStateTexSize = (nodeCount: number): void => {
		const neededRows = Math.max(1, Math.ceil(nodeCount / STATE_TEX_WIDTH));
		if (neededRows <= stateTexHeight) {
			return;
		}
		stateTexHeight = Math.max(neededRows, stateTexHeight * 2);
		stateTexBytes = new Uint8Array(STATE_TEX_WIDTH * stateTexHeight * 4);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, stateTex);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RGBA8,
			STATE_TEX_WIDTH,
			stateTexHeight,
			0,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			stateTexBytes,
		);
	};

	const uploadStateTexture = (): void => {
		if (scene === null || activeNodeCount === 0) {
			return;
		}
		ensureStateTexSize(activeNodeCount);
		const sal = highlight.salience;
		const guardMask = highlight.guardFilterMask;
		const files = scene.meta.files;
		const rows = Math.max(1, Math.ceil(activeNodeCount / STATE_TEX_WIDTH));
		for (let fileId = 0; fileId < activeNodeCount; fileId += 1) {
			const base = fileId * 4;
			const s = sal !== null && fileId < sal.length ? (sal[fileId] ?? 0) : 0;
			stateTexBytes[base] = Math.min(255, Math.max(0, Math.round(s * 255)));
			stateTexBytes[base + 1] = highlight.brushedFileIds.has(fileId) ? 255 : 0;
			const gf = files[fileId]?.[9] ?? 0;
			stateTexBytes[base + 2] = guardMask === 0 || (gf & guardMask) !== 0 ? 255 : 0;
			stateTexBytes[base + 3] = highlight.diffFileIds?.has(fileId) === true ? 255 : 0;
		}
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, stateTex);
		gl.texSubImage2D(
			gl.TEXTURE_2D,
			0,
			0,
			0,
			STATE_TEX_WIDTH,
			rows,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			stateTexBytes.subarray(0, STATE_TEX_WIDTH * rows * 4),
		);
	};

	const drawOverlay = (): void => {
		const w = camera.viewportWidth;
		const h = camera.viewportHeight;
		overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
		overlayCtx.clearRect(0, 0, w, h);

		if (scene === null) {
			return;
		}
		const isLight = theme === "light";
		const domainPalette = isLight ? DOMAIN_HEX_COLORS_LIGHT : DOMAIN_HEX_COLORS_DARK;
		const partitionPalette = isLight ? PARTITION_HEX_COLORS_LIGHT : PARTITION_HEX_COLORS_DARK;

		// Stratum column guides (vertical hairlines + top labels).
		overlayCtx.lineWidth = 1;
		overlayCtx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
		let lastLabelX = -100;
		for (const col of strataColumns) {
			const pt = worldToScreen(camera, col.x, 0);
			if (pt.x < -40 || pt.x > w + 40) {
				continue;
			}
			overlayCtx.strokeStyle = isLight
				? "rgba(15, 23, 42, 0.08)"
				: "rgba(160, 196, 255, 0.065)";
			overlayCtx.beginPath();
			overlayCtx.moveTo(Math.round(pt.x) + 0.5, 24);
			overlayCtx.lineTo(Math.round(pt.x) + 0.5, h);
			overlayCtx.stroke();
			if (pt.x - lastLabelX >= 36) {
				overlayCtx.fillStyle = isLight
					? "rgba(71, 85, 105, 0.8)"
					: "rgba(142, 166, 198, 0.65)";
				overlayCtx.fillText(`L${col.stratum}`, pt.x + 3, 14);
				lastLabelX = pt.x;
			}
		}

		// C1 Domain bands (subtle left accent + collision-free label stack).
		overlayCtx.font = '600 9.5px "VERA Noto Sans", "Noto Sans", "PingFang SC", sans-serif';
		let prevLabelBottom = 24;
		for (const band of domainBands) {
			const top = worldToScreen(camera, band.minX, band.minY);
			const bot = worldToScreen(camera, band.maxX, band.maxY);
			const color = domainPalette[band.domainId] ?? (isLight ? "#1d4ed8" : "#6fb7ff");
			const y0 = Math.max(24, top.y - 4);
			const y1 = Math.min(h - 42, bot.y + 4);
			if (y1 < 24 || y0 > h - 42) {
				continue;
			}
			overlayCtx.fillStyle = color;
			overlayCtx.fillRect(6, y0, 2, Math.max(3, y1 - y0));
			const label = band.label.toUpperCase();
			const tw = overlayCtx.measureText(label).width;
			const desiredY = Math.max(26, (y0 + y1) / 2 - 7);
			const ly = Math.max(prevLabelBottom + 3, Math.min(h - 56, desiredY));
			overlayCtx.fillStyle = isLight ? "rgba(255, 255, 255, 0.92)" : "rgba(7, 11, 24, 0.88)";
			overlayCtx.fillRect(12, ly, tw + 10, 14);
			overlayCtx.fillStyle = color;
			overlayCtx.fillText(label, 17, ly + 10);
			prevLabelBottom = ly + 14;
		}

		// Zoom-gated C2 crate/subsystem band labels.
		if (camera.zoom >= 1.15) {
			const placed: Bounds2D[] = [];
			overlayCtx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
			for (const band of containerBands) {
				if (band.count < 2) {
					continue;
				}
				const tl = worldToScreen(camera, band.minX, band.minY);
				const br = worldToScreen(camera, band.maxX, band.maxY);
				if (br.x < 0 || tl.x > w || br.y < 24 || tl.y > h) {
					continue;
				}
				const tw = overlayCtx.measureText(band.label).width + 8;
				const cx = Math.max(tl.x, 120);
				const cy = Math.max(tl.y - 2, 26);
				const box: Bounds2D = { minX: cx, minY: cy, maxX: cx + tw, maxY: cy + 14 };
				let overlaps = false;
				for (const prev of placed) {
					if (!(
						box.maxX < prev.minX - 4 ||
						box.minX > prev.maxX + 4 ||
						box.maxY < prev.minY - 2 ||
						box.minY > prev.maxY + 2
					)) {
						overlaps = true;
						break;
					}
				}
				if (overlaps) {
					continue;
				}
				placed.push(box);
				overlayCtx.fillStyle = isLight
					? "rgba(255, 255, 255, 0.9)"
					: "rgba(7, 11, 24, 0.8)";
				overlayCtx.strokeStyle = isLight
					? "rgba(15, 23, 42, 0.2)"
					: "rgba(160, 196, 255, 0.22)";
				overlayCtx.lineWidth = 1;
				overlayCtx.fillRect(box.minX, box.minY, tw, 14);
				overlayCtx.strokeRect(box.minX + 0.5, box.minY + 0.5, tw, 14);
				overlayCtx.fillStyle = isLight
					? "rgba(30, 41, 59, 0.95)"
					: "rgba(220, 231, 248, 0.9)";
				overlayCtx.fillText(band.label, box.minX + 4, box.minY + 10.5);
				if (placed.length >= 28) {
					break;
				}
			}
		}

		// Rectangular Shift-drag brush marquee.
		if (highlight.brushRect !== null) {
			const r = highlight.brushRect;
			const rx = Math.min(r.x0, r.x1);
			const ry = Math.min(r.y0, r.y1);
			const rw = Math.abs(r.x1 - r.x0);
			const rh = Math.abs(r.y1 - r.y0);
			overlayCtx.fillStyle = isLight ? "rgba(4, 120, 87, 0.1)" : "rgba(84, 232, 176, 0.12)";
			overlayCtx.strokeStyle = isLight
				? "rgba(4, 120, 87, 0.85)"
				: "rgba(84, 232, 176, 0.88)";
			overlayCtx.lineWidth = 1;
			overlayCtx.fillRect(rx, ry, rw, rh);
			overlayCtx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
		}

		// Cut-plane partition membership rings (S1 teal, S2 violet, S3 amber, S4+ cyan).
		if (highlight.cutPartitionByFile !== undefined && highlight.cutPartitionByFile.size > 0) {
			overlayCtx.lineWidth = 1.4;
			for (const [fileId, pIdx] of highlight.cutPartitionByFile.entries()) {
				if (fileId < 0 || fileId >= activeNodeCount) {
					continue;
				}
				const pt = worldToScreen(camera, nodeWorldX[fileId] ?? 0, nodeWorldY[fileId] ?? 0);
				if (pt.x < -10 || pt.x > w + 10 || pt.y < -10 || pt.y > h + 10) {
					continue;
				}
				overlayCtx.strokeStyle =
					partitionPalette[pIdx % partitionPalette.length] ??
					(isLight ? "#047857" : "#54e8b0");
				overlayCtx.beginPath();
				overlayCtx.arc(
					pt.x,
					pt.y,
					Math.max(3.5, Math.min(9, 2.8 + camera.zoom * 1.4)),
					0,
					Math.PI * 2,
				);
				overlayCtx.stroke();
			}
		}

		// Hovered (or selected) node tooltip callout.
		const tipId = highlight.hoveredFileId ?? highlight.selectedFileId;
		if (tipId !== null && tipId >= 0 && tipId < activeNodeCount) {
			const rec = scene.meta.files[tipId];
			if (rec !== undefined) {
				const pt = worldToScreen(camera, nodeWorldX[tipId] ?? 0, nodeWorldY[tipId] ?? 0);
				const relPath = rec[0];
				const crateName = scene.meta.crates[rec[1]]?.package ?? "unknown";
				const subName = scene.meta.subsystems[rec[2]]?.name ?? "unknown";
				const sloc = rec[5];
				const gf = rec[9];
				const salVal = highlight.salience !== null ? (highlight.salience[tipId] ?? 0) : 0;

				overlayCtx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
				const line1W = overlayCtx.measureText(relPath).width;
				overlayCtx.font = "400 10px ui-monospace, SFMono-Regular, Menlo, monospace";
				const line2 =
					highlight.hasSearch && salVal > 0
						? `${crateName} · ${subName} · ${sloc.toLocaleString()} SLOC · sal ${salVal.toFixed(2)}`
						: `${crateName} · ${subName} · ${sloc.toLocaleString()} SLOC`;
				const line2W = overlayCtx.measureText(line2).width;
				const boxW = Math.max(220, Math.min(480, Math.max(line1W, line2W) + 20));
				const boxH = gf !== 0 ? 58 : 40;
				const bx = pt.x + 14 + boxW > w ? Math.max(8, pt.x - 14 - boxW) : pt.x + 14;
				const by = pt.y + 14 + boxH > h ? Math.max(28, pt.y - 14 - boxH) : pt.y + 14;

				overlayCtx.fillStyle = isLight
					? "rgba(255, 255, 255, 0.96)"
					: "rgba(13, 20, 38, 0.96)";
				overlayCtx.strokeStyle = isLight
					? "rgba(15, 23, 42, 0.28)"
					: "rgba(160, 196, 255, 0.35)";
				overlayCtx.lineWidth = 1;
				overlayCtx.fillRect(bx, by, boxW, boxH);
				overlayCtx.strokeRect(bx + 0.5, by + 0.5, boxW, boxH);

				overlayCtx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
				overlayCtx.fillStyle = isLight ? "#0f172a" : "#f0f6ff";
				overlayCtx.fillText(relPath, bx + 10, by + 16, boxW - 20);
				overlayCtx.font = "400 10px ui-monospace, SFMono-Regular, Menlo, monospace";
				overlayCtx.fillStyle = isLight ? "#475569" : "#8ea6c6";
				overlayCtx.fillText(line2, bx + 10, by + 31, boxW - 20);
				if (gf !== 0) {
					drawBadgeList(overlayCtx, gf, bx + 10, by + 38, isLight);
				}
			}
		}
	};

	const renderNow = (): number => {
		if (destroyed) {
			return 0;
		}
		const isLight = theme === "light";
		const t0 = performance.now();
		gl.viewport(0, 0, canvas.width, canvas.height);
		if (isLight) {
			gl.clearColor(0.9529, 0.9647, 0.9843, 1.0); // #f3f6fb
		} else {
			gl.clearColor(0.0275, 0.0431, 0.0941, 1.0); // #070b18
		}
		gl.clear(gl.COLOR_BUFFER_BIT);
		gl.enable(gl.BLEND);
		gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

		if (activeArcCount > 0) {
			gl.useProgram(arcProgram);
			applySharedUniforms(gl, arcUniforms, camera, highlight, isLight);
			gl.bindVertexArray(arcVao);
			gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (ARC_SEGMENTS + 1) * 2, activeArcCount);
		}
		if (activeNodeCount > 0) {
			gl.useProgram(nodeProgram);
			applySharedUniforms(gl, nodeUniforms, camera, highlight, isLight);
			gl.bindVertexArray(nodeVao);
			gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, activeNodeCount);
		}
		gl.bindVertexArray(null);
		drawOverlay();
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
		get nodeCount(): number {
			return activeNodeCount;
		},
		get arcCount(): number {
			return activeArcCount;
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
		fitWorld(padding = 52): void {
			camera = fitBounds(dataBounds, camera.viewportWidth, camera.viewportHeight, padding);
			scheduleDraw();
		},
		setScene(input: TopographySceneInput): void {
			scene = input;
			const nodes = packNodeInstanceBuffers(input.parsed, input.meta, {
				includeTests: input.includeTests,
			});
			const arcs = packArcInstanceBuffers(input.parsed, input.meta, {
				includeTests: input.includeTests,
				unwrapFacades: input.unwrapFacades,
			});
			activeNodeCount = nodes.count;
			activeArcCount = arcs.count;

			gl.bindBuffer(gl.ARRAY_BUFFER, nodeInstanceBuf);
			gl.bufferData(gl.ARRAY_BUFFER, nodes.data, gl.STATIC_DRAW);
			gl.bindBuffer(gl.ARRAY_BUFFER, arcInstanceBuf);
			gl.bufferData(gl.ARRAY_BUFFER, arcs.data, gl.STATIC_DRAW);

			nodeWorldX = new Float32Array(activeNodeCount);
			nodeWorldY = new Float32Array(activeNodeCount);
			let minWX = Number.POSITIVE_INFINITY;
			let minWY = Number.POSITIVE_INFINITY;
			let maxWX = Number.NEGATIVE_INFINITY;
			let maxWY = Number.NEGATIVE_INFINITY;
			const points: SpatialPoint[] = [];
			for (let fileId = 0; fileId < activeNodeCount; fileId += 1) {
				const off = fileId * NODE_INSTANCE_STRIDE_FLOATS;
				const wx = (nodes.data[off] ?? 0) * WORLD_WIDTH;
				const wy = (nodes.data[off + 1] ?? 0) * WORLD_HEIGHT;
				nodeWorldX[fileId] = wx;
				nodeWorldY[fileId] = wy;
				if (wx < minWX) {
					minWX = wx;
				}
				if (wx > maxWX) {
					maxWX = wx;
				}
				if (wy < minWY) {
					minWY = wy;
				}
				if (wy > maxWY) {
					maxWY = wy;
				}
				points.push({ id: fileId, x: wx, y: wy });
			}
			dataBounds =
				activeNodeCount > 0
					? {
							minX: Math.max(0, minWX - 180),
							minY: Math.max(0, minWY - 24),
							maxX: Math.min(WORLD_WIDTH, maxWX + 32),
							maxY: Math.min(WORLD_HEIGHT, maxWY + 32),
						}
					: { minX: 0, minY: 0, maxX: WORLD_WIDTH, maxY: WORLD_HEIGHT };
			quadtree = createSpatialQuadtree(points);
			strataColumns = computeStratumColumns(input.parsed, activeNodeCount);
			const bands = computeStrataBands(
				input.parsed,
				input.meta,
				activeNodeCount,
				input.c2Lens,
			);
			domainBands = bands.domains;
			containerBands = bands.containers;
			uploadStateTexture();
			scheduleDraw();
		},
		setHighlight(next: TopographyHighlightState): void {
			highlight = next;
			uploadStateTexture();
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
			overlayCanvas.width = Math.floor(safeW * dpr);
			overlayCanvas.height = Math.floor(safeH * dpr);
			overlayCanvas.style.width = `${safeW}px`;
			overlayCanvas.style.height = `${safeH}px`;
			camera = createCamera2D({
				...camera,
				viewportWidth: safeW,
				viewportHeight: safeH,
			});
			scheduleDraw();
		},
		pickAtScreen(screenX: number, screenY: number, maxPixelDist = 14): number | null {
			if (quadtree === null) {
				return null;
			}
			const world: Point2D = screenToWorld(camera, screenX, screenY);
			const maxWorldDist = maxPixelDist / camera.zoom;
			const hit = quadtree.pickNearest(world.x, world.y, maxWorldDist);
			return hit !== null ? hit.id : null;
		},
		queryBrushScreen(x0: number, y0: number, x1: number, y1: number): number[] {
			if (quadtree === null) {
				return [];
			}
			const p0 = screenToWorld(camera, x0, y0);
			const p1 = screenToWorld(camera, x1, y1);
			return quadtree.queryRect(p0.x, p0.y, p1.x, p1.y).map((point) => point.id);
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
			gl.deleteTexture(stateTex);
			gl.deleteBuffer(arcStripBuf);
			gl.deleteBuffer(arcInstanceBuf);
			gl.deleteBuffer(nodeCornerBuf);
			gl.deleteBuffer(nodeInstanceBuf);
			gl.deleteVertexArray(arcVao);
			gl.deleteVertexArray(nodeVao);
			gl.deleteProgram(arcProgram);
			gl.deleteProgram(nodeProgram);
		},
	};
}

/** Re-export EdgeFlags bit positions documented for GLSL parity tests. */
export const SHADER_EDGE_FLAG_BITS = {
	CROSSES_DOMAIN: EdgeFlags.CROSSES_DOMAIN,
	IS_LAYER_VIOLATION: EdgeFlags.IS_LAYER_VIOLATION,
	IS_LAYER_PIN_DEBT: EdgeFlags.IS_LAYER_PIN_DEBT,
	USES_SIM_MUT_SYMBOL: EdgeFlags.USES_SIM_MUT_SYMBOL,
	CROSSES_ECS_HOT: EdgeFlags.CROSSES_ECS_HOT,
	IMPORTS_TRAIT: EdgeFlags.IMPORTS_TRAIT,
} as const;
