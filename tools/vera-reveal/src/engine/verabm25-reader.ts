/**
 * Zero-copy VERABM25 search artifact parser (docs/contracts.md section 1.4).
 */

import { REVEAL_SCHEMA_VERSION } from "../shared/contracts";
import { createRevealError } from "../shared/errors";

const VERABM25_MAGIC_BYTES = [0x56, 0x45, 0x52, 0x41, 0x42, 0x4d, 0x32, 0x35];
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8");

/** One decoded term dictionary entry. */
export interface TermEntry {
	/** Zero-based index in the sorted term dictionary. */
	readonly index: number;
	/** Decoded lowercase UTF-8 term string. */
	readonly term: string;
	/** Byte offset of the term string within the UTF-8 pool. */
	readonly strOffset: number;
	/** Byte length of the term string. */
	readonly strLength: number;
	/** Number of postings belonging to the term. */
	readonly postCount: number;
	/** Starting posting index in the postings pool. */
	readonly postIndex: number;
}

/** One term lookup match with its BM25 query weight. */
export interface TermMatch {
	/** Decoded matched term entry. */
	readonly entry: TermEntry;
	/** Exact match weight (1.0) or prefix match weight (0.65). */
	readonly matchWeight: number;
}

/** Zero-copy parsed views and metadata for a VERABM25 artifact. */
export interface ParsedVerabm25 {
	/** Transferred artifact buffer shared by all TypedArray views. */
	readonly buffer: ArrayBuffer;
	/** Artifact schema version (1). */
	readonly schemaVersion: number;
	/** Header reserved flags field. */
	readonly flags: number;
	/** Number of dense C3 nodes. */
	readonly nodeCount: number;
	/** Number of sorted terms. */
	readonly termCount: number;
	/** Absolute byte offsets for each artifact section. */
	readonly offsets: {
		readonly terms: number;
		readonly postings: number;
		readonly centrality: number;
		readonly docLengths: number;
	};
	/** Shared DataView for fixed-stride little-endian entry reads. */
	readonly view: DataView;
	/** Absolute byte offset of the sorted term entry table. */
	readonly termEntriesOffset: number;
	/** Absolute byte offset of the UTF-8 term string pool. */
	readonly termPoolOffset: number;
	/** Byte length of the UTF-8 term string pool. */
	readonly termPoolLength: number;
	/** Zero-copy view over the UTF-8 term string pool. */
	readonly termPool: Uint8Array;
	/** Absolute byte offset of the postings pool. */
	readonly postingsOffset: number;
	/** Number of 4-byte posting records. */
	readonly postingsCount: number;
	/** Zero-copy view over 4-byte <HBB> posting records. */
	readonly postings: Uint8Array;
	/** Interleaved per-node centrality floats [fanIn, transRdeps, boundary, seam]. */
	readonly centrality: Float32Array;
	/** Per-node document lengths for BM25 normalization (uint16[N]). */
	readonly docLengths: Uint16Array;
}

function assertMagic(buffer: ArrayBuffer): void {
	if (buffer.byteLength < 8) {
		throw createRevealError("BAD_MAGIC", "VERABM25 buffer is too small");
	}
	const bytes = new Uint8Array(buffer, 0, 8);
	for (let index = 0; index < VERABM25_MAGIC_BYTES.length; index += 1) {
		if (bytes[index] !== VERABM25_MAGIC_BYTES[index]) {
			throw createRevealError("BAD_MAGIC", "VERABM25 magic mismatch");
		}
	}
}

function assertAligned(value: number, label: string): void {
	if (value % 4 !== 0) {
		throw createRevealError("SCHEMA_MISMATCH", `${label} is not 4-byte aligned`);
	}
}

/**
 * Parse and validate a VERABM25 search artifact into zero-copy views.
 *
 * @param buffer - Transferred VERABM25 ArrayBuffer.
 * @param expectedNodeCount - Optional expected node count from reveal-meta.json.
 * @returns Parsed zero-copy VERABM25 views and offsets.
 * @throws RevealError BAD_MAGIC, SCHEMA_MISMATCH, or COUNT_MISMATCH on invalid input.
 */
