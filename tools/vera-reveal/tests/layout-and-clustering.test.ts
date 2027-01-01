import { describe, expect, it } from "vitest";

import type { ProjectedGraph, ProjectedNode } from "../src/engine/projection";
import { projectFrontier } from "../src/engine/projection";
import { parseVeratop1 } from "../src/engine/veratop-reader";
import {
	NodeGuardFlags,
	type CompactFileRecord,
	type CrateEntry,
	type DomainEntry,
	type ElkLayoutAlgorithm,
	type FrontierSpec,
	type NodeSelection,
	type RevealMetaFile,
	type SubsystemEntry,
} from "../src/shared/contracts";
import {
	assignCutPlaneSwimlanes,
	assignSeamRoleGroups,
	computeLouvainClusters,
} from "../src/worker/clustering";
import {
	clearElkLayoutCache,
	computeElkSubgraphLayout,
	computeProjectedHash,
	getElkLayoutCacheSize,
	type LaidOutNode,
} from "../src/worker/elk-layout";
import { buildSyntheticRevealBundle } from "./fixtures/synthetic-reveal";

interface FileSpec {
	readonly relPath: string;
	readonly crateId: number;
	readonly guardFlags?: number;
}

interface CrateSpec {
	readonly package: string;
	readonly domainId: number;
	readonly stratum: number;
	readonly isCore: boolean;
}

function makeMeta(files: readonly FileSpec[], crates: readonly CrateSpec[]): RevealMetaFile {
	const domainCount = Math.max(1, ...crates.map((crate) => crate.domainId + 1));
	const domains: DomainEntry[] = Array.from({ length: domainCount }, (_, id) => ({
		id,
		key: `domain-${id}`,
		label: `Domain ${id}`,
		stratum_min: 0,
		stratum_max: 5,
		prod_sloc: 100,
		file_count: files.length,
	}));
	const crateEntries: CrateEntry[] = crates.map((crate, id) => ({
		id,
		package: crate.package,
		dir: `crates/${crate.package}`,
		domain_id: crate.domainId,
		stratum: crate.stratum,
		is_core: crate.isCore,
		files: 1,
		prod_sloc: 100,
		test_sloc: 0,
		unsafe_blocks: 0,
		unwraps: 0,
		deps: [],
		rdeps: [],
		transitive_rdeps: 0,
	}));
	const subsystems: SubsystemEntry[] = crates.map((crate, id) => ({
		id,
		name: `sub-${id}`,
		title: `Subsystem ${id}`,
		domain_id: crate.domainId,
		files: 1,
		prod_sloc: 100,
		test_sloc: 0,
	}));
	const records: CompactFileRecord[] = files.map((file) => {
		const crate = crates[file.crateId];
		const domainId = crate?.domainId ?? 0;
		return [
			file.relPath,
			file.crateId,
			file.crateId,
			domainId,
			-1,
			100,
			0,
			0,
			0,
			file.guardFlags ?? 0,
			0,
			0,
			[],
			[],
		];
	});
	return {
		schema_version: 1,
		meta: {
			commit_sha: "0123456789abcdef0123456789abcdef01234567",
			branch: "test",
			generated_utc: "2026-01-01T00:00:00Z",
			domain_count: domains.length,
			crate_count: crateEntries.length,
			subsystem_count: subsystems.length,
			prod_file_count: records.length,
			test_file_count: 0,
			total_file_count: records.length,
			edge_count: 0,
			pub_symbol_count: 0,
			va_count: 0,
			resolution_rate: 1,
		},
		domains,
		crates: crateEntries,
		subsystems,
		client_layers: [],
		layer_rules: {},
		docs: [],
		files: records,
	};
}

function fileNodes(count: number): ProjectedNode[] {
	return Array.from({ length: count }, (_, id) => ({
		key: `c3:${id}`,
		level: 3 as const,
		id,
		childCount: 1,
	}));
}

function edge(src: number, dst: number, rawEdgeCount: number, uniqueSymbolCount = 0) {
	return {
		srcKey: `c3:${src}`,
		dstKey: `c3:${dst}`,
		src,
		dst,
		rawEdgeCount,
		flags: 0,
		uniqueSymbolCount,
		topSymbolIds: [],
	};
}

function makeProjected(
	nodes: readonly ProjectedNode[],
	edges: ProjectedGraph["edges"],
): ProjectedGraph {
	return {
		nodes,
		edges,
		nodeCount: nodes.length,
		edgeCount: edges.length,
		activeNodeLimit: nodes.length,
		unwrapFacades: false,
	};
}

