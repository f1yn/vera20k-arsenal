import { describe, expect, it } from "vitest";

import type { ProjectedGraph } from "../src/engine/projection";
import { projectFrontier } from "../src/engine/projection";
import { parseVeratop1 } from "../src/engine/veratop-reader";
import { exportSubgraphToMermaid } from "../src/export/mermaid-exporter";
import { exportSubgraphToSvg } from "../src/export/svg-exporter";
import type { FrontierSpec, RevealMetaFile } from "../src/shared/contracts";
import type { LaidOutSubgraph } from "../src/worker/elk-layout";
import { clearElkLayoutCache, computeElkSubgraphLayout } from "../src/worker/elk-layout";
import { buildSyntheticRevealBundle } from "./fixtures/synthetic-reveal";

interface ExporterFixture {
	readonly meta: RevealMetaFile;
	readonly projected: ProjectedGraph;
	readonly layout: LaidOutSubgraph;
}

async function buildExporterFixture(): Promise<ExporterFixture> {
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
	const layout = await computeElkSubgraphLayout(projected, bundle.meta, {
		direction: "LR",
		showC4Ports: true,
		c2Lens: "crates",
		parsedGraph: graph,
	});
	return { meta: bundle.meta, projected, layout };
}

function edgeWeightLabel(edge: LaidOutSubgraph["edges"][number]): string {
	return `${edge.rawEdgeCount} files · ${edge.uniqueSymbolCount} syms`;
}

describe("SVG subgraph exporter", () => {
	it("emits well-formed deterministic dark-slate SVG from exact layout geometry", async () => {
		const { meta, layout } = await buildExporterFixture();
		const svg = exportSubgraphToSvg(layout, meta);
		expect(svg.startsWith("<svg ")).toBe(true);
		expect(svg.endsWith("</svg>")).toBe(true);
		expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
		expect(svg).toContain('fill="#070b18"');
		expect(svg).toContain(`data-direction="${layout.direction}"`);
		expect(svg.match(/data-node-key=/g)?.length ?? 0).toBe(layout.nodes.length);
		expect(svg.match(/data-edge-id=/g)?.length ?? 0).toBe(layout.edges.length);
		expect(svg.match(/<polyline /g)?.length ?? 0).toBe(layout.edges.length);
		expect(svg.match(/data-port-id=/g)?.length ?? 0).toBe(layout.ports.length);

		const firstEdge = layout.edges[0];
		expect(firstEdge).toBeDefined();
		if (firstEdge !== undefined) {
			const points = firstEdge.points
				.map((point) => `${point.x === 0 ? 0 : point.x},${point.y === 0 ? 0 : point.y}`)
				.join(" ");
			expect(svg).toContain(`points="${points}"`);
			expect(svg).toContain(edgeWeightLabel(firstEdge));
			expect(svg).toContain(`data-edge-id="${firstEdge.id}"`);
		}
		for (const edge of layout.edges) {
			expect(svg).toContain(edgeWeightLabel(edge));
		}
		for (const node of layout.nodes) {
			expect(svg).toContain(`data-node-key="${node.key}"`);
		}

		expect(exportSubgraphToSvg(layout, meta)).toBe(svg);
		expect(exportSubgraphToSvg(layout)).toBe(exportSubgraphToSvg(layout, null));
		expect(exportSubgraphToSvg(layout, { meta })).toBe(svg);
	});

	it("escapes XML-special and control-facing characters in labels", async () => {
		const { meta, layout } = await buildExporterFixture();
		const specialLabel = 'Foo()::Bar/Baz <script> "q" & \n next';
		const mutated: LaidOutSubgraph = {
			...layout,
			nodes: layout.nodes.map((node, index) =>
				index === 0 ? { ...node, label: specialLabel } : node,
			),
			edges: layout.edges.map((edge, index) =>
				index === 0 ? { ...edge, rawEdgeCount: 12, uniqueSymbolCount: 5 } : edge,
			),
			ports: layout.ports.map((port, index) =>
				index === 0 ? { ...port, name: 'sym<&>"' } : port,
			),
		};
		const svg = exportSubgraphToSvg(mutated, meta);
		expect(svg).toContain("Foo()::Bar/Baz &lt;script&gt; &quot;q&quot; &amp;");
		expect(svg).not.toContain("<script>");
		expect(svg).toContain("sym&lt;&amp;&gt;&quot;");
		expect(svg).toContain("12 files · 5 syms");
		expect(exportSubgraphToSvg(mutated, meta)).toBe(svg);
	});
});

