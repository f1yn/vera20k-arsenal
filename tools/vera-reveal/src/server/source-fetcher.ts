/**
 * Commit-pinned static and local loopback SourceFetcher ports (INV-12, INV-13).
 */

import type { SourceFetcher, SourceWindow, SourceWindowRequest } from "../shared/contracts";
import { createRevealError } from "../shared/errors";
import { assertCommitSha40, assertSafeRelativePath } from "./path-guard";

const SOURCE_BYTE_CAP = 65_536;

/** Minimal immutable cache surface (Cloudflare caches.default compatible). */
export interface ImmutableCache {
	/**
	 * Look up a cached response by URL key.
	 *
	 * @param url - Cache key URL.
	 * @returns Cached response or undefined.
	 */
	match(url: string): Promise<Response | undefined>;
	/**
	 * Store a response under a URL key.
	 *
	 * @param url - Cache key URL.
	 * @param response - Response to cache.
	 * @returns Completion promise.
	 */
	put(url: string, response: Response): Promise<void>;
}

/** Options for the commit-pinned GitHub raw source fetcher. */
export interface GitHubRawSourceFetcherOptions {
	/** Repository slug ("owner/name"); defaults to YuriPlanet/vera20k. */
	readonly repo?: string;
	/** Optional 40-char pushed ancestor commit SHA tried if the indexed SHA returns 404. */
	readonly fallbackCommitSha?: string;
	/** Optional fetch implementation for tests. */
	readonly fetchImpl?: typeof fetch;
	/** Optional immutable cache implementation. */
	readonly cache?: ImmutableCache;
}

