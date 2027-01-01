/**
 * Pure semantic-key URL state codec, deflate-raw overflow fallback, and drift-safe hydration
 * (INV-23). Never serializes dense CSR integer IDs in URLs or share payloads.
 */

import type { NodeRef, NodeSelection, RevealMetaFile } from "../../shared/contracts";

/** Maximum plain query string length before falling back to `#z=` compression. */
export const MAX_PLAIN_QUERY_LENGTH = 1400;

/** Active main view selector encoded in URLs. */
export type UrlViewMode = "subgraph" | "topography";

/** Active C2 lens selector encoded in URLs. */
export type UrlLensMode = "crates" | "subs";

/** Active right inspector drawer tab encoded in URLs. */
export type UrlInspectorTab = "inspect" | "cutplane" | "paths";

/** Layout engine selector encoded in URLs. */
export type UrlLayoutAlgorithm = "layered" | "stress" | "radial" | "force" | "compact";

/** Virtual grouping mode encoded in URLs. */
export type UrlGroupMode = "hierarchy" | "clusters" | "cutplane" | "seam";

/** Layout flow direction encoded in URLs. */
export type UrlDirection = "LR" | "TB";

/** Layout spacing density encoded in URLs. */
export type UrlDensity = "compact" | "standard" | "spacious";

/** Edge routing mode encoded in URLs. */
export type UrlRouting = "orthogonal" | "polyline";

/** PR blast-radius slice scope encoded in URLs. */
export type UrlPrScope = "blast" | "files";

/** Semantic pre-embedded PR blast-radius state. */
export interface SerializedPrBlastRadius {
	/** Blast-radius tier label (e.g. `MEDIUM`), or null. */
	readonly tier: string | null;
	/** Blast-radius numeric score, or null. */
	readonly score: number | null;
	/** Changed repository-relative Rust file paths. */
	readonly files: readonly string[];
	/** Optional extra downstream crate package names. */
	readonly downstreamCrates: readonly string[];
	/** Active slice scope. */
	readonly scope: UrlPrScope;
}

/** Fully semantic URL/share state safe across commits and dense-ID shifts. */
export interface SerializedUrlState {
	/** Active main canvas view. */
	readonly view: UrlViewMode;
	/** Active C2 container lens. */
	readonly lens: UrlLensMode;
	/** Active inspector drawer tab. */
	readonly tab: UrlInspectorTab;
	/** Expanded C1 domains represented by canonical `domain.key`. */
	readonly expandedC1: readonly string[];
	/** Expanded C2 containers represented by crate package or subsystem name. */
	readonly expandedC2: readonly string[];
	/** Selected node selector (`c1:<key>`, `c2:<lens>:<name>`, `c3:<relPath>`), or null. */
	readonly selected: string | null;
	/** Live search query text. */
	readonly query: string;
	/** Whether facade unwrapping is active. */
	readonly unwrapFacades: boolean;
	/** Whether test files participate. */
	readonly includeTests: boolean;
	/** Active layout algorithm. */
	readonly layout: UrlLayoutAlgorithm;
	/** Active virtual grouping mode. */
	readonly groupMode: UrlGroupMode;
	/** Active layout flow direction. */
	readonly direction: UrlDirection;
	/** Active layout density. */
	readonly density: UrlDensity;
	/** Active edge routing mode. */
	readonly routing: UrlRouting;
	/** Ordered cut-plane partitions, each a list of semantic selectors. */
	readonly cutPartitions: readonly (readonly string[])[];
	/** Optional pre-embedded PR blast-radius state. */
	readonly prBlastRadius: SerializedPrBlastRadius | null;
	/** Optional 8-character commit SHA provenance tag. */
	readonly sha: string | null;
}

/** Semantic kind of a shared-URL target that could not be hydrated. */
export type MissingUrlTargetKind = "c1" | "c2" | "selection" | "cutplane" | "pr-file" | "pr-crate";

/** Structured record describing one unresolved semantic target in a shared URL. */
export interface MissingUrlTarget {
	/** Semantic parameter kind that failed to resolve. */
	readonly kind: MissingUrlTargetKind;
	/** Raw semantic key from the URL. */
	readonly raw: string;
	/** BM25 recovery stem usable as a one-click search query. */
	readonly stem: string;
}

