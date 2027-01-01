import {
	SHARE_TTL_SECONDS,
	computeShareSlug,
	isValidSharePayload,
	resolveShareKv,
	type RouteHandlerContext,
} from "../../../server/graph-store";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * POST /api/share — store a bounded canonical semantic URL payload behind an 8-char slug.
 *
 * Returns `501` cleanly when the optional `SHARE_KV` binding is absent so clients fall back
 * transparently to Tier 1 compact plain-query / `#z=` URLs.
 *
 * @param request - Incoming POST request with JSON `{ url }`.
 * @param context - Optional route context with env or injected ports.
 * @returns JSON `{ id, shortUrl, url }` or a safe error response.
 */
export async function POST(request: Request, context?: RouteHandlerContext): Promise<Response> {
	const kv = resolveShareKv(context);
	if (kv === null) {
		return Response.json(
			{ error: { code: "SHARE_UNAVAILABLE", message: "SHARE_KV binding is not configured" } },
			{ status: 501 },
		);
	}
	let rawBody: unknown;
	try {
		rawBody = await request.json();
	} catch {
		return Response.json(
			{ error: { code: "SCHEMA_MISMATCH", message: "share request body must be JSON" } },
			{ status: 400 },
		);
	}
	if (!isRecord(rawBody) || typeof rawBody["url"] !== "string") {
		return Response.json(
			{ error: { code: "SCHEMA_MISMATCH", message: "share request requires string url" } },
			{ status: 400 },
		);
	}
	const payload = rawBody["url"];
	if (!isValidSharePayload(payload)) {
		return Response.json(
			{
				error: {
					code: "SCHEMA_MISMATCH",
					message: "share payload must be a bounded canonical query or #z= location",
				},
			},
			{ status: 400 },
		);
	}
	const id = await computeShareSlug(payload);
	await kv.put(`share:${id}`, payload, { expirationTtl: SHARE_TTL_SECONDS });
	return Response.json({ id, shortUrl: `/s/${id}`, url: payload });
}