/** Options for the local loopback bridge source fetcher. */
export interface LocalBridgeSourceFetcherOptions {
	/** Loopback bridge base URL. */
	readonly bridgeUrl?: string;
	/** Per-session bridge bearer token. */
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

function clampRadius(radius: number): number {
	if (!Number.isFinite(radius)) {
		return 30;
	}
	return Math.max(10, Math.min(120, Math.trunc(radius)));
}

function normalizeLineWindow(
	input: SourceWindowRequest,
	lines: readonly string[],
	commitSha: string,
): SourceWindow {
	const line = Number.isFinite(input.line) ? Math.max(1, Math.trunc(input.line)) : 1;
	const radius = clampRadius(input.radius);
	const startLine = Math.max(1, line - radius);
	const endLine = Math.min(lines.length, line + radius);
	const windowLines = startLine <= endLine ? lines.slice(startLine - 1, endLine) : [];
	return {
		relPath: input.relPath,
		startLine,
		endLine: startLine <= endLine ? endLine : startLine,
		lines: windowLines,
		commitSha,
	};
}

function decodeLines(bytes: Uint8Array): string[] {
	const text = new TextDecoder().decode(bytes);
	const lines = text.split(/\r?\n/);
	if (lines.length > 0 && lines[lines.length - 1] === "") {
		lines.pop();
	}
	return lines;
}

function encodePathSegments(relPath: string): string {
	return relPath
		.split("/")
		.map((segment) => encodeURIComponent(segment))
		.join("/");
}

function readCache(options: GitHubRawSourceFetcherOptions): ImmutableCache | undefined {
	if (options.cache !== undefined) {
		return options.cache;
	}
	const holder = globalThis as {
		caches?: { readonly default?: ImmutableCache };
	};
	return holder.caches?.default;
}

/**
 * Create the commit-pinned GitHub raw source fetcher.
 *
 * @param options - Optional repository, fetch, and cache overrides.
 * @returns SourceFetcher backed by raw.githubusercontent.com.
 */
export function createGitHubRawSourceFetcher(
	options?: GitHubRawSourceFetcherOptions,
): SourceFetcher {
	const opts = options ?? {};
	const repo = opts.repo ?? readProcessEnv("VERA_REVEAL_GITHUB_REPO") ?? "YuriPlanet/vera20k";
	const rawFallbackSha = opts.fallbackCommitSha ?? readProcessEnv("VERA_REVEAL_GITHUB_REF");
	const fallbackCommitSha =
		rawFallbackSha !== undefined && rawFallbackSha.trim() !== ""
			? assertCommitSha40(rawFallbackSha.trim())
			: undefined;
	const doFetch: typeof fetch = opts.fetchImpl ?? ((input, init) => fetch(input, init));
	const cache = readCache(opts);
	return {
		fetchWindow: async (input) => {
			const primarySha = assertCommitSha40(input.commitSha);
			const safePath = assertSafeRelativePath(input.relPath);
			const candidates =
				fallbackCommitSha !== undefined && fallbackCommitSha !== primarySha
					? [primarySha, fallbackCommitSha]
					: [primarySha];
			let lastStatus = 0;
			for (const commitSha of candidates) {
				const url = `https://raw.githubusercontent.com/${repo}/${commitSha}/${encodePathSegments(safePath)}`;
				let bytes: Uint8Array | undefined;
				if (cache !== undefined) {
					try {
						const hit = await cache.match(url);
						if (hit !== undefined) {
							const buffer = await hit.arrayBuffer();
							bytes = new Uint8Array(buffer).slice(0, SOURCE_BYTE_CAP);
						}
					} catch {
						bytes = undefined;
					}
				}
				if (bytes === undefined) {
					const response = await doFetch(url);
					if (!response.ok) {
						lastStatus = response.status;
						if (
							response.status === 404 &&
							commitSha !== candidates[candidates.length - 1]
						) {
							continue;
						}
						throw createRevealError(
							"BRIDGE_UNAVAILABLE",
							"pinned raw source fetch failed",
							{
								status: response.status,
							},
						);
					}
					const buffer = await response.arrayBuffer();
					const all = new Uint8Array(buffer);
					bytes = all.length > SOURCE_BYTE_CAP ? all.slice(0, SOURCE_BYTE_CAP) : all;
					if (cache !== undefined) {
						try {
							await cache.put(
								url,
								new Response(bytes.slice().buffer, {
									status: 200,
									headers: { "Content-Type": "text/plain; charset=utf-8" },
								}),
							);
						} catch {
							// Cache failures never fail the source window.
						}
					}
				}
				return normalizeLineWindow(input, decodeLines(bytes), commitSha);
			}
			throw createRevealError("BRIDGE_UNAVAILABLE", "pinned raw source fetch failed", {
				status: lastStatus,
			});
		},
	};
}

/**
 * Create the local loopback bridge SourceFetcher (fails closed without a token).
 *
 * @param options - Optional loopback URL, token, and fetch overrides.
 * @returns SourceFetcher backed by indexer/local_bridge.py.
 * @throws RevealError MISSING_CREDENTIAL when VERA_REVEAL_BRIDGE_TOKEN is absent.
 */
export function createLocalBridgeSourceFetcher(
	options?: LocalBridgeSourceFetcherOptions,
): SourceFetcher {
	const rawUrl =
		options?.bridgeUrl ?? readProcessEnv("VERA_REVEAL_BRIDGE_URL") ?? "http://127.0.0.1:9742";
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw createRevealError("FORBIDDEN_PATH", "bridge URL is not a valid URL");
	}
	if (
		parsed.hostname !== "127.0.0.1" &&
		parsed.hostname !== "localhost" &&
		parsed.hostname !== "::1"
	) {
		throw createRevealError("FORBIDDEN_PATH", "bridge URL must be loopback-only");
	}
	const bridgeUrl = `${parsed.protocol}//${parsed.host}`;
	const token = options?.token ?? readProcessEnv("VERA_REVEAL_BRIDGE_TOKEN");
	if (token === undefined || token.trim() === "") {
		throw createRevealError("MISSING_CREDENTIAL", "VERA_REVEAL_BRIDGE_TOKEN is required");
	}
	const doFetch: typeof fetch = options?.fetchImpl ?? ((input, init) => fetch(input, init));
	return {
		fetchWindow: async (input) => {
			const safePath = assertSafeRelativePath(input.relPath);
			const line = Number.isFinite(input.line) ? Math.max(1, Math.trunc(input.line)) : 1;
			const radius = clampRadius(input.radius);
			const query = new URLSearchParams({
				path: safePath,
				line: String(line),
				radius: String(radius),
			});
			const response = await doFetch(`${bridgeUrl}/source?${query.toString()}`, {
				headers: { "X-Vera-Reveal-Token": token },
			});
			if (!response.ok) {
				throw createRevealError(
					"BRIDGE_UNAVAILABLE",
					"local bridge source request failed",
					{
						status: response.status,
					},
				);
			}
			const payload: unknown = await response.json();
			if (typeof payload !== "object" || payload === null) {
				throw createRevealError("SCHEMA_MISMATCH", "source payload is not an object");
			}
			const record = payload as Record<string, unknown>;
			const lines = record["lines"];
			if (
				typeof record["relPath"] !== "string" ||
				typeof record["startLine"] !== "number" ||
				typeof record["endLine"] !== "number" ||
				!Array.isArray(lines) ||
				!lines.every((lineValue) => typeof lineValue === "string")
			) {
				throw createRevealError("SCHEMA_MISMATCH", "source payload shape is invalid");
			}
			const commitSha =
				typeof record["commitSha"] === "string" ? record["commitSha"] : input.commitSha;
			return {
				relPath: record["relPath"],
				startLine: record["startLine"],
				endLine: record["endLine"],
				lines: lines as readonly string[],
				commitSha,
			};
		},
	};
}
