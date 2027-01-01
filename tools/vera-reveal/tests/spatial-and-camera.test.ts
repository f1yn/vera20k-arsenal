import { describe, expect, it } from "vitest";

import { parseVeratop1 } from "../src/engine/veratop-reader";
import {
	MAX_CAMERA_ZOOM,
	MIN_CAMERA_ZOOM,
	createCamera2D,
	fitBounds,
	panCamera,
	screenToWorld,
	worldToScreen,
	zoomAtCursor,
	zoomAtScreenPoint,
} from "../src/render/camera";
import { createSpatialQuadtree, type SpatialPoint } from "../src/render/quadtree";
import {
	ARC_INSTANCE_STRIDE_BYTES,
	ARC_INSTANCE_STRIDE_FLOATS,
	NODE_INSTANCE_STRIDE_BYTES,
	NODE_INSTANCE_STRIDE_FLOATS,
	packArcInstanceBuffers,
	packNodeInstanceBuffers,
} from "../src/render/topography-buffers";
import { buildSyntheticRevealBundle } from "./fixtures/synthetic-reveal";

function makeRandomPoints(count: number): SpatialPoint[] {
	let state = 0x12345678;
	const next = (): number => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 0x100000000;
	};
	const points: SpatialPoint[] = [];
	for (let index = 0; index < count; index += 1) {
		points.push({ id: index, x: next() * 1000, y: next() * 1000 });
	}
	return points;
}

describe("camera transforms", () => {
	it("round-trips screen and world coordinates", () => {
		const camera = createCamera2D({
			centerX: 12,
			centerY: -7,
			zoom: 2.5,
			viewportWidth: 1440,
			viewportHeight: 900,
		});
		const world = screenToWorld(camera, 321, 654);
		const screen = worldToScreen(camera, world.x, world.y);
		expect(screen.x).toBeCloseTo(321, 6);
		expect(screen.y).toBeCloseTo(654, 6);
		const back = screenToWorld(camera, screen.x, screen.y);
		expect(back.x).toBeCloseTo(world.x, 6);
		expect(back.y).toBeCloseTo(world.y, 6);
	});

	it("clamps zoom and keeps the cursor world point fixed", () => {
		const camera = createCamera2D({
			centerX: 0,
			centerY: 0,
			zoom: 1,
			viewportWidth: 1000,
			viewportHeight: 800,
		});
		const before = screenToWorld(camera, 700, 200);
		const zoomedIn = zoomAtScreenPoint(camera, 3, 700, 200);
		const after = screenToWorld(zoomedIn, 700, 200);
		expect(zoomedIn.zoom).toBeCloseTo(3, 6);
		expect(after.x).toBeCloseTo(before.x, 6);
		expect(after.y).toBeCloseTo(before.y, 6);

		expect(zoomAtScreenPoint(camera, 1000, 500, 400).zoom).toBe(MAX_CAMERA_ZOOM);
		expect(zoomAtScreenPoint(camera, 0.0001, 500, 400).zoom).toBe(MIN_CAMERA_ZOOM);

		const wheelIn = zoomAtCursor(camera, -120, 500, 400);
		expect(wheelIn.zoom).toBeGreaterThan(1);
		const wheelOut = zoomAtCursor(camera, 120, 500, 400);
		expect(wheelOut.zoom).toBeLessThan(1);
	});

	it("fits bounds and pans in screen space", () => {
		const fitted = fitBounds({ minX: 0, minY: 0, maxX: 100, maxY: 100 }, 1000, 500, 20);
		expect(fitted.centerX).toBeCloseTo(50, 6);
		expect(fitted.centerY).toBeCloseTo(50, 6);
		expect(fitted.zoom).toBeCloseTo(4.6, 6);
		const fittedWide = fitBounds(
			{ minX: -10_000, minY: -10_000, maxX: 10_000, maxY: 10_000 },
			1000,
			500,
		);
		expect(fittedWide.zoom).toBe(MIN_CAMERA_ZOOM);
		const fittedTiny = fitBounds({ minX: 0, minY: 0, maxX: 0.0001, maxY: 0.0001 }, 1000, 500);
		expect(fittedTiny.zoom).toBe(MAX_CAMERA_ZOOM);

		const camera = createCamera2D({
			centerX: 100,
			centerY: 50,
			zoom: 2,
			viewportWidth: 1000,
			viewportHeight: 800,
		});
		const panned = panCamera(camera, 100, -40);
		expect(panned.centerX).toBeCloseTo(50, 6);
		expect(panned.centerY).toBeCloseTo(70, 6);
	});
});

