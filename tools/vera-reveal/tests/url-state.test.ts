import { describe, expect, it } from "vitest";

import {
	MAX_PLAIN_QUERY_LENGTH,
	compressUrlPayload,
	createDefaultUrlState,
	decodeUrlState,
	decompressUrlPayload,
	encodeUrlState,
	hydrateUrlState,
	type SerializedUrlState,
} from "../src/client/state/url-state";
import type {
	CompactFileRecord,
	CrateEntry,
	DomainEntry,
	RevealMetaFile,
	SubsystemEntry,
} from "../src/shared/contracts";

const COMMIT_SHA = "2f76869300000000000000000000000000000000";

function fileRecord(
	relPath: string,
	crateId: number,
	subsystemId: number,
	domainId: number,
	guardFlags = 0,
): CompactFileRecord {
	return [relPath, crateId, subsystemId, domainId, -1, 120, 0, 0, 0, guardFlags, 0, 0, [], []];
}

function createMeta(): RevealMetaFile {
	const domains: DomainEntry[] = [
		{
			id: 0,
			key: "simulation",
			label: "Simulation",
			stratum_min: 0,
			stratum_max: 5,
			prod_sloc: 120,
			file_count: 2,
		},
		{
			id: 1,
			key: "render",
			label: "Render",
			stratum_min: 1,
			stratum_max: 4,
			prod_sloc: 120,
			file_count: 1,
		},
		{
			id: 2,
			key: "foundation",
			label: "Foundation",
			stratum_min: 0,
			stratum_max: 1,
			prod_sloc: 120,
			file_count: 1,
		},
	];
	const crates: CrateEntry[] = [
		{
			id: 0,
			package: "vera20k-sim",
			dir: "crates/sim",
			domain_id: 0,
			stratum: 2,
			is_core: true,
			files: 2,
			prod_sloc: 120,
			test_sloc: 0,
			unsafe_blocks: 0,
			unwraps: 0,
			deps: [],
			rdeps: [],
			transitive_rdeps: 0,
		},
		{
			id: 1,
			package: "vera20k-render",
			dir: "crates/render",
			domain_id: 1,
			stratum: 1,
			is_core: false,
			files: 1,
			prod_sloc: 120,
			test_sloc: 0,
			unsafe_blocks: 0,
			unwraps: 0,
			deps: [0],
			rdeps: [],
			transitive_rdeps: 1,
		},
		{
			id: 2,
			package: "vera20k-util",
			dir: "crates/util",
			domain_id: 2,
			stratum: 0,
			is_core: false,
			files: 1,
			prod_sloc: 120,
			test_sloc: 0,
			unsafe_blocks: 0,
			unwraps: 0,
			deps: [],
			rdeps: [0, 1],
			transitive_rdeps: 2,
		},
	];
	const subsystems: SubsystemEntry[] = [
		{
			id: 0,
			name: "sim/combat",
			title: "Combat",
			domain_id: 0,
			files: 2,
			prod_sloc: 120,
			test_sloc: 0,
		},
		{
			id: 1,
			name: "render/gpu",
			title: "GPU",
			domain_id: 1,
			files: 1,
			prod_sloc: 120,
			test_sloc: 0,
		},
		{
			id: 2,
			name: "util/math",
			title: "Math",
			domain_id: 2,
			files: 1,
			prod_sloc: 120,
			test_sloc: 0,
		},
	];
	const files: CompactFileRecord[] = [
		fileRecord("src/sim/combat.rs", 0, 0, 0),
		fileRecord("src/render/gpu.rs", 1, 1, 1),
		fileRecord("src/util/math.rs", 2, 2, 2),
		fileRecord("tests/sim_test.rs", 0, 0, 0, 1),
	];
	return {
		schema_version: 1,
		meta: {
			commit_sha: COMMIT_SHA,
			branch: "feature/vera-reveal",
			generated_utc: "2026-01-01T00:00:00Z",
			domain_count: domains.length,
			crate_count: crates.length,
			subsystem_count: subsystems.length,
			prod_file_count: 3,
			test_file_count: 1,
			total_file_count: files.length,
			edge_count: 0,
			pub_symbol_count: 0,
			va_count: 0,
			resolution_rate: 1,
		},
		domains,
		crates,
		subsystems,
		client_layers: [],
		layer_rules: {},
		docs: [],
		files,
	};
}

