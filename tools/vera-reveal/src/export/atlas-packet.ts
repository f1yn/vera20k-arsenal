/**
 * Deterministic, token-budgeted Harness Atlas Packet formatter (INV-16).
 */

import { computeCutPlane, resolveNodeRefFileIds, type CutPlaneResult } from "../engine/cut-plane";
import type { ProjectedGraph } from "../engine/projection";
import { readSymbolRecord, type ParsedVeratop1 } from "../engine/veratop-reader";
import {
	EdgeFlags,
	NodeGuardFlags,
	type CompactFileRecord,
	type NodeRef,
	type NodeSelection,
	type PacketScope,
	type RevealMetaFile,
} from "../shared/contracts";
import type { LaidOutSubgraph } from "../worker/elk-layout";
import { exportSubgraphToMermaid } from "./mermaid-exporter";

/** Default character budget ceiling for a Harness Atlas Packet. */
export const DEFAULT_ATLAS_MAX_CHARS = 60_000;

/** Default number of ranked files included in Reading Order. */
export const DEFAULT_READING_ORDER_LIMIT = 10;

/** Input contract for deterministic Harness Atlas Packet generation. */
export interface AtlasPacketInput {
	/** Matching reveal-meta.json document. */
	readonly meta: RevealMetaFile;
	/** Optional parsed VERATOP1 graph for coupling/guard analysis. */
	readonly parsed?: ParsedVeratop1 | null;
	/** Alias for parsed (`parsedGraph`) accepted from client callers. */
	readonly parsedGraph?: ParsedVeratop1 | null;
	/** Alias for parsed (`graph`) accepted from Worker callers. */
	readonly graph?: ParsedVeratop1 | null;
	/** Active packet scope (frontier, cutplane, paths, or selection). */
	readonly scope?: PacketScope | null;
	/** Explicit cut-plane partitions S1..Sm (enables pairwise matrix). */
	readonly partitions?: readonly NodeSelection[] | null;
	/** Optional precomputed cut-plane result (avoids recomputation). */
	readonly cutPlaneResult?: CutPlaneResult | null;
	/** Alias for cutPlaneResult. */
	readonly cutPlane?: CutPlaneResult | null;
	/** Optional precomputed projected graph for Mermaid topography. */
	readonly projected?: ProjectedGraph | null;
	/** Optional precomputed ELK layout for nested Mermaid topography. */
	readonly layout?: LaidOutSubgraph | null;
	/** Maximum Markdown character budget (`null`, `Infinity`, or `<= 0` for unlimited; default `60_000`). */
	readonly maxChars?: number | null;
	/** Optional report title. */
	readonly title?: string;
	/** Active C2 container lens (default "crates"). */
	readonly c2Lens?: "crates" | "subsystems";
	/** Whether facade-unwrapped CSR edges are used. */
	readonly unwrapFacades?: boolean;
	/** Whether test files participate (default true). */
	readonly includeTests?: boolean;
	/** Optional virtually pruned C4 symbol IDs. */
	readonly prunedSymbolIds?: readonly number[];
}

/** Statistics block returned alongside packet Markdown and Mermaid. */
export interface AtlasPacketStats {
	/** Final Markdown character count. */
	readonly chars: number;
	/** Character budget ceiling enforced on Markdown. */
	readonly maxChars: number;
	/** Whether budget truncation omitted or clipped content. */
	readonly truncated: boolean;
	/** Commit SHA cited in the provenance header. */
	readonly commit_sha: string;
	/** Total indexed file count cited in the provenance header. */
	readonly total_files: number;
}

/** Output contract for a deterministic Harness Atlas Packet. */
export interface AtlasPacketOutput {
	/** Complete Markdown packet bounded by `stats.maxChars`. */
	readonly markdown: string;
	/** Valid quoted Mermaid flowchart emitted in Section 1. */
	readonly mermaid: string;
	/** Exact character/token budget and provenance stats. */
	readonly stats: AtlasPacketStats;
}

interface NormalizedPacketInput {
	readonly meta: RevealMetaFile;
	readonly parsed: ParsedVeratop1 | null;
	readonly scope: PacketScope;
	readonly partitions: readonly NodeSelection[];
	readonly cutPlaneResult: CutPlaneResult | null;
	readonly projected: ProjectedGraph | null;
	readonly layout: LaidOutSubgraph | null;
	readonly maxChars: number;
	readonly title: string;
	readonly c2Lens: "crates" | "subsystems";
	readonly unwrapFacades: boolean;
	readonly includeTests: boolean;
	readonly prunedSymbolIds: readonly number[];
}

interface SymbolCrossAcc {
	readonly callers: Set<number>;
	readonly targetCrates: Set<number>;
	crossings: number;
	flags: number;
}

interface OmittedCounts {
	ingress: number;
	egressFoundation: number;
	egressStateful: number;
	matrix: number;
	guards: number;
	reading: number;
}

const KIND_NAMES = ["fn", "struct", "enum", "trait", "type", "const", "static", "mod"] as const;

function isParsedGraph(value: unknown): value is ParsedVeratop1 {
	return (
		typeof value === "object" &&
		value !== null &&
		"rowPtr" in value &&
		"symbolRecordsOffset" in value &&
		"nodeCount" in value
	);
}

