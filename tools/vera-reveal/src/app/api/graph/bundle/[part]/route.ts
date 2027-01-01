import type { RevealMetaFile } from "../../../../../shared/contracts";
import { resolveRoutePorts, type RouteHandlerContext } from "../../../../../server/graph-store";
import { toErrorResponse } from "../../../../../server/path-guard";

interface BundleParams {
	readonly part?: string;
}

interface BundleRouteContext extends RouteHandlerContext {
	readonly params?: BundleParams | Promise<BundleParams>;
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
	return typeof (value as { then?: unknown }).then === "function";
}

async function resolvePart(context: BundleRouteContext | undefined): Promise<string> {
	const raw = context?.params;
	if (raw === undefined) {
		return "";
	}
	const params = isPromiseLike(raw) ? await raw : raw;
	return params.part ?? "";
}

function cacheHeaders(meta: RevealMetaFile, part: string, request: Request): Headers {
	const headers = new Headers();
	const commitSha = meta.meta.commit_sha;
	const etag = `"${commitSha}-${part}"`;
	headers.set("ETag", etag);
	const querySha = new URL(request.url).searchParams.get("sha");
	const immutable = querySha !== null && querySha === commitSha;
	headers.set("Cache-Control", immutable ? "public, max-age=31536000, immutable" : "no-cache");
	return headers;
}

/**
 * GET /api/graph/bundle/[part] — serve meta JSON or binary graph/BM25 artifacts.
 *
 * @param request - Incoming HTTP request.
 * @param context - Dynamic route params plus env or injected ports.
 * @returns JSON/binary bundle response with ETag and cache headers.
 */
export async function GET(request: Request, context?: BundleRouteContext): Promise<Response> {
	try {
		const part = await resolvePart(context);
		if (part !== "meta" && part !== "graph" && part !== "bm25") {
			return Response.json(
				{ error: { code: "FORBIDDEN_PATH", message: "unknown bundle part" } },
				{ status: 404 },
			);
		}
		const ports = resolveRoutePorts(context);
		const store = ports.graphStore;
		if (part === "meta") {
			const meta = await store.getMeta();
			const headers = cacheHeaders(meta, "meta", request);
			headers.set("Content-Type", "application/json; charset=utf-8");
			const body = JSON.stringify(meta);
			if (request.headers.get("If-None-Match") === headers.get("ETag")) {
				return new Response(null, { status: 304, headers });
			}
			return new Response(body, { status: 200, headers });
		}
		const [meta, binary] = await Promise.all([store.getMeta(), store.getBinaryPart(part)]);
		const headers = cacheHeaders(meta, part, request);
		headers.set("Content-Type", "application/octet-stream");
		if (request.headers.get("If-None-Match") === headers.get("ETag")) {
			return new Response(null, { status: 304, headers });
		}
		return new Response(binary, { status: 200, headers });
	} catch (error) {
		return toErrorResponse(error);
	}
}
