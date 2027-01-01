import { resolveRoutePorts, type RouteHandlerContext } from "../../../../server/graph-store";
import { toErrorResponse } from "../../../../server/path-guard";

/**
 * GET /api/graph/manifest — return bundle provenance and counts.
 *
 * @param _request - Incoming HTTP request.
 * @param context - Optional route context with env or injected ports.
 * @returns JSON RevealManifest response.
 */
export async function GET(_request: Request, context?: RouteHandlerContext): Promise<Response> {
	try {
		const manifest = await resolveRoutePorts(context).graphStore.getManifest();
		return Response.json(manifest);
	} catch (error) {
		return toErrorResponse(error);
	}
}