function normalizePacketInput(
	first: AtlasPacketInput | ParsedVeratop1,
	second?: RevealMetaFile,
	third?: Partial<AtlasPacketInput>,
): NormalizedPacketInput {
	let raw: AtlasPacketInput;
	if (isParsedGraph(first)) {
		if (second === undefined) {
			throw new Error("buildHarnessAtlasPacket requires reveal-meta.json");
		}
		raw = { ...third, meta: second, parsed: first };
	} else {
		raw = first;
	}
	const meta = raw.meta;
	const parsed = raw.parsed ?? raw.parsedGraph ?? raw.graph ?? null;
	const scope: PacketScope = raw.scope ?? {
		kind: "selection",
		nodeIds: [],
	};
	const explicitPartitions = (raw.partitions ?? []).filter(
		(partition) => partition.nodeIds.length > 0,
	);
	const partitions =
		explicitPartitions.length > 0
			? explicitPartitions
			: scope.nodeIds.length > 0
				? [{ label: scope.label ?? "S1", nodeIds: scope.nodeIds }]
				: [];
	const maxCharsRaw = raw.maxChars;
	const maxChars =
		maxCharsRaw === null ||
		maxCharsRaw === Number.POSITIVE_INFINITY ||
		(maxCharsRaw !== undefined && maxCharsRaw <= 0)
			? Number.POSITIVE_INFINITY
			: Math.max(
					1,
					Math.trunc(
						maxCharsRaw !== undefined && Number.isFinite(maxCharsRaw)
							? maxCharsRaw
							: DEFAULT_ATLAS_MAX_CHARS,
					),
				);
	const titleRaw = (raw.title ?? "VERA Reveal Atlas Packet").replace(/\s+/g, " ").trim();
	const title = titleRaw === "" ? "VERA Reveal Atlas Packet" : titleRaw;
	const unwrapFacades = raw.unwrapFacades ?? false;
	const includeTests = raw.includeTests ?? true;
	const prunedSymbolIds = raw.prunedSymbolIds ?? [];
	const cutPlaneResult =
		raw.cutPlaneResult ??
		raw.cutPlane ??
		(parsed !== null && partitions.length > 0
			? computeCutPlane(parsed, meta, partitions, {
					unwrapFacades,
					includeTests,
					...(prunedSymbolIds.length > 0 ? { prunedSymbolIds } : {}),
				})
			: null);
	return {
		meta,
		parsed,
		scope,
		partitions,
		cutPlaneResult,
		projected: raw.projected ?? null,
		layout: raw.layout ?? null,
		maxChars,
		title,
		c2Lens: raw.c2Lens ?? "crates",
		unwrapFacades,
		includeTests,
		prunedSymbolIds,
	};
}

function escapeMermaidLabel(value: string): string {
	return value
		.replace(/\r?\n/g, " ")
		.replace(/"/g, "#quot;")
		.replace(/</g, "#lt;")
		.replace(/>/g, "#gt;");
}

function quoteMermaidLabel(value: string): string {
	return `["${escapeMermaidLabel(value)}"]`;
}

function escapeMarkdownHtml(value: string): string {
	return value.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function mdCell(value: string): string {
	return escapeMarkdownHtml(value.replace(/\|/g, "\\|").replace(/\r?\n/g, " "));
}

function mdCode(value: string): string {
	return `\`${escapeMarkdownHtml(value.replace(/`/g, "'"))}\``;
}

function edgeWeightLabel(rawEdgeCount: number, uniqueSymbolCount: number): string {
	return `${rawEdgeCount} files · ${uniqueSymbolCount} syms`;
}

function mermaidId(base: string, used: Set<string>): string {
	let candidate = base.replace(/[^A-Za-z0-9_]/g, "_");
	if (candidate === "" || /^[0-9]/.test(candidate)) {
		candidate = `n_${candidate}`;
	}
	let suffix = 2;
	while (used.has(candidate)) {
		candidate = `${base.replace(/[^A-Za-z0-9_]/g, "_")}_${suffix}`;
		suffix += 1;
	}
	used.add(candidate);
	return candidate;
}

function labelForNodeRef(ref: NodeRef, meta: RevealMetaFile): string {
	if (ref.level === 1) {
		return meta.domains[ref.id]?.label ?? `C1:${ref.id}`;
	}
	if (ref.level === 2) {
		const lens = ref.c2Lens ?? "crates";
		return lens === "crates"
			? (meta.crates[ref.id]?.package ?? `crate:${ref.id}`)
			: (meta.subsystems[ref.id]?.name ?? `sub:${ref.id}`);
	}
	if (ref.level === 3) {
		return meta.files[ref.id]?.[0] ?? `file:${ref.id}`;
	}
	return `sym:${ref.id}`;
}