describe("spatial quadtree", () => {
	it("matches brute-force nearest and rectangle queries", () => {
		const points = makeRandomPoints(5_000);
		const tree = createSpatialQuadtree(points);
		expect(tree.size).toBe(5_000);

		const nearestBrute = (qx: number, qy: number, maxDist: number): number | null => {
			let bestId: number | null = null;
			let bestDistance = maxDist * maxDist;
			for (const point of points) {
				const dx = point.x - qx;
				const dy = point.y - qy;
				const distanceSq = dx * dx + dy * dy;
				if (distanceSq > maxDist * maxDist) {
					continue;
				}
				if (
					bestId === null ||
					distanceSq < bestDistance ||
					(distanceSq === bestDistance && point.id < bestId)
				) {
					bestId = point.id;
					bestDistance = distanceSq;
				}
			}
			return bestId;
		};
		let state = 0xabcdef01;
		const next = (): number => {
			state = (Math.imul(state, 1103515245) + 12345) >>> 0;
			return state / 0x100000000;
		};
		for (let query = 0; query < 25; query += 1) {
			const qx = next() * 1200 - 100;
			const qy = next() * 1200 - 100;
			const maxDist = query % 3 === 0 ? 25 : Number.POSITIVE_INFINITY;
			const found = tree.pickNearest(qx, qy, maxDist);
			expect(found?.id ?? null).toBe(nearestBrute(qx, qy, maxDist));

			const x0 = next() * 1000;
			const y0 = next() * 1000;
			const x1 = x0 + next() * 200;
			const y1 = y0 + next() * 200;
			const expected = points
				.flatMap((point) =>
					point.x >= Math.min(x0, x1) &&
					point.x <= Math.max(x0, x1) &&
					point.y >= Math.min(y0, y1) &&
					point.y <= Math.max(y0, y1)
						? [point.id]
						: [],
				)
				.toSorted((left, right) => left - right);
			const actual = tree.queryRect(x1, y1, x0, y0).map((point) => point.id);
			expect(actual).toEqual(expected);
		}

		const empty = createSpatialQuadtree([]);
		expect(empty.pickNearest(0, 0)).toBeNull();
		expect(empty.queryRect(-1, -1, 1, 1)).toEqual([]);
	});

	it("keeps nearest and rectangle queries under the 1 ms ceiling", () => {
		const points = makeRandomPoints(5_000);
		const tree = createSpatialQuadtree(points);
		const queries = makeRandomPoints(300);
		// Warmup.
		for (let index = 0; index < 20; index += 1) {
			const query = queries[index];
			if (query !== undefined) {
				tree.pickNearest(query.x, query.y, 60);
				tree.queryRect(query.x, query.y, query.x + 60, query.y + 60);
			}
		}
		const nearestStart = performance.now();
		for (const query of queries) {
			tree.pickNearest(query.x, query.y, 60);
		}
		const nearestElapsed = performance.now() - nearestStart;
		expect(nearestElapsed / queries.length).toBeLessThan(1);

		const rectStart = performance.now();
		for (const query of queries) {
			tree.queryRect(query.x, query.y, query.x + 60, query.y + 60);
		}
		const rectElapsed = performance.now() - rectStart;
		expect(rectElapsed / queries.length).toBeLessThan(1);
	});
});

