/**
 * Deterministic parser for pasted VERA20k PR blast-radius comments, JSON reports,
 * and plain repository-relative Rust file paths.
 *
 * Matches extracted paths, crates, and subsystems against the active RevealMetaFile
 * so both local and static Cloudflare deployments can highlight and slice PR changes.
 */

import type {
	DiffOverlayPayload,
	FrontierSpec,
	NodeRef,
	RevealMetaFile,
} from "../shared/contracts";
import type { DiffOverlayResult } from "./path-tracer";
import type { ParsedVeratop1 } from "./veratop-reader";

/** Detected input format of a pasted PR blast-radius report. */
export type PrBlastRadiusFormat = "markdown" | "json" | "paths";

/** Origin of effective seed files used for highlighting/slicing. */
export type PrSeedSource = "files" | "crates" | "subsystems" | "none";

/** Parsed and resolved PR blast-radius payload ready for overlay highlighting. */
export interface ParsedPrBlastRadius {
	/** Detected source format. */
	readonly format: PrBlastRadiusFormat;
	/** Assessment tier (e.g. CRITICAL, HIGH, MODERATE, LOW, TRIVIAL), if present. */
	readonly tier: string | null;
	/** Numeric blast-radius score, if present. */
	readonly score: number | null;
	/** Normalized explicit file paths extracted from the input. */
	readonly filePaths: readonly string[];
	/** Dense C3 file IDs matching explicit paths in the active bundle. */
	readonly matchedFileIds: readonly number[];
	/** Explicit paths that were not found in the active bundle. */
	readonly unmatchedFilePaths: readonly string[];
	/** Touched crate package names extracted from the input. */
	readonly touchedCrates: readonly string[];
	/** Matched crate IDs in meta.crates. */
	readonly matchedCrateIds: readonly number[];
	/** Downstream crate package names extracted from the input. */
	readonly downstreamCrates: readonly string[];
	/** Matched downstream crate IDs in meta.crates. */
	readonly matchedDownstreamCrateIds: readonly number[];
	/** Touched subsystem names extracted from the input. */
	readonly touchedSubsystems: readonly string[];
	/** Matched subsystem IDs in meta.subsystems. */
	readonly matchedSubsystemIds: readonly number[];
	/** Effective dense file IDs to seed applyDiffOverlay() and subgraph slicing. */
	readonly effectiveSeedFileIds: readonly number[];
	/** Repository-relative paths corresponding to effectiveSeedFileIds. */
	readonly effectiveSeedPaths: readonly string[];
	/** Whether seeds came from explicit files, crate fallback, subsystem fallback, or none. */
	readonly seedSource: PrSeedSource;
}

const MAX_INPUT_CHARS = 200_000;