function mermaidFromProjected(projected: ProjectedGraph, meta: RevealMetaFile): string {
	const used = new Set<string>();
	const ids = new Map<string, string>();
	for (const node of projected.nodes) {
		ids.set(node.key, mermaidId(node.key, used));
	}
	const lines: string[] = ["flowchart LR"];
	for (const node of projected.nodes) {
		const id = ids.get(node.key);
		if (id === undefined) {
			continue;
		}
		let label = node.key;
		if (node.level === 1) {
			label = meta.domains[node.id]?.label ?? node.key;
		} else if (node.level === 2) {
			if (node.key.includes(":subsystems:")) {
				label = meta.subsystems[node.id]?.name ?? node.key;
			} else {
				label = meta.crates[node.id]?.package ?? node.key;
			}
		} else {
			label = meta.files[node.id]?.[0] ?? node.key;
		}
		lines.push(`  ${id}${quoteMermaidLabel(label)}`);
	}
	for (const edge of projected.edges) {
		const srcId = ids.get(edge.srcKey);
		const dstId = ids.get(edge.dstKey);
		if (srcId === undefined || dstId === undefined) {
			continue;
		}
		lines.push(
			`  ${srcId} -->|"${escapeMermaidLabel(edgeWeightLabel(edge.rawEdgeCount, edge.uniqueSymbolCount))}"| ${dstId}`,
		);
	}
	return lines.join("\n");
}

function mermaidFromCutPlane(
	cutPlaneResult: CutPlaneResult,
	partitions: readonly NodeSelection[],
	meta: RevealMetaFile,
): string {
	const dimension = cutPlaneResult.matrix.length;
	const labels: string[] = ["Exterior"];
	for (let index = 1; index < dimension; index += 1) {
		const partition = partitions[index - 1];
		const fallback = `S${index}`;
		if (partition !== undefined) {
			const firstRef = partition.nodeIds[0];
			const refLabel =
				firstRef !== undefined
					? labelForNodeRef(firstRef, meta)
					: (partition.label ?? fallback);
			labels.push(
				partition.label !== undefined && partition.nodeIds.length > 1
					? `${partition.label}: ${refLabel}`
					: refLabel,
			);
		} else {
			labels.push(fallback);
		}
	}
	const ids = labels.map((_, index) => (index === 0 ? "EXT" : `S${index}`));
	const lines: string[] = ["flowchart LR"];
	for (let index = 0; index < labels.length; index += 1) {
		lines.push(
			`  ${ids[index] ?? `N${index}`}${quoteMermaidLabel(labels[index] ?? `N${index}`)}`,
		);
	}
	for (let row = 0; row < dimension; row += 1) {
		for (let col = 0; col < dimension; col += 1) {
			if (row === col) {
				continue;
			}
			const cell = cutPlaneResult.matrix[row]?.[col];
			if (cell === undefined || cell.fileCrossings === 0) {
				continue;
			}
			const srcId = ids[row] ?? `N${row}`;
			const dstId = ids[col] ?? `N${col}`;
			lines.push(
				`  ${srcId} -->|"${escapeMermaidLabel(edgeWeightLabel(cell.fileCrossings, cell.uniquePubSymbols))}"| ${dstId}`,
			);
		}
	}
	return lines.join("\n");
}

function buildMermaid(input: NormalizedPacketInput): string {
	if (input.layout !== null) {
		return exportSubgraphToMermaid(input.layout, input.meta).trimEnd();
	}
	if (input.projected !== null) {
		return mermaidFromProjected(input.projected, input.meta);
	}
	if (input.cutPlaneResult !== null) {
		return mermaidFromCutPlane(input.cutPlaneResult, input.partitions, input.meta);
	}
	return 'flowchart LR\n  VERA20k["VERA20k"]';
}

function resolveInteriorFiles(input: NormalizedPacketInput, activeLimit: number): Set<number> {
	const interior = new Set<number>();
	if (input.partitions.length > 0) {
		for (const partition of input.partitions) {
			for (const ref of partition.nodeIds) {
				for (const fileId of resolveNodeRefFileIds(ref, input.meta, activeLimit)) {
					interior.add(fileId);
				}
			}
		}
		return interior;
	}
	if (input.projected !== null) {
		for (const node of input.projected.nodes) {
			let ref: NodeRef;
			if (node.level === 1) {
				ref = { level: 1, id: node.id };
			} else if (node.level === 2) {
				ref = {
					level: 2,
					id: node.id,
					c2Lens: node.key.includes(":subsystems:") ? "subsystems" : "crates",
				};
			} else {
				ref = { level: 3, id: node.id };
			}
			for (const fileId of resolveNodeRefFileIds(ref, input.meta, activeLimit)) {
				interior.add(fileId);
			}
		}
	}
	return interior;
}

