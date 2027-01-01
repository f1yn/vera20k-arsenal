/**
 * Multi-field BM25 + structural salience field operator (docs/spec-and-invariants.md 2.2).
 */

import { NodeGuardFlags, type CompactFileRecord, type RevealMetaFile } from "../shared/contracts";
import { lookupTermExactAndPrefix, type ParsedVerabm25 } from "./verabm25-reader";
import type { ParsedVeratop1 } from "./veratop-reader";

/** Parsed structured facets from a search query. */
export interface SearchQueryFacets {
	/** Crate facet (`crate:<package-or-id>`). */
	readonly crate?: string;
	/** Subsystem facet (`sub:<name-or-id>`). */
	readonly sub?: string;
	/** Domain facet (`domain:<key-label-or-id>`). */
	readonly domain?: string;
	/** Guard facet (`guard:<kebab-flag-name>`). */
	readonly guard?: string;
	/** Presence facet (`has:va`). */
	readonly hasVa?: boolean;
	/** Symbol kind facet (`kind:<fn|struct|enum|trait|type|const|static|mod>`). */
	readonly kind?: string;
}

/** Parsed search query with structured facets and free-text terms. */
export interface ParsedSearchQuery {
	/** Original raw query string. */
	readonly raw: string;
	/** Deduplicated lowercase free-text terms capped at 8. */
	readonly terms: readonly string[];
	/** Parsed structured facets. */
	readonly facets: SearchQueryFacets;
}

/** One ranked salience hit. */
export interface SalienceHit {
	/** Dense C3 file ID. */
	readonly fileId: number;
	/** Normalized salience value in [0, 1]. */
	readonly salience: number;
}

/** Rolled-up salience for a collapsed C1/C2 container. */
export interface ContainerSalience {
	/** Maximum child file salience in [0, 1]. */
	readonly maxSalience: number;
	/** Number of child files with non-zero salience. */
	readonly hits: number;
}

/** Result of computing a search salience field. */
export interface SalienceResult {
	/** Parsed query metadata. */
	readonly parsedQuery: ParsedSearchQuery;
	/** Float32Array(N) normalized salience field for WebGL2 upload. */
	readonly salience: Float32Array;
	/** Top-K hits ordered by (-salience, fileId). */
	readonly topHits: readonly SalienceHit[];
	/** Collapsed C1/C2 container rollups keyed by projection node key. */
	readonly containerSalience: ReadonlyMap<string, ContainerSalience>;
}

const MAX_QUERY_TERMS = 8;
const MAX_PREFIX_EXTENSIONS = 32;
const FIELD_VA = 1;
const FIELD_SYMBOL = 2;
const FIELD_PATH = 4;
const FIELD_FTS = 8;
const FIELD_DOC = 16;
const K1 = 1.2;
const B = 0.35;
const TOKEN_RE = /0x00[4-8][0-9a-f]{5}|[A-Za-z0-9_]+/gi;
const CAMEL_SPLIT_RE = /([a-z0-9])([A-Z])|([A-Z]+)([A-Z][a-z])/g;
const SYMBOL_KIND_IDS: Readonly<Record<string, number>> = {
	fn: 0,
	struct: 1,
	enum: 2,
	trait: 3,
	type: 4,
	const: 5,
	static: 6,
	mod: 7,
};
const GUARD_BITS: Readonly<Record<string, number>> = {
	"sim-mut": NodeGuardFlags.TAKES_SIM_MUT,
	"ecs-hot": NodeGuardFlags.IS_HOT_PARALLEL_ECS,
	"hot-parallel-ecs": NodeGuardFlags.IS_HOT_PARALLEL_ECS,
	"layer-pin": NodeGuardFlags.HAS_LAYER_PIN_DEBT,
	monolith: NodeGuardFlags.IS_MONOLITH,
	"sim-scale": NodeGuardFlags.HAS_SIM_SCALE,
	"layer-violation": NodeGuardFlags.HAS_LAYER_VIOLATION,
	va: NodeGuardFlags.HAS_VA_ANCHOR,
	trait: NodeGuardFlags.EXPOSES_PUB_TRAIT,
	facade: NodeGuardFlags.IS_FACADE_REEXPORTER,
	protected: NodeGuardFlags.IS_PROTECTED_PATH,
};

