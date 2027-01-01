import { describe, expect, it } from "vitest";

import { computeCutPlane } from "../src/engine/cut-plane";
import { applyDiffOverlay, traceWhyPaths } from "../src/engine/path-tracer";
import { projectFrontier, sliceNeighborhood } from "../src/engine/projection";
import { computeSalienceField, parseSearchQuery } from "../src/engine/salience";
import { parseVerabm25 } from "../src/engine/verabm25-reader";
import { parseVeratop1 } from "../src/engine/veratop-reader";
import type {
	CompactFileRecord,
	FrontierSpec,
	NodeSelection,
	RevealMetaFile,
} from "../src/shared/contracts";
import { buildSyntheticRevealBundle } from "./fixtures/synthetic-reveal";

function visKey(record: CompactFileRecord, fileId: number, frontier: FrontierSpec): string {
	const expandedC1 = new Set(frontier.expandedC1);
	const expandedC2 = new Set(frontier.expandedC2);
	const domainId = record[3];
	if (!expandedC1.has(domainId)) {
		return `c1:${domainId}`;
	}
	const containerId = frontier.c2Lens === "crates" ? record[1] : record[2];
	if (!expandedC2.has(containerId)) {
		return `c2:${frontier.c2Lens}:${containerId}`;
	}
	return `c3:${fileId}`;
}

function expectedBundles(
	meta: RevealMetaFile,
	frontier: FrontierSpec,
	unwrap: boolean,
	parsed: ReturnType<typeof parseVeratop1>,
): Map<string, { count: number; flags: number }> {
	const activeLimit = frontier.includeTests
		? Math.min(meta.files.length, parsed.nodeCount)
		: Math.min(meta.meta.prod_file_count, parsed.nodeCount);
	const rowPtr = unwrap ? parsed.unwrappedRowPtr : parsed.rowPtr;
	const dstFile = unwrap ? parsed.unwrappedDstFile : parsed.dstFile;
	const edgeFlags = unwrap ? parsed.unwrappedEdgeFlags : parsed.edgeFlags;
	const bundles = new Map<string, { count: number; flags: number }>();
	for (let src = 0; src < activeLimit; src += 1) {
		const srcRecord = meta.files[src];
		if (srcRecord === undefined) {
			continue;
		}
		const srcKey = visKey(srcRecord, src, frontier);
		const start = rowPtr[src] ?? 0;
		const end = rowPtr[src + 1] ?? start;
		for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
			const dst = dstFile[edgeIndex] ?? 0;
			if (dst >= activeLimit) {
				continue;
			}
			const dstRecord = meta.files[dst];
			if (dstRecord === undefined) {
				continue;
			}
			const dstKey = visKey(dstRecord, dst, frontier);
			if (srcKey === dstKey) {
				continue;
			}
			const key = `${srcKey}->${dstKey}`;
			const existing = bundles.get(key);
			if (existing === undefined) {
				bundles.set(key, { count: 1, flags: edgeFlags[edgeIndex] ?? 0 });
			} else {
				existing.count += 1;
				existing.flags |= edgeFlags[edgeIndex] ?? 0;
			}
		}
	}
	return bundles;
}

