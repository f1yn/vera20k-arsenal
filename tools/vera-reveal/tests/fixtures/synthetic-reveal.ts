/**
 * Deterministic in-memory synthetic Reveal bundle encoder for hermetic tests.
 */

import type {
	CompactFileRecord,
	DomainEntry,
	CrateEntry,
	SubsystemEntry,
	RevealMetaFile,
} from "../../src/shared/contracts";
import { REVEAL_SCHEMA_VERSION } from "../../src/shared/contracts";

const TEXT_ENCODER = new TextEncoder();
const LE = true;

/** Options controlling synthetic bundle dimensions. */
export interface SyntheticBundleOptions {
	/** Number of dense C3 nodes. */
	readonly nodeCount?: number;
	/** Number of syntactic edges. */
	readonly edgeCount?: number;
	/** Number of C4 symbol records. */
	readonly symbolCount?: number;
	/** Number of Cargo crates. */
	readonly crateCount?: number;
	/** Number of C1 domains. */
	readonly domainCount?: number;
	/** Number of subsystems. */
	readonly subsystemCount?: number;
	/** Number of BM25 terms. */
	readonly termCount?: number;
	/** Number of unique VA entries. */
	readonly vaCount?: number;
}

/** Encoded synthetic bundle artifacts. */
export interface SyntheticRevealBundle {
	/** Matching reveal-meta.json document. */
	readonly meta: RevealMetaFile;
	/** Encoded VERATOP1 graph buffer. */
	readonly graphBuf: ArrayBuffer;
	/** Encoded VERABM25 search buffer. */
	readonly bm25Buf: ArrayBuffer;
}

interface SyntheticOptions {
	readonly nodeCount: number;
	readonly edgeCount: number;
	readonly symbolCount: number;
	readonly crateCount: number;
	readonly domainCount: number;
	readonly subsystemCount: number;
	readonly termCount: number;
	readonly vaCount: number;
}

const DEFAULT_OPTIONS: SyntheticOptions = {
	nodeCount: 5_000,
	edgeCount: 50_000,
	symbolCount: 60_000,
	crateCount: 80,
	domainCount: 6,
	subsystemCount: 16,
	termCount: 20_000,
	vaCount: 512,
};

interface EdgeInput {
	readonly src: number;
	readonly dst: number;
	readonly flags: number;
	readonly syms: readonly number[];
}

interface CsrData {
	readonly rowPtr: Uint32Array;
	readonly dstFile: Uint16Array;
	readonly edgeFlags: Uint32Array;
	readonly symSliceOff: Uint32Array;
	readonly edgeSymIds: Uint32Array;
	readonly revRowPtr: Uint32Array;
	readonly srcFile: Uint16Array;
	readonly fwdEdgeIdx: Uint32Array;
}

function align4(value: number): number {
	return (value + 3) & ~3;
}

function writeMagic(view: DataView, magic: string): void {
	for (let index = 0; index < magic.length; index += 1) {
		view.setUint8(index, magic.charCodeAt(index));
	}
}

function normalizeOptions(options?: SyntheticBundleOptions): SyntheticOptions {
	const nodeCount = Math.max(1, Math.trunc(options?.nodeCount ?? DEFAULT_OPTIONS.nodeCount));
	const crateCount = Math.max(
		1,
		Math.min(nodeCount, Math.trunc(options?.crateCount ?? DEFAULT_OPTIONS.crateCount)),
	);
	const domainCount = Math.max(
		1,
		Math.trunc(options?.domainCount ?? DEFAULT_OPTIONS.domainCount),
	);
	const subsystemCount = Math.max(
		1,
		Math.trunc(options?.subsystemCount ?? DEFAULT_OPTIONS.subsystemCount),
	);
	return {
		nodeCount,
		edgeCount: Math.max(0, Math.trunc(options?.edgeCount ?? DEFAULT_OPTIONS.edgeCount)),
		symbolCount: Math.max(0, Math.trunc(options?.symbolCount ?? DEFAULT_OPTIONS.symbolCount)),
		crateCount,
		domainCount,
		subsystemCount,
		termCount: Math.max(0, Math.trunc(options?.termCount ?? DEFAULT_OPTIONS.termCount)),
		vaCount: Math.max(0, Math.trunc(options?.vaCount ?? DEFAULT_OPTIONS.vaCount)),
	};
}