const RUST_OR_CARGO_PATH_RE =
	/(?:^|[\s`"'(,[|])((?:[ab]\/|\.\/)?(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.rs)(?::\d+(?::\d+)?)?(?=$|[\s`"')\].,;|])/g;

const MARKDOWN_HEADER_RE =
	/Blast Radius(?:\s*&\s*Canon Drift)?\s*[—–-]\s*\*{0,2}([A-Z]+)\*{0,2}(?:\s*\(score:\s*(\d+)\))?/i;

const COMPACT_CRATES_RE = /\*\*crate\(s\):\*\*\s*([^\n]+)/i;
const TABLE_TOUCHED_CRATES_RE = /\|\s*\*\*Touched crates\s*\(\d+\)\*\*\s*\|\s*([^|\n]+)\|/i;
const TABLE_SUBSYSTEMS_RE = /\|\s*\*\*Subsystems\s*\(\d+\)\*\*\s*\|\s*([^|\n]+)\|/i;
const DOWNSTREAM_CRATES_RE = /\*\*Downstream crates:\*\*\s*([^\n]+)/i;

function normalizePathCandidate(raw: string): string {
	let path = raw.trim().replaceAll("\\", "/");
	path = path.replace(/^[`"'([]+/, "").replace(/[`"')\].,;]+$/, "");
	path = path.replace(/:\d+(?::\d+)?$/, "");
	while (path.startsWith("./")) {
		path = path.slice(2);
	}
	if (path.startsWith("a/") || path.startsWith("b/")) {
		path = path.slice(2);
	}
	path = path.replace(/^\/+/, "");
	return path;
}

function addUnique(target: string[], items: readonly string[]): void {
	for (const item of items) {
		if (!target.includes(item)) {
			target.push(item);
		}
	}
}

function extractBacktickTokens(segment: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const match of segment.matchAll(/`([^`]+)`/g)) {
		const token = (match[1] ?? "").trim();
		if (token !== "" && token.toLowerCase() !== "none" && !seen.has(token)) {
			seen.add(token);
			out.push(token);
		}
	}
	return out;
}

function asStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function extractRawFields(text: string): {
	format: PrBlastRadiusFormat;
	tier: string | null;
	score: number | null;
	filePaths: string[];
	touchedCrates: string[];
	downstreamCrates: string[];
	touchedSubsystems: string[];
} {
	const clipped = text.length > MAX_INPUT_CHARS ? text.slice(0, MAX_INPUT_CHARS) : text;
	const trimmed = clipped.trim();
	if (trimmed === "") {
		return {
			format: "paths",
			tier: null,
			score: null,
			filePaths: [],
			touchedCrates: [],
			downstreamCrates: [],
			touchedSubsystems: [],
		};
	}

	// 1. Try raw JSON output from `code_index.py pr-assess --json-out`.
	if (trimmed.startsWith("{")) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
				const obj = parsed as Record<string, unknown>;
				const fileSet = new Set<string>();
				const addFile = (value: unknown): void => {
					if (typeof value === "string" && value.trim() !== "") {
						const norm = normalizePathCandidate(value);
						if (norm !== "") {
							fileSet.add(norm);
						}
					}
				};
				for (const key of ["top_targets", "pub_added", "pub_changed", "pub_removed"]) {
					const items = obj[key];
					if (!Array.isArray(items)) {
						continue;
					}
					for (const item of items) {
						if (typeof item === "object" && item !== null) {
							addFile((item as Record<string, unknown>)["file"]);
						}
					}
				}
				for (const key of ["changed_paths", "files", "monoliths_touched"]) {
					for (const p of asStringArray(obj[key])) {
						addFile(p);
					}
				}
				const tier = typeof obj["tier"] === "string" ? obj["tier"].toUpperCase() : null;
				const score =
					typeof obj["score"] === "number" && Number.isFinite(obj["score"])
						? obj["score"]
						: null;
				return {
					format: "json",
					tier,
					score,
					filePaths: Array.from(fileSet),
					touchedCrates: asStringArray(obj["touched_crates"]),
					downstreamCrates: asStringArray(obj["downstream_crates"]),
					touchedSubsystems: asStringArray(obj["touched_subsystems"]),
				};
			}
		} catch {
			// Fall through to markdown / plain-path extraction.
		}
	}

	// 2. Check for markdown blast-radius comment structure.
	const headerMatch = MARKDOWN_HEADER_RE.exec(clipped);
	const isMarkdown =
		headerMatch !== null ||
		clipped.includes("vera20k-blast-radius") ||
		clipped.includes("Top Review Targets") ||
		TABLE_TOUCHED_CRATES_RE.test(clipped) ||
		COMPACT_CRATES_RE.test(clipped);

	const tier = headerMatch?.[1] ? headerMatch[1].toUpperCase() : null;
	const score =
		headerMatch?.[2] !== undefined && headerMatch[2] !== "" ? Number(headerMatch[2]) : null;

	const touchedCrates: string[] = [];
	const downstreamCrates: string[] = [];
	const touchedSubsystems: string[] = [];

	const compactMatch = COMPACT_CRATES_RE.exec(clipped);
	if (compactMatch?.[1] !== undefined) {
		addUnique(touchedCrates, extractBacktickTokens(compactMatch[1]));
	}
	const tableCratesMatch = TABLE_TOUCHED_CRATES_RE.exec(clipped);
	if (tableCratesMatch?.[1] !== undefined) {
		addUnique(touchedCrates, extractBacktickTokens(tableCratesMatch[1]));
	}
	const tableSubsMatch = TABLE_SUBSYSTEMS_RE.exec(clipped);
	if (tableSubsMatch?.[1] !== undefined) {
		addUnique(touchedSubsystems, extractBacktickTokens(tableSubsMatch[1]));
	}
	const downstreamMatch = DOWNSTREAM_CRATES_RE.exec(clipped);
	if (downstreamMatch?.[1] !== undefined) {
		addUnique(downstreamCrates, extractBacktickTokens(downstreamMatch[1]));
	}

	// Extract all candidate `.rs` paths (tables, bullets, inline code, or raw lines).
	const normalizedForScan = clipped.replaceAll("\\", "/");
	const fileSet = new Set<string>();
	for (const match of normalizedForScan.matchAll(RUST_OR_CARGO_PATH_RE)) {
		const raw = match[1];
		if (raw !== undefined) {
			const norm = normalizePathCandidate(raw);
			if (norm.endsWith(".rs")) {
				fileSet.add(norm);
			}
		}
	}

	// Also accept non-`.rs` bare paths on plain path lines? Keep strict to `.rs`
	// since the CSR graph indexes Rust source files exclusively.
	return {
		format: isMarkdown ? "markdown" : "paths",
		tier,
		score: score !== null && Number.isFinite(score) ? score : null,
		filePaths: Array.from(fileSet),
		touchedCrates,
		downstreamCrates,
		touchedSubsystems,
	};
}

/**
 * Parse a pasted PR blast-radius comment, JSON report, or list of Rust paths
 * and resolve matched nodes against the active `RevealMetaFile`.
 *
 * @param rawText - Pasted text from GitHub PR comment, JSON artifact, or diff list.
 * @param meta - Loaded bundle metadata.
 * @param includeTests - Whether test files may participate in fallback seeds.
 * @returns Deterministically sorted parse and match summary.
 */
export function parsePrBlastRadius(
	rawText: string,
	meta: RevealMetaFile,
	includeTests = false,
): ParsedPrBlastRadius {
	const raw = extractRawFields(rawText);
	const fileLimit = includeTests
		? meta.files.length
		: Math.min(meta.meta.prod_file_count, meta.files.length);

	const relToId = new Map<string, number>();
	for (let fileId = 0; fileId < meta.files.length; fileId += 1) {
		const record = meta.files[fileId];
		if (record !== undefined) {
			relToId.set(record[0].replaceAll("\\", "/"), fileId);
		}
	}

	const matchedFileIdSet = new Set<number>();
	const unmatchedFilePaths: string[] = [];
	for (const path of raw.filePaths) {
		const id = relToId.get(path);
		if (id !== undefined) {
			matchedFileIdSet.add(id);
		} else {
			unmatchedFilePaths.push(path);
		}
	}

	const crateNameToId = new Map<string, number>();
	for (const crate of meta.crates) {
		crateNameToId.set(crate.package, crate.id);
	}
	const matchedCrateIdSet = new Set<number>();
	for (const name of raw.touchedCrates) {
		const id = crateNameToId.get(name);
		if (id !== undefined) {
			matchedCrateIdSet.add(id);
		}
	}
	const matchedDownstreamCrateIdSet = new Set<number>();
	for (const name of raw.downstreamCrates) {
		const id = crateNameToId.get(name);
		if (id !== undefined) {
			matchedDownstreamCrateIdSet.add(id);
		}
	}

	const subNameToId = new Map<string, number>();
	for (const sub of meta.subsystems) {
		subNameToId.set(sub.name, sub.id);
	}
	const matchedSubsystemIdSet = new Set<number>();
	for (const name of raw.touchedSubsystems) {
		const id = subNameToId.get(name);
		if (id !== undefined) {
			matchedSubsystemIdSet.add(id);
		}
	}

	const matchedFileIds = Array.from(matchedFileIdSet).toSorted((a, b) => a - b);
	const matchedCrateIds = Array.from(matchedCrateIdSet).toSorted((a, b) => a - b);
	const matchedDownstreamCrateIds = Array.from(matchedDownstreamCrateIdSet).toSorted(
		(a, b) => a - b,
	);
	const matchedSubsystemIds = Array.from(matchedSubsystemIdSet).toSorted((a, b) => a - b);

	let effectiveSeedFileIds: number[] = [];
	let seedSource: PrSeedSource = "none";

	if (matchedFileIds.length > 0) {
		effectiveSeedFileIds = matchedFileIds;
		seedSource = "files";
	} else if (matchedCrateIds.length > 0) {
		const crateSet = new Set(matchedCrateIds);
		for (let fileId = 0; fileId < fileLimit; fileId += 1) {
			const rec = meta.files[fileId];
			if (rec !== undefined && crateSet.has(rec[1])) {
				effectiveSeedFileIds.push(fileId);
			}
		}
		if (effectiveSeedFileIds.length > 0) {
			seedSource = "crates";
		}
	} else if (matchedSubsystemIds.length > 0) {
		const subSet = new Set(matchedSubsystemIds);
		for (let fileId = 0; fileId < fileLimit; fileId += 1) {
			const rec = meta.files[fileId];
			if (rec !== undefined && subSet.has(rec[2])) {
				effectiveSeedFileIds.push(fileId);
			}
		}
		if (effectiveSeedFileIds.length > 0) {
			seedSource = "subsystems";
		}
	}

	const effectiveSeedPaths: string[] = [];
	for (const fileId of effectiveSeedFileIds) {
		const rec = meta.files[fileId];
		if (rec !== undefined) {
			effectiveSeedPaths.push(rec[0]);
		}
	}

	return {
		format: raw.format,
		tier: raw.tier,
		score: raw.score,
		filePaths: raw.filePaths,
		matchedFileIds,
		unmatchedFilePaths,
		touchedCrates: raw.touchedCrates,
		matchedCrateIds,
		downstreamCrates: raw.downstreamCrates,
		matchedDownstreamCrateIds,
		touchedSubsystems: raw.touchedSubsystems,
		matchedSubsystemIds,
		effectiveSeedFileIds,
		effectiveSeedPaths,
		seedSource,
	};
}

/**
 * Convert a parsed PR blast-radius report into the shared `DiffOverlayPayload` contract
 * consumed by `applyDiffOverlay()` and both renderers.
 *
 * @param parsed - Parsed PR blast-radius result.
 * @returns DiffOverlayPayload tagged with PR tier/score.
 */
export function prBlastRadiusToOverlayPayload(parsed: ParsedPrBlastRadius): DiffOverlayPayload {
	const label =
		parsed.tier !== null
			? parsed.score !== null
				? `PR-BR:${parsed.tier}(${parsed.score})`
				: `PR-BR:${parsed.tier}`
			: "PR-BR";
	return {
		base: label,
		changed_paths: parsed.effectiveSeedPaths,
		changed_file_ids: parsed.effectiveSeedFileIds,
		risk_tier: parsed.tier ?? "UNKNOWN",
		alerts: [],
	};
}

/** Scope mode controlling whether a PR slice includes collapsed C2 blast/dep crates. */
export type PrSliceScopeMode = "blast" | "files";

/** Options for constructing a mixed-resolution PR blast-radius frontier. */
export interface PrBlastFrontierOptions {
	/** Active C2 container lens ("crates" or "subsystems"). */
	readonly c2Lens: "crates" | "subsystems";
	/** Whether test files participate in graph expansion/projection. */
	readonly includeTests: boolean;
	/** Whether to use facade-unwrapped edges when discovering outbound dependencies. */
	readonly unwrapFacades: boolean;
	/** Whether to include collapsed C2 downstream blast & upstream dep containers. */
	readonly scopeMode: PrSliceScopeMode;
}

/** Built mixed-resolution frontier plus container classification sets for highlighting. */
export interface PrBlastFrontierResult {
	/** Fresh FrontierSpec replacing any stale expandedC1/expandedC2 state. */
	readonly frontier: FrontierSpec;
	/** Projected node keys of collapsed downstream blast containers (`c2:<lens>:<id>`). */
	readonly downstreamContainerKeys: readonly string[];
	/** Projected node keys of collapsed direct outbound dependency containers (`c2:<lens>:<id>`). */
	readonly upstreamDepContainerKeys: readonly string[];
	/** Count of downstream blast C2 containers discovered. */
	readonly downstreamContainerCount: number;
	/** Count of direct outbound dependency C2 containers discovered. */
	readonly upstreamDepContainerCount: number;
	/** Count of direct 1-hop reverse importer files computed from the CSR graph. */
	readonly reverseImporterCount: number;
}

/**
 * Build a bounded mixed-resolution `FrontierSpec` for an imported PR blast-radius report.
 *
 * Keeps changed files expanded at C3 inside their parent C2 containers while keeping
 * downstream blast-radius containers and direct outbound dependencies collapsed at C2 so
 * fan-out edges and C4 ports remain legible without exploding to hundreds of C3 cards.
 *
 * @param parsed - Parsed PR blast-radius result.
 * @param overlay - Computed reverse-CSR `DiffOverlayResult` for the changed files.
 * @param meta - Loaded bundle metadata.
 * @param parsedGraph - Loaded VERATOP1 CSR graph used for outbound 1-hop dependency discovery.
 * @param options - Active lens, test flag, facade flag, and slice scope mode.
 * @returns Fresh frontier spec and container highlight key sets.
 */
export function buildPrBlastRadiusFrontier(
	parsed: ParsedPrBlastRadius,
	overlay: DiffOverlayResult | null,
	meta: RevealMetaFile,
	parsedGraph: ParsedVeratop1 | null,
	options: PrBlastFrontierOptions,
): PrBlastFrontierResult {
	const { c2Lens, includeTests, unwrapFacades, scopeMode } = options;
	const limit = includeTests
		? Math.min(meta.files.length, meta.meta.total_file_count)
		: Math.min(meta.meta.prod_file_count, meta.files.length);

	const seedFileIds = parsed.effectiveSeedFileIds.filter((id) => id >= 0 && id < limit);
	const expandedC1 = new Set<number>();
	const expandedC2 = new Set<number>();
	const isolatedNodeIds: NodeRef[] = [];

	// 1. Expand parents of changed C3 files and keep the changed files at C3.
	for (const fileId of seedFileIds.slice(0, 120)) {
		const rec = meta.files[fileId];
		if (rec === undefined) {
			continue;
		}
		expandedC1.add(rec[3]);
		expandedC2.add(c2Lens === "crates" ? rec[1] : rec[2]);
		isolatedNodeIds.push({ level: 3, id: fileId });
	}

	// 2. Collect downstream blast-radius C2 containers (collapsed).
	const downstreamContainers = new Set<number>();
	if (c2Lens === "crates") {
		for (const cid of parsed.matchedDownstreamCrateIds) {
			if (!expandedC2.has(cid)) {
				downstreamContainers.add(cid);
			}
		}
		if (overlay !== null) {
			for (const cid of overlay.downstreamCrateIds) {
				if (!expandedC2.has(cid)) {
					downstreamContainers.add(cid);
				}
			}
		}
	} else {
		for (const sid of parsed.matchedSubsystemIds) {
			if (!expandedC2.has(sid)) {
				downstreamContainers.add(sid);
			}
		}
		if (overlay !== null) {
			for (const fileId of [...overlay.reverseImporterIds, ...overlay.downstreamFileIds]) {
				const rec = meta.files[fileId];
				if (rec !== undefined && !expandedC2.has(rec[2])) {
					downstreamContainers.add(rec[2]);
				}
			}
		}
	}

	// 3. Collect direct 1-hop outbound dependency C2 containers (collapsed).
	const upstreamDepContainers = new Set<number>();
	if (parsedGraph !== null) {
		const rowPtr = unwrapFacades ? parsedGraph.unwrappedRowPtr : parsedGraph.rowPtr;
		const dstFile = unwrapFacades ? parsedGraph.unwrappedDstFile : parsedGraph.dstFile;
		const graphLimit = Math.min(limit, parsedGraph.nodeCount);
		for (const srcId of seedFileIds) {
			if (srcId >= graphLimit) {
				continue;
			}
			const start = rowPtr[srcId] ?? 0;
			const end = rowPtr[srcId + 1] ?? start;
			for (let edgeIdx = start; edgeIdx < end; edgeIdx += 1) {
				const dstId = dstFile[edgeIdx] ?? -1;
				if (dstId < 0 || dstId >= graphLimit) {
					continue;
				}
				const dstRec = meta.files[dstId];
				if (dstRec === undefined) {
					continue;
				}
				const cid = c2Lens === "crates" ? dstRec[1] : dstRec[2];
				if (!expandedC2.has(cid) && !downstreamContainers.has(cid)) {
					upstreamDepContainers.add(cid);
				}
			}
		}
	}

	const sortedDownstream = Array.from(downstreamContainers).toSorted((a, b) => a - b);
	const sortedUpstream = Array.from(upstreamDepContainers).toSorted((a, b) => a - b);
	const downstreamContainerKeys = sortedDownstream.map((id) => `c2:${c2Lens}:${id}`);
	const upstreamDepContainerKeys = sortedUpstream.map((id) => `c2:${c2Lens}:${id}`);

	if (scopeMode === "blast") {
		for (const cid of sortedDownstream) {
			const entry = c2Lens === "crates" ? meta.crates[cid] : meta.subsystems[cid];
			if (entry !== undefined) {
				expandedC1.add(entry.domain_id);
			}
			isolatedNodeIds.push({ level: 2, id: cid, c2Lens });
		}
		for (const cid of sortedUpstream) {
			const entry = c2Lens === "crates" ? meta.crates[cid] : meta.subsystems[cid];
			if (entry !== undefined) {
				expandedC1.add(entry.domain_id);
			}
			isolatedNodeIds.push({ level: 2, id: cid, c2Lens });
		}
	}

	return {
		frontier: {
			c2Lens,
			expandedC1: Array.from(expandedC1).toSorted((a, b) => a - b),
			expandedC2: Array.from(expandedC2).toSorted((a, b) => a - b),
			isolatedNodeIds,
			hopRadius: { up: 0, down: 0 },
			includeTests,
		},
		downstreamContainerKeys,
		upstreamDepContainerKeys,
		downstreamContainerCount: sortedDownstream.length,
		upstreamDepContainerCount: sortedUpstream.length,
		reverseImporterCount: overlay?.reverseImporterIds.length ?? 0,
	};
}