export function parseVerabm25(buffer: ArrayBuffer, expectedNodeCount?: number): ParsedVerabm25 {
	assertMagic(buffer);
	if (buffer.byteLength < 64) {
		throw createRevealError("SCHEMA_MISMATCH", "VERABM25 header is truncated");
	}
	if (buffer.byteLength % 4 !== 0) {
		throw createRevealError("SCHEMA_MISMATCH", "VERABM25 buffer is not 4-byte aligned");
	}
	const view = new DataView(buffer);
	const schemaVersion = view.getUint16(8, true);
	if (schemaVersion !== REVEAL_SCHEMA_VERSION) {
		throw createRevealError("SCHEMA_MISMATCH", "VERABM25 schema_version mismatch");
	}
	const flags = view.getUint16(10, true);
	const nodeCount = view.getUint32(12, true);
	const termCount = view.getUint32(16, true);
	const offTerms = view.getUint32(20, true);
	const offPostings = view.getUint32(24, true);
	const offCentrality = view.getUint32(28, true);
	const offDocLengths = view.getUint32(32, true);
	if (expectedNodeCount !== undefined && nodeCount !== expectedNodeCount) {
		throw createRevealError(
			"COUNT_MISMATCH",
			"VERABM25 node_count does not match meta.files.length",
		);
	}
	const offsets = [offTerms, offPostings, offCentrality, offDocLengths];
	const labels = ["terms", "postings", "centrality", "doc_lengths"];
	for (let index = 0; index < offsets.length; index += 1) {
		const offset = offsets[index] ?? 0;
		assertAligned(offset, labels[index] ?? "section");
		if (offset < 64 || offset > buffer.byteLength) {
			throw createRevealError("SCHEMA_MISMATCH", `${labels[index]} offset out of bounds`);
		}
		if (index > 0 && offset < (offsets[index - 1] ?? 0)) {
			throw createRevealError(
				"SCHEMA_MISMATCH",
				"VERABM25 section offsets are not ascending",
			);
		}
	}
	const termEntriesBytes = termCount * 12;
	const termPoolOffset = offTerms + termEntriesBytes;
	if (termPoolOffset > offPostings) {
		throw createRevealError("SCHEMA_MISMATCH", "VERABM25 term table is truncated");
	}
	const termPoolLength = offPostings - termPoolOffset;
	const postingsBytes = offCentrality - offPostings;
	if (postingsBytes % 4 !== 0) {
		throw createRevealError("SCHEMA_MISMATCH", "VERABM25 postings section is misaligned");
	}
	const postingsCount = postingsBytes / 4;
	const centralityBytes = nodeCount * 16;
	if (offCentrality + centralityBytes > offDocLengths) {
		throw createRevealError("SCHEMA_MISMATCH", "VERABM25 centrality section is truncated");
	}
	if (offDocLengths + nodeCount * 2 > buffer.byteLength) {
		throw createRevealError("SCHEMA_MISMATCH", "VERABM25 doc_lengths section is truncated");
	}
	for (let index = 0; index < termCount; index += 1) {
		const entryOffset = offTerms + index * 12;
		const strOffset = view.getUint32(entryOffset, true);
		const strLength = view.getUint16(entryOffset + 4, true);
		const postCount = view.getUint16(entryOffset + 6, true);
		const postIndex = view.getUint32(entryOffset + 8, true);
		if (strOffset + strLength > termPoolLength) {
			throw createRevealError("SCHEMA_MISMATCH", "VERABM25 term string out of bounds");
		}
		if (postIndex + postCount > postingsCount) {
			throw createRevealError("SCHEMA_MISMATCH", "VERABM25 term postings out of bounds");
		}
	}
	const termPool = new Uint8Array(buffer, termPoolOffset, termPoolLength);
	const postings = new Uint8Array(buffer, offPostings, postingsBytes);
	const centrality = new Float32Array(buffer, offCentrality, nodeCount * 4);
	const docLengths = new Uint16Array(buffer, offDocLengths, nodeCount);
	return {
		buffer,
		schemaVersion,
		flags,
		nodeCount,
		termCount,
		offsets: {
			terms: offTerms,
			postings: offPostings,
			centrality: offCentrality,
			docLengths: offDocLengths,
		},
		view,
		termEntriesOffset: offTerms,
		termPoolOffset,
		termPoolLength,
		termPool,
		postingsOffset: offPostings,
		postingsCount,
		postings,
		centrality,
		docLengths,
	};
}

