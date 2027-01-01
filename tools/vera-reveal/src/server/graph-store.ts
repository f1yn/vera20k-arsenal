/**
 * Dual-mode GraphStore ports and Web-standard route port resolution.
 */

import type {
	DiffOverlayPayload,
	GraphStore,
	RevealManifest,
	RevealMetaFile,
	RefreshResult,
	SourceFetcher,
} from "../shared/contracts";
import { createRevealError } from "../shared/errors";
import { createGitHubRawSourceFetcher, createLocalBridgeSourceFetcher } from "./source-fetcher";

/** Minimal Web-standard Fetcher surface used by Cloudflare ASSETS bindings. */
export interface AssetFetcher {
	/**
	 * Fetch one asset from the static binding.
	 *
	 * @param input - Request URL or Request object.
	 * @param init - Optional request init.
	 * @returns Asset response.
	 */
	fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

/** Minimal Cloudflare KV namespace contract used by optional short-share links. */
export interface KVNamespaceLike {
	/**
	 * Read a stored string value.
	 *
	 * @param key - KV key to fetch.
	 * @returns Stored string, or null when absent/expired.
	 */
	get(key: string): Promise<string | null>;
	/**
	 * Store a string value with optional TTL.
	 *
	 * @param key - KV key to write.
	 * @param value - String value to store.
	 * @param options - Optional expiration options.
	 */
	put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/** Maximum byte length accepted for a canonical short-share payload. */
export const SHARE_PAYLOAD_MAX_BYTES = 8192;

/** KV expiration TTL for short share links (30 days). */
export const SHARE_TTL_SECONDS = 60 * 60 * 24 * 30;

/** Runtime environment values consumed by server ports. */
export interface ServerPortEnv {
	/** Cloudflare static assets binding. */
	readonly ASSETS?: AssetFetcher;
	/** Optional Cloudflare KV binding enabling `/api/share` and `/s/[id]` short links. */
	readonly SHARE_KV?: KVNamespaceLike;
	/** Runtime mode selector ("local" or "static"). */
	readonly VERA_REVEAL_MODE?: string;
	/** Loopback bridge URL for local mode. */
	readonly VERA_REVEAL_BRIDGE_URL?: string;
	/** Per-session bridge bearer token for local mode. */
	readonly VERA_REVEAL_BRIDGE_TOKEN?: string;
	/** Static commit-pinned GitHub raw source repo slug. */
	readonly VERA_REVEAL_GITHUB_REPO?: string;
	/** Optional 40-char pushed ancestor commit SHA fallback if indexed commit 404s on GitHub. */
	readonly VERA_REVEAL_GITHUB_REF?: string;
}

/** Resolved backend port pair shared by every /api route handler. */
export interface RoutePorts {
	/** Active GraphStore implementation. */
	readonly graphStore: GraphStore;
	/** Active SourceFetcher implementation. */
	readonly sourceFetcher: SourceFetcher;
}

/** Optional context accepted by route handlers for dependency injection. */
export interface RouteHandlerContext {
	/** Runtime environment for port resolution. */
	readonly env?: ServerPortEnv;
	/** Explicit pre-resolved ports (used by tests and custom mounts). */
	readonly ports?: RoutePorts;
}

/** Options for constructing the local loopback GraphStore. */
export interface LocalRepoGraphStoreOptions {
	/** Loopback bridge base URL (defaults to VERA_REVEAL_BRIDGE_URL or 127.0.0.1:9742). */
	readonly bridgeUrl?: string;
	/** Per-session bridge token (defaults to VERA_REVEAL_BRIDGE_TOKEN). */
	readonly token?: string;
	/** Optional fetch implementation for tests. */
	readonly fetchImpl?: typeof fetch;
}

interface ProcessLike {
	readonly env?: Readonly<Record<string, string | undefined>>;
}

function readProcessEnv(name: string): string | undefined {
	const holder = globalThis as { process?: ProcessLike };
	return holder.process?.env?.[name];
}

function normalizeLoopbackUrl(rawUrl: string): string {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw createRevealError("FORBIDDEN_PATH", "bridge URL is not a valid URL");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw createRevealError("FORBIDDEN_PATH", "bridge URL must use HTTP on loopback");
	}
	if (
		parsed.hostname !== "127.0.0.1" &&
		parsed.hostname !== "localhost" &&
		parsed.hostname !== "::1"
	) {
		throw createRevealError("FORBIDDEN_PATH", "bridge URL must be loopback-only");
	}
	return `${parsed.protocol}//${parsed.host}`;
}

function assertMetaShape(value: unknown): RevealMetaFile {
	if (typeof value !== "object" || value === null) {
		throw createRevealError("SCHEMA_MISMATCH", "meta response is not an object");
	}
	const candidate = value as Record<string, unknown>;
	const meta = candidate["meta"];
	const files = candidate["files"];
	if (
		candidate["schema_version"] !== 1 ||
		typeof meta !== "object" ||
		meta === null ||
		!Array.isArray(files)
	) {
		throw createRevealError("SCHEMA_MISMATCH", "meta response violates schema_version 1");
	}
	return value as RevealMetaFile;
}

function manifestFromMeta(
	mode: "local" | "static",
	meta: RevealMetaFile,
	dirty: boolean,
): RevealManifest {
	const summary = meta.meta;
	return {
		mode,
		commit_sha: summary.commit_sha,
		branch: summary.branch,
		dirty,
		counts: {
			domains: summary.domain_count,
			crates: summary.crate_count,
			subsystems: summary.subsystem_count,
			prod_files: summary.prod_file_count,
			test_files: summary.test_file_count,
			total_files: summary.total_file_count,
			edges: summary.edge_count,
			symbols: summary.pub_symbol_count,
			vas: summary.va_count,
		},
	};
}

/**
 * Create the Cloudflare Workers static-asset GraphStore.
 *
 * @param env - Runtime environment containing the ASSETS binding.
 * @returns Static GraphStore port.
 */
export function createStaticAssetGraphStore(env: ServerPortEnv): GraphStore {
	const assets = env.ASSETS;
	if (!assets) {
		throw createRevealError("BRIDGE_UNAVAILABLE", "ASSETS binding is unavailable");
	}
	const fetchAsset = async (name: string): Promise<Response> => {
		const response = await assets.fetch(
			new Request(`https://assets.vera-reveal.invalid/reveal/${name}`),
		);
		if (!response.ok) {
			throw createRevealError("BRIDGE_UNAVAILABLE", "static bundle asset unavailable", {
				asset: name,
				status: response.status,
			});
		}
		return response;
	};
	const getMeta = async (): Promise<RevealMetaFile> => {
		const response = await fetchAsset("reveal-meta.json");
		return assertMetaShape(await response.json());
	};
	return {
		mode: "static",
		getMeta,
		getManifest: async () => manifestFromMeta("static", await getMeta(), false),
		getBinaryPart: async (part) => {
			const name = part === "graph" ? "reveal-graph.bin" : "reveal-bm25.bin";
			const response = await fetchAsset(name);
			return response.arrayBuffer();
		},
	};
}

/**
 * Create the local loopback dev GraphStore (fails closed without a bridge token).
 *
 * @param options - Optional loopback URL, token and fetch overrides.
 * @returns Local GraphStore port.
 * @throws RevealError MISSING_CREDENTIAL when VERA_REVEAL_BRIDGE_TOKEN is absent.
 */
export function createLocalRepoGraphStore(options?: LocalRepoGraphStoreOptions): GraphStore {
	const rawUrl =
		options?.bridgeUrl ?? readProcessEnv("VERA_REVEAL_BRIDGE_URL") ?? "http://127.0.0.1:9742";
	const bridgeUrl = normalizeLoopbackUrl(rawUrl);
	const token = options?.token ?? readProcessEnv("VERA_REVEAL_BRIDGE_TOKEN");
	if (token === undefined || token.trim() === "") {
		throw createRevealError("MISSING_CREDENTIAL", "VERA_REVEAL_BRIDGE_TOKEN is required");
	}
	const doFetch: typeof fetch = options?.fetchImpl ?? ((input, init) => fetch(input, init));
	const authHeaders: Record<string, string> = { "X-Vera-Reveal-Token": token };
	const requestJson = async (path: string): Promise<unknown> => {
		const response = await doFetch(`${bridgeUrl}${path}`, { headers: authHeaders });
		if (!response.ok) {
			throw createRevealError("BRIDGE_UNAVAILABLE", "local bridge request failed", {
				path,
				status: response.status,
			});
		}
		return response.json();
	};
	const getMeta = async (): Promise<RevealMetaFile> =>
		assertMetaShape(await requestJson("/bundle/meta"));
	const getHealth = async (): Promise<{ dirty: boolean }> => {
		const payload = await requestJson("/health");
		if (typeof payload !== "object" || payload === null) {
			return { dirty: false };
		}
		const dirty = (payload as Record<string, unknown>)["dirty"];
		return { dirty: dirty === true };
	};
	return {
		mode: "local",
		getMeta,
		getManifest: async () => {
			const [meta, health] = await Promise.all([getMeta(), getHealth()]);
			return manifestFromMeta("local", meta, health.dirty);
		},
		getBinaryPart: async (part) => {
			const name = part === "graph" ? "reveal-graph.bin" : "reveal-bm25.bin";
			const response = await doFetch(`${bridgeUrl}/bundle/${part}`, { headers: authHeaders });
			if (!response.ok) {
				throw createRevealError(
					"BRIDGE_UNAVAILABLE",
					"local bridge bundle request failed",
					{
						part,
						status: response.status,
					},
				);
			}
			// Keep the asset name referenced for diagnostics parity with static mode.
			void name;
			return response.arrayBuffer();
		},
		getGitDiff: async (baseRef) => {
			const base = baseRef ?? "HEAD";
			const response = await doFetch(`${bridgeUrl}/diff?base=${encodeURIComponent(base)}`, {
				headers: authHeaders,
			});
			if (response.status === 204) {
				return null;
			}
			if (!response.ok) {
				throw createRevealError("BRIDGE_UNAVAILABLE", "local bridge diff request failed", {
					status: response.status,
				});
			}
			const payload: unknown = await response.json();
			if (typeof payload !== "object" || payload === null) {
				throw createRevealError("SCHEMA_MISMATCH", "diff payload is not an object");
			}
			return payload as DiffOverlayPayload;
		},
		refresh: async () => {
			const response = await doFetch(`${bridgeUrl}/refresh`, {
				method: "POST",
				headers: { ...authHeaders, "Content-Type": "application/json" },
				body: "{}",
			});
			if (!response.ok) {
				throw createRevealError("BRIDGE_UNAVAILABLE", "local bridge refresh failed", {
					status: response.status,
				});
			}
			const payload: unknown = await response.json();
			const root =
				typeof payload === "object" && payload !== null
					? (payload as Record<string, unknown>)
					: {};
			const summary =
				typeof root["summary"] === "object" && root["summary"] !== null
					? (root["summary"] as Record<string, unknown>)
					: {};
			const result: RefreshResult = {
				ok: root["ok"] !== false,
				...(typeof summary["generated_utc"] === "string"
					? { generated_utc: summary["generated_utc"] }
					: {}),
				...(typeof summary["total_files"] === "number"
					? { total_files: summary["total_files"] }
					: {}),
				...(typeof summary["edge_count"] === "number"
					? { edge_count: summary["edge_count"] }
					: {}),
				...(typeof summary["resolution_rate"] === "number"
					? { resolution_rate: summary["resolution_rate"] }
					: {}),
			};
			return result;
		},
	};
}

/**
 * Resolve the active GraphStore and SourceFetcher ports for an environment.
 *
 * @param env - Optional runtime environment; defaults to process environment values.
 * @returns Active port pair for the selected mode.
 */
export function resolveServerPorts(env?: ServerPortEnv): RoutePorts {
	const mode = env?.VERA_REVEAL_MODE ?? readProcessEnv("VERA_REVEAL_MODE") ?? "static";
	if (mode === "local") {
		const bridgeUrl = env?.VERA_REVEAL_BRIDGE_URL ?? readProcessEnv("VERA_REVEAL_BRIDGE_URL");
		const token = env?.VERA_REVEAL_BRIDGE_TOKEN;
		const graphStore = createLocalRepoGraphStore({
			...(bridgeUrl !== undefined ? { bridgeUrl } : {}),
			...(token !== undefined ? { token } : {}),
		});
		const sourceFetcher = createLocalBridgeSourceFetcher({
			...(bridgeUrl !== undefined ? { bridgeUrl } : {}),
			...(token !== undefined ? { token } : {}),
		});
		return { graphStore, sourceFetcher };
	}
	if (!env?.ASSETS) {
		throw createRevealError("BRIDGE_UNAVAILABLE", "ASSETS binding is unavailable");
	}
	const graphStore = createStaticAssetGraphStore(env);
	const repo = env.VERA_REVEAL_GITHUB_REPO ?? readProcessEnv("VERA_REVEAL_GITHUB_REPO");
	const fallbackCommitSha =
		env.VERA_REVEAL_GITHUB_REF ?? readProcessEnv("VERA_REVEAL_GITHUB_REF");
	const sourceFetcher = createGitHubRawSourceFetcher({
		...(repo !== undefined ? { repo } : {}),
		...(fallbackCommitSha !== undefined ? { fallbackCommitSha } : {}),
	});
	return { graphStore, sourceFetcher };
}

const WORKER_ENV_SYMBOL = Symbol.for("vera-reveal.worker-env");

/**
 * Record the immutable Cloudflare Workers `env` bindings for the current isolate
 * so vinext App Router `/api/*` handlers can resolve `ASSETS` and mode variables.
 *
 * @param env - Worker environment bindings passed to `fetch(request, env, ctx)`.
 */
export function setWorkerEnv(env: ServerPortEnv): void {
	(globalThis as Record<symbol, ServerPortEnv | undefined>)[WORKER_ENV_SYMBOL] = env;
}

function getWorkerEnv(): ServerPortEnv | undefined {
	return (globalThis as Record<symbol, ServerPortEnv | undefined>)[WORKER_ENV_SYMBOL];
}

/**
 * Resolve the optional short-share KV namespace from route context or Worker env.
 *
 * @param context - Optional route handler context.
 * @returns Bound KV namespace, or null when `SHARE_KV` is unbound.
 */
export function resolveShareKv(context?: RouteHandlerContext): KVNamespaceLike | null {
	const env = context?.env ?? getWorkerEnv();
	return env?.SHARE_KV ?? null;
}

/**
 * Validate a canonical relative share payload (`?query` or `#z=<base64url>`).
 *
 * @param payload - Untrusted share payload string.
 * @returns True when the payload is canonical, bounded, and free of control characters.
 */
export function isValidSharePayload(payload: string): boolean {
	if (payload === "") {
		return false;
	}
	for (let index = 0; index < payload.length; index += 1) {
		const code = payload.charCodeAt(index);
		if (code <= 0x20 || code === 0x7f) {
			return false;
		}
	}
	if (new TextEncoder().encode(payload).byteLength > SHARE_PAYLOAD_MAX_BYTES) {
		return false;
	}
	return payload === "?" || payload.startsWith("?") || /^#z=[A-Za-z0-9_-]+$/.test(payload);
}

/**
 * Compute the content-addressed 8-character SHA-256 slug for a canonical share payload.
 *
 * @param payload - Canonical relative share payload.
 * @returns First 8 lowercase hex characters of SHA-256(payload).
 */
export async function computeShareSlug(payload: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
	const bytes = new Uint8Array(digest);
	let hex = "";
	for (let index = 0; index < 4; index += 1) {
		hex += (bytes[index] ?? 0).toString(16).padStart(2, "0");
	}
	return hex;
}

/**
 * Resolve ports from a route handler context, honoring explicit test injection.
 *
 * @param context - Optional route handler context.
 * @returns Active port pair.
 */
export function resolveRoutePorts(context?: RouteHandlerContext): RoutePorts {
	if (context?.ports) {
		return context.ports;
	}
	return resolveServerPorts(context?.env ?? getWorkerEnv());
}
