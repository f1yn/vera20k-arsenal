import { describe, expect, it } from "vitest";

import { computeCutPlane } from "../src/engine/cut-plane";
import { projectFrontier } from "../src/engine/projection";
import { parseVeratop1 } from "../src/engine/veratop-reader";
import {
	DEFAULT_ATLAS_MAX_CHARS,
	buildHarnessAtlasPacket,
	type AtlasPacketOutput,
} from "../src/export/atlas-packet";
import type { FrontierSpec, NodeSelection, RevealMetaFile } from "../src/shared/contracts";
import { createWorkerMessageHandler } from "../src/worker/reveal.worker";
import { buildSyntheticRevealBundle } from "./fixtures/synthetic-reveal";

interface PacketFixture {
	readonly meta: RevealMetaFile;
	readonly parsed: ReturnType<typeof parseVeratop1>;
	readonly partitions: readonly NodeSelection[];
}

function buildPacketFixture(): PacketFixture {
	const bundle = buildSyntheticRevealBundle({
		nodeCount: 60,
		edgeCount: 420,
		symbolCount: 80,
		crateCount: 4,
		domainCount: 2,
		subsystemCount: 4,
		termCount: 100,
		vaCount: 12,
	});
	const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
	const partitions: NodeSelection[] = [
		{ label: "S1", nodeIds: [{ level: 2, id: 0, c2Lens: "crates" }] },
		{ label: "S2", nodeIds: [{ level: 2, id: 1, c2Lens: "crates" }] },
	];
	return { meta: bundle.meta, parsed, partitions };
}

function assertAnchorsValid(markdown: string, meta: RevealMetaFile): void {
	const paths = new Set(meta.files.map((record) => record[0]));
	const matches = Array.from(markdown.matchAll(/([A-Za-z0-9_./-]+\.rs):(\d+)/g));
	expect(matches.length).toBeGreaterThan(0);
	for (const match of matches) {
		const relPath = match[1];
		const line = Number(match[2]);
		expect(relPath).toBeDefined();
		if (relPath !== undefined) {
			expect(paths.has(relPath), `unindexed anchor ${relPath}`).toBe(true);
		}
		expect(Number.isInteger(line)).toBe(true);
		expect(line).toBeGreaterThan(0);
	}
}

