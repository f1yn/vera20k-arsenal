/**
 * Zero-copy VERATOP1 graph artifact parser (docs/contracts.md section 1.3).
 */

import { REVEAL_SCHEMA_VERSION } from "../shared/contracts";
import { createRevealError } from "../shared/errors";

const VERATOP1_MAGIC_BYTES = [0x56, 0x45, 0x52, 0x41, 0x54, 0x4f, 0x50, 0x31];
const TEXT_DECODER = new TextDecoder("utf-8");

/** Decoded C4 symbol record from the VERATOP1 symbol table. */
export interface VeratopSymbolRecord {
	/** Dense symbol index. */
	readonly index: number;
	/** Owning C3 file ID. */
	readonly fileId: number;
	/** Kind and seam flag bitmask (<HHIIHH>). */
	readonly kindAndFlags: number;
	/** 1-based source line number. */
	readonly line: number;
	/** UTF-8 pool byte offset for the symbol name. */
	readonly nameOffset: number;
	/** UTF-8 pool byte length of the symbol name. */
	readonly nameLength: number;
	/** UTF-8 pool byte offset for the signature. */
	readonly signatureOffset: number;
	/** UTF-8 pool byte length of the signature. */
	readonly signatureLength: number;
	/** Decoded symbol name. */
	readonly name: string;
	/** Decoded normalized signature. */
	readonly signature: string;
}

/** One VA reference anchor (file_id, line). */
export interface VaRefRecord {
	/** Dense C3 file ID. */
	readonly fileId: number;
	/** 1-based source line number. */
	readonly line: number;
}

/** VA lookup result with all sorted references. */
export interface VaLookupResult {
	/** Numeric virtual address value. */
	readonly va: number;
	/** Sorted (file_id, line) references. */
	readonly refs: readonly VaRefRecord[];
}

/** Zero-copy parsed views and metadata for a VERATOP1 artifact. */
export interface ParsedVeratop1 {
	/** Transferred artifact buffer shared by all TypedArray views. */
	readonly buffer: ArrayBuffer;
	/** Artifact schema version (1). */
	readonly schemaVersion: number;
	/** Header flags bitmask. */
	readonly flags: number;
	/** Number of dense C3 nodes. */
	readonly nodeCount: number;
	/** Number of syntactic forward CSR edges. */
	readonly edgeCount: number;
	/** Number of facade-unwrapped forward CSR edges. */
	readonly unwrappedEdgeCount: number;
	/** Number of C4 symbol records. */
	readonly symbolCount: number;
	/** Number of unique VA entries. */
	readonly vaCount: number;
	/** Absolute byte offsets for each artifact section. */
	readonly offsets: {
		readonly forwardCsr: number;
		readonly reverseCsr: number;
		readonly unwrappedCsr: number;
		readonly symbols: number;
		readonly vas: number;
		readonly strata: number;
	};
	/** Forward CSR row pointers (uint32[N+1]). */
	readonly rowPtr: Uint32Array;
	/** Forward CSR destination file IDs (uint16[E]). */
	readonly dstFile: Uint16Array;
	/** Forward CSR edge flag bitmasks (uint32[E]). */
	readonly edgeFlags: Uint32Array;
	/** Forward CSR symbol slice offsets (uint32[E+1]). */
	readonly symSliceOff: Uint32Array;
	/** Forward CSR symbol IDs (uint32[total]). */
	readonly edgeSymIds: Uint32Array;
	/** Reverse CSR row pointers indexed by destination file (uint32[N+1]). */
	readonly revRowPtr: Uint32Array;
	/** Reverse CSR source file IDs (uint16[E]). */
	readonly srcFile: Uint16Array;
	/** Reverse CSR back-pointers to forward edge slots (uint32[E]). */
	readonly fwdEdgeIdx: Uint32Array;
	/** Facade-unwrapped forward CSR row pointers. */
	readonly unwrappedRowPtr: Uint32Array;
	/** Facade-unwrapped forward CSR destinations. */
	readonly unwrappedDstFile: Uint16Array;
	/** Facade-unwrapped forward CSR edge flags. */
	readonly unwrappedEdgeFlags: Uint32Array;
	/** Facade-unwrapped forward CSR symbol slice offsets. */
	readonly unwrappedSymSliceOff: Uint32Array;
	/** Facade-unwrapped forward CSR symbol IDs. */
	readonly unwrappedEdgeSymIds: Uint32Array;
	/** Facade-unwrapped reverse CSR row pointers. */
	readonly unwrappedRevRowPtr: Uint32Array;
	/** Facade-unwrapped reverse CSR source file IDs. */
	readonly unwrappedSrcFile: Uint16Array;
	/** Facade-unwrapped reverse CSR forward-edge back-pointers. */
	readonly unwrappedFwdEdgeIdx: Uint32Array;
	/** Absolute byte offset of fixed 16B symbol records. */
	readonly symbolRecordsOffset: number;
	/** Absolute byte offset of symbol signature offsets (uint32[M]). */
	readonly symbolSigOffsetsOffset: number;
	/** Absolute byte offset of the UTF-8 symbol string pool. */
	readonly symbolPoolOffset: number;
	/** Byte length of the UTF-8 symbol string pool. */
	readonly symbolPoolLength: number;
	/** Shared zero-copy view over the symbol string pool. */
	readonly symbolPool: Uint8Array;
	/** Absolute byte offset of VA entries (12B each). */
	readonly vaEntriesOffset: number;
	/** Absolute byte offset of VA reference records (8B each). */
	readonly vaRecordsOffset: number;
	/** Number of VA reference records. */
	readonly vaRecordCount: number;
	/** Node X coordinates (float32[N]). */
	readonly nodeX: Float32Array;
	/** Node Y coordinates (float32[N]). */
	readonly nodeY: Float32Array;
	/** Node visual radii (float32[N]). */
	readonly nodeRadius: Float32Array;
	/** Node discrete stratum ranks (uint16[N]). */
	readonly nodeStratum: Uint16Array;
}

