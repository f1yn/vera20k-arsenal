import { describe, expect, it } from "vitest";

import { GET as getBundle } from "../src/app/api/graph/bundle/[part]/route";
import { GET as getManifest } from "../src/app/api/graph/manifest/route";
import { GET as getDiff } from "../src/app/api/diff/route";
import { POST as postPacket } from "../src/app/api/packet/route";
import { POST as postRefresh } from "../src/app/api/refresh/route";
import { POST as postShare } from "../src/app/api/share/route";
import { GET as getSource } from "../src/app/api/source/route";
import { GET as getShareRedirect } from "../src/app/s/[id]/route";
import {
	SHARE_TTL_SECONDS,
	createLocalRepoGraphStore,
	type KVNamespaceLike,
	type RoutePorts,
} from "../src/server/graph-store";
import { validateIndexedRepoPath, assertCommitSha40 } from "../src/server/path-guard";
import {
	createGitHubRawSourceFetcher,
	createLocalBridgeSourceFetcher,
	type ImmutableCache,
} from "../src/server/source-fetcher";
import type {
	CompactFileRecord,
	DiffOverlayPayload,
	GraphStore,
	RevealManifest,
	RevealMetaFile,
	SourceFetcher,
} from "../src/shared/contracts";
import { isRevealError } from "../src/shared/errors";

const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";

function createMockMeta(): RevealMetaFile {
	const files: CompactFileRecord[] = [["src/lib.rs", 0, 0, 0, -1, 12, 0, 0, 0, 0, 0, 0, [], []]];
	return {
		schema_version: 1,
		meta: {
			commit_sha: COMMIT_SHA,
			branch: "feature/reveal",
			generated_utc: "2026-01-01T00:00:00Z",
			domain_count: 1,
			crate_count: 1,
			subsystem_count: 1,
			prod_file_count: 1,
			test_file_count: 0,
			total_file_count: 1,
			edge_count: 2,
			pub_symbol_count: 3,
			va_count: 0,
			resolution_rate: 0.95,
		},
		domains: [],
		crates: [],
		subsystems: [],
		client_layers: [],
		layer_rules: {},
		docs: [],
		files,
	};
}

function createMockSourceFetcher(): { fetcher: SourceFetcher; calls: unknown[] } {
	const calls: unknown[] = [];
	const fetcher: SourceFetcher = {
		fetchWindow: async (input) => {
			calls.push(input);
			return {
				relPath: input.relPath,
				startLine: 1,
				endLine: 1,
				lines: ["pub mod sim;"],
				commitSha: input.commitSha,
			};
		},
	};
	return { fetcher, calls };
}

function createStaticStore(): { store: GraphStore; meta: RevealMetaFile } {
	const meta = createMockMeta();
	const store: GraphStore = {
		mode: "static",
		getMeta: async () => meta,
		getManifest: async (): Promise<RevealManifest> => ({
			mode: "static",
			commit_sha: COMMIT_SHA,
			branch: "feature/reveal",
			dirty: false,
			counts: {
				domains: 1,
				crates: 1,
				subsystems: 1,
				prod_files: 1,
				test_files: 0,
				total_files: 1,
				edges: 2,
				symbols: 3,
				vas: 0,
			},
		}),
		getBinaryPart: async () => new Uint8Array([1, 2, 3]).buffer,
	};
	return { store, meta };
}

function createLocalStore(): { store: GraphStore; meta: RevealMetaFile } {
	const meta = createMockMeta();
	const diff: DiffOverlayPayload = {
		base: "HEAD",
		changed_paths: ["src/lib.rs"],
		changed_file_ids: [0],
		risk_tier: "low",
		alerts: [],
	};
	const store: GraphStore = {
		mode: "local",
		getMeta: async () => meta,
		getManifest: async (): Promise<RevealManifest> => ({
			mode: "local",
			commit_sha: COMMIT_SHA,
			branch: "feature/reveal",
			dirty: true,
			counts: {
				domains: 1,
				crates: 1,
				subsystems: 1,
				prod_files: 1,
				test_files: 0,
				total_files: 1,
				edges: 2,
				symbols: 3,
				vas: 0,
			},
		}),
		getBinaryPart: async () => new Uint8Array([4, 5]).buffer,
		getGitDiff: async () => diff,
		refresh: async () => ({ ok: true, total_files: 1, edge_count: 2 }),
	};
	return { store, meta };
}

