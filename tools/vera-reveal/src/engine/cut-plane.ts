/**
 * Generalized single- and multi-subsystem Cut-Plane operator (spec section 2.4).
 */

import type { NodeSelection, NodeRef, RevealMetaFile } from "../shared/contracts";
import type { ParsedVeratop1 } from "./veratop-reader";

const FLAG_LAYER_VIOLATION = 1 << 3;
const FLAG_LAYER_PIN_DEBT = 1 << 4;
const FLAG_USES_SIM_MUT_SYMBOL = 1 << 5;
const FLAG_IS_GLOB_IMPORT = 1 << 9;

/** Options for cut-plane computation. */
export interface CutPlaneOptions {
	/** Whether to use facade-unwrapped edges. */
	readonly unwrapFacades: boolean;
	/** Optional symbol IDs virtually pruned for What-If analysis. */
	readonly prunedSymbolIds?: readonly number[];
	/** Whether test files participate (default true). */
	readonly includeTests?: boolean;
}

/** One aggregated directed cell in the cut-plane matrix. */
export interface CutPlaneCell {
	/** Number of file-to-file crossing edges in this cell. */
	readonly fileCrossings: number;
	/** Number of unique pub symbols imported across these crossings. */
	readonly uniquePubSymbols: number;
	/** Number of crossings flagged with USES_SIM_MUT_SYMBOL. */
	readonly simMutCount: number;
	/** Number of crossings flagged with IS_LAYER_PIN_DEBT. */
	readonly layerPinCount: number;
	/** Number of crossings flagged with IS_LAYER_VIOLATION. */
	readonly violationCount: number;
}

/** Ranked leaking pub symbol bottleneck. */
export interface LeakRankedSymbol {
	/** C4 symbol ID. */
	readonly symbolId: number;
	/** LeakWeight bottleneck score. */
	readonly leakWeight: number;
	/** Number of distinct external source files importing this symbol. */
	readonly externalCallerFiles: number;
	/** Whether any importing edge takes &mut Simulation. */
	readonly simMut: boolean;
	/** Whether any importing edge is pinned layer debt. */
	readonly layerPin: boolean;
	/** Whether any importing edge is a LAYER_RULES violation. */
	readonly layerViolation: boolean;
}

/** Ingress or egress surface summary for the exterior boundary. */
export interface CutPlaneSideSummary {
	/** Number of directed crossing edges on this side. */
	readonly fileCrossings: number;
	/** Number of unique symbols crossing on this side. */
	readonly symbolCount: number;
	/** Egress crossings targeting Foundation Vocabulary crates. */
	readonly foundationFileCrossings: number;
	/** Egress crossings targeting stateful coupling crates. */
	readonly statefulFileCrossings: number;
	/** Unique symbols crossing into Foundation Vocabulary crates. */
	readonly foundationSymbols: number;
	/** Unique symbols crossing into stateful coupling crates. */
	readonly statefulSymbols: number;
}

/** Aggregate surface width score for the cut-plane. */
export interface CutPlaneSurfaceWidth {
	/** Distinct exterior files importing into selected partitions. */
	readonly ingressFiles: number;
	/** Unique symbols imported into selected partitions. */
	readonly ingressSymbols: number;
	/** Distinct target crates exported to from selected partitions. */
	readonly egressCrates: number;
	/** Unique symbols exported from selected partitions. */
	readonly egressSymbols: number;
	/** Ingress edges importing &mut Simulation symbols. */
	readonly simMutEntryPoints: number;
	/** Crossing edges pinned as layer debt. */
	readonly layerPinDebt: number;
	/** Crossing edges violating LAYER_RULES. */
	readonly layerViolations: number;
	/** Reduction percentage from virtual symbol pruning. */
	readonly virtualReductionPct: number;
}

/** Complete generalized cut-plane result. */
export interface CutPlaneResult {
	/** Number of selected partitions m. */
	readonly partitionCount: number;
	/** Aggregate exterior ingress summary. */
	readonly ingress: CutPlaneSideSummary;
	/** Aggregate exterior egress summary. */
	readonly egress: CutPlaneSideSummary;
	/** (m+1) x (m+1) directed matrix indexed 0=exterior, 1..m=partitions. */
	readonly matrix: readonly (readonly CutPlaneCell[])[];
	/** Surface width metrics. */
	readonly surfaceWidth: CutPlaneSurfaceWidth;
	/** Ranked leaking symbols ordered by (-leakWeight, symbolId). */
	readonly leakRanking: readonly LeakRankedSymbol[];
	/** Number of edges virtually severed by pruning all their symbols. */
	readonly severedEdgeCount: number;
}