function buildEdges(opts: SyntheticOptions): EdgeInput[] {
	const edges: EdgeInput[] = [];
	const n = opts.nodeCount;
	for (let index = 0; index < opts.edgeCount; index += 1) {
		const src = index % n;
		let dst = src;
		if (n > 1) {
			const offset = 1 + ((index * 37 + 17) % (n - 1));
			dst = (src + offset) % n;
			if (dst === src) {
				dst = (dst + 1) % n;
			}
		}
		const flags =
			(index % 5 === 0 ? 1 : 0) |
			(index % 7 === 0 ? 2 : 0) |
			(index % 11 === 0 ? 4 : 0) |
			(index % 13 === 0 ? 1 << 7 : 0);
		const syms: number[] = [];
		if (opts.symbolCount > 0 && index % 3 === 0) {
			syms.push(index % opts.symbolCount);
			if (index % 9 === 0) {
				const second = (index * 7 + 1) % opts.symbolCount;
				if (!syms.includes(second)) {
					syms.push(second);
				}
			}
			syms.sort((left, right) => left - right);
		}
		edges.push({ src, dst, flags, syms });
	}
	edges.sort((left, right) => left.src - right.src || left.dst - right.dst);
	return edges;
}

function buildCsr(edges: readonly EdgeInput[], nodeCount: number): CsrData {
	const edgeCount = edges.length;
	const rowPtr = new Uint32Array(nodeCount + 1);
	const dstFile = new Uint16Array(edgeCount);
	const edgeFlags = new Uint32Array(edgeCount);
	const symSliceOff = new Uint32Array(edgeCount + 1);
	const syms: number[] = [];
	const buckets: number[][] = Array.from({ length: nodeCount }, () => []);
	let writeCursor = 0;
	let edgeIndex = 0;
	let symSliceCursor = 0;
	symSliceOff[0] = 0;
	for (let node = 0; node < nodeCount; node += 1) {
		rowPtr[node] = writeCursor;
		while (edgeIndex < edgeCount && (edges[edgeIndex]?.src ?? -1) === node) {
			const edge = edges[edgeIndex];
			if (edge === undefined) {
				break;
			}
			dstFile[writeCursor] = edge.dst;
			edgeFlags[writeCursor] = edge.flags;
			for (const symId of edge.syms) {
				syms.push(symId);
			}
			writeCursor += 1;
			symSliceCursor += edge.syms.length;
			symSliceOff[writeCursor] = symSliceCursor;
			buckets[edge.dst]?.push(edgeIndex);
			edgeIndex += 1;
		}
	}
	rowPtr[nodeCount] = writeCursor;
	const edgeSymIds = Uint32Array.from(syms);
	const revRowPtr = new Uint32Array(nodeCount + 1);
	const srcFile = new Uint16Array(edgeCount);
	const fwdEdgeIdx = new Uint32Array(edgeCount);
	let reverseCursor = 0;
	for (let node = 0; node < nodeCount; node += 1) {
		revRowPtr[node] = reverseCursor;
		for (const forwardIndex of buckets[node] ?? []) {
			const edge = edges[forwardIndex];
			if (edge === undefined) {
				continue;
			}
			srcFile[reverseCursor] = edge.src;
			fwdEdgeIdx[reverseCursor] = forwardIndex;
			reverseCursor += 1;
		}
	}
	revRowPtr[nodeCount] = reverseCursor;
	return {
		rowPtr,
		dstFile,
		edgeFlags,
		symSliceOff,
		edgeSymIds,
		revRowPtr,
		srcFile,
		fwdEdgeIdx,
	};
}

function forwardSize(nodeCount: number, edgeCount: number, symCount: number): number {
	return (
		(nodeCount + 1) * 4 +
		align4(edgeCount * 2) +
		edgeCount * 4 +
		(edgeCount + 1) * 4 +
		symCount * 4
	);
}

function reverseSize(nodeCount: number, edgeCount: number): number {
	return (nodeCount + 1) * 4 + align4(edgeCount * 2) + edgeCount * 4;
}

function writeForward(
	buffer: ArrayBuffer,
	offset: number,
	csr: CsrData,
	nodeCount: number,
	edgeCount: number,
): void {
	const rowPtrOffset = offset;
	const dstOffset = rowPtrOffset + (nodeCount + 1) * 4;
	const flagsOffset = dstOffset + align4(edgeCount * 2);
	const sliceOffset = flagsOffset + edgeCount * 4;
	const symIdsOffset = sliceOffset + (edgeCount + 1) * 4;
	new Uint32Array(buffer, rowPtrOffset, nodeCount + 1).set(csr.rowPtr);
	new Uint16Array(buffer, dstOffset, edgeCount).set(csr.dstFile);
	new Uint32Array(buffer, flagsOffset, edgeCount).set(csr.edgeFlags);
	new Uint32Array(buffer, sliceOffset, edgeCount + 1).set(csr.symSliceOff);
	new Uint32Array(buffer, symIdsOffset, csr.edgeSymIds.length).set(csr.edgeSymIds);
}

