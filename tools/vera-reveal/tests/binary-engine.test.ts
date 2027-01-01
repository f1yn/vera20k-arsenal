import { describe, expect, it } from "vitest";

import { lookupVa, parseVeratop1, readSymbolRecord } from "../src/engine/veratop-reader";
import { lookupTermExactAndPrefix, parseVerabm25 } from "../src/engine/verabm25-reader";
import { isRevealError } from "../src/shared/errors";
import { buildSyntheticRevealBundle } from "./fixtures/synthetic-reveal";

function expectRevealError(fn: () => unknown, code: string): void {
	let caught: unknown;
	try {
		fn();
	} catch (error) {
		caught = error;
	}
	expect(isRevealError(caught)).toBe(true);
	if (isRevealError(caught)) {
		expect(caught.code).toBe(code);
	}
}

const SMALL_OPTIONS = {
	nodeCount: 8,
	edgeCount: 10,
	symbolCount: 5,
	crateCount: 2,
	domainCount: 2,
	subsystemCount: 2,
	termCount: 80,
	vaCount: 2,
} as const;

describe("VERATOP1 reader", () => {
	it("round-trips zero-copy graph views, symbols, VAs, and strata", () => {
		const bundle = buildSyntheticRevealBundle(SMALL_OPTIONS);
		expect(bundle.meta.files).toHaveLength(8);
		expect(bundle.meta.meta.prod_file_count + bundle.meta.meta.test_file_count).toBe(8);
		expect(bundle.graphBuf.byteLength % 4).toBe(0);

		const parsed = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		expect(parsed.schemaVersion).toBe(1);
		expect(parsed.nodeCount).toBe(8);
		expect(parsed.edgeCount).toBe(10);
		expect(parsed.unwrappedEdgeCount).toBe(10);
		expect(parsed.symbolCount).toBe(5);
		expect(parsed.vaCount).toBe(2);
		expect(parsed.rowPtr.buffer).toBe(bundle.graphBuf);
		expect(parsed.nodeX.buffer).toBe(bundle.graphBuf);
		expect(parsed.rowPtr[0]).toBe(0);
		expect(parsed.rowPtr[parsed.nodeCount]).toBe(10);
		expect(parsed.revRowPtr[parsed.nodeCount]).toBe(10);
		expect(parsed.dstFile).toHaveLength(10);
		expect(parsed.srcFile).toHaveLength(10);
		for (const destination of parsed.dstFile) {
			expect(destination).toBeLessThan(8);
		}
		for (const source of parsed.srcFile) {
			expect(source).toBeLessThan(8);
		}
		for (const index of parsed.fwdEdgeIdx) {
			expect(index).toBeLessThan(10);
		}
		expect(parsed.unwrappedRowPtr[parsed.nodeCount]).toBe(10);
		expect(parsed.unwrappedRevRowPtr[parsed.nodeCount]).toBe(10);
		expect(parsed.symSliceOff[0]).toBe(0);
		expect(parsed.symSliceOff[parsed.edgeCount]).toBe(parsed.edgeSymIds.length);

		const firstSymbol = readSymbolRecord(parsed, 0);
		expect(firstSymbol.name).toBe("sym_0");
		expect(firstSymbol.signature).toContain("&mut Simulation");
		expect(firstSymbol.fileId).toBe(0);
		expect(firstSymbol.line).toBe(1);
		const lastSymbol = readSymbolRecord(parsed, 4);
		expect(lastSymbol.name).toBe("sym_4");
		expectRevealError(() => readSymbolRecord(parsed, 5), "COUNT_MISMATCH");

		const firstVa = lookupVa(parsed, 0x006f7ce0);
		expect(firstVa).not.toBeNull();
		expect(firstVa?.va).toBe(0x006f7ce0);
		expect(firstVa?.refs).toEqual([{ fileId: 0, line: 1 }]);
		const secondVa = lookupVa(parsed, 0x006f7ce0 + 4);
		expect(secondVa?.refs).toHaveLength(2);
		expect(lookupVa(parsed, 0xdeadbeef)).toBeNull();

		expect(parsed.nodeX[0]).toBeCloseTo(0, 5);
		expect(parsed.nodeX[7]).toBeCloseTo(1, 5);
		expect(parsed.nodeRadius[0]).toBeCloseTo(0.1, 5);
		expect(parsed.nodeStratum[0]).toBe(0);
		expect(parsed.nodeStratum[7]).toBe(7);
	});

	it("fails fast on bad magic, schema, counts, alignment, and truncation", () => {
		const bundle = buildSyntheticRevealBundle(SMALL_OPTIONS);

		const badMagic = bundle.graphBuf.slice(0);
		new Uint8Array(badMagic)[0] = 0;
		expectRevealError(() => parseVeratop1(badMagic), "BAD_MAGIC");

		const badSchema = bundle.graphBuf.slice(0);
		new DataView(badSchema).setUint16(8, 99, true);
		expectRevealError(() => parseVeratop1(badSchema), "SCHEMA_MISMATCH");

		expectRevealError(
			() => parseVeratop1(bundle.graphBuf, bundle.meta.files.length + 1),
			"COUNT_MISMATCH",
		);

		const misaligned = bundle.graphBuf.slice(0);
		new DataView(misaligned).setUint32(32, 65, true);
		expectRevealError(() => parseVeratop1(misaligned), "SCHEMA_MISMATCH");

		expectRevealError(() => parseVeratop1(bundle.graphBuf.slice(0, 32)), "SCHEMA_MISMATCH");
	});
});

