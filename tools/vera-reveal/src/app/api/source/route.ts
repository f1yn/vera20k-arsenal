import { resolveRoutePorts, type RouteHandlerContext } from "../../../server/graph-store";
import { toErrorResponse, validateIndexedRepoPath } from "../../../server/path-guard";

function parseIntegerParam(raw: string | null, fallback: number): number {
	if (raw === null) {
		return fallback;
	}
	const value = Number.parseInt(raw, 10);
	return Number.isFinite(value) ? value : fallback;
}

/**
 * GET /api/source — return a bounded, allowlisted Rust source window.
 *
 * @param request - Incoming HTTP request with path/line/radius query params.
 * @param context - Optional route context with env or injected ports.
 * @returns JSON source window or a tagged error response.
 */
export async function GET(request: Request, context?: RouteHandlerContext): Promise<Response> {
	try {
		const url = new URL(request.url);
		const rawPath = url.searchParams.get("path");
		if (rawPath === null) {
			return Response.json(
				{ error: { code: "FORBIDDEN_PATH", message: "path query parameter is required" } },
				{ status: 403 },
			);
		}
		const line = parseIntegerParam(url.searchParams.get("line"), 1);
		const radius = parseIntegerParam(url.searchParams.get("radius"), 30);
		const ports = resolveRoutePorts(context);
		const meta = await ports.graphStore.getMeta();
		const indexed = new Set(meta.files.map((record) => record[0]));
		const safePath = validateIndexedRepoPath(rawPath, indexed);
		const window = await ports.sourceFetcher.fetchWindow({
			commitSha: meta.meta.commit_sha,
			relPath: safePath,
			line,
			radius,
		});
		return Response.json(window);
	} catch (error) {
		return toErrorResponse(error);
	}
}