function writeReverse(
	buffer: ArrayBuffer,
	offset: number,
	csr: CsrData,
	nodeCount: number,
	edgeCount: number,
): void {
	const rowOffset = offset;
	const srcOffset = rowOffset + (nodeCount + 1) * 4;
	const idxOffset = srcOffset + align4(edgeCount * 2);
	new Uint32Array(buffer, rowOffset, nodeCount + 1).set(csr.revRowPtr);
	new Uint16Array(buffer, srcOffset, edgeCount).set(csr.srcFile);
	new Uint32Array(buffer, idxOffset, edgeCount).set(csr.fwdEdgeIdx);
}

function symbolNames(index: number): { name: string; signature: string } {
	return {
		name: `sym_${index}`,
		signature: `pub fn sym_${index}(sim: &mut Simulation)`,
	};
}

function buildMeta(opts: SyntheticOptions): RevealMetaFile {
	const totalFiles = opts.nodeCount;
	const testCount = totalFiles >= 4 ? Math.max(1, Math.floor(totalFiles / 10)) : 0;
	const prodCount = totalFiles - testCount;
	const padWidth = Math.max(5, String(totalFiles).length);
	const files: CompactFileRecord[] = [];
	for (let index = 0; index < totalFiles; index += 1) {
		const isTest = index >= prodCount;
		const relPath = isTest
			? `tests/t_${String(index).padStart(padWidth, "0")}.rs`
			: `src/f_${String(index).padStart(padWidth, "0")}.rs`;
		const crateId = index % opts.crateCount;
		const subsystemId = index % opts.subsystemCount;
		const domainId = crateId % opts.domainCount;
		const guardFlags =
			(isTest ? 1 : 0) | (index % 17 === 0 ? 1 << 1 : 0) | (index === 0 ? 1 << 2 : 0);
		files.push([
			relPath,
			crateId,
			subsystemId,
			domainId,
			index % 15,
			10 + ((index * 17) % 400),
			isTest ? 5 : 0,
			0,
			index % 4,
			guardFlags,
			0,
			index % 2,
			index % 50 === 0 ? [10] : [],
			[],
		]);
	}
	const domains: DomainEntry[] = [];
	for (let id = 0; id < opts.domainCount; id += 1) {
		domains.push({
			id,
			key: `domain-${id}`,
			label: `Domain ${id}`,
			stratum_min: 0,
			stratum_max: 9,
			prod_sloc: Math.floor((prodCount * 210) / opts.domainCount),
			file_count: Math.max(1, Math.floor(totalFiles / opts.domainCount)),
		});
	}
	const crates: CrateEntry[] = [];
	for (let id = 0; id < opts.crateCount; id += 1) {
		crates.push({
			id,
			package: `crate-${id}`,
			dir: `src/module_${id}`,
			domain_id: id % opts.domainCount,
			stratum: id % 10,
			is_core: id === 0,
			files: Math.max(1, Math.floor(totalFiles / opts.crateCount)),
			prod_sloc: Math.floor((prodCount * 210) / opts.crateCount),
			test_sloc: Math.floor((testCount * 5) / opts.crateCount),
			unsafe_blocks: 0,
			unwraps: 1,
			deps: id > 0 ? [id - 1] : [],
			rdeps: id + 1 < opts.crateCount ? [id + 1] : [],
			transitive_rdeps: opts.crateCount - 1 - id,
		});
	}
	const subsystems: SubsystemEntry[] = [];
	for (let id = 0; id < opts.subsystemCount; id += 1) {
		subsystems.push({
			id,
			name: `sub-${id}`,
			title: `Subsystem ${id}`,
			domain_id: id % opts.domainCount,
			files: Math.max(1, Math.floor(totalFiles / opts.subsystemCount)),
			prod_sloc: Math.floor((prodCount * 210) / opts.subsystemCount),
			test_sloc: Math.floor((testCount * 5) / opts.subsystemCount),
		});
	}
	return {
		schema_version: REVEAL_SCHEMA_VERSION,
		meta: {
			commit_sha: "0123456789abcdef0123456789abcdef01234567",
			branch: "synthetic",
			generated_utc: "2026-01-01T00:00:00Z",
			domain_count: domains.length,
			crate_count: crates.length,
			subsystem_count: subsystems.length,
			prod_file_count: prodCount,
			test_file_count: testCount,
			total_file_count: totalFiles,
			edge_count: opts.edgeCount,
			pub_symbol_count: opts.symbolCount,
			va_count: opts.vaCount,
			resolution_rate: 1,
		},
		domains,
		crates,
		subsystems,
		client_layers: Array.from({ length: 15 }, (_, index) => `Layer${index}`),
		layer_rules: { sim: ["render"] },
		docs: [],
		files,
	};
}