describe("frontier projection and neighborhood slicing", () => {
	it("conserves every raw edge and flag bit across mixed C1/C2/C3 frontiers", () => {
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 24,
			edgeCount: 120,
			symbolCount: 30,
			crateCount: 4,
			domainCount: 2,
			subsystemCount: 4,
			termCount: 100,
			vaCount: 4,
		});
		const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const frontiers: FrontierSpec[] = [
			{ c2Lens: "crates", expandedC1: [], expandedC2: [], includeTests: true },
			{ c2Lens: "crates", expandedC1: [0], expandedC2: [], includeTests: true },
			{ c2Lens: "crates", expandedC1: [0, 1], expandedC2: [0, 1, 2], includeTests: true },
			{ c2Lens: "crates", expandedC1: [0, 1], expandedC2: [0, 1, 2, 3], includeTests: false },
			{
				c2Lens: "subsystems",
				expandedC1: [0, 1],
				expandedC2: [0, 1, 2, 3],
				includeTests: true,
			},
		];
		for (const frontier of frontiers) {
			for (const unwrap of [false, true]) {
				const projected = projectFrontier(parsed, bundle.meta, frontier, {
					unwrapFacades: unwrap,
					minEdgeWeight: 1,
				});
				const expected = expectedBundles(bundle.meta, frontier, unwrap, parsed);
				expect(projected.edges).toHaveLength(expected.size);
				let totalRaw = 0;
				for (const edge of projected.edges) {
					const key = `${edge.srcKey}->${edge.dstKey}`;
					const expectedBundle = expected.get(key);
					expect(expectedBundle).toBeDefined();
					if (expectedBundle !== undefined) {
						expect(edge.rawEdgeCount).toBe(expectedBundle.count);
						expect(edge.flags).toBe(expectedBundle.flags);
						totalRaw += edge.rawEdgeCount;
					}
				}
				const expectedTotal = Array.from(expected.values()).reduce(
					(sum, value) => sum + value.count,
					0,
				);
				expect(totalRaw).toBe(expectedTotal);
				const keys = projected.nodes.map((node) => node.key);
				expect(new Set(keys).size).toBe(keys.length);
				const again = projectFrontier(parsed, bundle.meta, frontier, {
					unwrapFacades: unwrap,
					minEdgeWeight: 1,
				});
				expect(again.nodes).toEqual(projected.nodes);
				expect(again.edges).toEqual(projected.edges);
			}
		}
	});

	it("slices neighborhoods with signed distances and prod-only gating", () => {
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 24,
			edgeCount: 120,
			symbolCount: 30,
			crateCount: 4,
			domainCount: 2,
			subsystemCount: 4,
			termCount: 100,
			vaCount: 4,
		});
		const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const prodCount = bundle.meta.meta.prod_file_count;
		const slice = sliceNeighborhood(parsed, [0], {
			up: 1,
			down: 1,
			includeTests: false,
			prodFileCount: prodCount,
		});
		expect(slice.seedFileIds).toEqual([0]);
		expect(slice.distances.get(0)).toBe(0);
		for (const node of slice.nodes) {
			expect(node).toBeLessThan(prodCount);
			const distance = slice.distances.get(node) ?? 0;
			expect(distance).toBeGreaterThanOrEqual(-1);
			expect(distance).toBeLessThanOrEqual(1);
		}
		const nodeSet = new Set(slice.nodes);
		for (const edge of slice.edges) {
			expect(nodeSet.has(edge.srcFileId)).toBe(true);
			expect(nodeSet.has(edge.dstFileId)).toBe(true);
			expect(edge.srcFileId).toBeLessThan(prodCount);
			expect(edge.dstFileId).toBeLessThan(prodCount);
		}

		const fullFrontier: FrontierSpec = {
			c2Lens: "crates",
			expandedC1: [0, 1],
			expandedC2: [0, 1, 2, 3],
			isolatedNodeIds: [{ level: 3, id: 0 }],
			hopRadius: { up: 1, down: 1 },
			includeTests: false,
		};
		const isolated = projectFrontier(parsed, bundle.meta, fullFrontier, {
			unwrapFacades: false,
			minEdgeWeight: 1,
		});
		expect(isolated.nodes.some((node) => node.key === "c3:0")).toBe(true);
		const isolatedKeys = new Set(isolated.nodes.map((node) => node.key));
		for (const edge of isolated.edges) {
			expect(isolatedKeys.has(edge.srcKey)).toBe(true);
			expect(isolatedKeys.has(edge.dstKey)).toBe(true);
		}
	});
});

