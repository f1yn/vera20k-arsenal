import { resolveRoutePorts, type RouteHandlerContext } from "../../../server/graph-store";
import { toErrorResponse } from "../../../server/path-guard";

/**
 * POST /api/refresh — trigger a local bundle rebuild; 403 in static mode.
 *
 * @param _request - Incoming POST request.
 * @param context - Optional route context with env or injected ports.
 * @returns JSON RefreshResult, 403, or error response.
 */
export async function POST(_request: Request, context?: RouteHandlerContext): Promise<Response> {
	try {
		const store = resolveRoutePorts(context).graphStore;
		if (store.mode === "static" || store.refresh === undefined) {
			return Response.json(
				{
					error: {
						code: "FORBIDDEN_PATH",
						message: "refresh is disabled in static mode",
					},
				},
				{ status: 403 },
			);
		}
		const result = await store.refresh();
		return Response.json(result);
	} catch (error) {
		return toErrorResponse(error);
	}
}