function align4(value: number): number {
	return (value + 3) & ~3;
}

function assertAligned(value: number, label: string): void {
	if (value % 4 !== 0) {
		throw createRevealError("SCHEMA_MISMATCH", `${label} is not 4-byte aligned`);
	}
}

function assertBounds(offset: number, length: number, limit: number, label: string): void {
	if (offset < 64 || length < 0 || offset + length > limit) {
		throw createRevealError("SCHEMA_MISMATCH", `${label} is out of bounds`);
	}
}

function assertMagic(buffer: ArrayBuffer): void {
	if (buffer.byteLength < 8) {
		throw createRevealError("BAD_MAGIC", "VERATOP1 buffer is too small");
	}
	const bytes = new Uint8Array(buffer, 0, 8);
	for (let index = 0; index < VERATOP1_MAGIC_BYTES.length; index += 1) {
		if (bytes[index] !== VERATOP1_MAGIC_BYTES[index]) {
			throw createRevealError("BAD_MAGIC", "VERATOP1 magic mismatch");
		}
	}
}

interface ForwardViews {
	readonly rowPtr: Uint32Array;
	readonly dstFile: Uint16Array;
	readonly edgeFlags: Uint32Array;
	readonly symSliceOff: Uint32Array;
	readonly edgeSymIds: Uint32Array;
	readonly endOffset: number;
}

function parseForwardSection(
	buffer: ArrayBuffer,
	view: DataView,
	offset: number,
	limit: number,
	nodeCount: number,
	edgeCount: number,
	label: string,
): ForwardViews {
	const rowPtrBytes = (nodeCount + 1) * 4;
	const dstBytesRaw = edgeCount * 2;
	const dstBytesPadded = align4(dstBytesRaw);
	const flagsBytes = edgeCount * 4;
	const sliceBytes = (edgeCount + 1) * 4;
	const minEnd = offset + rowPtrBytes + dstBytesPadded + flagsBytes + sliceBytes;
	if (offset + rowPtrBytes > limit || minEnd > limit) {
		throw createRevealError("SCHEMA_MISMATCH", `${label} forward CSR is truncated`);
	}
	const rowPtr = new Uint32Array(buffer, offset, nodeCount + 1);
	const dstFile = new Uint16Array(buffer, offset + rowPtrBytes, edgeCount);
	const edgeFlagsOffset = offset + rowPtrBytes + dstBytesPadded;
	const edgeFlags = new Uint32Array(buffer, edgeFlagsOffset, edgeCount);
	const symSliceOffOffset = edgeFlagsOffset + flagsBytes;
	const symSliceOff = new Uint32Array(buffer, symSliceOffOffset, edgeCount + 1);
	const totalSyms = symSliceOff[edgeCount] ?? 0;
	if (totalSyms > 0xffffffff) {
		throw createRevealError("COUNT_MISMATCH", `${label} symbol slice count overflow`);
	}
	const edgeSymIdsOffset = symSliceOffOffset + sliceBytes;
	const endOffset = edgeSymIdsOffset + totalSyms * 4;
	if (endOffset > limit) {
		throw createRevealError("SCHEMA_MISMATCH", `${label} forward CSR symbol pool is truncated`);
	}
	const edgeSymIds = new Uint32Array(buffer, edgeSymIdsOffset, totalSyms);
	if ((rowPtr[nodeCount] ?? 0) !== edgeCount) {
		throw createRevealError("COUNT_MISMATCH", `${label} forward row_ptr terminal mismatch`);
	}
	for (let index = 0; index < edgeCount; index += 1) {
		if ((dstFile[index] ?? 0) >= nodeCount) {
			throw createRevealError("SCHEMA_MISMATCH", `${label} forward destination out of range`);
		}
	}
	if ((symSliceOff[edgeCount] ?? 0) !== totalSyms) {
		throw createRevealError("COUNT_MISMATCH", `${label} symbol slice terminal mismatch`);
	}
	void view;
	return { rowPtr, dstFile, edgeFlags, symSliceOff, edgeSymIds, endOffset };
}