async function buildAlgorithmFixture(): Promise<{
	readonly meta: RevealMetaFile;
	readonly projected: ProjectedGraph;
}> {
	const bundle = buildSyntheticRevealBundle({
		nodeCount: 16,
		edgeCount: 80,
		symbolCount: 24,
		crateCount: 3,
		domainCount: 2,
		subsystemCount: 2,
		termCount: 50,
		vaCount: 0,
	});
	const graph = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
	const frontier: FrontierSpec = {
		c2Lens: "crates",
		expandedC1: [0],
		expandedC2: [0, 1],
		includeTests: true,
	};
	const projected = projectFrontier(graph, bundle.meta, frontier, {
		unwrapFacades: false,
		minEdgeWeight: 1,
	});
	return { meta: bundle.meta, projected };
}

function expectFiniteNodes(nodes: readonly LaidOutNode[]): void {
	expect(nodes.length).toBeGreaterThan(0);
	for (const node of nodes) {
		expect(Number.isFinite(node.x)).toBe(true);
		expect(Number.isFinite(node.y)).toBe(true);
		expect(Number.isFinite(node.width)).toBe(true);
		expect(Number.isFinite(node.height)).toBe(true);
		expect(node.width).toBeGreaterThan(0);
		expect(node.height).toBeGreaterThan(0);
	}
}

describe("pluggable ELK layout strategies", () => {
	it("produces deterministic non-NaN geometry across all 5 algorithms", async () => {
		const { meta, projected } = await buildAlgorithmFixture();
		const algorithms: readonly ElkLayoutAlgorithm[] = [
			"layered",
			"stress",
			"radial",
			"force",
			"compact",
		];
		for (const algorithm of algorithms) {
			clearElkLayoutCache();
			const layout = await computeElkSubgraphLayout(projected, meta, {
				direction: "LR",
				showC4Ports: false,
				c2Lens: "crates",
				algorithm,
				groupMode: "hierarchy",
				density: "standard",
			});
			expect(layout.algorithm).toBe(algorithm);
			expect(layout.edgeRouting).toBe(algorithm === "layered" ? "ORTHOGONAL" : "POLYLINE");
			expectFiniteNodes(layout.nodes);
			expect(layout.edgeCount).toBe(projected.edgeCount);
			expect(Number.isFinite(layout.width)).toBe(true);
			expect(Number.isFinite(layout.height)).toBe(true);
			expect(layout.width).toBeGreaterThan(0);
			expect(layout.height).toBeGreaterThan(0);
			for (const edgeOut of layout.edges) {
				expect(edgeOut.points.length).toBeGreaterThanOrEqual(2);
				for (const point of edgeOut.points) {
					expect(Number.isFinite(point.x)).toBe(true);
					expect(Number.isFinite(point.y)).toBe(true);
				}
			}
			const again = await computeElkSubgraphLayout(projected, meta, {
				direction: "LR",
				showC4Ports: false,
				c2Lens: "crates",
				algorithm,
				groupMode: "hierarchy",
				density: "standard",
			});
			expect(again).toBe(layout);
		}
	});

	it("preserves C4 boundary ports on non-layered strategies", async () => {
		const { meta, projected } = await buildAlgorithmFixture();
		for (const algorithm of ["stress", "radial", "force", "compact"] as const) {
			clearElkLayoutCache();
			const layout = await computeElkSubgraphLayout(projected, meta, {
				direction: "LR",
				showC4Ports: true,
				c2Lens: "crates",
				algorithm,
				groupMode: "hierarchy",
				density: "standard",
			});
			expect(layout.portCount).toBeGreaterThan(0);
			for (const port of layout.ports) {
				expect(Number.isFinite(port.x)).toBe(true);
				expect(Number.isFinite(port.y)).toBe(true);
			}
		}
	});

	it("isolates algorithm, group, density, and cut-partition cache keys", async () => {
		clearElkLayoutCache();
		const { meta, projected } = await buildAlgorithmFixture();
		const base = {
			direction: "LR" as const,
			showC4Ports: false,
			c2Lens: "crates" as const,
			algorithm: "layered" as const,
			groupMode: "hierarchy" as const,
			density: "standard" as const,
		};
		const layered = await computeElkSubgraphLayout(projected, meta, base);
		const layeredAgain = await computeElkSubgraphLayout(projected, meta, base);
		expect(layeredAgain).toBe(layered);

		const stress = await computeElkSubgraphLayout(projected, meta, {
			...base,
			algorithm: "stress",
		});
		expect(stress).not.toBe(layered);
		expect(stress.algorithm).toBe("stress");

		const clustered = await computeElkSubgraphLayout(projected, meta, {
			...base,
			groupMode: "clusters",
		});
		expect(clustered).not.toBe(layered);
		expect(clustered.groupMode).toBe("clusters");
		expect(clustered.nodes.some((node) => node.key.startsWith("cluster:"))).toBe(true);

		const compact = await computeElkSubgraphLayout(projected, meta, {
			...base,
			density: "compact",
		});
		expect(compact).not.toBe(layered);
		expect(compact.density).toBe("compact");
		expect(getElkLayoutCacheSize()).toBe(4);

		const partitionsA: readonly NodeSelection[] = [
			{ label: "S1", nodeIds: [{ level: 3, id: 0 }] },
		];
		const partitionsB: readonly NodeSelection[] = [
			{ label: "S1", nodeIds: [{ level: 3, id: 1 }] },
		];
		const cutA = await computeElkSubgraphLayout(projected, meta, {
			...base,
			groupMode: "cutplane",
			cutPartitions: partitionsA,
		});
		const cutB = await computeElkSubgraphLayout(projected, meta, {
			...base,
			groupMode: "cutplane",
			cutPartitions: partitionsB,
		});
		expect(cutA).not.toBe(cutB);
		expect(cutA.nodes.some((node) => node.key === "swimlane:s1")).toBe(true);
	});
});