describe("cut-plane operator", () => {
	it("computes multi-partition matrices, leak ranking, and virtual pruning", () => {
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 24,
			edgeCount: 200,
			symbolCount: 40,
			crateCount: 4,
			domainCount: 2,
			subsystemCount: 4,
			termCount: 100,
			vaCount: 4,
		});
		const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const partitions: NodeSelection[] = [
			{ label: "c0", nodeIds: [{ level: 2, id: 0, c2Lens: "crates" }] },
			{ label: "c1", nodeIds: [{ level: 2, id: 1, c2Lens: "crates" }] },
			{ label: "c2", nodeIds: [{ level: 2, id: 2, c2Lens: "crates" }] },
		];
		const result = computeCutPlane(parsed, bundle.meta, partitions, {
			unwrapFacades: false,
			includeTests: false,
		});
		expect(result.partitionCount).toBe(3);
		expect(result.matrix).toHaveLength(4);
		for (const row of result.matrix) {
			expect(row).toHaveLength(4);
		}
		const ingressFromMatrix =
			(result.matrix[0]?.[1]?.fileCrossings ?? 0) +
			(result.matrix[0]?.[2]?.fileCrossings ?? 0) +
			(result.matrix[0]?.[3]?.fileCrossings ?? 0);
		expect(result.ingress.fileCrossings).toBe(ingressFromMatrix);
		const egressFromMatrix =
			(result.matrix[1]?.[0]?.fileCrossings ?? 0) +
			(result.matrix[2]?.[0]?.fileCrossings ?? 0) +
			(result.matrix[3]?.[0]?.fileCrossings ?? 0);
		expect(result.egress.fileCrossings).toBe(egressFromMatrix);
		expect(result.surfaceWidth.ingressFiles).toBeGreaterThan(0);
		expect(result.surfaceWidth.egressCrates).toBeGreaterThanOrEqual(0);
		for (let index = 1; index < result.leakRanking.length; index += 1) {
			const previous = result.leakRanking[index - 1];
			const current = result.leakRanking[index];
			if (previous === undefined || current === undefined) {
				continue;
			}
			expect(previous.leakWeight).toBeGreaterThanOrEqual(current.leakWeight);
			if (previous.leakWeight === current.leakWeight) {
				expect(previous.symbolId).toBeLessThan(current.symbolId);
			}
		}
		const topLeak = result.leakRanking[0];
		if (topLeak !== undefined) {
			const pruned = computeCutPlane(parsed, bundle.meta, partitions, {
				unwrapFacades: false,
				includeTests: false,
				prunedSymbolIds: [topLeak.symbolId],
			});
			const beforeTotal = result.matrix
				.flat()
				.reduce((sum, cell) => sum + cell.fileCrossings, 0);
			const afterTotal = pruned.matrix
				.flat()
				.reduce((sum, cell) => sum + cell.fileCrossings, 0);
			expect(afterTotal).toBeLessThanOrEqual(beforeTotal);
			expect(pruned.surfaceWidth.virtualReductionPct).toBeGreaterThanOrEqual(0);
			expect(pruned.severedEdgeCount).toBeGreaterThanOrEqual(0);
		}
	});

	it("respects production-only mode and single-cut ingress/egress", () => {
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 24,
			edgeCount: 120,
			symbolCount: 30,
			crateCount: 4,
			domainCount: 2,
			subsystemCount: 4,
			termCount: 100,
			vaCount: 4,
		});
		const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const single: NodeSelection[] = [{ nodeIds: [{ level: 1, id: 0 }] }];
		const result = computeCutPlane(parsed, bundle.meta, single, {
			unwrapFacades: false,
			includeTests: false,
		});
		expect(result.ingress.fileCrossings).toBe(result.matrix[0]?.[1]?.fileCrossings);
		expect(result.egress.fileCrossings).toBe(result.matrix[1]?.[0]?.fileCrossings);
		expect(result.egress.foundationFileCrossings + result.egress.statefulFileCrossings).toBe(
			result.egress.fileCrossings,
		);
	});
});