function parseReverseSection(
	buffer: ArrayBuffer,
	offset: number,
	limit: number,
	nodeCount: number,
	edgeCount: number,
	label: string,
): {
	readonly revRowPtr: Uint32Array;
	readonly srcFile: Uint16Array;
	readonly fwdEdgeIdx: Uint32Array;
	readonly endOffset: number;
} {
	const rowBytes = (nodeCount + 1) * 4;
	const srcBytesPadded = align4(edgeCount * 2);
	const idxBytes = edgeCount * 4;
	const endOffset = offset + rowBytes + srcBytesPadded + idxBytes;
	if (endOffset > limit) {
		throw createRevealError("SCHEMA_MISMATCH", `${label} reverse CSR is truncated`);
	}
	const revRowPtr = new Uint32Array(buffer, offset, nodeCount + 1);
	const srcFile = new Uint16Array(buffer, offset + rowBytes, edgeCount);
	const fwdEdgeIdx = new Uint32Array(buffer, offset + rowBytes + srcBytesPadded, edgeCount);
	if ((revRowPtr[nodeCount] ?? 0) !== edgeCount) {
		throw createRevealError("COUNT_MISMATCH", `${label} reverse row_ptr terminal mismatch`);
	}
	for (let index = 0; index < edgeCount; index += 1) {
		if ((srcFile[index] ?? 0) >= nodeCount) {
			throw createRevealError("SCHEMA_MISMATCH", `${label} reverse source out of range`);
		}
		if ((fwdEdgeIdx[index] ?? 0) >= edgeCount) {
			throw createRevealError("SCHEMA_MISMATCH", `${label} reverse edge index out of range`);
		}
	}
	return { revRowPtr, srcFile, fwdEdgeIdx, endOffset };
}

/**
 * Parse and validate a VERATOP1 graph artifact into zero-copy TypedArray views.
 *
 * @param buffer - Transferred VERATOP1 ArrayBuffer.
 * @param expectedNodeCount - Optional expected node count from reveal-meta.json.
 * @returns Parsed zero-copy VERATOP1 views and offsets.
 * @throws RevealError BAD_MAGIC, SCHEMA_MISMATCH, or COUNT_MISMATCH on invalid input.
 */