function encodeVeratop1(opts: SyntheticOptions, edges: readonly EdgeInput[]): ArrayBuffer {
	const nodeCount = opts.nodeCount;
	const edgeCount = opts.edgeCount;
	const forward = buildCsr(edges, nodeCount);
	const unwrappedEdges: EdgeInput[] = edges.map((edge) => ({
		src: edge.src,
		dst: edge.dst,
		flags: edge.flags | ((edge.flags & (1 << 7)) !== 0 ? 1 << 8 : 0),
		syms: edge.syms,
	}));
	const unwrapped = buildCsr(unwrappedEdges, nodeCount);

	const nameLengths = Array.from({ length: opts.symbolCount }, () => 0);
	const sigLengths = Array.from({ length: opts.symbolCount }, () => 0);
	let symbolPoolSize = 0;
	for (let index = 0; index < opts.symbolCount; index += 1) {
		const { name, signature } = symbolNames(index);
		nameLengths[index] = name.length;
		sigLengths[index] = signature.length;
		symbolPoolSize += name.length + signature.length;
	}
	const symbolRecordsOffsetLocal = 0;
	const symbolSigOffsetsSize = opts.symbolCount * 4;
	const symbolSectionSize = align4(opts.symbolCount * 16 + symbolSigOffsetsSize + symbolPoolSize);
	const vaTotalRefs = Array.from({ length: opts.vaCount }, (_, index) => 1 + (index % 2)).reduce(
		(sum, value) => sum + value,
		0,
	);
	const vaSectionSize = align4(opts.vaCount * 12 + vaTotalRefs * 8);
	const strataSectionSize = align4(nodeCount * 12 + nodeCount * 2);
	const forwardSizeBytes = forwardSize(nodeCount, edgeCount, forward.edgeSymIds.length);
	const reverseSizeBytes = reverseSize(nodeCount, edgeCount);
	const unwrappedForwardSize = forwardSize(nodeCount, edgeCount, unwrapped.edgeSymIds.length);
	const unwrappedReverseSize = reverseSize(nodeCount, edgeCount);
	const offFwd = 64;
	const offRev = offFwd + forwardSizeBytes;
	const offUnwrapped = offRev + reverseSizeBytes;
	const offUnwrappedReverse = offUnwrapped + unwrappedForwardSize;
	const offSymbols = offUnwrappedReverse + unwrappedReverseSize;
	const offVas = offSymbols + symbolSectionSize;
	const offStrata = offVas + vaSectionSize;
	const totalSize = offStrata + strataSectionSize;
	const buffer = new ArrayBuffer(totalSize);
	const view = new DataView(buffer);
	writeMagic(view, "VERATOP1");
	view.setUint16(8, REVEAL_SCHEMA_VERSION, LE);
	view.setUint16(10, 1, LE);
	view.setUint32(12, nodeCount, LE);
	view.setUint32(16, edgeCount, LE);
	view.setUint32(20, edgeCount, LE);
	view.setUint32(24, opts.symbolCount, LE);
	view.setUint32(28, opts.vaCount, LE);
	view.setUint32(32, offFwd, LE);
	view.setUint32(36, offRev, LE);
	view.setUint32(40, offUnwrapped, LE);
	view.setUint32(44, offSymbols, LE);
	view.setUint32(48, offVas, LE);
	view.setUint32(52, offStrata, LE);

	writeForward(buffer, offFwd, forward, nodeCount, edgeCount);
	writeReverse(buffer, offRev, forward, nodeCount, edgeCount);
	writeForward(buffer, offUnwrapped, unwrapped, nodeCount, edgeCount);
	writeReverse(buffer, offUnwrappedReverse, unwrapped, nodeCount, edgeCount);

	const symbolPoolOffset =
		offSymbols + opts.symbolCount * 16 + opts.symbolCount * 4 + symbolRecordsOffsetLocal;
	const sigOffsetsView = new DataView(
		buffer,
		offSymbols + opts.symbolCount * 16,
		opts.symbolCount * 4,
	);
	let poolCursor = 0;
	for (let index = 0; index < opts.symbolCount; index += 1) {
		const { name, signature } = symbolNames(index);
		const nameOffset = poolCursor;
		poolCursor += nameLengths[index] ?? 0;
		const signatureOffset = poolCursor;
		poolCursor += sigLengths[index] ?? 0;
		const recordOffset = offSymbols + index * 16;
		view.setUint16(recordOffset, index % nodeCount, LE);
		view.setUint16(
			recordOffset + 2,
			(index % 8) | ((index % 2 === 0 ? 1 : 0) << 4) | ((index % 3 === 0 ? 1 : 0) << 5),
			LE,
		);
		view.setUint32(recordOffset + 4, (index % 1000) + 1, LE);
		view.setUint32(recordOffset + 8, nameOffset, LE);
		view.setUint16(recordOffset + 12, nameLengths[index] ?? 0, LE);
		view.setUint16(recordOffset + 14, sigLengths[index] ?? 0, LE);
		sigOffsetsView.setUint32(index * 4, signatureOffset, LE);
		TEXT_ENCODER.encodeInto(
			name,
			new Uint8Array(buffer, symbolPoolOffset + nameOffset, nameLengths[index] ?? 0),
		);
		TEXT_ENCODER.encodeInto(
			signature,
			new Uint8Array(buffer, symbolPoolOffset + signatureOffset, sigLengths[index] ?? 0),
		);
	}

	let recordCursor = 0;
	for (let index = 0; index < opts.vaCount; index += 1) {
		const refCount = 1 + (index % 2);
		const entryOffset = offVas + index * 12;
		view.setUint32(entryOffset, (0x006f7ce0 + index * 4) >>> 0, LE);
		view.setUint16(entryOffset + 4, refCount, LE);
		view.setUint16(entryOffset + 6, 0, LE);
		view.setUint32(entryOffset + 8, recordCursor, LE);
		for (let refIndex = 0; refIndex < refCount; refIndex += 1) {
			const recordOffset = offVas + opts.vaCount * 12 + (recordCursor + refIndex) * 8;
			const fileId = (index * 13 + refIndex * 7) % nodeCount;
			const line = ((index + refIndex) % 1000) + 1;
			view.setUint16(recordOffset, fileId, LE);
			view.setUint16(recordOffset + 2, 0, LE);
			view.setUint32(recordOffset + 4, line, LE);
		}
		recordCursor += refCount;
	}

	for (let index = 0; index < nodeCount; index += 1) {
		const x = nodeCount <= 1 ? 0 : index / (nodeCount - 1);
		const y = nodeCount <= 1 ? 0 : ((index * 37) % nodeCount) / Math.max(1, nodeCount - 1);
		const radius = 0.1 + (index % 10) * 0.05;
		view.setFloat32(offStrata + index * 4, x, LE);
		view.setFloat32(offStrata + nodeCount * 4 + index * 4, y, LE);
		view.setFloat32(offStrata + nodeCount * 8 + index * 4, radius, LE);
		view.setUint16(offStrata + nodeCount * 12 + index * 2, index % 10, LE);
	}
	return buffer;
}