interface LeakAcc {
	callers: number | Set<number>;
	simMut: boolean;
	layerPin: boolean;
	layerViolation: boolean;
}

function addCaller(acc: LeakAcc, callerFileId: number): void {
	if (typeof acc.callers === "number") {
		if (acc.callers !== callerFileId) {
			acc.callers = new Set<number>([acc.callers, callerFileId]);
		}
		return;
	}
	acc.callers.add(callerFileId);
}

function callerCount(acc: LeakAcc): number {
	return typeof acc.callers === "number" ? 1 : acc.callers.size;
}

/**
 * Resolve a NodeRef to active dense file IDs.
 *
 * @param ref - Node reference at C1, C2, or C3.
 * @param meta - Matching reveal-meta.json document.
 * @param activeLimit - Active file ID limit.
 * @returns Sorted dense file IDs represented by the reference.
 */
export function resolveNodeRefFileIds(
	ref: NodeRef,
	meta: RevealMetaFile,
	activeLimit: number,
): number[] {
	const files: number[] = [];
	if (ref.level === 3) {
		if (ref.id >= 0 && ref.id < activeLimit) {
			files.push(ref.id);
		}
		return files;
	}
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		const record = meta.files[fileId];
		if (record === undefined) {
			continue;
		}
		if (ref.level === 1) {
			if (record[3] === ref.id) {
				files.push(fileId);
			}
		} else if (ref.level === 2) {
			const lens = ref.c2Lens ?? "crates";
			if (lens === "crates" ? record[1] === ref.id : record[2] === ref.id) {
				files.push(fileId);
			}
		}
	}
	return files;
}

function isFoundationCrate(meta: RevealMetaFile, fileId: number): boolean {
	const record = meta.files[fileId];
	if (record === undefined) {
		return false;
	}
	const crate = meta.crates[record[1]];
	if (crate === undefined) {
		return false;
	}
	return (
		crate.stratum === 0 ||
		crate.package === "vera20k-values" ||
		crate.package === "vera20k-util" ||
		crate.package.endsWith("-abi")
	);
}

/**
 * Compute a generalized single- or multi-subsystem cut-plane surface.
 *
 * @param parsed - Parsed VERATOP1 artifact.
 * @param meta - Matching reveal-meta.json document.
 * @param partitions - Disjoint user-selected node partitions S_1..S_m.
 * @param options - Facade unwrap, test filter, and virtual pruning options.
 * @returns Matrix, ingress/egress, surface width, leak ranking, and severed count.
 */
