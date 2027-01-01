import { resolveRoutePorts, type RouteHandlerContext } from "../../../server/graph-store";
import { toErrorResponse } from "../../../server/path-guard";

/**
 * GET /api/diff — return a read-only local diff overlay, or 204 in static mode.
 *
 * @param request - Incoming HTTP request with optional base query param.
 * @param context - Optional route context with env or injected ports.
 * @returns JSON DiffOverlayPayload, 204, or error response.
 */
export async function GET(request: Request, context?: RouteHandlerContext): Promise<Response> {
	try {
		const store = resolveRoutePorts(context).graphStore;
		if (store.mode === "static" || store.getGitDiff === undefined) {
			return new Response(null, { status: 204 });
		}
		const url = new URL(request.url);
		const base = url.searchParams.get("base") ?? "HEAD";
		const diff = await store.getGitDiff(base);
		if (diff === null) {
			return new Response(null, { status: 204 });
		}
		return Response.json(diff);
	} catch (error) {
		return toErrorResponse(error);
	}
}