describe("topography instance buffers", () => {
	it("packs node and arc instance buffers with exact strides", () => {
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 16,
			edgeCount: 80,
			symbolCount: 20,
			crateCount: 4,
			domainCount: 2,
			subsystemCount: 4,
			termCount: 100,
			vaCount: 3,
		});
		const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const nodeBuffers = packNodeInstanceBuffers(parsed, bundle.meta);
		expect(nodeBuffers.strideFloats).toBe(NODE_INSTANCE_STRIDE_FLOATS);
		expect(nodeBuffers.strideBytes).toBe(NODE_INSTANCE_STRIDE_BYTES);
		expect(nodeBuffers.count).toBe(16);
		expect(nodeBuffers.data).toHaveLength(16 * NODE_INSTANCE_STRIDE_FLOATS);
		expect(nodeBuffers.data[0]).toBeCloseTo(parsed.nodeX[0] ?? 0, 5);
		expect(nodeBuffers.data[1]).toBeCloseTo(parsed.nodeY[0] ?? 0, 5);
		expect(nodeBuffers.data[2]).toBeCloseTo(parsed.nodeRadius[0] ?? 0, 5);
		expect(nodeBuffers.data[3]).toBe(bundle.meta.files[0]?.[3]);
		expect(nodeBuffers.data[4]).toBe(bundle.meta.files[0]?.[9]);

		const arcBuffers = packArcInstanceBuffers(parsed, bundle.meta);
		expect(arcBuffers.strideFloats).toBe(ARC_INSTANCE_STRIDE_FLOATS);
		expect(arcBuffers.strideBytes).toBe(ARC_INSTANCE_STRIDE_BYTES);
		expect(arcBuffers.count).toBe(80);
		expect(arcBuffers.data).toHaveLength(80 * ARC_INSTANCE_STRIDE_FLOATS);
		const firstEdge = parsed.rowPtr[0] ?? 0;
		const firstDst = parsed.dstFile[firstEdge] ?? 0;
		expect(arcBuffers.data[0]).toBeCloseTo(parsed.nodeX[0] ?? 0, 5);
		expect(arcBuffers.data[4]).toBeCloseTo(parsed.nodeX[firstDst] ?? 0, 5);
		expect(arcBuffers.data[6]).toBe(parsed.edgeFlags[firstEdge] ?? 0);
		expect(arcBuffers.data[7]).toBe(0);
		expect(arcBuffers.data[8]).toBe(firstDst);
		for (let offset = 0; offset < 9; offset += 1) {
			expect(Number.isFinite(arcBuffers.data[offset] ?? 0)).toBe(true);
		}

		const prodCount = bundle.meta.meta.prod_file_count;
		const prodArcs = packArcInstanceBuffers(parsed, bundle.meta, {
			includeTests: false,
		});
		expect(prodArcs.count).toBeGreaterThan(0);
		expect(prodArcs.count).toBeLessThanOrEqual(arcBuffers.count);
		for (let index = 0; index < prodArcs.count; index += 1) {
			const offset = index * ARC_INSTANCE_STRIDE_FLOATS;
			expect(prodArcs.data[offset + 7]).toBeLessThan(prodCount);
			expect(prodArcs.data[8]).toBeLessThan(prodCount);
		}
	});

	it("packs 50,000 arcs under the 25 ms ceiling", () => {
		const bundle = buildSyntheticRevealBundle();
		const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const nodeBuffers = packNodeInstanceBuffers(parsed, bundle.meta);
		expect(nodeBuffers.count).toBe(5_000);
		expect(nodeBuffers.data).toHaveLength(5_000 * NODE_INSTANCE_STRIDE_FLOATS);
		packArcInstanceBuffers(parsed, bundle.meta);
		const start = performance.now();
		const arcs = packArcInstanceBuffers(parsed, bundle.meta);
		const elapsed = performance.now() - start;
		expect(elapsed).toBeLessThan(25);
		expect(arcs.count).toBeGreaterThan(0);
		expect(arcs.data).toHaveLength(arcs.count * ARC_INSTANCE_STRIDE_FLOATS);
	});
});