describe("VERABM25 reader", () => {
	it("round-trips zero-copy search views and exact/prefix lookups", () => {
		const bundle = buildSyntheticRevealBundle(SMALL_OPTIONS);
		const parsed = parseVerabm25(bundle.bm25Buf, bundle.meta.files.length);
		expect(parsed.schemaVersion).toBe(1);
		expect(parsed.nodeCount).toBe(8);
		expect(parsed.termCount).toBe(80);
		expect(parsed.centrality.buffer).toBe(bundle.bm25Buf);
		expect(parsed.docLengths.buffer).toBe(bundle.bm25Buf);
		expect(parsed.centrality).toHaveLength(32);
		expect(parsed.docLengths).toHaveLength(8);
		expect(parsed.postingsCount).toBeGreaterThan(0);

		const simMatches = lookupTermExactAndPrefix(parsed, "sim");
		const exact = simMatches.find((match) => match.entry.term === "sim");
		expect(exact?.matchWeight).toBe(1);
		const prefixes = simMatches.filter((match) => match.entry.term !== "sim");
		expect(prefixes.length).toBe(32);
		for (const match of prefixes) {
			expect(match.matchWeight).toBe(0.65);
			expect(match.entry.term.startsWith("sim")).toBe(true);
		}

		const exactSim0 = lookupTermExactAndPrefix(parsed, "SIM0");
		expect(exactSim0[0]?.entry.term).toBe("sim0");
		expect(exactSim0[0]?.matchWeight).toBe(1);

		const alph = lookupTermExactAndPrefix(parsed, "alph");
		expect(alph.map((match) => match.entry.term)).toEqual(["alpha", "alphabet"]);
		expect(alph.every((match) => match.matchWeight === 0.65)).toBe(true);

		const capped = lookupTermExactAndPrefix(parsed, "term_", 100);
		expect(capped).toHaveLength(32);
		expect(lookupTermExactAndPrefix(parsed, "zzzz")).toEqual([]);
	});

	it("fails fast on bad magic, schema, and node count mismatch", () => {
		const bundle = buildSyntheticRevealBundle(SMALL_OPTIONS);
		const badMagic = bundle.bm25Buf.slice(0);
		new Uint8Array(badMagic)[0] = 0;
		expectRevealError(() => parseVerabm25(badMagic), "BAD_MAGIC");

		const badSchema = bundle.bm25Buf.slice(0);
		new DataView(badSchema).setUint16(8, 2, true);
		expectRevealError(() => parseVerabm25(badSchema), "SCHEMA_MISMATCH");

		expectRevealError(
			() => parseVerabm25(bundle.bm25Buf, bundle.meta.files.length + 1),
			"COUNT_MISMATCH",
		);
	});
});

describe("5,000-node / 50,000-edge stress fixture", () => {
	it("parses VERATOP1 and VERABM25 within the 60 ms budget", () => {
		const bundle = buildSyntheticRevealBundle({
			nodeCount: 5_000,
			edgeCount: 50_000,
			symbolCount: 60_000,
			crateCount: 80,
			domainCount: 6,
			subsystemCount: 16,
			termCount: 20_000,
			vaCount: 512,
		});
		expect(bundle.meta.files).toHaveLength(5_000);

		const graphStart = performance.now();
		const parsedGraph = parseVeratop1(bundle.graphBuf, bundle.meta.files.length);
		const graphElapsed = performance.now() - graphStart;
		expect(graphElapsed).toBeLessThan(60);
		expect(parsedGraph.nodeCount).toBe(5_000);
		expect(parsedGraph.edgeCount).toBe(50_000);
		expect(parsedGraph.unwrappedEdgeCount).toBe(50_000);
		expect(parsedGraph.symbolCount).toBe(60_000);
		expect(parsedGraph.vaCount).toBe(512);
		expect(parsedGraph.rowPtr[5_000]).toBe(50_000);
		expect(parsedGraph.revRowPtr[5_000]).toBe(50_000);

		const lastSymbol = readSymbolRecord(parsedGraph, 59_999);
		expect(lastSymbol.name).toBe("sym_59999");
		expect(lastSymbol.fileId).toBe(4_999);
		expect(lookupVa(parsedGraph, (0x006f7ce0 + 511 * 4) >>> 0)?.refs.length).toBeGreaterThan(0);

		const bm25Start = performance.now();
		const parsedBm25 = parseVerabm25(bundle.bm25Buf, bundle.meta.files.length);
		const bm25Elapsed = performance.now() - bm25Start;
		expect(bm25Elapsed).toBeLessThan(60);
		expect(parsedBm25.nodeCount).toBe(5_000);
		expect(parsedBm25.termCount).toBe(20_000);
		expect(parsedBm25.centrality).toHaveLength(20_000);
		expect(parsedBm25.docLengths).toHaveLength(5_000);
		expect(lookupTermExactAndPrefix(parsedBm25, "term_")).toHaveLength(32);
	});
});