describe("Mermaid subgraph exporter", () => {
	it("emits valid quoted flowchart syntax with nested containers and edge weights", async () => {
		const { meta, layout } = await buildExporterFixture();
		const mermaid = exportSubgraphToMermaid(layout, meta);
		const lines = mermaid.trimEnd().split("\n");
		expect(lines[0]).toBe("flowchart LR");
		expect(mermaid).not.toMatch(/<[^>]+>/);
		expect(mermaid.toLowerCase()).not.toContain("<br");
		expect(mermaid.endsWith("\n")).toBe(true);

		const compoundNodes = layout.nodes.filter((node) => node.isCompound);
		const subgraphLines = lines.filter((line) => line.trim().startsWith("subgraph "));
		const endLines = lines.filter((line) => line.trim() === "end");
		expect(subgraphLines).toHaveLength(compoundNodes.length);
		expect(endLines).toHaveLength(compoundNodes.length);
		for (const line of subgraphLines) {
			expect(line.trim()).toMatch(/^subgraph\s+[A-Za-z0-9_]+\[".*"\]$/);
		}

		const leafNodes = layout.nodes.filter((node) => !node.isCompound);
		for (const node of leafNodes) {
			const escaped = node.label
				.replace(/"/g, "#quot;")
				.replace(/</g, "#lt;")
				.replace(/>/g, "#gt;");
			expect(mermaid).toContain(`["${escaped}"]`);
		}
		const slashNode = leafNodes.find((node) => node.label.includes("/"));
		expect(slashNode).toBeDefined();
		if (slashNode !== undefined) {
			expect(mermaid).toContain(`["${slashNode.label}"]`);
		}

		const edgeLines = lines.filter((line) => line.includes("-->"));
		expect(edgeLines).toHaveLength(layout.edges.length);
		for (const edge of layout.edges) {
			expect(mermaid).toContain(`-->|"${edgeWeightLabel(edge)}"|`);
		}

		expect(exportSubgraphToMermaid(layout, meta)).toBe(mermaid);
		expect(exportSubgraphToMermaid(layout)).toBe(exportSubgraphToMermaid(layout, null));
		expect(exportSubgraphToMermaid(layout, { meta })).toBe(mermaid);
	});

	it("quotes special characters, avoids HTML tags, and honors TB direction", async () => {
		const { meta, layout } = await buildExporterFixture();
		const specialLabel = 'Foo()::Bar/Baz <script> "q" & \n next';
		const mutated: LaidOutSubgraph = {
			...layout,
			direction: "TB",
			nodes: layout.nodes.map((node, index) =>
				index === 0 ? { ...node, label: specialLabel } : node,
			),
			edges: layout.edges.map((edge, index) =>
				index === 0 ? { ...edge, rawEdgeCount: 12, uniqueSymbolCount: 5 } : edge,
			),
		};
		const mermaid = exportSubgraphToMermaid(mutated, meta);
		expect(mermaid.startsWith("flowchart TB\n")).toBe(true);
		expect(mermaid).not.toMatch(/<[^>]+>/);
		expect(mermaid).not.toContain("<br");
		expect(mermaid).toContain("Foo()::Bar/Baz #lt;script#gt;");
		expect(mermaid).toContain("#quot;q#quot;");
		expect(mermaid).toContain('-->|"12 files · 5 syms"|');
		expect(mermaid).not.toContain('"q"');
		expect(exportSubgraphToMermaid(mutated, meta)).toBe(mermaid);
		expect(exportSubgraphToSvg(mutated, meta)).toContain('data-direction="TB"');
	});

	it("accepts the projected-first overload deterministically", async () => {
		const { meta, projected, layout } = await buildExporterFixture();
		expect(exportSubgraphToSvg(projected, layout, meta)).toBe(
			exportSubgraphToSvg(layout, meta),
		);
		expect(exportSubgraphToMermaid(projected, layout, meta)).toBe(
			exportSubgraphToMermaid(layout, meta),
		);
	});
});