describe("path guards", () => {
	it("rejects traversal, absolute, backslash, and unindexed paths", () => {
		const allowed = new Set(["src/lib.rs"]);
		expect(validateIndexedRepoPath("src/lib.rs", allowed)).toBe("src/lib.rs");
		for (const unsafePath of ["../Cargo.toml", "/etc/passwd", "src\\lib.rs", "src/../lib.rs"]) {
			let caught: unknown;
			try {
				validateIndexedRepoPath(unsafePath, allowed);
			} catch (error) {
				caught = error;
			}
			expect(isRevealError(caught)).toBe(true);
			if (isRevealError(caught)) {
				expect(caught.code).toBe("FORBIDDEN_PATH");
			}
		}
		let unindexed: unknown;
		try {
			validateIndexedRepoPath("src/other.rs", allowed);
		} catch (error) {
			unindexed = error;
		}
		expect(isRevealError(unindexed) && unindexed.code === "FORBIDDEN_PATH").toBe(true);
	});

	it("requires exactly 40 hex characters for commit SHAs", () => {
		expect(assertCommitSha40(COMMIT_SHA)).toBe(COMMIT_SHA);
		let caught: unknown;
		try {
			assertCommitSha40("abc123");
		} catch (error) {
			caught = error;
		}
		expect(isRevealError(caught)).toBe(true);
	});
});

describe("server ports", () => {
	it("fails closed when the local bridge token is absent", () => {
		const previous = process.env.VERA_REVEAL_BRIDGE_TOKEN;
		delete process.env.VERA_REVEAL_BRIDGE_TOKEN;
		try {
			let caught: unknown;
			try {
				createLocalRepoGraphStore({});
			} catch (error) {
				caught = error;
			}
			expect(isRevealError(caught)).toBe(true);
			if (isRevealError(caught)) {
				expect(caught.code).toBe("MISSING_CREDENTIAL");
			}
		} finally {
			if (previous !== undefined) {
				process.env.VERA_REVEAL_BRIDGE_TOKEN = previous;
			}
		}
	});

	it("rejects non-loopback bridge URLs", () => {
		let caught: unknown;
		try {
			createLocalRepoGraphStore({ bridgeUrl: "http://example.com:9742", token: "x" });
		} catch (error) {
			caught = error;
		}
		expect(isRevealError(caught)).toBe(true);
		if (isRevealError(caught)) {
			expect(caught.code).toBe("FORBIDDEN_PATH");
		}
	});

	it("builds commit-pinned raw GitHub URLs and clamps radii", async () => {
		const requests: string[] = [];
		const fetchImpl: typeof fetch = async (input) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			requests.push(url);
			return new Response("one\ntwo\nthree\nfour\nfive\n", { status: 200 });
		};
		const fetcher = createGitHubRawSourceFetcher({ repo: "YuriPlanet/vera20k", fetchImpl });
		const window = await fetcher.fetchWindow({
			commitSha: COMMIT_SHA,
			relPath: "src/lib.rs",
			line: 3,
			radius: 1,
		});
		expect(requests).toEqual([
			`https://raw.githubusercontent.com/YuriPlanet/vera20k/${COMMIT_SHA}/src/lib.rs`,
		]);
		expect(window.commitSha).toBe(COMMIT_SHA);
		expect(window.startLine).toBe(1);
		expect(window.endLine).toBe(5);
		expect(window.lines).toEqual(["one", "two", "three", "four", "five"]);

		const fallbackSha = "0a58ab3d3907c54f2011d078e5fe174b94465bfa";
		const fallbackRequests: string[] = [];
		const fallbackFetcher = createGitHubRawSourceFetcher({
			repo: "YuriPlanet/vera20k",
			fallbackCommitSha: fallbackSha,
			fetchImpl: (input) => {
				const url = typeof input === "string" ? input : input.toString();
				fallbackRequests.push(url);
				if (url.includes(`/${COMMIT_SHA}/`)) {
					return Promise.resolve(new Response("not found", { status: 404 }));
				}
				return Promise.resolve(new Response("fn main() {}\n", { status: 200 }));
			},
		});
		const fallbackWindow = await fallbackFetcher.fetchWindow({
			commitSha: COMMIT_SHA,
			relPath: "src/lib.rs",
			line: 1,
			radius: 10,
		});
		expect(fallbackRequests).toEqual([
			`https://raw.githubusercontent.com/YuriPlanet/vera20k/${COMMIT_SHA}/src/lib.rs`,
			`https://raw.githubusercontent.com/YuriPlanet/vera20k/${fallbackSha}/src/lib.rs`,
		]);
		expect(fallbackWindow.commitSha).toBe(fallbackSha);
		expect(fallbackWindow.lines).toEqual(["fn main() {}"]);

		let shaError: unknown;
		try {
			await fetcher.fetchWindow({
				commitSha: "short",
				relPath: "src/lib.rs",
				line: 1,
				radius: 30,
			});
		} catch (error) {
			shaError = error;
		}
		expect(isRevealError(shaError) && shaError.code === "SCHEMA_MISMATCH").toBe(true);

		let pathError: unknown;
		try {
			await fetcher.fetchWindow({
				commitSha: COMMIT_SHA,
				relPath: "../Cargo.toml",
				line: 1,
				radius: 30,
			});
		} catch (error) {
			pathError = error;
		}
		expect(isRevealError(pathError) && pathError.code === "FORBIDDEN_PATH").toBe(true);
	});

	it("uses the immutable cache on repeat raw fetches", async () => {
		let fetchCount = 0;
		const cached: { url?: string; response?: Response } = {};
		const cache: ImmutableCache = {
			match: async (url) => (cached.url === url ? cached.response : undefined),
			put: async (url, response) => {
				cached.url = url;
				cached.response = response;
			},
		};
		const fetchImpl: typeof fetch = async () => {
			fetchCount += 1;
			return new Response("alpha\nbeta\n", { status: 200 });
		};
		const fetcher = createGitHubRawSourceFetcher({
			repo: "YuriPlanet/vera20k",
			fetchImpl,
			cache,
		});
		const input = { commitSha: COMMIT_SHA, relPath: "src/lib.rs", line: 1, radius: 30 };
		const first = await fetcher.fetchWindow(input);
		const second = await fetcher.fetchWindow(input);
		expect(fetchCount).toBe(1);
		expect(second.lines).toEqual(first.lines);
	});

	it("fails closed for local source fetcher without token", () => {
		let caught: unknown;
		try {
			createLocalBridgeSourceFetcher({ token: "" });
		} catch (error) {
			caught = error;
		}
		expect(isRevealError(caught) && caught.code === "MISSING_CREDENTIAL").toBe(true);
	});
});