function buildTerms(opts: SyntheticOptions): string[] {
	const terms = new Set<string>(["alpha", "alphabet", "alpine", "beta", "entitystore", "sim"]);
	for (let index = 0; index < 40; index += 1) {
		terms.add(`sim${index}`);
	}
	for (let index = 0; terms.size < opts.termCount; index += 1) {
		terms.add(`term_${String(index).padStart(6, "0")}`);
	}
	const sorted = Array.from(terms).toSorted();
	return sorted.slice(0, opts.termCount);
}

function encodeVerabm25(opts: SyntheticOptions): ArrayBuffer {
	const nodeCount = opts.nodeCount;
	const terms = buildTerms(opts);
	const termLengths = terms.map((term) => term.length);
	const termPoolSize = termLengths.reduce((sum, length) => sum + length, 0);
	interface Posting {
		readonly fileId: number;
		readonly fieldMask: number;
		readonly tf: number;
	}
	const postingsByTerm: Posting[][] = [];
	let totalPostings = 0;
	for (let termIndex = 0; termIndex < terms.length; termIndex += 1) {
		const count = 2 + (termIndex % 4);
		const fileSet = new Set<number>();
		for (let offset = 0; offset < count; offset += 1) {
			fileSet.add((termIndex * 13 + offset * 97) % nodeCount);
		}
		const postings: Posting[] = Array.from(fileSet)
			.toSorted((left, right) => left - right)
			.map((fileId, offset) => ({
				fileId,
				fieldMask: [1, 2, 4, 8, 16][(termIndex + offset) % 5] ?? 8,
				tf: 1 + ((termIndex + offset) % 4),
			}));
		postingsByTerm.push(postings);
		totalPostings += postings.length;
	}
	const termsSectionSize = align4(terms.length * 12 + termPoolSize);
	const postingsSectionSize = align4(totalPostings * 4);
	const centralitySectionSize = nodeCount * 16;
	const docLengthsSectionSize = align4(nodeCount * 2);
	const offTerms = 64;
	const offPostings = offTerms + termsSectionSize;
	const offCentrality = offPostings + postingsSectionSize;
	const offDocLengths = offCentrality + centralitySectionSize;
	const totalSize = offDocLengths + docLengthsSectionSize;
	const buffer = new ArrayBuffer(totalSize);
	const view = new DataView(buffer);
	writeMagic(view, "VERABM25");
	view.setUint16(8, REVEAL_SCHEMA_VERSION, LE);
	view.setUint16(10, 0, LE);
	view.setUint32(12, nodeCount, LE);
	view.setUint32(16, terms.length, LE);
	view.setUint32(20, offTerms, LE);
	view.setUint32(24, offPostings, LE);
	view.setUint32(28, offCentrality, LE);
	view.setUint32(32, offDocLengths, LE);

	const poolOffset = offTerms + terms.length * 12;
	let poolCursor = 0;
	let postingCursor = 0;
	for (let termIndex = 0; termIndex < terms.length; termIndex += 1) {
		const term = terms[termIndex] ?? "";
		const postings = postingsByTerm[termIndex] ?? [];
		const entryOffset = offTerms + termIndex * 12;
		view.setUint32(entryOffset, poolCursor, LE);
		view.setUint16(entryOffset + 4, termLengths[termIndex] ?? 0, LE);
		view.setUint16(entryOffset + 6, postings.length, LE);
		view.setUint32(entryOffset + 8, postingCursor, LE);
		TEXT_ENCODER.encodeInto(
			term,
			new Uint8Array(buffer, poolOffset + poolCursor, termLengths[termIndex] ?? 0),
		);
		poolCursor += termLengths[termIndex] ?? 0;
		for (const posting of postings) {
			const postingOffset = offPostings + postingCursor * 4;
			view.setUint16(postingOffset, posting.fileId, LE);
			view.setUint8(postingOffset + 2, posting.fieldMask);
			view.setUint8(postingOffset + 3, posting.tf);
			postingCursor += 1;
		}
	}
	for (let index = 0; index < nodeCount; index += 1) {
		const base = offCentrality + index * 16;
		view.setFloat32(base, ((index % 11) + 1) / 12, LE);
		view.setFloat32(base + 4, ((index % 7) + 1) / 8, LE);
		view.setFloat32(base + 8, ((index % 5) + 1) / 6, LE);
		view.setFloat32(base + 12, (index % 3) / 3, LE);
	}
	const docLengthsView = new Uint16Array(buffer, offDocLengths, nodeCount);
	for (let index = 0; index < nodeCount; index += 1) {
		docLengthsView[index] = ((index * 7) % 200) + 10;
	}
	return buffer;
}

/**
 * Build a deterministic synthetic Reveal bundle (meta + VERATOP1 + VERABM25).
 *
 * @param options - Optional dimension overrides (defaults: 5,000 nodes /
 * 50,000 edges / 60,000 symbols stress fixture).
 * @returns Matching meta document, VERATOP1 buffer, and VERABM25 buffer.
 */
export function buildSyntheticRevealBundle(
	options?: SyntheticBundleOptions,
): SyntheticRevealBundle {
	const opts = normalizeOptions(options);
	const meta = buildMeta(opts);
	const edges = buildEdges(opts);
	return {
		meta,
		graphBuf: encodeVeratop1(opts, edges),
		bm25Buf: encodeVerabm25(opts),
	};
}