export function parseVeratop1(buffer: ArrayBuffer, expectedNodeCount?: number): ParsedVeratop1 {
	assertMagic(buffer);
	if (buffer.byteLength < 64) {
		throw createRevealError("SCHEMA_MISMATCH", "VERATOP1 header is truncated");
	}
	if (buffer.byteLength % 4 !== 0) {
		throw createRevealError("SCHEMA_MISMATCH", "VERATOP1 buffer is not 4-byte aligned");
	}
	const view = new DataView(buffer);
	const schemaVersion = view.getUint16(8, true);
	if (schemaVersion !== REVEAL_SCHEMA_VERSION) {
		throw createRevealError("SCHEMA_MISMATCH", "VERATOP1 schema_version mismatch");
	}
	const flags = view.getUint16(10, true);
	const nodeCount = view.getUint32(12, true);
	const edgeCount = view.getUint32(16, true);
	const unwrappedEdgeCount = view.getUint32(20, true);
	const symbolCount = view.getUint32(24, true);
	const vaCount = view.getUint32(28, true);
	const offFwd = view.getUint32(32, true);
	const offRev = view.getUint32(36, true);
	const offUnwrapped = view.getUint32(40, true);
	const offSymbols = view.getUint32(44, true);
	const offVas = view.getUint32(48, true);
	const offStrata = view.getUint32(52, true);
	if (expectedNodeCount !== undefined && nodeCount !== expectedNodeCount) {
		throw createRevealError(
			"COUNT_MISMATCH",
			"VERATOP1 node_count does not match meta.files.length",
		);
	}
	const offsets = [offFwd, offRev, offUnwrapped, offSymbols, offVas, offStrata];
	const labels = ["forward CSR", "reverse CSR", "unwrapped CSR", "symbols", "VAs", "strata"];
	for (let index = 0; index < offsets.length; index += 1) {
		const offset = offsets[index] ?? 0;
		assertAligned(offset, labels[index] ?? "section");
		assertBounds(offset, 0, buffer.byteLength, labels[index] ?? "section");
		if (index > 0 && offset < (offsets[index - 1] ?? 0)) {
			throw createRevealError(
				"SCHEMA_MISMATCH",
				"VERATOP1 section offsets are not ascending",
			);
		}
	}

	const forward = parseForwardSection(
		buffer,
		view,
		offFwd,
		offRev,
		nodeCount,
		edgeCount,
		"VERATOP1",
	);
	const reverse = parseReverseSection(
		buffer,
		offRev,
		offUnwrapped,
		nodeCount,
		edgeCount,
		"VERATOP1",
	);

	const unwrappedForward = parseForwardSection(
		buffer,
		view,
		offUnwrapped,
		offSymbols,
		nodeCount,
		unwrappedEdgeCount,
		"VERATOP1 unwrapped",
	);
	const unwrappedReverse = parseReverseSection(
		buffer,
		unwrappedForward.endOffset,
		offSymbols,
		nodeCount,
		unwrappedEdgeCount,
		"VERATOP1 unwrapped",
	);

	const symbolRecordsOffset = offSymbols;
	const symbolRecordsEnd = symbolRecordsOffset + symbolCount * 16;
	const symbolSigOffsetsOffset = symbolRecordsEnd;
	const symbolSigOffsetsEnd = symbolSigOffsetsOffset + symbolCount * 4;
	if (symbolSigOffsetsEnd > offVas) {
		throw createRevealError("SCHEMA_MISMATCH", "VERATOP1 symbol table is truncated");
	}
	const symbolPoolOffset = symbolSigOffsetsEnd;
	const symbolPoolLength = offVas - symbolPoolOffset;
	const symbolPool = new Uint8Array(buffer, symbolPoolOffset, symbolPoolLength);

	const vaEntriesOffset = offVas;
	const vaRecordsOffset = vaEntriesOffset + vaCount * 12;
	if (vaRecordsOffset > offStrata) {
		throw createRevealError("SCHEMA_MISMATCH", "VERATOP1 VA table is truncated");
	}
	const vaRecordBytes = offStrata - vaRecordsOffset;
	if (vaRecordBytes % 8 !== 0) {
		throw createRevealError("SCHEMA_MISMATCH", "VERATOP1 VA records are not 8-byte aligned");
	}
	const vaRecordCount = vaRecordBytes / 8;
	for (let index = 0; index < vaCount; index += 1) {
		const entryOffset = vaEntriesOffset + index * 12;
		const refCount = view.getUint16(entryOffset + 4, true);
		const refIndex = view.getUint32(entryOffset + 8, true);
		if (refIndex + refCount > vaRecordCount) {
			throw createRevealError("SCHEMA_MISMATCH", "VERATOP1 VA ref range out of bounds");
		}
	}

	const strataEnd = offStrata + nodeCount * 4 * 3 + nodeCount * 2;
	if (strataEnd > buffer.byteLength) {
		throw createRevealError("SCHEMA_MISMATCH", "VERATOP1 strata section is truncated");
	}
	const nodeX = new Float32Array(buffer, offStrata, nodeCount);
	const nodeY = new Float32Array(buffer, offStrata + nodeCount * 4, nodeCount);
	const nodeRadius = new Float32Array(buffer, offStrata + nodeCount * 8, nodeCount);
	const nodeStratum = new Uint16Array(buffer, offStrata + nodeCount * 12, nodeCount);

	return {
		buffer,
		schemaVersion,
		flags,
		nodeCount,
		edgeCount,
		unwrappedEdgeCount,
		symbolCount,
		vaCount,
		offsets: {
			forwardCsr: offFwd,
			reverseCsr: offRev,
			unwrappedCsr: offUnwrapped,
			symbols: offSymbols,
			vas: offVas,
			strata: offStrata,
		},
		rowPtr: forward.rowPtr,
		dstFile: forward.dstFile,
		edgeFlags: forward.edgeFlags,
		symSliceOff: forward.symSliceOff,
		edgeSymIds: forward.edgeSymIds,
		revRowPtr: reverse.revRowPtr,
		srcFile: reverse.srcFile,
		fwdEdgeIdx: reverse.fwdEdgeIdx,
		unwrappedRowPtr: unwrappedForward.rowPtr,
		unwrappedDstFile: unwrappedForward.dstFile,
		unwrappedEdgeFlags: unwrappedForward.edgeFlags,
		unwrappedSymSliceOff: unwrappedForward.symSliceOff,
		unwrappedEdgeSymIds: unwrappedForward.edgeSymIds,
		unwrappedRevRowPtr: unwrappedReverse.revRowPtr,
		unwrappedSrcFile: unwrappedReverse.srcFile,
		unwrappedFwdEdgeIdx: unwrappedReverse.fwdEdgeIdx,
		symbolRecordsOffset,
		symbolSigOffsetsOffset,
		symbolPoolOffset,
		symbolPoolLength,
		symbolPool,
		vaEntriesOffset,
		vaRecordsOffset,
		vaRecordCount,
		nodeX,
		nodeY,
		nodeRadius,
		nodeStratum,
	};
}