export function computeCutPlane(
	parsed: ParsedVeratop1,
	meta: RevealMetaFile,
	partitions: readonly NodeSelection[],
	options: CutPlaneOptions,
): CutPlaneResult {
	const includeTests = options.includeTests ?? true;
	const activeLimit = includeTests
		? Math.min(meta.files.length, parsed.nodeCount)
		: Math.min(meta.meta.prod_file_count, parsed.nodeCount);
	const partitionCount = partitions.length;
	const dimension = partitionCount + 1;
	const partOfFile = new Int32Array(activeLimit);
	for (let partitionIndex = 0; partitionIndex < partitionCount; partitionIndex += 1) {
		const partition = partitions[partitionIndex];
		if (partition === undefined) {
			continue;
		}
		const partId = partitionIndex + 1;
		for (const ref of partition.nodeIds) {
			for (const fileId of resolveNodeRefFileIds(ref, meta, activeLimit)) {
				if (partOfFile[fileId] === 0) {
					partOfFile[fileId] = partId;
				}
			}
		}
	}
	const rowPtr = options.unwrapFacades ? parsed.unwrappedRowPtr : parsed.rowPtr;
	const dstFile = options.unwrapFacades ? parsed.unwrappedDstFile : parsed.dstFile;
	const edgeFlags = options.unwrapFacades ? parsed.unwrappedEdgeFlags : parsed.edgeFlags;
	const symSliceOff = options.unwrapFacades ? parsed.unwrappedSymSliceOff : parsed.symSliceOff;
	const edgeSymIds = options.unwrapFacades ? parsed.unwrappedEdgeSymIds : parsed.edgeSymIds;
	const cellCount = dimension * dimension;
	const fileCrossings = new Uint32Array(cellCount);
	const simMutCount = new Uint32Array(cellCount);
	const layerPinCount = new Uint32Array(cellCount);
	const violationCount = new Uint32Array(cellCount);
	const cellSymbolSets: (Set<number> | undefined)[] = Array.from(
		{ length: cellCount },
		() => undefined,
	);
	const prunedSet = new Set(options.prunedSymbolIds ?? []);
	const hasPruning = prunedSet.size > 0;
	let ingressFiles = 0;
	let ingressSymbolsCount = 0;
	let egressCrates = 0;
	let egressSymbolsCount = 0;
	let foundationFileCrossings = 0;
	let statefulFileCrossings = 0;
	let foundationSymbolsCount = 0;
	let statefulSymbolsCount = 0;
	let simMutEntryPoints = 0;
	let layerPinDebt = 0;
	let layerViolations = 0;
	let beforeCrossingEdges = 0;
	let activeCrossingEdges = 0;
	let severedEdgeCount = 0;
	const ingressSources = new Set<number>();
	const ingressSymbols = new Set<number>();
	const egressSymbols = new Set<number>();
	const foundationSymbols = new Set<number>();
	const statefulSymbols = new Set<number>();
	const egressCrateSet = new Set<number>();
	const leaks = new Map<number, LeakAcc>();

	for (let srcFile = 0; srcFile < activeLimit; srcFile += 1) {
		const srcPart = partOfFile[srcFile] ?? 0;
		const start = rowPtr[srcFile] ?? 0;
		const end = rowPtr[srcFile + 1] ?? start;
		for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
			const dstFileId = dstFile[edgeIndex] ?? 0;
			if (dstFileId >= activeLimit) {
				continue;
			}
			const dstPart = partOfFile[dstFileId] ?? 0;
			if (srcPart === dstPart) {
				continue;
			}
			beforeCrossingEdges += 1;
			const flags = edgeFlags[edgeIndex] ?? 0;
			const symStart = symSliceOff[edgeIndex] ?? 0;
			const symEnd = symSliceOff[edgeIndex + 1] ?? symStart;
			if (hasPruning && symEnd > symStart) {
				let keptAny = false;
				for (let symIndex = symStart; symIndex < symEnd; symIndex += 1) {
					const symbolId = edgeSymIds[symIndex];
					if (symbolId !== undefined && !prunedSet.has(symbolId)) {
						keptAny = true;
						break;
					}
				}
				if (!keptAny && (flags & FLAG_IS_GLOB_IMPORT) === 0) {
					severedEdgeCount += 1;
					continue;
				}
			}
			activeCrossingEdges += 1;
			const cellIndex = srcPart * dimension + dstPart;
			fileCrossings[cellIndex] = (fileCrossings[cellIndex] ?? 0) + 1;
			const isSimMut = (flags & FLAG_USES_SIM_MUT_SYMBOL) !== 0;
			const isLayerPin = (flags & FLAG_LAYER_PIN_DEBT) !== 0;
			const isViolation = (flags & FLAG_LAYER_VIOLATION) !== 0;
			if (isSimMut) {
				simMutCount[cellIndex] = (simMutCount[cellIndex] ?? 0) + 1;
			}
			if (isLayerPin) {
				layerPinCount[cellIndex] = (layerPinCount[cellIndex] ?? 0) + 1;
				layerPinDebt += 1;
			}
			if (isViolation) {
				violationCount[cellIndex] = (violationCount[cellIndex] ?? 0) + 1;
				layerViolations += 1;
			}
			let cellSymbols = cellSymbolSets[cellIndex];
			if (cellSymbols === undefined && symEnd > symStart) {
				cellSymbols = new Set<number>();
				cellSymbolSets[cellIndex] = cellSymbols;
			}
			const isIngress = srcPart === 0 && dstPart > 0;
			const isEgress = srcPart > 0 && dstPart === 0;
			const foundation = isEgress ? isFoundationCrate(meta, dstFileId) : false;
			const dstRecord = isEgress ? meta.files[dstFileId] : undefined;
			const dstCrateId = dstRecord?.[1] ?? -1;
			if (isIngress) {
				ingressSources.add(srcFile);
				if (isSimMut) {
					simMutEntryPoints += 1;
				}
			}
			if (isEgress) {
				if (dstCrateId >= 0) {
					egressCrateSet.add(dstCrateId);
				}
				if (foundation) {
					foundationFileCrossings += 1;
				} else {
					statefulFileCrossings += 1;
				}
			}
			for (let symIndex = symStart; symIndex < symEnd; symIndex += 1) {
				const symbolId = edgeSymIds[symIndex];
				if (symbolId === undefined || (hasPruning && prunedSet.has(symbolId))) {
					continue;
				}
				cellSymbols?.add(symbolId);
				if (isIngress) {
					ingressSymbols.add(symbolId);
				}
				if (isEgress) {
					egressSymbols.add(symbolId);
					if (foundation) {
						foundationSymbols.add(symbolId);
					} else {
						statefulSymbols.add(symbolId);
					}
				}
				let leak = leaks.get(symbolId);
				if (leak === undefined) {
					leak = {
						callers: srcFile,
						simMut: false,
						layerPin: false,
						layerViolation: false,
					};
					leaks.set(symbolId, leak);
				} else {
					addCaller(leak, srcFile);
				}
				if (isSimMut) {
					leak.simMut = true;
				}
				if (isLayerPin) {
					leak.layerPin = true;
				}
				if (isViolation) {
					leak.layerViolation = true;
				}
			}
		}
	}
	ingressFiles = ingressSources.size;
	ingressSymbolsCount = ingressSymbols.size;
	egressCrates = egressCrateSet.size;
	egressSymbolsCount = egressSymbols.size;
	foundationSymbolsCount = foundationSymbols.size;
	statefulSymbolsCount = statefulSymbols.size;
	const matrix: CutPlaneCell[][] = [];
	for (let row = 0; row < dimension; row += 1) {
		const cells: CutPlaneCell[] = [];
		for (let col = 0; col < dimension; col += 1) {
			const cellIndex = row * dimension + col;
			cells.push({
				fileCrossings: fileCrossings[cellIndex] ?? 0,
				uniquePubSymbols: cellSymbolSets[cellIndex]?.size ?? 0,
				simMutCount: simMutCount[cellIndex] ?? 0,
				layerPinCount: layerPinCount[cellIndex] ?? 0,
				violationCount: violationCount[cellIndex] ?? 0,
			});
		}
		matrix.push(cells);
	}
	const ingressCell = matrix[0]?.[1];
	const egressCell = matrix[1]?.[0];
	const ingressSummary: CutPlaneSideSummary = {
		fileCrossings: ingressFileCount(matrix, dimension, true),
		symbolCount: ingressSymbolsCount,
		foundationFileCrossings: 0,
		statefulFileCrossings: 0,
		foundationSymbols: 0,
		statefulSymbols: 0,
	};
	const egressSummary: CutPlaneSideSummary = {
		fileCrossings: ingressFileCount(matrix, dimension, false),
		symbolCount: egressSymbolsCount,
		foundationFileCrossings,
		statefulFileCrossings,
		foundationSymbols: foundationSymbolsCount,
		statefulSymbols: statefulSymbolsCount,
	};
	void ingressCell;
	void egressCell;
	const leakRanking: LeakRankedSymbol[] = Array.from(leaks.entries()).map(([symbolId, leak]) => {
		const callers = callerCount(leak);
		const factor =
			1 + (leak.simMut ? 2 : 0) + (leak.layerPin ? 1.5 : 0) + (leak.layerViolation ? 3 : 0);
		return {
			symbolId,
			leakWeight: callers * factor,
			externalCallerFiles: callers,
			simMut: leak.simMut,
			layerPin: leak.layerPin,
			layerViolation: leak.layerViolation,
		};
	});
	leakRanking.sort(
		(left, right) => right.leakWeight - left.leakWeight || left.symbolId - right.symbolId,
	);
	const virtualReductionPct =
		beforeCrossingEdges > 0
			? ((beforeCrossingEdges - activeCrossingEdges) / beforeCrossingEdges) * 100
			: 0;
	return {
		partitionCount,
		ingress: ingressSummary,
		egress: egressSummary,
		matrix,
		surfaceWidth: {
			ingressFiles,
			ingressSymbols: ingressSymbolsCount,
			egressCrates,
			egressSymbols: egressSymbolsCount,
			simMutEntryPoints,
			layerPinDebt,
			layerViolations,
			virtualReductionPct,
		},
		leakRanking,
		severedEdgeCount,
	};
}

function ingressFileCount(
	matrix: readonly (readonly CutPlaneCell[])[],
	dimension: number,
	ingress: boolean,
): number {
	let total = 0;
	for (let index = 1; index < dimension; index += 1) {
		const cell = ingress ? matrix[0]?.[index] : matrix[index]?.[0];
		total += cell?.fileCrossings ?? 0;
	}
	return total;
}