function createMockKv(): {
	readonly kv: KVNamespaceLike;
	readonly store: Map<string, string>;
	readonly ttls: Map<string, number | undefined>;
} {
	const store = new Map<string, string>();
	const ttls = new Map<string, number | undefined>();
	const kv: KVNamespaceLike = {
		get: async (key) => store.get(key) ?? null,
		put: async (key, value, options) => {
			store.set(key, value);
			ttls.set(key, options?.expirationTtl);
		},
	};
	return { kv, store, ttls };
}

function createMockPacketRequest(): Request {
	return new Request("http://local/api/packet", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title: "Test Packet", maxChars: 700 }),
	});
}

describe("API route handlers", () => {
	it("serves manifest JSON from the injected GraphStore", async () => {
		const { store } = createLocalStore();
		const { fetcher } = createMockSourceFetcher();
		const ports: RoutePorts = { graphStore: store, sourceFetcher: fetcher };
		const response = await getManifest(new Request("http://local/api/graph/manifest"), {
			ports,
		});
		expect(response.status).toBe(200);
		const manifest = (await response.json()) as RevealManifest;
		expect(manifest.commit_sha).toBe(COMMIT_SHA);
		expect(manifest.counts.edges).toBe(2);
	});

	it("serves bundle meta and binary with immutable headers when sha matches", async () => {
		const { store } = createStaticStore();
		const { fetcher } = createMockSourceFetcher();
		const ports: RoutePorts = { graphStore: store, sourceFetcher: fetcher };
		const metaResponse = await getBundle(
			new Request(`http://local/api/graph/bundle/meta?sha=${COMMIT_SHA}`),
			{ ports, params: { part: "meta" } },
		);
		expect(metaResponse.status).toBe(200);
		expect(metaResponse.headers.get("Cache-Control")).toBe(
			"public, max-age=31536000, immutable",
		);
		expect(metaResponse.headers.get("ETag")).toBe(`"${COMMIT_SHA}-meta"`);

		const binaryResponse = await getBundle(
			new Request(`http://local/api/graph/bundle/graph?sha=${COMMIT_SHA}`),
			{ ports, params: Promise.resolve({ part: "graph" }) },
		);
		expect(binaryResponse.status).toBe(200);
		expect(binaryResponse.headers.get("Content-Type")).toBe("application/octet-stream");
		expect(new Uint8Array(await binaryResponse.arrayBuffer())).toEqual(
			new Uint8Array([1, 2, 3]),
		);

		const notModified = await getBundle(
			new Request(`http://local/api/graph/bundle/meta?sha=${COMMIT_SHA}`, {
				headers: { "If-None-Match": `"${COMMIT_SHA}-meta"` },
			}),
			{ ports, params: { part: "meta" } },
		);
		expect(notModified.status).toBe(304);
	});

	it("rejects traversal and unindexed source paths before fetching", async () => {
		const { store } = createStaticStore();
		const { fetcher, calls } = createMockSourceFetcher();
		const ports: RoutePorts = { graphStore: store, sourceFetcher: fetcher };

		for (const query of [
			"path=..%2FCargo.toml",
			"path=%2Fetc%2Fpasswd",
			"path=src%2Fother.rs",
		]) {
			const response = await getSource(new Request(`http://local/api/source?${query}`), {
				ports,
			});
			expect(response.status).toBe(403);
		}
		expect(calls).toHaveLength(0);

		const valid = await getSource(
			new Request("http://local/api/source?path=src%2Flib.rs&line=1&radius=20"),
			{ ports },
		);
		expect(valid.status).toBe(200);
		expect(calls).toHaveLength(1);
		const payload = (await valid.json()) as { relPath: string; lines: string[] };
		expect(payload.relPath).toBe("src/lib.rs");
		expect(payload.lines).toEqual(["pub mod sim;"]);
	});

	it("gates /api/diff and /api/refresh in static mode", async () => {
		const { store } = createStaticStore();
		const { fetcher } = createMockSourceFetcher();
		const ports: RoutePorts = { graphStore: store, sourceFetcher: fetcher };
		const diffResponse = await getDiff(new Request("http://local/api/diff?base=HEAD"), {
			ports,
		});
		expect(diffResponse.status).toBe(204);
		const refreshResponse = await postRefresh(
			new Request("http://local/api/refresh", { method: "POST" }),
			{
				ports,
			},
		);
		expect(refreshResponse.status).toBe(403);
	});

	it("serves diff and refresh results in local mode", async () => {
		const { store } = createLocalStore();
		const { fetcher } = createMockSourceFetcher();
		const ports: RoutePorts = { graphStore: store, sourceFetcher: fetcher };
		const diffResponse = await getDiff(new Request("http://local/api/diff?base=HEAD"), {
			ports,
		});
		expect(diffResponse.status).toBe(200);
		const diff = (await diffResponse.json()) as DiffOverlayPayload;
		expect(diff.changed_paths).toEqual(["src/lib.rs"]);

		const refreshResponse = await postRefresh(
			new Request("http://local/api/refresh", { method: "POST" }),
			{ ports },
		);
		expect(refreshResponse.status).toBe(200);
		const refreshed = (await refreshResponse.json()) as { ok: boolean; total_files?: number };
		expect(refreshed.ok).toBe(true);
		expect(refreshed.total_files).toBe(1);
	});

	it("builds deterministic bounded atlas packets", async () => {
		const { store } = createLocalStore();
		const { fetcher } = createMockSourceFetcher();
		const ports: RoutePorts = { graphStore: store, sourceFetcher: fetcher };
		const first = await postPacket(createMockPacketRequest(), { ports });
		const second = await postPacket(createMockPacketRequest(), { ports });
		expect(first.status).toBe(200);
		const firstBody = (await first.json()) as {
			markdown: string;
			mermaid: string;
			stats: { chars: number; maxChars: number; truncated: boolean };
		};
		const secondBody = (await second.json()) as typeof firstBody;
		expect(firstBody.markdown).toBe(secondBody.markdown);
		expect(firstBody.mermaid).toBe(secondBody.mermaid);
		expect(firstBody.markdown.length).toBeLessThanOrEqual(700);
		expect(firstBody.stats.chars).toBe(firstBody.markdown.length);
		expect(firstBody.stats.maxChars).toBe(700);
		expect(firstBody.mermaid).toContain("flowchart LR");
	});

	it("returns 501 for share endpoints when SHARE_KV is unbound", async () => {
		const response = await postShare(
			new Request("http://local/api/share", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ url: "?sel=c3:src/lib.rs" }),
			}),
			{ env: {} },
		);
		expect(response.status).toBe(501);
		const redirect = await getShareRedirect(new Request("http://local/s/0123abcd"), {
			env: {},
			params: { id: "0123abcd" },
		});
		expect(redirect.status).toBe(501);
	});

	it("stores content-addressed 8-char KV slugs with 30-day TTL and redirects", async () => {
		const { kv, store, ttls } = createMockKv();
		const payload = "?sel=c3:src/render/gpu.rs&br=MEDIUM.33&sha=2f768693";
		const request = (): Request =>
			new Request("http://local/api/share", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ url: payload }),
			});
		const first = await postShare(request(), { env: { SHARE_KV: kv } });
		expect(first.status).toBe(200);
		const body = (await first.json()) as { id: string; shortUrl: string; url: string };
		expect(body.id).toMatch(/^[0-9a-f]{8}$/);
		expect(body.shortUrl).toBe(`/s/${body.id}`);
		expect(body.url).toBe(payload);
		const second = await postShare(request(), { env: { SHARE_KV: kv } });
		const bodyAgain = (await second.json()) as { id: string };
		expect(bodyAgain.id).toBe(body.id);
		expect(store.get(`share:${body.id}`)).toBe(payload);
		expect(ttls.get(`share:${body.id}`)).toBe(SHARE_TTL_SECONDS);

		const redirected = await getShareRedirect(new Request(`http://local/s/${body.id}`), {
			env: { SHARE_KV: kv },
			params: Promise.resolve({ id: body.id }),
		});
		expect(redirected.status).toBe(302);
		const location = redirected.headers.get("Location") ?? "";
		const destination = new URL(location);
		expect(destination.pathname).toBe("/");
		expect(destination.searchParams.get("sel")).toBe("c3:src/render/gpu.rs");
		expect(destination.searchParams.get("br")).toBe("MEDIUM.33");
		expect(destination.searchParams.get("sha")).toBe("2f768693");

		const compressedPayload = "#z=AAAA";
		const compressed = await postShare(
			new Request("http://local/api/share", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ url: compressedPayload }),
			}),
			{ env: { SHARE_KV: kv } },
		);
		const compressedBody = (await compressed.json()) as { id: string };
		const compressedRedirect = await getShareRedirect(
			new Request(`http://local/s/${compressedBody.id}`),
			{ env: { SHARE_KV: kv }, params: { id: compressedBody.id } },
		);
		expect(compressedRedirect.status).toBe(302);
		expect(compressedRedirect.headers.get("Location")).toBe("http://local/#z=AAAA");
	});

	it("rejects malformed, oversized, and unknown share links", async () => {
		const { kv } = createMockKv();
		const env = { SHARE_KV: kv } as const;
		const badJson = await postShare(
			new Request("http://local/api/share", { method: "POST", body: "not json" }),
			{ env },
		);
		expect(badJson.status).toBe(400);
		const invalidPayload = await postShare(
			new Request("http://local/api/share", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ url: "javascript:alert(1)" }),
			}),
			{ env },
		);
		expect(invalidPayload.status).toBe(400);
		const oversized = await postShare(
			new Request("http://local/api/share", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ url: `?x=${"a".repeat(8200)}` }),
			}),
			{ env },
		);
		expect(oversized.status).toBe(400);
		const missingBody = await postShare(
			new Request("http://local/api/share", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ nope: true }),
			}),
			{ env },
		);
		expect(missingBody.status).toBe(400);
		const unknownId = await getShareRedirect(new Request("http://local/s/0123abcd"), {
			env,
			params: { id: "0123abcd" },
		});
		expect(unknownId.status).toBe(404);
		const badId = await getShareRedirect(new Request("http://local/s/not-a-slug"), {
			env,
			params: { id: "not-a-slug" },
		});
		expect(badId.status).toBe(404);
	});
});