describe("why-path tracer and diff overlay", () => {
	it("traces direct and multi-hop paths with symbol annotations", () => {
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 12,
			edgeCount: 60,
			symbolCount: 20,
			crateCount: 3,
			domainCount: 2,
			subsystemCount: 3,
			termCount: 100,
			vaCount: 3,
		});
		const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const start = parsed.rowPtr[0] ?? 0;
		const firstDst = parsed.dstFile[start] ?? 0;
		const direct = traceWhyPaths(
			parsed,
			bundle.meta,
			{ level: 3, id: 0 },
			{ level: 3, id: firstDst },
			{ maxHops: 6, maxPaths: 8, unwrapFacades: false },
		);
		expect(direct.shortestPaths.length).toBeGreaterThan(0);
		const firstPath = direct.shortestPaths[0];
		expect(firstPath?.fileIds[0]).toBe(0);
		expect(firstPath?.fileIds[firstPath.fileIds.length - 1]).toBe(firstDst);
		expect(firstPath?.hops.length).toBeGreaterThan(0);
		expect(firstPath?.hops[firstPath.hops.length - 1]?.flags).toBe(
			parsed.edgeFlags[start] ?? 0,
		);
		expect(direct.widestPaths.length).toBeGreaterThan(0);
		expect(direct.paths.length).toBeLessThanOrEqual(8);

		const firstHopDst = firstDst;
		const secondStart = parsed.rowPtr[firstHopDst] ?? 0;
		const secondEnd = parsed.rowPtr[firstHopDst + 1] ?? secondStart;
		let secondDst = firstHopDst;
		for (let edgeIndex = secondStart; edgeIndex < secondEnd; edgeIndex += 1) {
			const candidate = parsed.dstFile[edgeIndex] ?? 0;
			if (candidate !== 0 && candidate !== firstHopDst) {
				secondDst = candidate;
				break;
			}
		}
		const multi = traceWhyPaths(
			parsed,
			bundle.meta,
			{ level: 3, id: 0 },
			{ level: 3, id: secondDst },
			{ maxHops: 6, maxPaths: 8, unwrapFacades: false },
		);
		expect(multi.shortestPaths.length).toBeGreaterThan(0);
		for (const path of multi.shortestPaths) {
			expect(path.hops.length).toBe(path.fileIds.length - 1);
			for (const hop of path.hops) {
				expect(hop.dstFileId).toBe(path.fileIds[path.fileIds.indexOf(hop.srcFileId) + 1]);
			}
		}
		const unknown = traceWhyPaths(
			parsed,
			bundle.meta,
			{ level: 3, id: 999 },
			{ level: 3, id: 1 },
			{ maxHops: 6, maxPaths: 8 },
		);
		expect(unknown.shortestPaths).toEqual([]);
		expect(unknown.widestPaths).toEqual([]);
	});

	it("projects a deterministic reverse-CSR diff overlay", () => {
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 24,
			edgeCount: 200,
			symbolCount: 30,
			crateCount: 4,
			domainCount: 2,
			subsystemCount: 4,
			termCount: 100,
			vaCount: 4,
		});
		const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const changedRecord = bundle.meta.files[12];
		const targetRecord = bundle.meta.files[0];
		expect(changedRecord).toBeDefined();
		expect(targetRecord).toBeDefined();
		if (changedRecord === undefined || targetRecord === undefined) {
			return;
		}
		const result = applyDiffOverlay(parsed, bundle.meta, [
			changedRecord[0],
			"src/not-indexed.rs",
		]);
		expect(result.changedFileIds).toEqual([12]);
		expect(result.nodes[0]).toEqual({
			fileId: 12,
			relPath: changedRecord[0],
			role: "changed",
			depth: 0,
		});
		for (let index = 1; index < result.reverseImporterIds.length; index += 1) {
			expect(result.reverseImporterIds[index - 1]).toBeLessThan(
				result.reverseImporterIds[index] ?? 0,
			);
		}
		for (const node of result.nodes) {
			expect(node.depth).toBeGreaterThanOrEqual(0);
			expect(["changed", "reverse-importer", "downstream"]).toContain(node.role);
		}
		const again = applyDiffOverlay(parsed, bundle.meta, [changedRecord[0]]);
		expect(again).toEqual(result);
	});
});

