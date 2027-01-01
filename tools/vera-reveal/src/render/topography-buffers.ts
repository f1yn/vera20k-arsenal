/**
 * Deterministic CPU-side instanced VBO packers for View A WebGL2 topography.
 */

import type { RevealMetaFile } from "../shared/contracts";
import type { ParsedVeratop1 } from "../engine/veratop-reader";

/** Floats per instanced node: (x, y, radius, domainId, guardFlags). */
export const NODE_INSTANCE_STRIDE_FLOATS = 5;
/** Bytes per instanced node (5 * 4). */
export const NODE_INSTANCE_STRIDE_BYTES = NODE_INSTANCE_STRIDE_FLOATS * 4;
/** Floats per instanced quadratic Bezier arc: (srcX, srcY, ctrlX, ctrlY, dstX, dstY, edgeFlags, srcId, dstId). */
export const ARC_INSTANCE_STRIDE_FLOATS = 9;
/** Bytes per instanced arc (9 * 4). */
export const ARC_INSTANCE_STRIDE_BYTES = ARC_INSTANCE_STRIDE_FLOATS * 4;

/** Options shared by topography buffer packers. */
export interface TopographyBufferOptions {
	/** Whether test files participate (default true). */
	readonly includeTests?: boolean;
	/** Explicit active dense file limit override. */
	readonly activeLimit?: number;
	/** Whether to pack facade-unwrapped arcs (default false). */
	readonly unwrapFacades?: boolean;
}

/** Flat interleaved instanced node VBO payload. */
export interface NodeInstanceBuffers {
	/** Floats per instance (5). */
	readonly strideFloats: number;
	/** Bytes per instance (20). */
	readonly strideBytes: number;
	/** Number of node instances. */
	readonly count: number;
	/** Interleaved Float32Array of length count * strideFloats. */
	readonly data: Float32Array;
}

/** Flat interleaved instanced arc VBO payload. */
export interface ArcInstanceBuffers {
	/** Floats per instance (9). */
	readonly strideFloats: number;
	/** Bytes per instance (36). */
	readonly strideBytes: number;
	/** Number of arc instances. */
	readonly count: number;
	/** Interleaved Float32Array of length count * strideFloats. */
	readonly data: Float32Array;
}

function resolveActiveLimit(
	parsed: ParsedVeratop1,
	meta: RevealMetaFile,
	options?: TopographyBufferOptions,
): number {
	if (options?.activeLimit !== undefined) {
		return Math.max(0, Math.min(options.activeLimit, meta.files.length, parsed.nodeCount));
	}
	const includeTests = options?.includeTests ?? true;
	return includeTests
		? Math.min(meta.files.length, parsed.nodeCount)
		: Math.min(meta.meta.prod_file_count, parsed.nodeCount);
}

/**
 * Pack deterministic per-node instance attributes (x, y, radius, domainId, guardFlags).
 *
 * @param parsed - Parsed VERATOP1 graph artifact.
 * @param meta - Matching reveal-meta.json document.
 * @param options - Optional test/active-limit filters.
 * @returns Flat Float32Array instance buffer with 5-float stride.
 */
export function packNodeInstanceBuffers(
	parsed: ParsedVeratop1,
	meta: RevealMetaFile,
	options?: TopographyBufferOptions,
): NodeInstanceBuffers {
	const activeLimit = resolveActiveLimit(parsed, meta, options);
	const data = new Float32Array(activeLimit * NODE_INSTANCE_STRIDE_FLOATS);
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		const record = meta.files[fileId];
		const offset = fileId * NODE_INSTANCE_STRIDE_FLOATS;
		data[offset] = parsed.nodeX[fileId] ?? 0;
		data[offset + 1] = parsed.nodeY[fileId] ?? 0;
		data[offset + 2] = parsed.nodeRadius[fileId] ?? 0;
		data[offset + 3] = record?.[3] ?? 0;
		data[offset + 4] = record?.[9] ?? 0;
	}
	return {
		strideFloats: NODE_INSTANCE_STRIDE_FLOATS,
		strideBytes: NODE_INSTANCE_STRIDE_BYTES,
		count: activeLimit,
		data,
	};
}