function fullUrlState(): SerializedUrlState {
	return {
		view: "topography",
		lens: "subs",
		tab: "paths",
		expandedC1: ["simulation", "render"],
		expandedC2: ["sim/combat", "render/gpu"],
		selected: "c3:src/render/gpu.rs",
		query: "sim & gpu = 中文",
		unwrapFacades: true,
		includeTests: true,
		layout: "stress",
		groupMode: "clusters",
		direction: "TB",
		density: "spacious",
		routing: "polyline",
		cutPartitions: [["c1:render", "c3:src/render/gpu.rs"], ["c2:crates:vera20k-sim"]],
		prBlastRadius: {
			tier: "MEDIUM",
			score: 33,
			files: ["src/render/gpu.rs"],
			downstreamCrates: ["vera20k-util"],
			scope: "files",
		},
		sha: "2f768693",
	};
}

describe("semantic-key URL state codec", () => {
	it("round-trips every view, frontier, selection, layout, cut-plane, and PR-BR field", async () => {
		const state = fullUrlState();
		const encoded = await encodeUrlState(state);
		expect(encoded.startsWith("?")).toBe(true);
		expect(encoded).toContain("sel=c3:src/render/gpu.rs");
		expect(encoded).toContain("layout=stress");
		expect(encoded).toContain("group=clusters");
		expect(encoded).toContain("br=MEDIUM.33");
		expect(encoded).toContain("sha=2f768693");
		expect(encoded).not.toMatch(/(?:^|[?&])(?:id|fileId|crateId)=\d+/);

		const decoded = await decodeUrlState(encoded);
		expect(decoded).toEqual(state);
	});

	it("hydrates semantic keys to dense IDs and detects provenance mismatch", async () => {
		const meta = createMeta();
		const decoded = await decodeUrlState(await encodeUrlState(fullUrlState()));
		const hydrated = hydrateUrlState(decoded, meta);
		expect(hydrated.c2Lens).toBe("subsystems");
		expect(hydrated.expandedC1).toEqual([0, 1]);
		expect(hydrated.expandedC2).toEqual([0, 1]);
		expect(hydrated.selected).toEqual({ level: 3, id: 1 });
		expect(hydrated.cutPartitions).toEqual([
			{
				label: "S1",
				nodeIds: [
					{ level: 1, id: 1 },
					{ level: 3, id: 1 },
				],
			},
			{
				label: "S2",
				nodeIds: [{ level: 2, id: 0, c2Lens: "crates" }],
			},
		]);
		expect(hydrated.prBlastRadius).toEqual({
			tier: "MEDIUM",
			score: 33,
			filePaths: ["src/render/gpu.rs"],
			fileIds: [1],
			downstreamCrates: ["vera20k-util"],
			downstreamCrateIds: [2],
			scope: "files",
		});
		expect(hydrated.sha).toBe("2f768693");
		expect(hydrated.shaMismatch).toBe(false);
		expect(hydrated.missingTargets).toEqual([]);

		const mismatched = hydrateUrlState({ ...decoded, sha: "deadbeef" }, meta);
		expect(mismatched.shaMismatch).toBe(true);
	});

	it("is immune to permuted meta.files and reassigned meta.crates / domains / subsystems order", async () => {
		const meta = createMeta();
		const decoded = await decodeUrlState(await encodeUrlState(fullUrlState()));
		const baseline = hydrateUrlState(decoded, meta);
		const baselineSelectedPath =
			baseline.selected !== null && baseline.selected.level === 3
				? meta.files[baseline.selected.id]?.[0]
				: undefined;
		expect(baselineSelectedPath).toBe("src/render/gpu.rs");

		// Simulate a new commit reshuffling dense tables while semantic keys stay identical.
		const permutedDomains = meta.domains
			.toReversed()
			.map((entry, index) => ({ ...entry, id: index }));
		const permutedCrates = meta.crates
			.toReversed()
			.map((entry, index) => ({ ...entry, id: index }));
		const permutedSubsystems = meta.subsystems
			.toReversed()
			.map((entry, index) => ({ ...entry, id: index }));
		const permutedMeta: RevealMetaFile = {
			...meta,
			domains: permutedDomains,
			crates: permutedCrates,
			subsystems: permutedSubsystems,
			files: meta.files.toReversed(),
		};

		const shifted = hydrateUrlState(decoded, permutedMeta);
		expect(shifted.missingTargets).toEqual([]);
		expect(shifted.selected).not.toBeNull();
		if (shifted.selected !== null && shifted.selected.level === 3) {
			expect(shifted.selected.id).not.toBe(baseline.selected?.id);
			expect(permutedMeta.files[shifted.selected.id]?.[0]).toBe(baselineSelectedPath ?? "");
		}
		const shiftedDomainKeys = shifted.expandedC1.map(
			(id) => permutedMeta.domains.find((entry) => entry.id === id)?.key ?? "",
		);
		expect(shiftedDomainKeys).toEqual(["simulation", "render"]);
		const shiftedSubsystemNames = shifted.expandedC2.map(
			(id) => permutedMeta.subsystems.find((entry) => entry.id === id)?.name ?? "",
		);
		expect(shiftedSubsystemNames).toEqual(["sim/combat", "render/gpu"]);
		expect(
			shifted.cutPartitions[1]?.nodeIds.map((ref) =>
				ref.level === 2
					? permutedMeta.crates.find(
							(entry) => entry.id === ref.id && ref.c2Lens === "crates",
						)?.package
					: null,
			),
		).toEqual(["vera20k-sim"]);
		expect(
			shifted.prBlastRadius?.downstreamCrateIds.map(
				(id) => permutedMeta.crates.find((entry) => entry.id === id)?.package,
			),
		).toEqual(["vera20k-util"]);
		expect(shifted.prBlastRadius?.fileIds.map((id) => permutedMeta.files[id]?.[0])).toEqual([
			"src/render/gpu.rs",
		]);
	});

	it("drops deleted or renamed targets cleanly with BM25 recovery stems", async () => {
		const meta = createMeta();
		const state: SerializedUrlState = {
			...createDefaultUrlState(),
			expandedC1: ["simulation", "ghost-domain"],
			expandedC2: ["ghost-crate"],
			selected: "c3:src/render/gpu_memory.rs",
			cutPartitions: [["c3:src/render/gone.rs", "c3:src/sim/combat.rs"]],
			prBlastRadius: {
				tier: "LOW",
				score: 5,
				files: ["src/render/gone.rs", "src/util/math.rs"],
				downstreamCrates: ["no-such-crate", "vera20k-util"],
				scope: "blast",
			},
			sha: "deadbeef",
		};
		const decoded = await decodeUrlState(await encodeUrlState(state));
		const hydrated = hydrateUrlState(decoded, meta);

		expect(hydrated.selected).toBeNull();
		expect(hydrated.expandedC1).toEqual([0]);
		expect(hydrated.expandedC2).toEqual([]);
		expect(hydrated.cutPartitions[0]?.nodeIds).toEqual([{ level: 3, id: 0 }]);
		expect(hydrated.prBlastRadius?.filePaths).toEqual(["src/util/math.rs"]);
		expect(hydrated.prBlastRadius?.downstreamCrates).toEqual(["vera20k-util"]);
		expect(hydrated.shaMismatch).toBe(true);

		const missingSelection = hydrated.missingTargets.find((t) => t.kind === "selection");
		expect(missingSelection).toEqual({
			kind: "selection",
			raw: "src/render/gpu_memory.rs",
			stem: "gpu_memory",
		});
		expect(hydrated.missingTargets.map((t) => t.kind).toSorted()).toEqual([
			"c1",
			"c2",
			"cutplane",
			"pr-crate",
			"pr-file",
			"selection",
		]);
		for (const target of hydrated.missingTargets) {
			expect(target.stem.length).toBeGreaterThan(0);
		}
	});

	it("sanitizes invalid enum and numeric params silently to canonical defaults", async () => {
		const decoded = await decodeUrlState(
			"?v=bogus&lens=nope&tab=zzz&layout=radialx&group=nope&dir=XX&density=huge&routing=curvy&unwrap=yes&tests=0&br=MEDIUM.bad&sha=not-a-sha",
		);
		expect(decoded).toEqual(createDefaultUrlState());
	});

	it("round-trips deflate-raw compression and overflows long queries into #z=", async () => {
		const payload = JSON.stringify({
			text: "世界".repeat(120),
			files: Array.from({ length: 80 }, (_, index) => `src/indexed/file_${index}.rs`),
		});
		const compressed = await compressUrlPayload(payload);
		expect(compressed).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(compressed).not.toMatch(/[+/=]/);
		expect(await decompressUrlPayload(compressed)).toBe(payload);

		const longState: SerializedUrlState = {
			...createDefaultUrlState(),
			expandedC1: Array.from({ length: 80 }, (_, index) => `domain-${index}`),
			query: "q".repeat(MAX_PLAIN_QUERY_LENGTH + 20),
		};
		const encoded = await encodeUrlState(longState);
		expect(encoded.startsWith("#z=")).toBe(true);
		expect(await decodeUrlState(encoded)).toEqual(longState);
		expect(await decodeUrlState("#z=AAAA")).toEqual(createDefaultUrlState());
		expect(await encodeUrlState(createDefaultUrlState())).toBe("");
	});
});
