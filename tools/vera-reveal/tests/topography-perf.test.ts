/**
 * Phase 3 Task 4: Synthetic 5k/50k render buffer & salience perf gate.
 *
 * Repo-wide colocated vBEM SCSS enforcement lives in `tests/vbem-lint.test.ts`.
 */

import { describe, expect, it } from "vitest";

import { computeSalienceField } from "../src/engine/salience";
import { parseVerabm25 } from "../src/engine/verabm25-reader";
import { parseVeratop1 } from "../src/engine/veratop-reader";
import {
	ARC_INSTANCE_STRIDE_BYTES,
	ARC_INSTANCE_STRIDE_FLOATS,
	NODE_INSTANCE_STRIDE_BYTES,
	NODE_INSTANCE_STRIDE_FLOATS,
	packArcInstanceBuffers,
	packNodeInstanceBuffers,
} from "../src/render/topography-buffers";
import {
	ARC_FRAGMENT_SHADER,
	ARC_SEGMENTS,
	ARC_VERTEX_SHADER,
	classifyEdgeEmphasis,
	NODE_FRAGMENT_SHADER,
	NODE_VERTEX_SHADER,
	SHADER_EDGE_FLAG_BITS,
} from "../src/render/webgl-topography";
import { EdgeFlags } from "../src/shared/contracts";
import { buildSyntheticRevealBundle } from "./fixtures/synthetic-reveal";

describe("WebGL2 shader & emphasis contracts", () => {
	it("exposes valid GLSL ES 3.00 shaders matching EdgeFlags bit positions", () => {
		for (const source of [
			ARC_VERTEX_SHADER,
			ARC_FRAGMENT_SHADER,
			NODE_VERTEX_SHADER,
			NODE_FRAGMENT_SHADER,
		]) {
			expect(source.startsWith("#version 300 es")).toBe(true);
			expect(source).toContain("void main()");
		}
		expect(ARC_SEGMENTS).toBe(12);
		expect(ARC_VERTEX_SHADER).toContain("texelFetch(u_stateTex");
		expect(NODE_VERTEX_SHADER).toContain("texelFetch(u_stateTex");
		expect(NODE_FRAGMENT_SHADER).toContain("fwidth(dist)");
		expect(SHADER_EDGE_FLAG_BITS.CROSSES_DOMAIN).toBe(EdgeFlags.CROSSES_DOMAIN);
		expect(SHADER_EDGE_FLAG_BITS.IS_LAYER_VIOLATION).toBe(EdgeFlags.IS_LAYER_VIOLATION);
		expect(SHADER_EDGE_FLAG_BITS.IS_LAYER_PIN_DEBT).toBe(EdgeFlags.IS_LAYER_PIN_DEBT);
		expect(SHADER_EDGE_FLAG_BITS.USES_SIM_MUT_SYMBOL).toBe(EdgeFlags.USES_SIM_MUT_SYMBOL);
		expect(SHADER_EDGE_FLAG_BITS.CROSSES_ECS_HOT).toBe(EdgeFlags.CROSSES_ECS_HOT);
		expect(SHADER_EDGE_FLAG_BITS.IMPORTS_TRAIT).toBe(EdgeFlags.IMPORTS_TRAIT);
	});

	it("classifies edge emphasis tiers cleanly", () => {
		expect(classifyEdgeEmphasis(0, 0)).toBe("CONTEXT");
		expect(classifyEdgeEmphasis(0.8, 0)).toBe("HIT_BOUNDARY");
		expect(classifyEdgeEmphasis(0, 0.2)).toBe("HIT_BOUNDARY");
		expect(classifyEdgeEmphasis(0.6, 0.4)).toBe("HIT_INTERNAL");
	});
});

describe("5k/50k render buffer & salience perf gates", () => {
	it("packs 5,000 nodes and 50,000 arcs within budget with exact strides", () => {
		const bundle = buildSyntheticRevealBundle({ nodeCount: 5000, edgeCount: 50000 });
		const graph = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const bm25 = parseVerabm25(bundle.bm25Buf, bundle.meta.files.length);

		const tNode0 = performance.now();
		const nodes = packNodeInstanceBuffers(graph, bundle.meta, { includeTests: true });
		const nodeMs = performance.now() - tNode0;
		expect(nodes.strideFloats).toBe(NODE_INSTANCE_STRIDE_FLOATS);
		expect(nodes.strideBytes).toBe(NODE_INSTANCE_STRIDE_BYTES);
		expect(nodes.count).toBe(5000);
		expect(nodes.data.byteLength).toBe(5000 * NODE_INSTANCE_STRIDE_BYTES);
		expect(nodeMs).toBeLessThan(20);

		const tArc0 = performance.now();
		const arcs = packArcInstanceBuffers(graph, bundle.meta, { includeTests: true });
		const arcMs = performance.now() - tArc0;
		expect(arcs.strideFloats).toBe(ARC_INSTANCE_STRIDE_FLOATS);
		expect(arcs.strideBytes).toBe(ARC_INSTANCE_STRIDE_BYTES);
		expect(arcs.count).toBe(50000);
		expect(arcs.data.byteLength).toBe(50000 * ARC_INSTANCE_STRIDE_BYTES);
		expect(arcMs).toBeLessThan(25);

		// Warm up once, then verify salience query stays < 3 ms (INV-05 / Phase 3 gate).
		computeSalienceField(bm25, bundle.meta, "sim", true, 40, graph);
		const tSal0 = performance.now();
		const sal = computeSalienceField(bm25, bundle.meta, "sim", true, 40, graph);
		const salMs = performance.now() - tSal0;
		expect(sal.salience.length).toBe(5000);
		expect(salMs).toBeLessThan(3);
	});
});