/** Hydrated PR blast-radius slice state with dense IDs ready for the store. */
export interface HydratedPrBlastRadius {
	/** Blast-radius tier label, or null. */
	readonly tier: string | null;
	/** Blast-radius numeric score, or null. */
	readonly score: number | null;
	/** Resolved changed file paths. */
	readonly filePaths: readonly string[];
	/** Resolved dense C3 file IDs matching `filePaths`. */
	readonly fileIds: readonly number[];
	/** Resolved downstream crate package names. */
	readonly downstreamCrates: readonly string[];
	/** Resolved dense crate IDs matching `downstreamCrates`. */
	readonly downstreamCrateIds: readonly number[];
	/** Active PR slice scope. */
	readonly scope: UrlPrScope;
}

/** Drift-safe hydrated URL state ready for `RevealStoreProvider`. */
export interface HydratedUrlState {
	/** Active main canvas view. */
	readonly view: UrlViewMode;
	/** Active C2 container lens using store naming. */
	readonly c2Lens: "crates" | "subsystems";
	/** Active inspector drawer tab. */
	readonly tab: UrlInspectorTab;
	/** Resolved dense C1 domain IDs. */
	readonly expandedC1: readonly number[];
	/** Resolved dense C2 container IDs for the active lens. */
	readonly expandedC2: readonly number[];
	/** Resolved selected node reference, or null when unresolved. */
	readonly selected: NodeRef | null;
	/** Live search query text. */
	readonly query: string;
	/** Whether facade unwrapping is active. */
	readonly unwrapFacades: boolean;
	/** Whether test files participate. */
	readonly includeTests: boolean;
	/** Active layout algorithm. */
	readonly layout: UrlLayoutAlgorithm;
	/** Active virtual grouping mode. */
	readonly groupMode: UrlGroupMode;
	/** Active layout flow direction. */
	readonly direction: UrlDirection;
	/** Active layout density. */
	readonly density: UrlDensity;
	/** Active edge routing mode. */
	readonly routing: UrlRouting;
	/** Resolved cut-plane partitions with `S1..Sm` labels. */
	readonly cutPartitions: readonly NodeSelection[];
	/** Resolved pre-embedded PR blast-radius slice, if present. */
	readonly prBlastRadius: HydratedPrBlastRadius | null;
	/** Provenance SHA tag from the URL, if valid. */
	readonly sha: string | null;
	/** Whether the URL provenance SHA differs from the loaded bundle commit. */
	readonly shaMismatch: boolean;
	/** All unresolved semantic targets dropped cleanly during hydration. */
	readonly missingTargets: readonly MissingUrlTarget[];
}

const DEFAULT_VIEW: UrlViewMode = "subgraph";
const DEFAULT_LENS: UrlLensMode = "crates";
const DEFAULT_TAB: UrlInspectorTab = "inspect";
const DEFAULT_LAYOUT: UrlLayoutAlgorithm = "layered";
const DEFAULT_GROUP: UrlGroupMode = "hierarchy";
const DEFAULT_DIRECTION: UrlDirection = "LR";
const DEFAULT_DENSITY: UrlDensity = "standard";
const DEFAULT_ROUTING: UrlRouting = "orthogonal";
const DEFAULT_PR_SCOPE: UrlPrScope = "blast";

function isOneOf<T extends string>(value: string | null, allowed: readonly T[]): value is T {
	return value !== null && (allowed as readonly string[]).includes(value);
}

