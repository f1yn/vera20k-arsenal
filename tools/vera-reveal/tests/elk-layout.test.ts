import { describe, expect, it } from "vitest";

import type { ProjectedGraph } from "../src/engine/projection";
import { projectFrontier } from "../src/engine/projection";
import type { ParsedVeratop1 } from "../src/engine/veratop-reader";
import { parseVeratop1 } from "../src/engine/veratop-reader";
import type { FrontierSpec, RevealMetaFile } from "../src/shared/contracts";
import {
	ELK_LRU_CAPACITY,
	MAX_C4_PORTS_PER_NODE,
	MAX_ELK_NODES,
	clearElkLayoutCache,
	computeElkSubgraphLayout,
	computeProjectedHash,
	getElkLayoutCacheSize,
	type LaidOutEdge,
	type LaidOutNode,
	type LaidOutSubgraph,
} from "../src/worker/elk-layout";
import { createWorkerMessageHandler, type WorkerHandlerResult } from "../src/worker/reveal.worker";
import { buildSyntheticRevealBundle } from "./fixtures/synthetic-reveal";

async function expectSuccess<T>(
	result: WorkerHandlerResult | Promise<WorkerHandlerResult>,
): Promise<T> {
	const resolved = await result;
	expect(resolved.response.ok).toBe(true);
	if (!resolved.response.ok) {
		throw new Error(`worker failed: ${resolved.response.error.code}`);
	}
	return resolved.response.result as T;
}

function boxesOverlap(left: LaidOutNode, right: LaidOutNode): boolean {
	const epsilon = 1e-6;
	const overlapX =
		Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
	const overlapY =
		Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
	return overlapX > epsilon && overlapY > epsilon;
}

function expectOrthogonal(edge: LaidOutEdge): void {
	expect(edge.points.length).toBeGreaterThanOrEqual(2);
	for (const point of edge.points) {
		expect(Number.isFinite(point.x)).toBe(true);
		expect(Number.isFinite(point.y)).toBe(true);
	}
	for (let index = 0; index + 1 < edge.points.length; index += 1) {
		const current = edge.points[index];
		const next = edge.points[index + 1];
		if (current === undefined || next === undefined) {
			continue;
		}
		const dx = Math.abs(next.x - current.x);
		const dy = Math.abs(next.y - current.y);
		expect(dx < 0.01 || dy < 0.01).toBe(true);
	}
}

interface MixedFixture {
	readonly meta: RevealMetaFile;
	readonly graph: ParsedVeratop1;
	readonly projected: ProjectedGraph;
	readonly hash: string;
}

function buildMixedFixture(): MixedFixture {
	const bundle = buildSyntheticRevealBundle({
		nodeCount: 24,
		edgeCount: 240,
		symbolCount: 40,
		crateCount: 4,
		domainCount: 2,
		subsystemCount: 2,
		termCount: 100,
		vaCount: 3,
	});
	const graph = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
	const frontier: FrontierSpec = {
		c2Lens: "crates",
		expandedC1: [1],
		expandedC2: [1],
		includeTests: true,
	};
	const projected = projectFrontier(graph, bundle.meta, frontier, {
		unwrapFacades: false,
		minEdgeWeight: 1,
	});
	return {
		meta: bundle.meta,
		graph,
		projected,
		hash: computeProjectedHash(projected, frontier.c2Lens),
	};
}

