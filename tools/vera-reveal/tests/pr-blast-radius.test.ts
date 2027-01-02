import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { applyDiffOverlay } from "../src/engine/path-tracer";
import {
	buildPrBlastRadiusFrontier,
	parsePrBlastRadius,
	prBlastRadiusToOverlayPayload,
} from "../src/engine/pr-blast-radius";
import { projectFrontier } from "../src/engine/projection";
import { parseVeratop1 } from "../src/engine/veratop-reader";
import type { RevealMetaFile } from "../src/shared/contracts";
import { buildSyntheticRevealBundle } from "./fixtures/synthetic-reveal";

function createFixture() {
	const bundle = buildSyntheticRevealBundle({
		nodeCount: 24,
		edgeCount: 120,
		symbolCount: 40,
		crateCount: 4,
		domainCount: 2,
		subsystemCount: 4,
		termCount: 40,
		vaCount: 4,
	});
	const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
	return { meta: bundle.meta, parsed };
}

describe("PR blast-radius parser and overlay integration", () => {
	it("parses a full VERA20k markdown blast-radius comment and matches exact files", () => {
		const { meta, parsed } = createFixture();
		const file0 = meta.files[0]?.[0] ?? "";
		const file1 = meta.files[1]?.[0] ?? "";
		const crate0 = meta.crates[0]?.package ?? "";
		const crate1 = meta.crates[1]?.package ?? "";
		const crate2 = meta.crates[2]?.package ?? "";
		const sub0 = meta.subsystems[0]?.name ?? "";

		const markdown = [
			"<!-- vera20k-blast-radius -->",
			"### VERA20k Blast Radius & Canon Drift — **HIGH** (score: 68)",
			"",
			"| Metric | Value |",
			"| --- | --- |",
			"| **Files touched** | 3 (`2` prod, `1` test) |",
			`| **Touched crates (2)** | \`${crate0}\`, \`${crate1}\` |`,
			"| **Transitive downstream crates** | **1** |",
			`| **Subsystems (1)** | \`${sub0}\` |`,
			"",
			"#### Top Review Targets",
			"| # | File | Why Inspect First | Anchors |",
			"| --- | --- | --- | --- |",
			`| 1 | \`${file0}\` | high fan-in | \`0x00412340\` |`,
			"| 2 | `crates/nonexistent/src/missing.rs` | deleted file | — |",
			"",
			"<details>",
			"<summary>Public API diff & downstream fan-out</summary>",
			"",
			`- **changed** \`${crate0}\`: \`pub fn step\` (\`${file1}:42\`)`,
			`- **changed** \`${crate0}\`: \`pub fn dup\` (\`${file0}:10\`)`,
			`- **Downstream crates:** \`${crate2}\``,
			"",
			"</details>",
		].join("\n");

		const result = parsePrBlastRadius(markdown, meta, false);
		expect(result.format).toBe("markdown");
		expect(result.tier).toBe("HIGH");
		expect(result.score).toBe(68);
		expect(result.seedSource).toBe("files");
		expect(result.matchedFileIds).toEqual([0, 1]);
		expect(result.unmatchedFilePaths).toEqual(["crates/nonexistent/src/missing.rs"]);
		expect(result.matchedCrateIds).toEqual([0, 1]);
		expect(result.matchedDownstreamCrateIds).toEqual([2]);
		expect(result.matchedSubsystemIds).toEqual([0]);
		expect(result.effectiveSeedPaths).toEqual([file0, file1]);

		const payload = prBlastRadiusToOverlayPayload(result);
		expect(payload.base).toBe("PR-BR:HIGH(68)");
		expect(payload.risk_tier).toBe("HIGH");
		expect(payload.changed_file_ids).toEqual([0, 1]);
		const overlay = applyDiffOverlay(parsed, meta, payload.changed_paths, {
			includeTests: false,
		});
		expect(overlay.changedFileIds).toEqual([0, 1]);
		expect(overlay.nodes.length).toBeGreaterThanOrEqual(2);
	});

	it("falls back to matched crate files on compact LOW/TRIVIAL comments", () => {
		const { meta } = createFixture();
		const crate1 = meta.crates[1]?.package ?? "";
		const compact = [
			"### VERA20k Blast Radius & Canon Drift — **LOW** (score: 12)",
			"",
			`**2 file(s)** (\`2\` prod, \`0\` test · \`+14\` prod SLOC) · **crate(s):** \`${crate1}\` · **0 \`pub\` break(s)** · **0 canon-drift alerts**`,
			"*Advisory only. Review the full diff and required checks.*",
		].join("\n");

		const result = parsePrBlastRadius(compact, meta, false);
		expect(result.format).toBe("markdown");
		expect(result.tier).toBe("LOW");
		expect(result.score).toBe(12);
		expect(result.matchedFileIds).toEqual([]);
		expect(result.matchedCrateIds).toEqual([1]);
		expect(result.seedSource).toBe("crates");
		expect(result.effectiveSeedFileIds.length).toBeGreaterThan(0);
		for (const fileId of result.effectiveSeedFileIds) {
			expect(meta.files[fileId]?.[1]).toBe(1);
		}
	});

	it("falls back to matched subsystem files when neither files nor crates match", () => {
		const { meta } = createFixture();
		const sub0 = meta.subsystems[0]?.name ?? "";
		const md = [
			"### VERA20k Blast Radius & Canon Drift — **MODERATE** (score: 34)",
			`| **Touched crates (1)** | \`missing-crate\` |`,
			`| **Subsystems (1)** | \`${sub0}\` |`,
		].join("\n");

		const result = parsePrBlastRadius(md, meta, false);
		expect(result.format).toBe("markdown");
		expect(result.seedSource).toBe("subsystems");
		expect(result.matchedSubsystemIds).toEqual([0]);
		expect(result.effectiveSeedFileIds.length).toBeGreaterThan(0);
		for (const fileId of result.effectiveSeedFileIds) {
			expect(meta.files[fileId]?.[2]).toBe(0);
		}
	});

	it("parses raw blast-radius.json artifacts cleanly", () => {
		const { meta } = createFixture();
		const file2 = meta.files[2]?.[0] ?? "";
		const file3 = meta.files[3]?.[0] ?? "";
		const crate0 = meta.crates[0]?.package ?? "";
		const crate2 = meta.crates[2]?.package ?? "";
		const sub1 = meta.subsystems[1]?.name ?? "";

		const json = JSON.stringify({
			tier: "critical",
			score: 92,
			touched_crates: [crate0],
			downstream_crates: [crate2],
			touched_subsystems: [sub1],
			top_targets: [{ file: file2, score: 40 }],
			pub_removed: [{ file: file3, line: 19, name: "legacy_fn" }],
		});

		const result = parsePrBlastRadius(json, meta, true);
		expect(result.format).toBe("json");
		expect(result.tier).toBe("CRITICAL");
		expect(result.score).toBe(92);
		expect(result.seedSource).toBe("files");
		expect(result.matchedFileIds).toEqual([2, 3]);
		expect(result.matchedCrateIds).toEqual([0]);
		expect(result.matchedDownstreamCrateIds).toEqual([2]);
		expect(result.matchedSubsystemIds).toEqual([1]);
		expect(prBlastRadiusToOverlayPayload(result).base).toBe("PR-BR:CRITICAL(92)");
	});

	it("normalizes plain pasted Rust paths with prefixes, backslashes, and line numbers", () => {
		const { meta } = createFixture();
		const f0 = meta.files[0]?.[0] ?? "";
		const f1 = meta.files[1]?.[0] ?? "";
		const raw = [
			`./${f0}:123:4`,
			`b/${f1.replaceAll("/", "\\")}:55`,
			`a/${f0}`,
			"notes without paths",
		].join("\n");

		const result = parsePrBlastRadius(raw, meta, true);
		expect(result.format).toBe("paths");
		expect(result.tier).toBeNull();
		expect(result.score).toBeNull();
		expect(result.matchedFileIds).toEqual([0, 1]);
		expect(result.seedSource).toBe("files");
		expect(prBlastRadiusToOverlayPayload(result).base).toBe("PR-BR");
	});

	it("handles empty and unmatched input gracefully", () => {
		const { meta } = createFixture();
		const empty = parsePrBlastRadius("   \n  ", meta, false);
		expect(empty.seedSource).toBe("none");
		expect(empty.effectiveSeedFileIds).toEqual([]);

		const garbage = parsePrBlastRadius("just some random PR comment text", meta, false);
		expect(garbage.format).toBe("paths");
		expect(garbage.seedSource).toBe("none");
		expect(garbage.effectiveSeedFileIds).toEqual([]);
	});

	it("gates Refresh behind local mode and keeps Import PR BR visible in TopBar", () => {
		const topBarPath = path.join(process.cwd(), "src/client/components/TopBar/TopBar.tsx");
		const source = readFileSync(topBarPath, "utf8");
		expect(source).toContain('manifest?.mode === "local"');
		expect(source).toContain('t("topbar.refresh")');
		expect(source).toContain('t("topbar.importPrBr")');
		// Import PR BR must live outside the local-mode conditional branch.
		const localIdx = source.indexOf('manifest?.mode === "local"');
		const localCloseIdx = source.indexOf(") : null}", localIdx);
		const importIdx = source.indexOf('t("topbar.importPrBr")');
		expect(localIdx).toBeGreaterThan(-1);
		expect(localCloseIdx).toBeGreaterThan(localIdx);
		expect(importIdx).toBeGreaterThan(localCloseIdx);
	});

	it("builds a bounded mixed-resolution PR frontier with C2 fan-out and outbound deps", () => {
		const { meta, parsed } = createFixture();
		const targetFile = meta.files[0]?.[0] ?? "";
		const targetCrate = meta.crates[meta.files[0]?.[1] ?? 0]?.package ?? "";
		const downstreamCrate = meta.crates[1]?.package ?? "";

		const markdown = [
			"### VERA20k Blast Radius & Canon Drift — **MEDIUM** (score: 33)",
			`| **Touched crates (1)** | \`${targetCrate}\` |`,
			"| --- | --- |",
			`| 1 | \`${targetFile}\` | prod SLOC change | — |`,
			`- **Downstream crates:** \`${downstreamCrate}\``,
		].join("\n");

		const parsedPr = parsePrBlastRadius(markdown, meta, false);
		const overlay = applyDiffOverlay(parsed, meta, parsedPr.effectiveSeedPaths, {
			includeTests: false,
			unwrapFacades: false,
		});

		const blast = buildPrBlastRadiusFrontier(parsedPr, overlay, meta, parsed, {
			c2Lens: "crates",
			includeTests: false,
			unwrapFacades: false,
			scopeMode: "blast",
		});
		const filesOnly = buildPrBlastRadiusFrontier(parsedPr, overlay, meta, parsed, {
			c2Lens: "crates",
			includeTests: false,
			unwrapFacades: false,
			scopeMode: "files",
		});

		// Must replace stale expansions, keep changed C3 file + collapsed C2 downstream crate.
		expect(blast.frontier.isolatedNodeIds?.some((n) => n.level === 3 && n.id === 0)).toBe(true);
		expect(blast.frontier.isolatedNodeIds?.some((n) => n.level === 2)).toBe(true);
		expect(blast.downstreamContainerKeys.length).toBeGreaterThan(0);

		const projected = projectFrontier(parsed, meta, blast.frontier, {
			unwrapFacades: false,
			minEdgeWeight: 1,
		});
		expect(projected.nodeCount).toBeGreaterThan(1);
		expect(projected.edgeCount).toBeGreaterThan(0);

		// Files-only toggle omits collapsed C2 nodes cleanly.
		expect(filesOnly.frontier.isolatedNodeIds?.every((n) => n.level === 3)).toBe(true);
	});

	it("projects real edges and flags unindexed gpu_memory.rs for the vera20k-render PR comment", () => {
		const metaPath = path.join(process.cwd(), "assets/reveal/reveal-meta.json");
		const graphPath = path.join(process.cwd(), "assets/reveal/reveal-graph.bin");
		if (!existsSync(metaPath) || !existsSync(graphPath)) {
			return;
		}
		const meta = JSON.parse(readFileSync(metaPath, "utf8")) as RevealMetaFile;
		const buf = readFileSync(graphPath);
		const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
		const parsed = parseVeratop1(ab, meta.files.length);

		const realPr = [
			"<!-- vera20k-blast-radius -->",
			"### VERA20k Blast Radius & Canon Drift — **MEDIUM** (score: 33)",
			"",
			"| Metric | Value |",
			"| --- | --- |",
			"| **Touched crates (1)** | `vera20k-render` |",
			"| **Subsystems (1)** | `render` |",
			"",
			"#### Top Review Targets",
			"| # | File | Why Inspect First | Anchors |",
			"| --- | --- | --- | --- |",
			"| 1 | `src/render/gpu_memory.rs` | prod SLOC change | — |",
			"| 2 | `src/render/picture_stream.rs` | +2 prod unwrap/expect | — |",
			"| 3 | `src/render/mod.rs` | prod SLOC change | — |",
			"| 4 | `src/render/gpu.rs` | prod SLOC change | — |",
			"",
			"- **Downstream crates:** `vera20k`, `vera20k-android`, `vera20k-app-frontend`, `vera20k-app-input`, `vera20k-app-leaf`, `vera20k-app-match`, `vera20k-app-menus`, `vera20k-app-online`, `vera20k-app-presentation`, `vera20k-app-services`, `vera20k-app-shell-capture`, `vera20k-app-tactical-capture`, `vera20k-asset-tools`, `vera20k-mappic`",
		].join("\n");

		const parsedPr = parsePrBlastRadius(realPr, meta, false);
		expect(parsedPr.matchedFileIds.length).toBe(3);
		expect(parsedPr.unmatchedFilePaths).toEqual(["src/render/gpu_memory.rs"]);

		const overlay = applyDiffOverlay(parsed, meta, parsedPr.effectiveSeedPaths, {
			includeTests: false,
			unwrapFacades: false,
		});
		const built = buildPrBlastRadiusFrontier(parsedPr, overlay, meta, parsed, {
			c2Lens: "crates",
			includeTests: false,
			unwrapFacades: false,
			scopeMode: "blast",
		});
		const projected = projectFrontier(parsed, meta, built.frontier, {
			unwrapFacades: false,
			minEdgeWeight: 1,
		});

		expect(built.downstreamContainerCount).toBeGreaterThanOrEqual(14);
		expect(projected.nodeCount).toBeGreaterThan(10);
		expect(projected.edgeCount).toBeGreaterThan(0);
	});
});