/**
 * Decode one C4 symbol record from the VERATOP1 symbol table.
 *
 * @param parsed - Parsed VERATOP1 artifact.
 * @param index - Zero-based symbol index.
 * @returns Decoded symbol record with name and signature strings.
 * @throws RevealError when the index or string range is out of bounds.
 */
export function readSymbolRecord(parsed: ParsedVeratop1, index: number): VeratopSymbolRecord {
	if (!Number.isInteger(index) || index < 0 || index >= parsed.symbolCount) {
		throw createRevealError("COUNT_MISMATCH", "symbol index out of range");
	}
	const view = new DataView(parsed.buffer);
	const recordOffset = parsed.symbolRecordsOffset + index * 16;
	const fileId = view.getUint16(recordOffset, true);
	const kindAndFlags = view.getUint16(recordOffset + 2, true);
	const line = view.getUint32(recordOffset + 4, true);
	const nameOffset = view.getUint32(recordOffset + 8, true);
	const nameLength = view.getUint16(recordOffset + 12, true);
	const signatureLength = view.getUint16(recordOffset + 14, true);
	const signatureOffset = view.getUint32(parsed.symbolSigOffsetsOffset + index * 4, true);
	if (
		nameOffset + nameLength > parsed.symbolPoolLength ||
		signatureOffset + signatureLength > parsed.symbolPoolLength
	) {
		throw createRevealError("SCHEMA_MISMATCH", "symbol string range out of bounds");
	}
	const name = TEXT_DECODER.decode(
		parsed.symbolPool.subarray(nameOffset, nameOffset + nameLength),
	);
	const signature = TEXT_DECODER.decode(
		parsed.symbolPool.subarray(signatureOffset, signatureOffset + signatureLength),
	);
	return {
		index,
		fileId,
		kindAndFlags,
		line,
		nameOffset,
		nameLength,
		signatureOffset,
		signatureLength,
		name,
		signature,
	};
}

/**
 * Binary-search the sorted VERATOP1 VA table for one virtual address.
 *
 * @param parsed - Parsed VERATOP1 artifact.
 * @param va - Numeric virtual address (uint32).
 * @returns Matching VA references, or null when the VA is absent.
 */
export function lookupVa(parsed: ParsedVeratop1, va: number): VaLookupResult | null {
	const target = va >>> 0;
	const view = new DataView(parsed.buffer);
	let low = 0;
	let high = parsed.vaCount - 1;
	while (low <= high) {
		const mid = (low + high) >>> 1;
		const entryOffset = parsed.vaEntriesOffset + mid * 12;
		const entryVa = view.getUint32(entryOffset, true);
		if (entryVa === target) {
			const refCount = view.getUint16(entryOffset + 4, true);
			const refIndex = view.getUint32(entryOffset + 8, true);
			if (refIndex + refCount > parsed.vaRecordCount) {
				throw createRevealError("SCHEMA_MISMATCH", "VA reference range out of bounds");
			}
			const refs: VaRefRecord[] = [];
			for (let offset = 0; offset < refCount; offset += 1) {
				const recordOffset = parsed.vaRecordsOffset + (refIndex + offset) * 8;
				refs.push({
					fileId: view.getUint16(recordOffset, true),
					line: view.getUint32(recordOffset + 4, true),
				});
			}
			return { va: entryVa, refs };
		}
		if (entryVa < target) {
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}
	return null;
}