describe("Worker ELK compound layout", () => {
	it("lays out mixed C1+C2+C3 compound boxes and orthogonal routes deterministically", async () => {
		clearElkLayoutCache();
		const fixture = buildMixedFixture();
		const { projected, meta, graph, hash } = fixture;
		const result = await computeElkSubgraphLayout(projected, meta, {
			direction: "LR",
			showC4Ports: true,
			projectedHash: hash,
			c2Lens: "crates",
			parsedGraph: graph,
		});

		const levels = new Set(result.nodes.map((node) => node.level));
		expect(levels.has(1)).toBe(true);
		expect(levels.has(2)).toBe(true);
		expect(levels.has(3)).toBe(true);

		const c1Leaf = result.nodes.find((node) => node.key === "c1:0");
		const c1Compound = result.nodes.find((node) => node.key === "c1:1");
		const c2Compound = result.nodes.find((node) => node.key === "c2:crates:1");
		const c2Collapsed = result.nodes.find((node) => node.key === "c2:crates:3");
		expect(c1Leaf?.isCompound).toBe(false);
		expect(c1Compound?.isCompound).toBe(true);
		expect(c1Compound?.parentKey).toBeNull();
		expect(c2Compound?.isCompound).toBe(true);
		expect(c2Compound?.parentKey).toBe("c1:1");
		expect(c2Collapsed?.isCompound).toBe(false);
		expect(c2Collapsed?.parentKey).toBe("c1:1");

		for (const node of result.nodes) {
			expect(Number.isFinite(node.x)).toBe(true);
			expect(Number.isFinite(node.y)).toBe(true);
			expect(Number.isFinite(node.width)).toBe(true);
			expect(Number.isFinite(node.height)).toBe(true);
			expect(node.width).toBeGreaterThan(0);
			expect(node.height).toBeGreaterThan(0);
		}
		const byKey = new Map(result.nodes.map((node) => [node.key, node]));
		for (const node of result.nodes) {
			if (node.parentKey === null) {
				continue;
			}
			const parent = byKey.get(node.parentKey);
			expect(parent).toBeDefined();
			if (parent !== undefined) {
				expect(node.x).toBeGreaterThanOrEqual(parent.x - 0.01);
				expect(node.y).toBeGreaterThanOrEqual(parent.y - 0.01);
				expect(node.x + node.width).toBeLessThanOrEqual(parent.x + parent.width + 0.01);
				expect(node.y + node.height).toBeLessThanOrEqual(parent.y + parent.height + 0.01);
			}
		}

		const siblings = new Map<string, LaidOutNode[]>();
		for (const node of result.nodes) {
			const key = node.parentKey ?? "__root__";
			const group = siblings.get(key) ?? [];
			group.push(node);
			siblings.set(key, group);
		}
		for (const group of siblings.values()) {
			for (let i = 0; i < group.length; i += 1) {
				for (let j = i + 1; j < group.length; j += 1) {
					const left = group[i];
					const right = group[j];
					if (left !== undefined && right !== undefined) {
						expect(boxesOverlap(left, right)).toBe(false);
					}
				}
			}
		}

		expect(result.edgeCount).toBe(projected.edgeCount);
		expect(result.edges).toHaveLength(projected.edgeCount);
		for (const edge of result.edges) {
			expect(byKey.has(edge.srcKey)).toBe(true);
			expect(byKey.has(edge.dstKey)).toBe(true);
			expect(edge.label).toBe(`${edge.rawEdgeCount} files · ${edge.uniqueSymbolCount} syms`);
			expectOrthogonal(edge);
		}
		expect(Number.isFinite(result.width)).toBe(true);
		expect(Number.isFinite(result.height)).toBe(true);
		expect(result.width).toBeGreaterThan(0);
		expect(result.height).toBeGreaterThan(0);
		expect(result.truncated).toBe(false);
		expect(result.omittedNodeCount).toBe(0);

		expect(result.portCount).toBeGreaterThan(0);
		for (const port of result.ports) {
			const owner = byKey.get(port.nodeKey);
			expect(owner?.level).toBe(3);
			expect(port.name.startsWith("sym_")).toBe(true);
			expect(port.side === "LEFT" || port.side === "RIGHT").toBe(true);
			expect(Number.isFinite(port.x)).toBe(true);
			expect(Number.isFinite(port.y)).toBe(true);
			if (owner !== undefined) {
				if (port.side === "RIGHT") {
					expect(port.x).toBeGreaterThanOrEqual(owner.x + owner.width - 0.01);
				} else {
					expect(port.x).toBeLessThanOrEqual(owner.x + 0.01);
				}
			}
		}
		for (const node of result.nodes) {
			expect(node.ports.length).toBeLessThanOrEqual(MAX_C4_PORTS_PER_NODE);
		}

		const again = await computeElkSubgraphLayout(projected, meta, {
			direction: "LR",
			showC4Ports: true,
			projectedHash: hash,
			c2Lens: "crates",
			parsedGraph: graph,
		});
		expect(again).toBe(result);
		expect(getElkLayoutCacheSize()).toBe(1);
		expect(ELK_LRU_CAPACITY).toBe(32);
	});

	it("toggles C4 boundary ports and direction under distinct cache keys", async () => {
		clearElkLayoutCache();
		const { projected, meta, graph } = buildMixedFixture();
		const withoutPorts = await computeElkSubgraphLayout(projected, meta, {
			direction: "LR",
			showC4Ports: false,
			c2Lens: "crates",
			parsedGraph: graph,
		});
		expect(withoutPorts.portCount).toBe(0);
		expect(withoutPorts.ports).toHaveLength(0);
		for (const node of withoutPorts.nodes) {
			expect(node.ports).toHaveLength(0);
			expect(node.hiddenPortCount).toBe(0);
			expect(node.overflowLabel).toBeNull();
		}
		const vertical = await computeElkSubgraphLayout(projected, meta, {
			direction: "TB",
			showC4Ports: true,
			c2Lens: "crates",
			parsedGraph: graph,
		});
		expect(vertical.direction).toBe("TB");
		expect(vertical.showC4Ports).toBe(true);
		expect(vertical.portCount).toBeGreaterThan(0);
		expect(vertical).not.toBe(withoutPorts);
		const verticalAgain = await computeElkSubgraphLayout(projected, meta, {
			direction: "TB",
			showC4Ports: true,
			c2Lens: "crates",
			parsedGraph: graph,
		});
		expect(verticalAgain).toBe(vertical);
		expect(getElkLayoutCacheSize()).toBe(2);
		expect(getElkLayoutCacheSize()).toBeLessThanOrEqual(ELK_LRU_CAPACITY);
	});

	it("caps C4 ports per expanded C3 node with an overflow badge", async () => {
		clearElkLayoutCache();
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 12,
			edgeCount: 600,
			symbolCount: 60,
			crateCount: 2,
			domainCount: 1,
			subsystemCount: 2,
			termCount: 100,
			vaCount: 3,
		});
		const graph = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const projected = projectFrontier(
			graph,
			bundle.meta,
			{
				c2Lens: "crates",
				expandedC1: [0],
				expandedC2: [0, 1],
				includeTests: true,
			},
			{ unwrapFacades: false, minEdgeWeight: 1 },
		);
		const layout = await computeElkSubgraphLayout(projected, bundle.meta, {
			direction: "LR",
			showC4Ports: true,
			c2Lens: "crates",
			parsedGraph: graph,
		});
		const saturated = layout.nodes.find(
			(node) =>
				node.level === 3 &&
				node.ports.length === MAX_C4_PORTS_PER_NODE &&
				node.hiddenPortCount > 0,
		);
		expect(saturated).toBeDefined();
		if (saturated !== undefined) {
			expect(saturated.overflowLabel).toBe(`+${saturated.hiddenPortCount} more`);
		}
		for (const node of layout.nodes) {
			expect(node.ports.length).toBeLessThanOrEqual(MAX_C4_PORTS_PER_NODE);
		}
	});

	it("enforces the MAX_ELK_NODES guardrail deterministically", async () => {
		clearElkLayoutCache();
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 520,
			edgeCount: 1_400,
			symbolCount: 100,
			crateCount: 6,
			domainCount: 2,
			subsystemCount: 2,
			termCount: 100,
			vaCount: 3,
		});
		const graph = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const projected = projectFrontier(
			graph,
			bundle.meta,
			{
				c2Lens: "crates",
				expandedC1: [0, 1],
				expandedC2: [0, 1, 2, 3, 4, 5],
				includeTests: true,
			},
			{ unwrapFacades: false, minEdgeWeight: 1 },
		);
		expect(projected.nodeCount).toBe(520);
		expect(projected.nodeCount).toBeGreaterThan(MAX_ELK_NODES);
		const layout = await computeElkSubgraphLayout(projected, bundle.meta, {
			direction: "LR",
			showC4Ports: false,
			c2Lens: "crates",
			parsedGraph: graph,
		});
		expect(layout.truncated).toBe(true);
		expect(layout.omittedNodeCount).toBeGreaterThan(0);
		expect(layout.nodes.length).toBeLessThanOrEqual(MAX_ELK_NODES);
		const keys = new Set(layout.nodes.map((node) => node.key));
		for (const edge of layout.edges) {
			expect(keys.has(edge.srcKey)).toBe(true);
			expect(keys.has(edge.dstKey)).toBe(true);
			expectOrthogonal(edge);
		}
		const again = await computeElkSubgraphLayout(projected, bundle.meta, {
			direction: "LR",
			showC4Ports: false,
			c2Lens: "crates",
			parsedGraph: graph,
		});
		expect(again).toBe(layout);
	});

	it("handles LAYOUT_ELK through the Worker RPC handler", async () => {
		clearElkLayoutCache();
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 24,
			edgeCount: 240,
			symbolCount: 40,
			crateCount: 4,
			domainCount: 2,
			subsystemCount: 2,
			termCount: 100,
			vaCount: 3,
		});
		const handler = createWorkerMessageHandler();
		await expectSuccess<{ initialized: boolean }>(
			handler({
				id: 1,
				type: "INIT_BUNDLE",
				meta: bundle.meta,
				graphBuf: bundle.graphBuf,
				bm25Buf: bundle.bm25Buf,
			}),
		);
		const missing = await handler({
			id: 2,
			type: "LAYOUT_ELK",
			projectedHash: "",
			direction: "LR",
			showC4Ports: true,
		});
		expect(missing.response.ok).toBe(false);
		if (!missing.response.ok) {
			expect(missing.response.error.code).toBe("BRIDGE_UNAVAILABLE");
		}

		const frontier: FrontierSpec = {
			c2Lens: "crates",
			expandedC1: [1],
			expandedC2: [1],
			includeTests: true,
		};
		const projected = await expectSuccess<ProjectedGraph>(
			handler({
				id: 3,
				type: "PROJECT_FRONTIER",
				frontier,
				options: { unwrapFacades: false, minEdgeWeight: 1 },
			}),
		);
		const hash = computeProjectedHash(projected, frontier.c2Lens);
		const layout = await expectSuccess<LaidOutSubgraph>(
			handler({
				id: 4,
				type: "LAYOUT_ELK",
				projectedHash: hash,
				direction: "LR",
				showC4Ports: true,
			}),
		);
		expect(layout.projectedHash).toBe(hash);
		expect(layout.nodes.length).toBeGreaterThan(0);
		expect(layout.edges.length).toBe(projected.edgeCount);
		expect(layout.portCount).toBeGreaterThan(0);
		expect(layout.c2Lens).toBe("crates");
	});
});