/**
 * Pack deterministic per-arc quadratic Bezier instance attributes using C2 crate centroids.
 *
 * @param parsed - Parsed VERATOP1 graph artifact.
 * @param meta - Matching reveal-meta.json document.
 * @param options - Optional facade/test/active-limit filters.
 * @returns Flat Float32Array instance buffer with 9-float stride.
 */
export function packArcInstanceBuffers(
	parsed: ParsedVeratop1,
	meta: RevealMetaFile,
	options?: TopographyBufferOptions,
): ArcInstanceBuffers {
	const activeLimit = resolveActiveLimit(parsed, meta, options);
	const unwrap = options?.unwrapFacades ?? false;
	const rowPtr = unwrap ? parsed.unwrappedRowPtr : parsed.rowPtr;
	const dstFile = unwrap ? parsed.unwrappedDstFile : parsed.dstFile;
	const edgeFlags = unwrap ? parsed.unwrappedEdgeFlags : parsed.edgeFlags;
	const crateCount = Math.max(meta.crates.length, 1);
	const crateSumX = new Float64Array(crateCount);
	const crateSumY = new Float64Array(crateCount);
	const crateCounts = new Uint32Array(crateCount);
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		const record = meta.files[fileId];
		if (record === undefined) {
			continue;
		}
		const crateId = record[1];
		if (crateId < 0 || crateId >= crateCount) {
			continue;
		}
		crateSumX[crateId] = (crateSumX[crateId] ?? 0) + (parsed.nodeX[fileId] ?? 0);
		crateSumY[crateId] = (crateSumY[crateId] ?? 0) + (parsed.nodeY[fileId] ?? 0);
		crateCounts[crateId] = (crateCounts[crateId] ?? 0) + 1;
	}
	const crateCentroidX = new Float32Array(crateCount);
	const crateCentroidY = new Float32Array(crateCount);
	for (let crateId = 0; crateId < crateCount; crateId += 1) {
		const count = crateCounts[crateId] ?? 0;
		if (count > 0) {
			crateCentroidX[crateId] = (crateSumX[crateId] ?? 0) / count;
			crateCentroidY[crateId] = (crateSumY[crateId] ?? 0) / count;
		}
	}
	let activeEdges = 0;
	for (let src = 0; src < activeLimit; src += 1) {
		const start = rowPtr[src] ?? 0;
		const end = rowPtr[src + 1] ?? start;
		for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
			if ((dstFile[edgeIndex] ?? 0) < activeLimit) {
				activeEdges += 1;
			}
		}
	}
	const data = new Float32Array(activeEdges * ARC_INSTANCE_STRIDE_FLOATS);
	let writeCursor = 0;
	for (let src = 0; src < activeLimit; src += 1) {
		const start = rowPtr[src] ?? 0;
		const end = rowPtr[src + 1] ?? start;
		const srcRecord = meta.files[src];
		const srcCrateId = srcRecord?.[1] ?? 0;
		const srcX = parsed.nodeX[src] ?? 0;
		const srcY = parsed.nodeY[src] ?? 0;
		for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
			const dst = dstFile[edgeIndex] ?? 0;
			if (dst >= activeLimit) {
				continue;
			}
			const dstRecord = meta.files[dst];
			const dstCrateId = dstRecord?.[1] ?? 0;
			const dstX = parsed.nodeX[dst] ?? 0;
			const dstY = parsed.nodeY[dst] ?? 0;
			const ctrlX =
				((crateCentroidX[srcCrateId] ?? 0) + (crateCentroidX[dstCrateId] ?? 0)) / 2;
			const ctrlY =
				((crateCentroidY[srcCrateId] ?? 0) + (crateCentroidY[dstCrateId] ?? 0)) / 2;
			const offset = writeCursor * ARC_INSTANCE_STRIDE_FLOATS;
			data[offset] = srcX;
			data[offset + 1] = srcY;
			data[offset + 2] = ctrlX;
			data[offset + 3] = ctrlY;
			data[offset + 4] = dstX;
			data[offset + 5] = dstY;
			data[offset + 6] = edgeFlags[edgeIndex] ?? 0;
			data[offset + 7] = src;
			data[offset + 8] = dst;
			writeCursor += 1;
		}
	}
	return {
		strideFloats: ARC_INSTANCE_STRIDE_FLOATS,
		strideBytes: ARC_INSTANCE_STRIDE_BYTES,
		count: activeEdges,
		data,
	};
}