describe("Harness Atlas Packet formatter", () => {
	it("emits deterministic grounded packets with all contract sections", () => {
		const { meta, parsed, partitions } = buildPacketFixture();
		const input = {
			meta,
			parsed,
			scope: { kind: "cutplane" as const, nodeIds: [], label: "Packet Test" },
			partitions,
			maxChars: DEFAULT_ATLAS_MAX_CHARS,
			title: "Test Atlas Packet",
			c2Lens: "crates" as const,
		};
		const first = buildHarnessAtlasPacket(input);
		const second = buildHarnessAtlasPacket(input);
		expect(first).toEqual(second);
		expect(first.stats.chars).toBe(first.markdown.length);
		expect(first.stats.maxChars).toBe(DEFAULT_ATLAS_MAX_CHARS);
		expect(first.stats.commit_sha).toBe(meta.meta.commit_sha);
		expect(first.stats.total_files).toBe(meta.meta.total_file_count);
		expect(first.markdown.length).toBeLessThanOrEqual(DEFAULT_ATLAS_MAX_CHARS);

		expect(first.markdown).toContain("# Test Atlas Packet");
		expect(first.markdown).not.toContain("- commit_sha:");
		expect(first.markdown).not.toContain("- branch:");
		expect(first.markdown).not.toContain("- node_count:");
		expect(first.markdown).not.toContain("- edge_count:");
		expect(first.markdown).not.toContain("- max_chars:");
		expect(first.markdown).toContain("## Section 1 — Focused Topography");
		expect(first.markdown).toContain("## Section 2 — Coupling Surface (What & Why)");
		expect(first.markdown).toContain("### Ingress Table");
		expect(first.markdown).toContain("### Egress Table");
		expect(first.markdown).toContain("#### Foundation Vocabulary");
		expect(first.markdown).toContain("#### Stateful Coupling");
		expect(first.markdown).toContain("### Pairwise Coupling Matrix");
		expect(first.markdown).toContain("## Section 3 — Guard Invariants & Risks (Where)");
		expect(first.markdown).toContain("## Section 4 — Ranked Reading Order");
		expect(first.markdown).toContain("LAYER_RULES");
		expect(first.markdown).toContain("CLIENT_LAYERS");
		expect(first.markdown).toContain("HOT_PARALLEL_ECS_MODULES");
		expect(first.markdown).toContain("COLD_FRAME_ORCHESTRATORS");
		expect(first.markdown).toContain("POOL_ENTRY_PINS");
		expect(first.markdown).toContain("sim-scale");
		expect(first.markdown).toContain("Monoliths");
		expect(first.markdown).toContain("gamemd.exe VAs");

		expect(first.mermaid.startsWith("flowchart LR")).toBe(true);
		expect(first.markdown).toContain("```mermaid");
		expect(first.markdown).toContain(first.mermaid);
		expect(first.mermaid).not.toMatch(/<[^>]+>/);
		expect(first.mermaid.toLowerCase()).not.toContain("<br");

		expect(first.markdown).toContain("| S1 | S2 |");
		assertAnchorsValid(first.markdown, meta);

		const positional = buildHarnessAtlasPacket(parsed, meta, {
			scope: input.scope,
			partitions,
			maxChars: input.maxChars,
			title: input.title,
		});
		expect(positional).toEqual(first);
	});

	it("enforces maxChars by truncating lowest-ranked rows with (+K more) footers", () => {
		const { meta, parsed, partitions } = buildPacketFixture();
		const full = buildHarnessAtlasPacket({
			meta,
			parsed,
			partitions,
			maxChars: DEFAULT_ATLAS_MAX_CHARS,
			title: "Oversized Packet",
		});
		expect(full.markdown.length).toBeGreaterThan(2_000);
		const maxChars = 2_600;
		const bounded = buildHarnessAtlasPacket({
			meta,
			parsed,
			partitions,
			maxChars,
			title: "Oversized Packet",
		});
		expect(bounded.markdown.length).toBeLessThanOrEqual(maxChars);
		expect(bounded.stats.chars).toBe(bounded.markdown.length);
		expect(bounded.stats.maxChars).toBe(maxChars);
		expect(bounded.stats.truncated).toBe(true);
		expect(bounded.markdown).toMatch(/\(\+\d+ more\)/);
		expect(bounded.mermaid).toBe(full.mermaid);
		expect(
			buildHarnessAtlasPacket({
				meta,
				parsed,
				partitions,
				maxChars,
				title: "Oversized Packet",
			}),
		).toEqual(bounded);
	});

	it("keeps Mermaid labels quoted and free of raw HTML tags", () => {
		const { meta, parsed, partitions } = buildPacketFixture();
		const specialMeta: RevealMetaFile = {
			...meta,
			crates: meta.crates.map((crate, index) =>
				index === 0 ? { ...crate, package: 'crate <script> "0" & Co' } : crate,
			),
		};
		const packet = buildHarnessAtlasPacket({
			meta: specialMeta,
			parsed,
			partitions,
			scope: { kind: "cutplane", nodeIds: [], label: "Special" },
			maxChars: DEFAULT_ATLAS_MAX_CHARS,
		});
		expect(packet.mermaid).not.toMatch(/<[^>]+>/);
		expect(packet.mermaid).toContain("#lt;script#gt;");
		expect(packet.mermaid).toContain("#quot;0#quot;");
		expect(packet.mermaid).toContain('["');
		expect(packet.markdown).not.toContain("<script>");
		assertAnchorsValid(packet.markdown, specialMeta);
	});

	it("supports projected-first Mermaid topography and Worker BUILD_ATLAS_PACKET", () => {
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 24,
			edgeCount: 160,
			symbolCount: 40,
			crateCount: 4,
			domainCount: 2,
			subsystemCount: 2,
			termCount: 100,
			vaCount: 4,
		});
		const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const frontier: FrontierSpec = {
			c2Lens: "crates",
			expandedC1: [1],
			expandedC2: [1],
			includeTests: true,
		};
		const projected = projectFrontier(parsed, bundle.meta, frontier, {
			unwrapFacades: false,
			minEdgeWeight: 1,
		});
		const packet = buildHarnessAtlasPacket({
			meta: bundle.meta,
			parsed,
			projected,
			scope: { kind: "frontier", nodeIds: [], label: "Frontier" },
			maxChars: DEFAULT_ATLAS_MAX_CHARS,
		});
		expect(packet.mermaid.startsWith("flowchart LR")).toBe(true);
		expect(packet.mermaid).toContain('["');
		expect(packet.mermaid).not.toMatch(/<[^>]+>/);
		assertAnchorsValid(packet.markdown, bundle.meta);

		const handler = createWorkerMessageHandler();
		const init = handler({
			id: 1,
			type: "INIT_BUNDLE",
			meta: bundle.meta,
			graphBuf: bundle.graphBuf,
			bm25Buf: bundle.bm25Buf,
		});
		expect(init.response.ok).toBe(true);
		const projectedResp = handler({
			id: 2,
			type: "PROJECT_FRONTIER",
			frontier,
			options: { unwrapFacades: false, minEdgeWeight: 1 },
		});
		expect(projectedResp.response.ok).toBe(true);
		const result = handler({
			id: 3,
			type: "BUILD_ATLAS_PACKET",
			scope: { kind: "frontier", nodeIds: [], label: "Worker Packet" },
			maxTokens: 12_000,
		});
		expect(result.response.ok).toBe(true);
		if (result.response.ok) {
			const workerPacket = result.response.result as AtlasPacketOutput;
			expect(workerPacket.markdown.length).toBeLessThanOrEqual(12_000);
			expect(workerPacket.mermaid).toContain("flowchart LR");
			expect(workerPacket.stats.commit_sha).toBe(bundle.meta.meta.commit_sha);
		}
	});

	it("builds a multi-partition matrix directly from cut-plane results", () => {
		const { meta, parsed, partitions } = buildPacketFixture();
		const cutPlane = computeCutPlane(parsed, meta, partitions, {
			unwrapFacades: false,
			includeTests: true,
		});
		const packet = buildHarnessAtlasPacket({
			meta,
			parsed,
			partitions,
			cutPlaneResult: cutPlane,
			maxChars: DEFAULT_ATLAS_MAX_CHARS,
		});
		expect(packet.markdown).toContain("### Pairwise Coupling Matrix");
		expect(packet.markdown).toContain("| S1 | S2 |");
		expect(packet.mermaid).toContain("-->|");
		expect(packet.stats.truncated).toBe(false);
	});
});