function splitIdentTokens(text: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const push = (value: string): void => {
		if (value === "" || seen.has(value)) {
			return;
		}
		seen.add(value);
		out.push(value);
		if (out.length >= MAX_QUERY_TERMS) {
			return;
		}
	};
	for (const match of text.matchAll(TOKEN_RE)) {
		const token = match[0];
		if (out.length >= MAX_QUERY_TERMS) {
			break;
		}
		const lower = token.toLowerCase();
		push(lower);
		if (lower.startsWith("0x00")) {
			continue;
		}
		const spaced = token.replace(CAMEL_SPLIT_RE, "$1 $3 $2$4").replaceAll("_", " ");
		for (const piece of spaced.split(/\s+/)) {
			const pieceLower = piece.toLowerCase();
			if (pieceLower.length >= 2) {
				push(pieceLower);
			}
			if (out.length >= MAX_QUERY_TERMS) {
				break;
			}
		}
	}
	return out;
}

/**
 * Parse a search query into structured facets and free-text BM25 terms.
 *
 * @param raw - Raw user query string.
 * @returns Parsed facets and capped lowercase terms (hex VAs preserved intact).
 */
export function parseSearchQuery(raw: string): ParsedSearchQuery {
	let crate: string | undefined;
	let sub: string | undefined;
	let domain: string | undefined;
	let guard: string | undefined;
	let hasVa: boolean | undefined;
	let kind: string | undefined;
	const freeTextParts: string[] = [];
	const tokens = raw.match(/\S+/g) ?? [];
	for (const token of tokens) {
		const colon = token.indexOf(":");
		if (colon > 0) {
			const key = token.slice(0, colon).toLowerCase();
			const value = token.slice(colon + 1);
			if (value !== "") {
				if (key === "crate") {
					crate = value.toLowerCase();
					continue;
				}
				if (key === "sub") {
					sub = value.toLowerCase();
					continue;
				}
				if (key === "domain") {
					domain = value.toLowerCase();
					continue;
				}
				if (key === "guard") {
					guard = value.toLowerCase();
					continue;
				}
				if (key === "has") {
					if (value.toLowerCase() === "va") {
						hasVa = true;
						continue;
					}
				}
				if (key === "kind") {
					kind = value.toLowerCase();
					continue;
				}
			}
		}
		freeTextParts.push(token);
	}
	const facets: SearchQueryFacets = {
		...(crate !== undefined ? { crate } : {}),
		...(sub !== undefined ? { sub } : {}),
		...(domain !== undefined ? { domain } : {}),
		...(guard !== undefined ? { guard } : {}),
		...(hasVa !== undefined ? { hasVa } : {}),
		...(kind !== undefined ? { kind } : {}),
	};
	return {
		raw,
		terms: splitIdentTokens(freeTextParts.join(" ")),
		facets,
	};
}

function resolveFacetFilters(
	parsedQuery: ParsedSearchQuery,
	meta: RevealMetaFile,
	veratop: ParsedVeratop1 | undefined,
	activeLimit: number,
): { filters: ((record: CompactFileRecord, fileId: number) => boolean)[] } {
	const filters: ((record: CompactFileRecord, fileId: number) => boolean)[] = [];
	let kindMask: Uint8Array | null = null;
	const { facets } = parsedQuery;
	if (facets.crate !== undefined) {
		const matchingCrates = new Set<number>();
		for (const crate of meta.crates) {
			if (
				String(crate.id) === facets.crate ||
				crate.package.toLowerCase() === facets.crate ||
				crate.package.toLowerCase() === `vera20k-${facets.crate}`
			) {
				matchingCrates.add(crate.id);
			}
		}
		filters.push((record) => matchingCrates.has(record[1]));
	}
	if (facets.sub !== undefined) {
		const matchingSubsystems = new Set<number>();
		for (const subsystem of meta.subsystems) {
			if (
				String(subsystem.id) === facets.sub ||
				subsystem.name.toLowerCase() === facets.sub
			) {
				matchingSubsystems.add(subsystem.id);
			}
		}
		filters.push((record) => matchingSubsystems.has(record[2]));
	}
	if (facets.domain !== undefined) {
		const matchingDomains = new Set<number>();
		for (const domain of meta.domains) {
			if (
				String(domain.id) === facets.domain ||
				domain.key.toLowerCase() === facets.domain ||
				domain.label.toLowerCase() === facets.domain
			) {
				matchingDomains.add(domain.id);
			}
		}
		filters.push((record) => matchingDomains.has(record[3]));
	}
	if (facets.guard !== undefined) {
		const bit = GUARD_BITS[facets.guard] ?? 0;
		filters.push((record) => bit !== 0 && (record[9] & bit) !== 0);
	}
	if (facets.hasVa === true) {
		filters.push((record) => (record[9] & NodeGuardFlags.HAS_VA_ANCHOR) !== 0);
	}
	if (facets.kind !== undefined) {
		if (facets.kind === "trait") {
			filters.push((record) => (record[9] & NodeGuardFlags.EXPOSES_PUB_TRAIT) !== 0);
		} else {
			const kindId = SYMBOL_KIND_IDS[facets.kind];
			if (veratop !== undefined && kindId !== undefined) {
				kindMask = new Uint8Array(activeLimit);
				const view = new DataView(veratop.buffer);
				for (let index = 0; index < veratop.symbolCount; index += 1) {
					const recordOffset = veratop.symbolRecordsOffset + index * 16;
					const fileId = view.getUint16(recordOffset, true);
					if (fileId >= activeLimit) {
						continue;
					}
					if ((view.getUint16(recordOffset + 2, true) & 0x0f) === kindId) {
						kindMask[fileId] = 1;
					}
				}
				const mask = kindMask;
				filters.push((_record, fileId) => mask[fileId] === 1);
			} else {
				filters.push(() => false);
			}
		}
	}
	return { filters };
}