describe("virtual clustering strategies", () => {
	const clusterMeta = makeMeta(
		[
			{ relPath: "src/alpha/a.rs", crateId: 0 },
			{ relPath: "src/alpha/b.rs", crateId: 0 },
			{ relPath: "src/alpha/c.rs", crateId: 0 },
			{ relPath: "src/beta/d.rs", crateId: 1 },
			{ relPath: "src/beta/e.rs", crateId: 1 },
			{ relPath: "src/beta/f.rs", crateId: 1 },
		],
		[
			{ package: "alpha", domainId: 0, stratum: 2, isCore: true },
			{ package: "beta", domainId: 0, stratum: 1, isCore: false },
		],
	);
	const islandProjected = makeProjected(fileNodes(6), [
		edge(0, 1, 5, 2),
		edge(1, 2, 5, 2),
		edge(2, 0, 5, 2),
		edge(3, 4, 5, 2),
		edge(4, 5, 5, 2),
		edge(5, 3, 5, 2),
		edge(2, 3, 1, 0),
	]);

	it("separates a planted two-island graph with a weak bridge via deterministic Louvain", () => {
		const first = computeLouvainClusters(islandProjected, {
			meta: clusterMeta,
			c2Lens: "crates",
		});
		const second = computeLouvainClusters(islandProjected, {
			meta: clusterMeta,
			c2Lens: "crates",
		});
		expect(first.containers).toHaveLength(2);
		expect(first.containers.map((container) => container.key)).toEqual([
			"cluster:0",
			"cluster:1",
		]);
		const clusterOf = (key: string): string | undefined => first.nodeToContainer.get(key);
		expect(clusterOf("c3:0")).toBe(clusterOf("c3:1"));
		expect(clusterOf("c3:1")).toBe(clusterOf("c3:2"));
		expect(clusterOf("c3:3")).toBe(clusterOf("c3:4"));
		expect(clusterOf("c3:4")).toBe(clusterOf("c3:5"));
		expect(clusterOf("c3:0")).not.toBe(clusterOf("c3:3"));
		expect(first.containers[0]?.label).toBe("alpha · 3 files");
		expect(first.containers[1]?.label).toBe("beta · 3 files");
		expect(second).toEqual(first);
		expect(first.mode).toBe("clusters");
	});

	it("assigns cut-plane swimlanes and preserves crossing edges in ELK layout", async () => {
		const partitions: readonly NodeSelection[] = [
			{
				label: "S1",
				nodeIds: [
					{ level: 3, id: 0 },
					{ level: 3, id: 1 },
				],
			},
			{ label: "S2", nodeIds: [{ level: 2, id: 1, c2Lens: "crates" }] },
		];
		const assignment = assignCutPlaneSwimlanes(
			islandProjected,
			partitions,
			"crates",
			clusterMeta,
		);
		expect(assignment.mode).toBe("cutplane");
		expect(assignment.containers.map((container) => container.key)).toEqual([
			"swimlane:s1",
			"swimlane:s2",
			"swimlane:ext",
		]);
		expect(assignment.nodeToContainer.get("c3:0")).toBe("swimlane:s1");
		expect(assignment.nodeToContainer.get("c3:1")).toBe("swimlane:s1");
		expect(assignment.nodeToContainer.get("c3:3")).toBe("swimlane:s2");
		expect(assignment.nodeToContainer.get("c3:4")).toBe("swimlane:s2");
		expect(assignment.nodeToContainer.get("c3:5")).toBe("swimlane:s2");
		expect(assignment.nodeToContainer.get("c3:2")).toBe("swimlane:ext");

		clearElkLayoutCache();
		const layout = await computeElkSubgraphLayout(islandProjected, clusterMeta, {
			direction: "LR",
			showC4Ports: false,
			c2Lens: "crates",
			algorithm: "layered",
			groupMode: "cutplane",
			density: "compact",
			cutPartitions: partitions,
		});
		const byKey = new Map(layout.nodes.map((node) => [node.key, node]));
		for (const key of ["swimlane:s1", "swimlane:s2", "swimlane:ext"]) {
			const container = byKey.get(key);
			expect(container?.isCompound).toBe(true);
			expect(container?.virtualKind).toBe("swimlane");
			expect(container?.parentKey).toBeNull();
		}
		expect(byKey.get("c3:0")?.parentKey).toBe("swimlane:s1");
		expect(byKey.get("c3:3")?.parentKey).toBe("swimlane:s2");
		expect(byKey.get("c3:2")?.parentKey).toBe("swimlane:ext");
		expect(layout.edgeCount).toBe(islandProjected.edgeCount);
		const crossing = layout.edges.find(
			(edgeOut) =>
				(edgeOut.srcKey === "c3:2" && edgeOut.dstKey === "c3:3") ||
				(edgeOut.srcKey === "c3:0" && edgeOut.dstKey === "c3:3"),
		);
		expect(crossing).toBeDefined();
	});

	it("classifies seam bands into ingress, boundary, core, and foundation", async () => {
		const seamMeta = makeMeta(
			[
				{ relPath: "src/app/entry.rs", crateId: 2 },
				{
					relPath: "src/app/trait_api.rs",
					crateId: 2,
					guardFlags: NodeGuardFlags.EXPOSES_PUB_TRAIT,
				},
				{ relPath: "src/core/sim.rs", crateId: 0 },
				{ relPath: "src/foundation/math.rs", crateId: 1 },
			],
			[
				{ package: "vera20k-core", domainId: 0, stratum: 2, isCore: true },
				{ package: "vera20k-math", domainId: 1, stratum: 0, isCore: false },
				{ package: "vera20k-app", domainId: 1, stratum: 1, isCore: false },
			],
		);
		const seamProjected = makeProjected(fileNodes(4), [
			edge(0, 2, 1, 1),
			edge(0, 3, 1, 1),
			edge(0, 1, 1, 0),
			edge(2, 3, 1, 1),
		]);
		const assignment = assignSeamRoleGroups(seamProjected, seamMeta, null);
		expect(assignment.mode).toBe("seam");
		expect(assignment.containers.map((container) => container.key)).toEqual([
			"seam:ingress",
			"seam:boundary",
			"seam:core",
			"seam:foundation",
		]);
		expect(assignment.nodeToContainer.get("c3:0")).toBe("seam:ingress");
		expect(assignment.nodeToContainer.get("c3:1")).toBe("seam:boundary");
		expect(assignment.nodeToContainer.get("c3:2")).toBe("seam:core");
		expect(assignment.nodeToContainer.get("c3:3")).toBe("seam:foundation");

		clearElkLayoutCache();
		const layout = await computeElkSubgraphLayout(seamProjected, seamMeta, {
			direction: "LR",
			showC4Ports: false,
			c2Lens: "crates",
			algorithm: "layered",
			groupMode: "seam",
		});
		const byKey = new Map(layout.nodes.map((node) => [node.key, node]));
		expect(byKey.get("seam:ingress")?.virtualKind).toBe("seam");
		expect(byKey.get("c3:0")?.parentKey).toBe("seam:ingress");
		expect(byKey.get("c3:1")?.parentKey).toBe("seam:boundary");
		expect(byKey.get("c3:2")?.parentKey).toBe("seam:core");
		expect(byKey.get("c3:3")?.parentKey).toBe("seam:foundation");
		expect(layout.edgeCount).toBe(seamProjected.edgeCount);
	});

	it("hashes projected graphs deterministically for radial cache keys", () => {
		const hash = computeProjectedHash(islandProjected, "crates");
		expect(hash).toMatch(/^[0-9a-f]{16}$/);
		expect(computeProjectedHash(islandProjected, "subsystems")).not.toBe(hash);
	});
});