describe("BM25 + structural salience operator", () => {
	it("parses facets and capped identifier tokens", () => {
		const parsed = parseSearchQuery(
			"guard:sim-mut crate:crate-0 EntityStore 0x006F7CE0 one two three four five six seven eight",
		);
		expect(parsed.facets.guard).toBe("sim-mut");
		expect(parsed.facets.crate).toBe("crate-0");
		expect(parsed.terms).toContain("entitystore");
		expect(parsed.terms).toContain("entity");
		expect(parsed.terms).toContain("store");
		expect(parsed.terms).toContain("0x006f7ce0");
		expect(parsed.terms.length).toBeLessThanOrEqual(8);

		const facetsOnly = parseSearchQuery("guard:monolith domain:domain-0 kind:struct has:va");
		expect(facetsOnly.terms).toEqual([]);
		expect(facetsOnly.facets).toEqual({
			domain: "domain-0",
			guard: "monolith",
			hasVa: true,
			kind: "struct",
		});
	});

	it("scores salience deterministically with prod-only gating", () => {
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 24,
			edgeCount: 160,
			symbolCount: 40,
			crateCount: 4,
			domainCount: 2,
			subsystemCount: 4,
			termCount: 100,
			vaCount: 4,
		});
		const parsedGraph = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const parsedBm25 = parseVerabm25(bundle.bm25Buf, bundle.meta.files.length);
		const result = computeSalienceField(parsedBm25, bundle.meta, "sim", false, 5, parsedGraph);
		expect(result.salience).toHaveLength(parsedBm25.nodeCount);
		expect(result.topHits.length).toBeLessThanOrEqual(5);
		const prodCount = bundle.meta.meta.prod_file_count;
		for (let index = 0; index < parsedBm25.nodeCount; index += 1) {
			const value = result.salience[index] ?? 0;
			expect(value).toBeGreaterThanOrEqual(0);
			expect(value).toBeLessThanOrEqual(1);
			if (index >= prodCount) {
				expect(value).toBe(0);
			}
		}
		for (const hit of result.topHits) {
			expect(hit.fileId).toBeLessThan(prodCount);
		}
		for (let index = 1; index < result.topHits.length; index += 1) {
			const previous = result.topHits[index - 1];
			const current = result.topHits[index];
			if (previous === undefined || current === undefined) {
				continue;
			}
			expect(previous.salience).toBeGreaterThanOrEqual(current.salience);
			if (previous.salience === current.salience) {
				expect(previous.fileId).toBeLessThan(current.fileId);
			}
		}
		expect(result.containerSalience.size).toBeGreaterThan(0);

		const second = computeSalienceField(parsedBm25, bundle.meta, "sim", false, 5, parsedGraph);
		expect(Array.from(second.salience)).toEqual(Array.from(result.salience));
		expect(second.topHits).toEqual(result.topHits);

		const monolith = computeSalienceField(
			parsedBm25,
			bundle.meta,
			"guard:monolith",
			false,
			5,
			parsedGraph,
		);
		expect(monolith.topHits.length).toBeGreaterThan(0);
		for (const hit of monolith.topHits) {
			const record = bundle.meta.files[hit.fileId];
			expect(((record?.[9] ?? 0) & (1 << 1)) !== 0).toBe(true);
		}
		const struct = computeSalienceField(
			parsedBm25,
			bundle.meta,
			"kind:struct",
			false,
			5,
			parsedGraph,
		);
		expect(struct.topHits.some((hit) => hit.fileId === 1)).toBe(true);
	});
});

describe("5k/50k operator latency budgets", () => {
	it("keeps Pi_F, salience, and cut-plane within hard ceilings", () => {
		const bundle = buildSyntheticRevealBundle();
		const parsedGraph = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const parsedBm25 = parseVerabm25(bundle.bm25Buf, bundle.meta.files.length);

		const fullFrontier: FrontierSpec = {
			c2Lens: "crates",
			expandedC1: Array.from({ length: 6 }, (_, index) => index),
			expandedC2: Array.from({ length: 80 }, (_, index) => index),
			includeTests: true,
		};
		projectFrontier(parsedGraph, bundle.meta, fullFrontier, {
			unwrapFacades: false,
			minEdgeWeight: 1,
		});
		const projectionStart = performance.now();
		const projected = projectFrontier(parsedGraph, bundle.meta, fullFrontier, {
			unwrapFacades: false,
			minEdgeWeight: 1,
		});
		const projectionElapsed = performance.now() - projectionStart;
		expect(projected.nodeCount).toBe(5_000);
		expect(projectionElapsed).toBeLessThan(5);

		computeSalienceField(parsedBm25, bundle.meta, "sim", false, 20, parsedGraph);
		const salienceStart = performance.now();
		const salience = computeSalienceField(
			parsedBm25,
			bundle.meta,
			"sim",
			false,
			20,
			parsedGraph,
		);
		const salienceElapsed = performance.now() - salienceStart;
		expect(salience.topHits.length).toBeGreaterThan(0);
		expect(salienceElapsed).toBeLessThan(3);

		const partitions: NodeSelection[] = [0, 1, 2, 3].map((id) => ({
			nodeIds: [{ level: 2, id, c2Lens: "crates" }],
		}));
		computeCutPlane(parsedGraph, bundle.meta, partitions, {
			unwrapFacades: false,
			includeTests: false,
		});
		const cutStart = performance.now();
		const cutPlane = computeCutPlane(parsedGraph, bundle.meta, partitions, {
			unwrapFacades: false,
			includeTests: false,
		});
		const cutElapsed = performance.now() - cutStart;
		expect(cutPlane.matrix).toHaveLength(5);
		expect(cutElapsed).toBeLessThan(10);
	});
});