function fieldWeight(fieldMask: number): number {
	let weight = 0;
	if ((fieldMask & FIELD_VA) !== 0) {
		weight = 6.0;
	}
	if ((fieldMask & FIELD_SYMBOL) !== 0 && 4.5 > weight) {
		weight = 4.5;
	}
	if ((fieldMask & FIELD_PATH) !== 0 && 3.0 > weight) {
		weight = 3.0;
	}
	if ((fieldMask & FIELD_FTS) !== 0 && 1.5 > weight) {
		weight = 1.5;
	}
	if ((fieldMask & FIELD_DOC) !== 0 && 1.2 > weight) {
		weight = 1.2;
	}
	return weight;
}

/**
 * Compute the deterministic multi-field BM25 + structural salience field.
 *
 * @param parsedBm25 - Parsed VERABM25 search artifact.
 * @param meta - Matching reveal-meta.json document.
 * @param query - Raw user query string.
 * @param includeTests - Whether test files participate in scoring.
 * @param topK - Maximum number of ranked hits returned.
 * @param veratop - Optional parsed graph needed for non-trait kind facets.
 * @returns SalienceResult with normalized Float32Array(N) salience field.
 */
export function computeSalienceField(
	parsedBm25: ParsedVerabm25,
	meta: RevealMetaFile,
	query: string,
	includeTests: boolean,
	topK: number,
	veratop?: ParsedVeratop1,
): SalienceResult {
	const parsedQuery = parseSearchQuery(query);
	const activeLimit = includeTests
		? Math.min(meta.files.length, parsedBm25.nodeCount)
		: Math.min(meta.meta.prod_file_count, parsedBm25.nodeCount);
	const salience = new Float32Array(parsedBm25.nodeCount);
	const containerSalience = new Map<string, ContainerSalience>();
	const hasFacets = Object.keys(parsedQuery.facets).length > 0;
	if (activeLimit === 0 || (parsedQuery.terms.length === 0 && !hasFacets)) {
		return {
			parsedQuery,
			salience,
			topHits: [],
			containerSalience,
		};
	}
	const { filters } = resolveFacetFilters(parsedQuery, meta, veratop, activeLimit);
	const candidateMask = filters.length > 0 ? new Uint8Array(parsedBm25.nodeCount) : null;
	if (candidateMask !== null) {
		for (let fileId = 0; fileId < activeLimit; fileId += 1) {
			const record = meta.files[fileId];
			if (record === undefined) {
				continue;
			}
			let passes = true;
			for (const filter of filters) {
				if (!filter(record, fileId)) {
					passes = false;
					break;
				}
			}
			if (passes) {
				candidateMask[fileId] = 1;
			}
		}
	}
	let docLengthSum = 0;
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		docLengthSum += parsedBm25.docLengths[fileId] ?? 0;
	}
	const avgDocLength = activeLimit > 0 ? Math.max(1, docLengthSum / activeLimit) : 1;
	const bm25Scores = new Float64Array(activeLimit);
	const postings = parsedBm25.postings;
	for (const term of parsedQuery.terms) {
		const matches = lookupTermExactAndPrefix(parsedBm25, term, MAX_PREFIX_EXTENSIONS);
		for (const match of matches) {
			const entry = match.entry;
			const df = Math.min(activeLimit, Math.max(0, entry.postCount));
			if (df === 0) {
				continue;
			}
			const idf = Math.log(1 + (activeLimit - df + 0.5) / (df + 0.5));
			const endPosting = entry.postIndex + entry.postCount;
			for (let postingIndex = entry.postIndex; postingIndex < endPosting; postingIndex += 1) {
				const offset = postingIndex * 4;
				const fileId = (postings[offset] ?? 0) | ((postings[offset + 1] ?? 0) << 8);
				if (fileId >= activeLimit) {
					continue;
				}
				if (candidateMask !== null && candidateMask[fileId] !== 1) {
					continue;
				}
				const mask = postings[offset + 2] ?? 0;
				const tf = postings[offset + 3] ?? 0;
				const weight = fieldWeight(mask);
				if (weight === 0) {
					continue;
				}
				const dl = parsedBm25.docLengths[fileId] ?? 1;
				const tfNorm = (tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * dl) / avgDocLength));
				bm25Scores[fileId] =
					(bm25Scores[fileId] ?? 0) + match.matchWeight * weight * idf * tfNorm;
			}
		}
	}

	const salienceRaw = new Float64Array(activeLimit);
	const centrality = parsedBm25.centrality;
	let maxSalience = 0;
	const hasFreeText = parsedQuery.terms.length > 0;
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		let bm25Norm = 0;
		if (hasFreeText) {
			const raw = bm25Scores[fileId] ?? 0;
			bm25Norm = raw > 0 ? raw / (raw + 8.0) : 0;
		} else if (candidateMask === null || candidateMask[fileId] === 1) {
			bm25Norm = 1;
		}
		if (bm25Norm <= 0) {
			continue;
		}
		const base = fileId * 4;
		const factor =
			1 +
			0.35 * (centrality[base] ?? 0) +
			0.4 * (centrality[base + 1] ?? 0) +
			0.25 * (centrality[base + 2] ?? 0) +
			0.2 * (centrality[base + 3] ?? 0);
		const rawSalience = bm25Norm * factor;
		salienceRaw[fileId] = rawSalience;
		if (rawSalience > maxSalience) {
			maxSalience = rawSalience;
		}
	}
	const hits: SalienceHit[] = [];
	const domainMax = new Float32Array(meta.domains.length);
	const domainHits = new Uint32Array(meta.domains.length);
	const crateMax = new Float32Array(meta.crates.length);
	const crateHits = new Uint32Array(meta.crates.length);
	const subsystemMax = new Float32Array(meta.subsystems.length);
	const subsystemHits = new Uint32Array(meta.subsystems.length);
	for (let fileId = 0; fileId < activeLimit; fileId += 1) {
		const raw = salienceRaw[fileId] ?? 0;
		if (raw <= 0 || maxSalience <= 0) {
			continue;
		}
		const normalized = raw / maxSalience;
		salience[fileId] = normalized;
		hits.push({ fileId, salience: normalized });
		const record = meta.files[fileId];
		if (record === undefined) {
			continue;
		}
		const domainId = record[3];
		const crateId = record[1];
		const subsystemId = record[2];
		if (domainId >= 0 && domainId < domainMax.length) {
			if (normalized > (domainMax[domainId] ?? 0)) {
				domainMax[domainId] = normalized;
			}
			domainHits[domainId] = (domainHits[domainId] ?? 0) + 1;
		}
		if (crateId >= 0 && crateId < crateMax.length) {
			if (normalized > (crateMax[crateId] ?? 0)) {
				crateMax[crateId] = normalized;
			}
			crateHits[crateId] = (crateHits[crateId] ?? 0) + 1;
		}
		if (subsystemId >= 0 && subsystemId < subsystemMax.length) {
			if (normalized > (subsystemMax[subsystemId] ?? 0)) {
				subsystemMax[subsystemId] = normalized;
			}
			subsystemHits[subsystemId] = (subsystemHits[subsystemId] ?? 0) + 1;
		}
	}
	for (let domainId = 0; domainId < domainMax.length; domainId += 1) {
		const hitCount = domainHits[domainId] ?? 0;
		if (hitCount > 0) {
			containerSalience.set(`c1:${domainId}`, {
				maxSalience: domainMax[domainId] ?? 0,
				hits: hitCount,
			});
		}
	}
	for (let crateId = 0; crateId < crateMax.length; crateId += 1) {
		const hitCount = crateHits[crateId] ?? 0;
		if (hitCount > 0) {
			containerSalience.set(`c2:crates:${crateId}`, {
				maxSalience: crateMax[crateId] ?? 0,
				hits: hitCount,
			});
		}
	}
	for (let subsystemId = 0; subsystemId < subsystemMax.length; subsystemId += 1) {
		const hitCount = subsystemHits[subsystemId] ?? 0;
		if (hitCount > 0) {
			containerSalience.set(`c2:subsystems:${subsystemId}`, {
				maxSalience: subsystemMax[subsystemId] ?? 0,
				hits: hitCount,
			});
		}
	}
	hits.sort((left, right) => right.salience - left.salience || left.fileId - right.fileId);
	const limit = Number.isFinite(topK) ? Math.max(0, Math.trunc(topK)) : 20;
	return {
		parsedQuery,
		salience,
		topHits: hits.slice(0, limit),
		containerSalience,
	};
}
