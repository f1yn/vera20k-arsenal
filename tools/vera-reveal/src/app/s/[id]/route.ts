import {
	isValidSharePayload,
	resolveShareKv,
	type RouteHandlerContext,
} from "../../../server/graph-store";

interface ShareParams {
	readonly id?: string;
}

interface ShareRouteContext extends RouteHandlerContext {
	readonly params?: ShareParams | Promise<ShareParams>;
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
	return typeof (value as { then?: unknown }).then === "function";
}

async function resolveId(context: ShareRouteContext | undefined): Promise<string> {
	const raw = context?.params;
	if (raw === undefined) {
		return "";
	}
	const params = isPromiseLike(raw) ? await raw : raw;
	return params.id ?? "";
}

/**
 * GET /s/[id] — redirect an 8-character content-addressed slug to its canonical URL.
 *
 * Returns `501` when `SHARE_KV` is unbound and `404` when the slug is unknown/expired.
 *
 * @param request - Incoming GET request.
 * @param context - Dynamic route params plus env or injected ports.
 * @returns `302` redirect to `/?…` or `/#z=…`, or a safe error response.
 */
export async function GET(request: Request, context?: ShareRouteContext): Promise<Response> {
	const kv = resolveShareKv(context);
	if (kv === null) {
		return Response.json(
			{ error: { code: "SHARE_UNAVAILABLE", message: "SHARE_KV binding is not configured" } },
			{ status: 501 },
		);
	}
	const id = await resolveId(context);
	if (!/^[0-9a-f]{8}$/.test(id)) {
		return Response.json(
			{ error: { code: "NOT_FOUND", message: "share link not found" } },
			{ status: 404 },
		);
	}
	const payload = await kv.get(`share:${id}`);
	if (payload === null || !isValidSharePayload(payload)) {
		return Response.json(
			{ error: { code: "NOT_FOUND", message: "share link not found" } },
			{ status: 404 },
		);
	}
	const destination = new URL(`/${payload}`, request.url);
	return new Response(null, {
		status: 302,
		headers: {
			Location: destination.toString(),
			"Cache-Control": "no-store",
		},
	});
}