function isFoundationCrate(meta: RevealMetaFile, crateId: number): boolean {
	const crate = meta.crates[crateId];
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

function symbolFlagsLabel(flags: number, kindCode: number, kindAndFlags: number): string {
	const labels: string[] = [KIND_NAMES[kindCode] ?? "fn"];
	if ((kindAndFlags & (1 << 5)) !== 0 || (flags & EdgeFlags.USES_SIM_MUT_SYMBOL) !== 0) {
		labels.push("&mut Sim");
	} else if ((kindAndFlags & (1 << 4)) !== 0) {
		labels.push("&Sim");
	}
	if (kindCode === 3) {
		labels.push("trait");
	}
	if ((flags & EdgeFlags.IMPORTS_TRAIT) !== 0) {
		labels.push("IMPORTS_TRAIT");
	}
	if ((flags & EdgeFlags.IS_LAYER_PIN_DEBT) !== 0) {
		labels.push("LAYER_PIN");
	}
	if ((flags & EdgeFlags.IS_LAYER_VIOLATION) !== 0) {
		labels.push("LAYER_VIOLATION");
	}
	if ((flags & EdgeFlags.IS_GLOB_IMPORT) !== 0) {
		labels.push("GLOB");
	}
	if ((flags & EdgeFlags.IS_APPROX_MATCH) !== 0) {
		labels.push("APPROX");
	}
	return labels.map((label) => mdCode(label)).join(" · ");
}

function callerList(meta: RevealMetaFile, callers: Set<number>): string {
	const names = Array.from(callers)
		.toSorted((left, right) => left - right)
		.map((fileId) => meta.files[fileId]?.[0])
		.filter((value): value is string => value !== undefined);
	if (names.length === 0) {
		return "_none_";
	}
	return names
		.slice(0, 2)
		.map((name) => mdCode(name))
		.join(", ");
}

function symbolAnchor(meta: RevealMetaFile, symbolFileId: number, line: number): string {
	const record = meta.files[symbolFileId];
	if (record === undefined) {
		return "_unrecorded_";
	}
	return mdCode(`${record[0]}:${Math.max(1, line)}`);
}

function collectVaSummary(
	parsed: ParsedVeratop1 | null,
	interior: ReadonlySet<number>,
	meta: RevealMetaFile,
): { readonly count: number; readonly samples: readonly string[] } {
	if (parsed === null || parsed.vaCount <= 0 || interior.size === 0) {
		return { count: 0, samples: [] };
	}
	const view = new DataView(parsed.buffer);
	let count = 0;
	const samples: string[] = [];
	for (let index = 0; index < parsed.vaCount; index += 1) {
		const entryOffset = parsed.vaEntriesOffset + index * 12;
		const va = view.getUint32(entryOffset, true);
		const refCount = view.getUint16(entryOffset + 4, true);
		const refIndex = view.getUint32(entryOffset + 8, true);
		if (refIndex + refCount > parsed.vaRecordCount) {
			continue;
		}
		let matched: { readonly fileId: number; readonly line: number } | null = null;
		for (let offset = 0; offset < refCount; offset += 1) {
			const recordOffset = parsed.vaRecordsOffset + (refIndex + offset) * 8;
			const fileId = view.getUint16(recordOffset, true);
			if (interior.has(fileId)) {
				matched = { fileId, line: view.getUint32(recordOffset + 4, true) };
				break;
			}
		}
		if (matched === null) {
			continue;
		}
		count += 1;
		if (samples.length < 3) {
			const record = meta.files[matched.fileId];
			if (record !== undefined) {
				const hex = `0x${(va >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;
				samples.push(
					`${mdCode(hex)} (${symbolAnchor(meta, matched.fileId, matched.line)})`,
				);
			}
		}
	}
	return { count, samples };
}

function sampleFileAnchors(meta: RevealMetaFile, fileIds: readonly number[]): string {
	if (fileIds.length === 0) {
		return "_none_";
	}
	return fileIds
		.slice(0, 3)
		.map((fileId) => {
			const record = meta.files[fileId];
			return record !== undefined ? mdCode(`${record[0]}:1`) : "";
		})
		.filter((value) => value !== "")
		.join(", ");
}

function buildGuardRows(input: NormalizedPacketInput, interior: ReadonlySet<number>): string[] {
	if (interior.size === 0) {
		return [];
	}
	const sortedIds = Array.from(interior).toSorted((left, right) => left - right);
	const rows: string[] = [];
	const ruleEntries = Object.entries(input.meta.layer_rules);
	const ruleSample = ruleEntries
		.slice(0, 4)
		.map(([source, targets]) => `${source}→${targets.join("/")}`)
		.join(", ");
	rows.push(
		`- LAYER_RULES: ${ruleEntries.length} rule source(s)${ruleSample !== "" ? ` (${ruleSample})` : ""}`,
	);

	const flagFiles = (bit: number): number[] =>
		sortedIds.filter((fileId) => ((input.meta.files[fileId]?.[9] ?? 0) & bit) !== 0);
	const pinFiles = flagFiles(NodeGuardFlags.HAS_LAYER_PIN_DEBT);
	rows.push(
		`- CLIENT_LAYERS pins: ${pinFiles.length} file(s)${pinFiles.length > 0 ? ` — ${sampleFileAnchors(input.meta, pinFiles)}` : ""}`,
	);
	const hotEcs = flagFiles(NodeGuardFlags.IS_HOT_PARALLEL_ECS);
	rows.push(
		`- HOT_PARALLEL_ECS_MODULES: ${hotEcs.length} file(s)${hotEcs.length > 0 ? ` — ${sampleFileAnchors(input.meta, hotEcs)}` : ""}`,
	);
	const coldOrch = flagFiles(NodeGuardFlags.IS_COLD_ORCHESTRATOR);
	rows.push(
		`- COLD_FRAME_ORCHESTRATORS: ${coldOrch.length} file(s)${coldOrch.length > 0 ? ` — ${sampleFileAnchors(input.meta, coldOrch)}` : ""}`,
	);
	const poolPins = flagFiles(NodeGuardFlags.IS_POOL_ENTRY_PIN);
	rows.push(
		`- POOL_ENTRY_PINS: ${poolPins.length} file(s)${poolPins.length > 0 ? ` — ${sampleFileAnchors(input.meta, poolPins)}` : ""}`,
	);

	const simScaleAnchors: string[] = [];
	let simScaleFiles = 0;
	let simScaleLines = 0;
	for (const fileId of sortedIds) {
		const record = input.meta.files[fileId];
		if (record === undefined) {
			continue;
		}
		const lines = record[12];
		if (lines.length === 0 && (record[9] & NodeGuardFlags.HAS_SIM_SCALE) === 0) {
			continue;
		}
		simScaleFiles += 1;
		simScaleLines += lines.length;
		for (const line of lines) {
			if (simScaleAnchors.length < 4) {
				simScaleAnchors.push(mdCode(`${record[0]}:${Math.max(1, line)}`));
			}
		}
	}
	rows.push(
		`- sim-scale: ${simScaleFiles} file(s), ${simScaleLines} line(s)${simScaleAnchors.length > 0 ? ` — ${simScaleAnchors.join(", ")}` : ""}`,
	);

	const monoliths = sortedIds
		.map((fileId) => ({ fileId, record: input.meta.files[fileId] }))
		.filter(
			(
				entry,
			): entry is {
				readonly fileId: number;
				readonly record: CompactFileRecord;
			} =>
				entry.record !== undefined &&
				(entry.record[5] >= 2_000 || (entry.record[9] & NodeGuardFlags.IS_MONOLITH) !== 0),
		);
	const monolithSample = monoliths
		.slice(0, 3)
		.map((entry) => `${mdCode(`${entry.record[0]}:1`)} (${entry.record[5]} SLOC)`)
		.join(", ");
	rows.push(
		`- Monoliths (>=2,000 SLOC): ${monoliths.length} file(s)${monolithSample !== "" ? ` — ${monolithSample}` : ""}`,
	);

	const vaSummary = collectVaSummary(input.parsed, interior, input.meta);
	rows.push(
		`- gamemd.exe VAs: ${vaSummary.count} unique VA(s)${vaSummary.samples.length > 0 ? ` — ${vaSummary.samples.join(", ")}` : ""}`,
	);
	return rows;
}

function buildReadingOrderRows(
	input: NormalizedPacketInput,
	interior: ReadonlySet<number>,
	fanInByFile: Uint32Array,
	couplingEdges: ReadonlyMap<number, number>,
	couplingSymbols: ReadonlyMap<number, ReadonlySet<number>>,
): { readonly rows: string[]; readonly hidden: number } {
	if (interior.size === 0) {
		return { rows: [], hidden: 0 };
	}
	const anchorsByFile = new Map<number, number[]>();
	if (input.parsed !== null) {
		const view = new DataView(input.parsed.buffer);
		for (let index = 0; index < input.parsed.symbolCount; index += 1) {
			const recordOffset = input.parsed.symbolRecordsOffset + index * 16;
			const fileId = view.getUint16(recordOffset, true);
			if (!interior.has(fileId)) {
				continue;
			}
			const line = view.getUint32(recordOffset + 4, true);
			const list = anchorsByFile.get(fileId) ?? [];
			if (list.length < 6 && !list.includes(line)) {
				list.push(line);
				anchorsByFile.set(fileId, list);
			}
		}
	}
	const candidates = Array.from(interior).toSorted((left, right) => {
		const leftScore =
			(couplingEdges.get(left) ?? 0) * 10 + (couplingSymbols.get(left)?.size ?? 0);
		const rightScore =
			(couplingEdges.get(right) ?? 0) * 10 + (couplingSymbols.get(right)?.size ?? 0);
		if (rightScore !== leftScore) {
			return rightScore - leftScore;
		}
		const leftSloc = input.meta.files[left]?.[5] ?? 0;
		const rightSloc = input.meta.files[right]?.[5] ?? 0;
		if (rightSloc !== leftSloc) {
			return rightSloc - leftSloc;
		}
		return left - right;
	});
	const limit = Number.isFinite(input.maxChars) ? DEFAULT_READING_ORDER_LIMIT : candidates.length;
	const omitted = Math.max(0, candidates.length - limit);
	const selected = candidates.slice(0, limit);
	const rows: string[] = [];
	for (let index = 0; index < selected.length; index += 1) {
		const fileId = selected[index];
		if (fileId === undefined) {
			continue;
		}
		const record = input.meta.files[fileId];
		if (record === undefined) {
			continue;
		}
		const anchorLines = anchorsByFile.get(fileId);
		const anchors =
			anchorLines !== undefined && anchorLines.length > 0
				? anchorLines
						.toSorted((left, right) => left - right)
						.slice(0, 2)
						.map((line) => mdCode(`${record[0]}:${Math.max(1, line)}`))
						.join(", ")
				: mdCode(`${record[0]}:1`);
		const crateLabel = input.meta.crates[record[1]]?.package ?? "unknown";
		rows.push(
			`${index + 1}. ${mdCode(record[0])} — crate: ${mdCode(crateLabel)}, prod_sloc: ${record[5]}, fan_in: ${fanInByFile[fileId] ?? 0}, anchors: ${anchors}`,
		);
	}
	return { rows, hidden: omitted };
}

function renderMatrixHeader(labels: readonly string[]): string {
	return `| From \\ To | ${labels.map((label) => mdCell(label)).join(" | ")} |`;
}

/**
 * Build a deterministic, `maxChars`-bounded Harness Atlas Packet (INV-16).
 *
 * @param input - Packet scope, metadata, optional parsed graph, budget, and toggles.
 * @returns Markdown packet, Mermaid flowchart, and budget statistics.
 */
export function buildHarnessAtlasPacket(input: AtlasPacketInput): AtlasPacketOutput;
/**
 * Build a Harness Atlas Packet with positional parsed-graph arguments.
 *
 * @param parsed - Parsed VERATOP1 graph.
 * @param meta - Matching reveal-meta.json document.
 * @param options - Optional scope/partition/budget overrides.
 * @returns Markdown packet, Mermaid flowchart, and budget statistics.
 */
export function buildHarnessAtlasPacket(
	parsed: ParsedVeratop1,
	meta: RevealMetaFile,
	options?: Partial<AtlasPacketInput>,
): AtlasPacketOutput;
export function buildHarnessAtlasPacket(
	first: AtlasPacketInput | ParsedVeratop1,
	second?: RevealMetaFile,
	third?: Partial<AtlasPacketInput>,
): AtlasPacketOutput {
	const input = normalizePacketInput(first, second, third);
	const { meta, parsed, partitions, cutPlaneResult } = input;
	const activeLimit =
		parsed === null
			? Math.min(
					meta.files.length,
					input.includeTests ? meta.meta.total_file_count : meta.meta.prod_file_count,
				)
			: input.includeTests
				? Math.min(meta.files.length, parsed.nodeCount)
				: Math.min(meta.meta.prod_file_count, meta.files.length, parsed.nodeCount);
	const interior = resolveInteriorFiles(input, activeLimit);
	const mermaid = buildMermaid(input);

	const partOfFile = new Int32Array(activeLimit);
	if (partitions.length > 0) {
		for (let pIdx = 0; pIdx < partitions.length; pIdx += 1) {
			const partition = partitions[pIdx];
			if (partition === undefined) {
				continue;
			}
			for (const ref of partition.nodeIds) {
				for (const fileId of resolveNodeRefFileIds(ref, meta, activeLimit)) {
					if (partOfFile[fileId] === 0) {
						partOfFile[fileId] = pIdx + 1;
					}
				}
			}
		}
	}

	const ingressAcc = new Map<number, SymbolCrossAcc>();
	const egressAcc = new Map<number, SymbolCrossAcc>();
	const couplingEdges = new Map<number, number>();
	const couplingSymbols = new Map<number, Set<number>>();
	const fanInByFile = new Uint32Array(activeLimit);
	const prunedSet = new Set(input.prunedSymbolIds);

	const recordCoupling = (fileId: number, symbolIds: readonly number[]): void => {
		couplingEdges.set(fileId, (couplingEdges.get(fileId) ?? 0) + 1);
		let symSet = couplingSymbols.get(fileId);
		if (symSet === undefined) {
			symSet = new Set<number>();
			couplingSymbols.set(fileId, symSet);
		}
		for (const symbolId of symbolIds) {
			symSet.add(symbolId);
		}
	};

	if (parsed !== null) {
		const rowPtr = input.unwrapFacades ? parsed.unwrappedRowPtr : parsed.rowPtr;
		const dstFile = input.unwrapFacades ? parsed.unwrappedDstFile : parsed.dstFile;
		const edgeFlags = input.unwrapFacades ? parsed.unwrappedEdgeFlags : parsed.edgeFlags;
		const symSliceOff = input.unwrapFacades ? parsed.unwrappedSymSliceOff : parsed.symSliceOff;
		const edgeSymIds = input.unwrapFacades ? parsed.unwrappedEdgeSymIds : parsed.edgeSymIds;
		for (let src = 0; src < activeLimit; src += 1) {
			const srcPart = partOfFile[src] ?? 0;
			const start = rowPtr[src] ?? 0;
			const end = rowPtr[src + 1] ?? start;
			for (let edgeIndex = start; edgeIndex < end; edgeIndex += 1) {
				const dst = dstFile[edgeIndex] ?? 0;
				if (dst >= activeLimit) {
					continue;
				}
				if (interior.has(dst)) {
					fanInByFile[dst] = (fanInByFile[dst] ?? 0) + 1;
				}
				const dstPart = partOfFile[dst] ?? 0;
				if (srcPart === dstPart) {
					continue;
				}
				const symStart = symSliceOff[edgeIndex] ?? 0;
				const symEnd = symSliceOff[edgeIndex + 1] ?? symStart;
				const symbolIds: number[] = [];
				for (let symIndex = symStart; symIndex < symEnd; symIndex += 1) {
					const symbolId = edgeSymIds[symIndex];
					if (symbolId !== undefined && !prunedSet.has(symbolId)) {
						symbolIds.push(symbolId);
					}
				}
				if (interior.has(src)) {
					recordCoupling(src, symbolIds);
				}
				if (interior.has(dst)) {
					recordCoupling(dst, symbolIds);
				}
				const isIngress = srcPart === 0 && dstPart !== 0;
				const isEgress = srcPart !== 0 && dstPart === 0;
				if (!isIngress && !isEgress) {
					continue;
				}
				const accMap = isIngress ? ingressAcc : egressAcc;
				const flags = edgeFlags[edgeIndex] ?? 0;
				const dstRecord = meta.files[dst];
				for (const symbolId of symbolIds) {
					let acc = accMap.get(symbolId);
					if (acc === undefined) {
						acc = {
							callers: new Set<number>(),
							targetCrates: new Set<number>(),
							crossings: 0,
							flags: 0,
						};
						accMap.set(symbolId, acc);
					}
					acc.callers.add(src);
					if (isEgress && dstRecord !== undefined) {
						acc.targetCrates.add(dstRecord[1]);
					}
					acc.crossings += 1;
					acc.flags |= flags;
				}
			}
		}
	}

	const ingressRows: string[] = [];
	if (parsed !== null) {
		const ranked = Array.from(ingressAcc.entries()).toSorted(
			(left, right) =>
				right[1].callers.size - left[1].callers.size ||
				right[1].crossings - left[1].crossings ||
				left[0] - right[0],
		);
		for (const [symbolId, acc] of ranked) {
			if (symbolId < 0 || symbolId >= parsed.symbolCount) {
				continue;
			}
			const symbol = readSymbolRecord(parsed, symbolId);
			const kindCode = symbol.kindAndFlags & 0xf;
			ingressRows.push(
				`| ${mdCode(symbol.name)} | ${symbolAnchor(meta, symbol.fileId, symbol.line)} | ${symbolFlagsLabel(acc.flags, kindCode, symbol.kindAndFlags)} | ${acc.callers.size} | ${callerList(meta, acc.callers)} |`,
			);
		}
	}

	const egressFoundationRows: string[] = [];
	const egressStatefulRows: string[] = [];
	if (parsed !== null) {
		const ranked = Array.from(egressAcc.entries()).toSorted(
			(left, right) =>
				right[1].callers.size - left[1].callers.size ||
				right[1].crossings - left[1].crossings ||
				left[0] - right[0],
		);
		for (const [symbolId, acc] of ranked) {
			if (symbolId < 0 || symbolId >= parsed.symbolCount) {
				continue;
			}
			const symbol = readSymbolRecord(parsed, symbolId);
			const kindCode = symbol.kindAndFlags & 0xf;
			const crateIds = Array.from(acc.targetCrates);
			const foundation =
				crateIds.length > 0 &&
				crateIds.every((crateId) => isFoundationCrate(meta, crateId));
			const crateLabel =
				crateIds.length === 0
					? "unknown"
					: crateIds
							.map((crateId) => meta.crates[crateId]?.package ?? `crate:${crateId}`)
							.join("/");
			const row = `| ${mdCode(symbol.name)} | ${symbolAnchor(meta, symbol.fileId, symbol.line)} | ${symbolFlagsLabel(acc.flags, kindCode, symbol.kindAndFlags)} | ${mdCell(crateLabel)} | ${acc.callers.size} | ${callerList(meta, acc.callers)} |`;
			if (foundation) {
				egressFoundationRows.push(row);
			} else {
				egressStatefulRows.push(row);
			}
		}
	}

	const matrixRows: string[] = [];
	const matrixLabels: string[] = [];
	if (cutPlaneResult !== null) {
		const dimension = cutPlaneResult.matrix.length;
		matrixLabels.push("Ext");
		for (let index = 1; index < dimension; index += 1) {
			matrixLabels.push(partitions[index - 1]?.label ?? `S${index}`);
		}
		for (let rowIndex = 0; rowIndex < dimension; rowIndex += 1) {
			const row = cutPlaneResult.matrix[rowIndex];
			if (row === undefined) {
				continue;
			}
			const cells: string[] = [];
			for (let colIndex = 0; colIndex < dimension; colIndex += 1) {
				if (rowIndex === colIndex) {
					cells.push("—");
					continue;
				}
				const cell = row[colIndex];
				cells.push(
					cell === undefined || cell.fileCrossings === 0
						? "0"
						: `${cell.fileCrossings}/${cell.uniquePubSymbols}`,
				);
			}
			matrixRows.push(
				`| ${mdCell(matrixLabels[rowIndex] ?? `R${rowIndex}`)} | ${cells.join(" | ")} |`,
			);
		}
	}

	const guardRows = buildGuardRows(input, interior);
	const reading = buildReadingOrderRows(
		input,
		interior,
		fanInByFile,
		couplingEdges,
		couplingSymbols,
	);
	const readingRows = reading.rows;
	const omitted: OmittedCounts = {
		ingress: 0,
		egressFoundation: 0,
		egressStateful: 0,
		matrix: 0,
		guards: 0,
		reading: reading.hidden,
	};
	const showMatrix = cutPlaneResult !== null && cutPlaneResult.partitionCount >= 2;
	let truncated = false;

	const render = (): string => {
		const totalOmitted =
			omitted.ingress +
			omitted.egressFoundation +
			omitted.egressStateful +
			omitted.matrix +
			omitted.guards +
			omitted.reading;
		const lines: string[] = [`# ${input.title}`];
		if (truncated && totalOmitted > 0) {
			lines.push("", `- budget_truncated: (+${totalOmitted} more)`);
		}
		lines.push(
			"",
			"## Section 1 — Focused Topography",
			"",
			"```mermaid",
			mermaid,
			"```",
			"",
			"## Section 2 — Coupling Surface (What & Why)",
			"",
			"### Ingress Table",
			"",
		);
		if (ingressRows.length === 0 && omitted.ingress === 0) {
			lines.push("_No ingress symbols detected._");
		} else {
			lines.push("| Symbol | Anchor | Kind / Flags | External Callers | Top Callers |");
			lines.push("| --- | --- | --- | ---: | --- |");
			lines.push(...ingressRows);
			if (omitted.ingress > 0) {
				lines.push(`| (+${omitted.ingress} more) | | | | |`);
			}
		}
		lines.push("", "### Egress Table", "", "#### Foundation Vocabulary", "");
		if (egressFoundationRows.length === 0 && omitted.egressFoundation === 0) {
			lines.push("_No foundation egress symbols detected._");
		} else {
			lines.push("| Symbol | Anchor | Kind / Flags | Target Crate | Callers | Top Callers |");
			lines.push("| --- | --- | --- | --- | ---: | --- |");
			lines.push(...egressFoundationRows);
			if (omitted.egressFoundation > 0) {
				lines.push(`| (+${omitted.egressFoundation} more) | | | | | |`);
			}
		}
		lines.push("", "#### Stateful Coupling", "");
		if (egressStatefulRows.length === 0 && omitted.egressStateful === 0) {
			lines.push("_No stateful egress symbols detected._");
		} else {
			lines.push("| Symbol | Anchor | Kind / Flags | Target Crate | Callers | Top Callers |");
			lines.push("| --- | --- | --- | --- | ---: | --- |");
			lines.push(...egressStatefulRows);
			if (omitted.egressStateful > 0) {
				lines.push(`| (+${omitted.egressStateful} more) | | | | | |`);
			}
		}
		if (showMatrix) {
			lines.push("", "### Pairwise Coupling Matrix", "");
			if (matrixRows.length === 0 && omitted.matrix === 0) {
				lines.push("_No pairwise crossings._");
			} else {
				lines.push(renderMatrixHeader(matrixLabels));
				lines.push(`| --- | ${matrixLabels.map(() => "---:").join(" | ")} |`);
				lines.push(...matrixRows);
				if (omitted.matrix > 0) {
					lines.push(`_(+${omitted.matrix} more)_`);
				}
			}
		}
		lines.push("", "## Section 3 — Guard Invariants & Risks (Where)", "");
		if (guardRows.length === 0 && omitted.guards === 0) {
			lines.push("_No files in scope._");
		} else {
			lines.push(guardRows.join("\n"));
			if (omitted.guards > 0) {
				lines.push(`- (+${omitted.guards} more)`);
			}
		}
		lines.push("", "## Section 4 — Ranked Reading Order", "");
		if (readingRows.length === 0 && omitted.reading === 0) {
			lines.push("_No files in scope._");
		} else {
			lines.push(...readingRows);
			if (omitted.reading > 0) {
				lines.push(`_(+${omitted.reading} more)_`);
			}
		}
		return `${lines.join("\n")}\n`;
	};

	let markdown = render();
	const dropPriority: readonly (keyof OmittedCounts)[] = [
		"reading",
		"egressStateful",
		"egressFoundation",
		"ingress",
		"guards",
		"matrix",
	];
	const rowsFor = (key: keyof OmittedCounts): string[] => {
		switch (key) {
			case "ingress":
				return ingressRows;
			case "egressFoundation":
				return egressFoundationRows;
			case "egressStateful":
				return egressStatefulRows;
			case "matrix":
				return matrixRows;
			case "guards":
				return guardRows;
			case "reading":
				return readingRows;
		}
	};
	while (markdown.length > input.maxChars) {
		let dropped = false;
		for (const key of dropPriority) {
			const rows = rowsFor(key);
			if (rows.length > 0) {
				rows.pop();
				omitted[key] += 1;
				truncated = true;
				dropped = true;
				break;
			}
		}
		if (!dropped) {
			break;
		}
		markdown = render();
	}
	if (markdown.length > input.maxChars) {
		markdown = markdown.slice(0, input.maxChars);
		truncated = true;
	}
	return {
		markdown,
		mermaid,
		stats: {
			chars: markdown.length,
			maxChars: input.maxChars,
			truncated,
			commit_sha: meta.meta.commit_sha,
			total_files: meta.meta.total_file_count,
		},
	};
}