function splitList(raw: string | null): string[] {
	if (raw === null || raw === "") {
		return [];
	}
	const seen = new Set<string>();
	const out: string[] = [];
	for (const part of raw.split(",")) {
		const trimmed = part.trim();
		if (trimmed !== "" && !seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

function dedupeStrings(values: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		if (value !== "" && !seen.has(value)) {
			seen.add(value);
			out.push(value);
		}
	}
	return out;
}

function encodeQueryValue(value: string): string {
	return encodeURIComponent(value)
		.replaceAll("%2C", ",")
		.replaceAll("%3A", ":")
		.replaceAll("%2F", "/");
}

function parseBrParam(raw: string | null): { tier: string | null; score: number | null } | null {
	if (raw === null) {
		return null;
	}
	const value = raw.trim();
	if (value === "") {
		return null;
	}
	let tierText = value;
	let score: number | null = null;
	const dot = value.lastIndexOf(".");
	if (dot >= 0) {
		const scoreText = value.slice(dot + 1);
		if (!/^\d+$/.test(scoreText)) {
			return null;
		}
		score = Number(scoreText);
		if (!Number.isFinite(score)) {
			return null;
		}
		tierText = value.slice(0, dot);
	}
	let tier: string | null = null;
	if (tierText !== "") {
		if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(tierText)) {
			return null;
		}
		tier = tierText.toUpperCase();
	}
	return tier === null && score === null ? null : { tier, score };
}

function formatBrParam(pr: SerializedPrBlastRadius): string | null {
	if (pr.tier !== null && pr.score !== null) {
		return `${pr.tier.toUpperCase()}.${pr.score}`;
	}
	if (pr.tier !== null) {
		return pr.tier.toUpperCase();
	}
	if (pr.score !== null) {
		return `.${pr.score}`;
	}
	return null;
}

function splitLocation(input: string): { search: string; hash: string } {
	const value = input.trim();
	if (/^https?:\/\//i.test(value)) {
		try {
			const url = new URL(value);
			return { search: url.search, hash: url.hash };
		} catch {
			return { search: "", hash: "" };
		}
	}
	const hashIndex = value.indexOf("#");
	const hash = hashIndex >= 0 ? value.slice(hashIndex) : "";
	const beforeHash = hashIndex >= 0 ? value.slice(0, hashIndex) : value;
	let search = "";
	if (beforeHash.startsWith("?")) {
		search = beforeHash;
	} else if (beforeHash.includes("?") && !beforeHash.startsWith("/")) {
		search = beforeHash.slice(beforeHash.indexOf("?"));
	} else if (beforeHash.includes("=") && !beforeHash.startsWith("/")) {
		search = `?${beforeHash}`;
	}
	return { search, hash };
}

async function resolveQueryParams(input: string): Promise<URLSearchParams> {
	const { search, hash } = splitLocation(input);
	const hashMatch = /^#z=([A-Za-z0-9_-]+)$/.exec(hash);
	if (hashMatch?.[1] !== undefined) {
		try {
			const inflated = await decompressUrlPayload(hashMatch[1]);
			const query = inflated.startsWith("?") ? inflated.slice(1) : inflated;
			return new URLSearchParams(query);
		} catch {
			return new URLSearchParams("");
		}
	}
	return new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
}

function defaultSerializedState(): SerializedUrlState {
	return {
		view: DEFAULT_VIEW,
		lens: DEFAULT_LENS,
		tab: DEFAULT_TAB,
		expandedC1: [],
		expandedC2: [],
		selected: null,
		query: "",
		unwrapFacades: false,
		includeTests: false,
		layout: DEFAULT_LAYOUT,
		groupMode: DEFAULT_GROUP,
		direction: DEFAULT_DIRECTION,
		density: DEFAULT_DENSITY,
		routing: DEFAULT_ROUTING,
		cutPartitions: [],
		prBlastRadius: null,
		sha: null,
	};
}

function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (let index = 0; index < bytes.length; index += 1) {
		binary += String.fromCharCode(bytes[index] ?? 0);
	}
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
	const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
	const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
	const binary = atob(normalized + padding);
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

/**
 * Compress a canonical URL query payload using raw deflate and base64url encoding.
 *
 * @param payload - Plain UTF-8 query payload to compress.
 * @returns Base64url-encoded `deflate-raw` string (no padding).
 */
export async function compressUrlPayload(payload: string): Promise<string> {
	const input = new TextEncoder().encode(payload);
	const stream = new CompressionStream("deflate-raw");
	const readPromise = new Response(stream.readable).arrayBuffer();
	const writer = stream.writable.getWriter();
	await writer.write(input);
	await writer.close();
	return bytesToBase64Url(new Uint8Array(await readPromise));
}

/**
 * Decompress a base64url `deflate-raw` payload back to its canonical UTF-8 text.
 *
 * @param compressed - Base64url-encoded `deflate-raw` payload.
 * @returns Original UTF-8 payload text.
 * @throws Error when the payload is not valid base64url or `deflate-raw` data.
 */
export async function decompressUrlPayload(compressed: string): Promise<string> {
	const bytes = base64UrlToBytes(compressed);
	const stream = new DecompressionStream("deflate-raw");
	const readOutcome = new Response(stream.readable).arrayBuffer().then(
		(value) => ({ ok: true as const, value }),
		(error: unknown) => ({ ok: false as const, error }),
	);
	const writer = stream.writable.getWriter();
	let writeFailure: unknown = null;
	try {
		await writer.write(bytes);
		await writer.close();
	} catch (error) {
		writeFailure = error;
		try {
			await writer.abort();
		} catch {
			// Stream already errored; surface the original write failure below.
		}
	}
	const outcome = await readOutcome;
	if (writeFailure !== null) {
		throw writeFailure instanceof Error
			? writeFailure
			: new Error("deflate-raw decompression write failed");
	}
	if (!outcome.ok) {
		throw outcome.error instanceof Error
			? outcome.error
			: new Error("deflate-raw decompression failed");
	}
	return new TextDecoder().decode(outcome.value);
}

/**
 * Encode semantic URL state into a canonical relative location string.
 *
 * Returns `?…` when the plain query fits within `MAX_PLAIN_QUERY_LENGTH`, otherwise
 * `#z=<base64url-deflate-raw>` (INV-23). Defaults are omitted for compact share links.
 *
 * @param state - Semantic state to serialize.
 * @returns Relative `?query` / `#z=…` location string, or empty string for defaults.
 */
export async function encodeUrlState(state: SerializedUrlState): Promise<string> {
	const pairs: string[] = [];
	const append = (key: string, value: string): void => {
		pairs.push(`${key}=${encodeQueryValue(value)}`);
	};
	if (state.view !== DEFAULT_VIEW) {
		append("v", state.view);
	}
	if (state.lens !== DEFAULT_LENS) {
		append("lens", state.lens);
	}
	if (state.tab !== DEFAULT_TAB) {
		append("tab", state.tab);
	}
	const c1 = dedupeStrings(state.expandedC1);
	if (c1.length > 0) {
		append("c1", c1.join(","));
	}
	const c2 = dedupeStrings(state.expandedC2);
	if (c2.length > 0) {
		append("c2", c2.join(","));
	}
	if (state.selected !== null && state.selected.trim() !== "") {
		append("sel", state.selected.trim());
	}
	if (state.query !== "") {
		append("q", state.query);
	}
	if (state.unwrapFacades) {
		append("unwrap", "1");
	}
	if (state.includeTests) {
		append("tests", "1");
	}
	if (state.layout !== DEFAULT_LAYOUT) {
		append("layout", state.layout);
	}
	if (state.groupMode !== DEFAULT_GROUP) {
		append("group", state.groupMode);
	}
	if (state.direction !== DEFAULT_DIRECTION) {
		append("dir", state.direction);
	}
	if (state.density !== DEFAULT_DENSITY) {
		append("density", state.density);
	}
	if (state.routing !== DEFAULT_ROUTING) {
		append("routing", state.routing);
	}
	for (let index = 0; index < state.cutPartitions.length; index += 1) {
		const partition = state.cutPartitions[index] ?? [];
		append(`s${index + 1}`, dedupeStrings(partition).join(","));
	}
	if (state.prBlastRadius !== null) {
		const br = formatBrParam(state.prBlastRadius);
		if (br !== null) {
			append("br", br);
		}
		const files = dedupeStrings(state.prBlastRadius.files);
		if (files.length > 0) {
			append("f", files.join(","));
		}
		const crates = dedupeStrings(state.prBlastRadius.downstreamCrates);
		if (crates.length > 0) {
			append("dc", crates.join(","));
		}
		if (state.prBlastRadius.scope !== DEFAULT_PR_SCOPE) {
			append("sc", state.prBlastRadius.scope);
		}
	}
	if (state.sha !== null && /^[0-9a-fA-F]{8}$/.test(state.sha)) {
		append("sha", state.sha.toLowerCase());
	}
	const query = pairs.join("&");
	if (query === "") {
		return "";
	}
	if (query.length > MAX_PLAIN_QUERY_LENGTH) {
		return `#z=${await compressUrlPayload(query)}`;
	}
	return `?${query}`;
}

/**
 * Decode a location string (`?query`, `#z=…`, or absolute URL) back to semantic URL state.
 *
 * Invalid enum values fall back silently to canonical defaults; corrupt compressed
 * payloads degrade cleanly to defaults rather than throwing.
 *
 * @param input - Location string, query string, hash fragment, or absolute URL.
 * @returns Decoded semantic URL state.
 */
export async function decodeUrlState(input: string): Promise<SerializedUrlState> {
	const params = await resolveQueryParams(input);
	const viewRaw = params.get("v");
	const lensRaw = params.get("lens");
	const tabRaw = params.get("tab");
	const layoutRaw = params.get("layout");
	const groupRaw = params.get("group");
	const dirRaw = params.get("dir");
	const densityRaw = params.get("density");
	const routingRaw = params.get("routing");
	const scopeRaw = params.get("sc");
	const shaRaw = params.get("sha");

	const cutPartitions: (readonly string[])[] = [];
	const numericKeys: { readonly order: number; readonly raw: string }[] = [];
	for (const [key, value] of params.entries()) {
		const match = /^s([1-9][0-9]*)$/.exec(key);
		if (match?.[1] !== undefined) {
			numericKeys.push({ order: Number(match[1]), raw: value });
		}
	}
	numericKeys.sort((left, right) => left.order - right.order);
	for (const entry of numericKeys) {
		cutPartitions.push(splitList(entry.raw));
	}

	const files = splitList(params.get("f"));
	const downstreamCrates = splitList(params.get("dc"));
	const parsedBr = parseBrParam(params.get("br"));
	let prBlastRadius: SerializedPrBlastRadius | null = null;
	if (parsedBr !== null || files.length > 0 || downstreamCrates.length > 0) {
		prBlastRadius = {
			tier: parsedBr?.tier ?? null,
			score: parsedBr?.score ?? null,
			files,
			downstreamCrates,
			scope: isOneOf(scopeRaw, ["blast", "files"] as const) ? scopeRaw : DEFAULT_PR_SCOPE,
		};
	}

	const selectedRaw = params.get("sel");
	const sha = shaRaw !== null && /^[0-9a-fA-F]{8}$/.test(shaRaw) ? shaRaw.toLowerCase() : null;

	return {
		view: isOneOf(viewRaw, ["subgraph", "topography"] as const) ? viewRaw : DEFAULT_VIEW,
		lens: isOneOf(lensRaw, ["crates", "subs"] as const) ? lensRaw : DEFAULT_LENS,
		tab: isOneOf(tabRaw, ["inspect", "cutplane", "paths"] as const) ? tabRaw : DEFAULT_TAB,
		expandedC1: splitList(params.get("c1")),
		expandedC2: splitList(params.get("c2")),
		selected: selectedRaw !== null && selectedRaw.trim() !== "" ? selectedRaw.trim() : null,
		query: params.get("q") ?? "",
		unwrapFacades: params.get("unwrap") === "1",
		includeTests: params.get("tests") === "1",
		layout: isOneOf(layoutRaw, ["layered", "stress", "radial", "force", "compact"] as const)
			? layoutRaw
			: DEFAULT_LAYOUT,
		groupMode: isOneOf(groupRaw, ["hierarchy", "clusters", "cutplane", "seam"] as const)
			? groupRaw
			: DEFAULT_GROUP,
		direction: isOneOf(dirRaw, ["LR", "TB"] as const) ? dirRaw : DEFAULT_DIRECTION,
		density: isOneOf(densityRaw, ["compact", "standard", "spacious"] as const)
			? densityRaw
			: DEFAULT_DENSITY,
		routing: isOneOf(routingRaw, ["orthogonal", "polyline"] as const)
			? routingRaw
			: DEFAULT_ROUTING,
		cutPartitions,
		prBlastRadius,
		sha,
	};
}

function recoveryStem(raw: string): string {
	let value = raw.trim();
	if (value.includes("::")) {
		value = value.slice(value.lastIndexOf("::") + 2);
	}
	if (value.endsWith(".rs")) {
		const base = value.slice(value.lastIndexOf("/") + 1);
		return (
			base
				.slice(0, -3)
				.replace(/[^A-Za-z0-9_-]+/g, " ")
				.trim() || base
		);
	}
	if (value.includes("/")) {
		return value.slice(value.lastIndexOf("/") + 1).trim() || value;
	}
	return value;
}

/**
 * Hydrate semantic URL state against the active `RevealMetaFile`.
 *
 * Exact semantic lookups resolve by `domain.key`, `crate.package`, `subsystem.name`,
 * and repository-relative `relPath` rather than dense array indices. Missing targets drop
 * cleanly without substituting neighbors and surface structured `MissingUrlTarget`s.
 *
 * @param serialized - Decoded semantic URL state.
 * @param meta - Active reveal-meta.json document.
 * @returns Hydrated dense state plus drift diagnostics.
 */
export function hydrateUrlState(
	serialized: SerializedUrlState,
	meta: RevealMetaFile,
): HydratedUrlState {
	const missingTargets: MissingUrlTarget[] = [];
	const domainByKey = new Map<string, number>();
	for (const domain of meta.domains) {
		domainByKey.set(domain.key, domain.id);
	}
	const crateByPackage = new Map<string, number>();
	for (const crate of meta.crates) {
		crateByPackage.set(crate.package, crate.id);
	}
	const subsystemByName = new Map<string, number>();
	for (const subsystem of meta.subsystems) {
		subsystemByName.set(subsystem.name, subsystem.id);
	}
	const fileByPath = new Map<string, number>();
	for (let index = 0; index < meta.files.length; index += 1) {
		const record = meta.files[index];
		if (record !== undefined) {
			fileByPath.set(record[0].replaceAll("\\", "/"), index);
		}
	}

	const c2Lens: "crates" | "subsystems" = serialized.lens === "subs" ? "subsystems" : "crates";

	const expandedC1: number[] = [];
	const seenC1 = new Set<number>();
	for (const key of serialized.expandedC1) {
		const id = domainByKey.get(key);
		if (id === undefined) {
			missingTargets.push({ kind: "c1", raw: key, stem: recoveryStem(key) });
		} else if (!seenC1.has(id)) {
			seenC1.add(id);
			expandedC1.push(id);
		}
	}

	const expandedC2: number[] = [];
	const seenC2 = new Set<number>();
	for (const key of serialized.expandedC2) {
		const id = c2Lens === "crates" ? crateByPackage.get(key) : subsystemByName.get(key);
		if (id === undefined) {
			missingTargets.push({ kind: "c2", raw: key, stem: recoveryStem(key) });
		} else if (!seenC2.has(id)) {
			seenC2.add(id);
			expandedC2.push(id);
		}
	}

	const resolveSelector = (token: string, missingKind: MissingUrlTargetKind): NodeRef | null => {
		const trimmed = token.trim();
		if (trimmed === "") {
			return null;
		}
		if (trimmed.startsWith("c1:")) {
			const key = trimmed.slice(3);
			const id = domainByKey.get(key);
			if (id === undefined) {
				missingTargets.push({ kind: missingKind, raw: key, stem: recoveryStem(key) });
				return null;
			}
			return { level: 1, id };
		}
		if (trimmed.startsWith("c2:")) {
			const rest = trimmed.slice(3);
			const separator = rest.indexOf(":");
			if (separator <= 0) {
				return null;
			}
			const lensToken = rest.slice(0, separator);
			const name = rest.slice(separator + 1);
			if (lensToken !== "crates" && lensToken !== "subs") {
				return null;
			}
			const refLens: "crates" | "subsystems" =
				lensToken === "crates" ? "crates" : "subsystems";
			const id = refLens === "crates" ? crateByPackage.get(name) : subsystemByName.get(name);
			if (id === undefined) {
				missingTargets.push({
					kind: missingKind,
					raw: name,
					stem: recoveryStem(name),
				});
				return null;
			}
			return { level: 2, id, c2Lens: refLens };
		}
		if (trimmed.startsWith("c3:")) {
			const relPath = trimmed.slice(3).replaceAll("\\", "/");
			const fileId = fileByPath.get(relPath);
			if (fileId === undefined) {
				missingTargets.push({
					kind: missingKind,
					raw: relPath,
					stem: recoveryStem(relPath),
				});
				return null;
			}
			return { level: 3, id: fileId };
		}
		if (trimmed.startsWith("c4:")) {
			const semantic = trimmed.slice(3);
			missingTargets.push({
				kind: missingKind,
				raw: semantic,
				stem: recoveryStem(semantic),
			});
			return null;
		}
		return null;
	};

	const selected =
		serialized.selected === null ? null : resolveSelector(serialized.selected, "selection");

	const cutPartitions: NodeSelection[] = [];
	for (let index = 0; index < serialized.cutPartitions.length; index += 1) {
		const tokens = serialized.cutPartitions[index] ?? [];
		const nodeIds: NodeRef[] = [];
		const seenRefs = new Set<string>();
		for (const token of tokens) {
			const ref = resolveSelector(token, "cutplane");
			if (ref !== null) {
				const refKey = `${ref.level}:${ref.id}:${ref.c2Lens ?? ""}`;
				if (!seenRefs.has(refKey)) {
					seenRefs.add(refKey);
					nodeIds.push(ref);
				}
			}
		}
		cutPartitions.push({ label: `S${index + 1}`, nodeIds });
	}

	let prBlastRadius: HydratedPrBlastRadius | null = null;
	if (serialized.prBlastRadius !== null) {
		const filePaths: string[] = [];
		const fileIds: number[] = [];
		for (const path of serialized.prBlastRadius.files) {
			const normalized = path.replaceAll("\\", "/");
			const id = fileByPath.get(normalized);
			if (id === undefined) {
				missingTargets.push({
					kind: "pr-file",
					raw: normalized,
					stem: recoveryStem(normalized),
				});
			} else {
				filePaths.push(normalized);
				fileIds.push(id);
			}
		}
		const downstreamCrates: string[] = [];
		const downstreamCrateIds: number[] = [];
		for (const crate of serialized.prBlastRadius.downstreamCrates) {
			const id = crateByPackage.get(crate);
			if (id === undefined) {
				missingTargets.push({
					kind: "pr-crate",
					raw: crate,
					stem: recoveryStem(crate),
				});
			} else {
				downstreamCrates.push(crate);
				downstreamCrateIds.push(id);
			}
		}
		prBlastRadius = {
			tier: serialized.prBlastRadius.tier,
			score: serialized.prBlastRadius.score,
			filePaths,
			fileIds,
			downstreamCrates,
			downstreamCrateIds,
			scope: serialized.prBlastRadius.scope,
		};
	}

	const shaMismatch =
		serialized.sha !== null &&
		serialized.sha.toLowerCase() !== meta.meta.commit_sha.slice(0, 8).toLowerCase();

	return {
		view: serialized.view,
		c2Lens,
		tab: serialized.tab,
		expandedC1,
		expandedC2,
		selected,
		query: serialized.query,
		unwrapFacades: serialized.unwrapFacades,
		includeTests: serialized.includeTests,
		layout: serialized.layout,
		groupMode: serialized.groupMode,
		direction: serialized.direction,
		density: serialized.density,
		routing: serialized.routing,
		cutPartitions,
		prBlastRadius,
		sha: serialized.sha,
		shaMismatch,
		missingTargets,
	};
}

/**
 * Create a canonical default semantic URL state (primarily for tests and store fallbacks).
 *
 * @returns Default serialized URL state.
 */
export function createDefaultUrlState(): SerializedUrlState {
	return defaultSerializedState();
}