function readEntryFields(
	parsed: ParsedVerabm25,
	index: number,
): { strOffset: number; strLength: number; postCount: number; postIndex: number } {
	const entryOffset = parsed.termEntriesOffset + index * 12;
	return {
		strOffset: parsed.view.getUint32(entryOffset, true),
		strLength: parsed.view.getUint16(entryOffset + 4, true),
		postCount: parsed.view.getUint16(entryOffset + 6, true),
		postIndex: parsed.view.getUint32(entryOffset + 8, true),
	};
}

function compareTermToBytes(parsed: ParsedVerabm25, index: number, target: Uint8Array): number {
	const fields = readEntryFields(parsed, index);
	const length = Math.min(fields.strLength, target.length);
	for (let offset = 0; offset < length; offset += 1) {
		const left = parsed.termPool[fields.strOffset + offset] ?? 0;
		const right = target[offset] ?? 0;
		if (left !== right) {
			return left < right ? -1 : 1;
		}
	}
	if (fields.strLength === target.length) {
		return 0;
	}
	return fields.strLength < target.length ? -1 : 1;
}

function termStartsWith(parsed: ParsedVerabm25, index: number, prefix: Uint8Array): boolean {
	const fields = readEntryFields(parsed, index);
	if (fields.strLength < prefix.length) {
		return false;
	}
	for (let offset = 0; offset < prefix.length; offset += 1) {
		if ((parsed.termPool[fields.strOffset + offset] ?? 0) !== (prefix[offset] ?? 0)) {
			return false;
		}
	}
	return true;
}

function lowerBound(parsed: ParsedVerabm25, target: Uint8Array): number {
	let low = 0;
	let high = parsed.termCount;
	while (low < high) {
		const mid = (low + high) >>> 1;
		if (compareTermToBytes(parsed, mid, target) < 0) {
			low = mid + 1;
		} else {
			high = mid;
		}
	}
	return low;
}

function decodeEntry(parsed: ParsedVerabm25, index: number): TermEntry {
	const fields = readEntryFields(parsed, index);
	const term = TEXT_DECODER.decode(
		parsed.termPool.subarray(fields.strOffset, fields.strOffset + fields.strLength),
	);
	return {
		index,
		term,
		strOffset: fields.strOffset,
		strLength: fields.strLength,
		postCount: fields.postCount,
		postIndex: fields.postIndex,
	};
}

/**
 * Look up an exact term and up to 32 prefix extensions via binary search.
 *
 * @param parsed - Parsed VERABM25 artifact.
 * @param queryTerm - Query token (lowercased before lookup).
 * @param maxPrefixTerms - Maximum non-exact prefix extensions (capped to 32).
 * @returns Exact match weight 1.0 plus prefix matches weight 0.65 in sorted term order.
 */
export function lookupTermExactAndPrefix(
	parsed: ParsedVerabm25,
	queryTerm: string,
	maxPrefixTerms = 32,
): TermMatch[] {
	const normalized = queryTerm.trim().toLowerCase();
	if (normalized === "" || parsed.termCount === 0) {
		return [];
	}
	const target = TEXT_ENCODER.encode(normalized);
	const prefixLimit = Math.min(32, Math.max(0, Math.trunc(maxPrefixTerms)));
	const start = lowerBound(parsed, target);
	const matches: TermMatch[] = [];
	let exactIndex = -1;
	if (start < parsed.termCount && compareTermToBytes(parsed, start, target) === 0) {
		exactIndex = start;
		matches.push({ entry: decodeEntry(parsed, start), matchWeight: 1.0 });
	}
	let prefixCollected = 0;
	for (let index = start; index < parsed.termCount; index += 1) {
		if (!termStartsWith(parsed, index, target)) {
			break;
		}
		if (index === exactIndex) {
			continue;
		}
		if (prefixCollected >= prefixLimit) {
			break;
		}
		matches.push({ entry: decodeEntry(parsed, index), matchWeight: 0.65 });
		prefixCollected += 1;
	}
	return matches;
}
