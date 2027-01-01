import { parseVeratop1, type ParsedVeratop1 } from "../../../engine/veratop-reader";
import { buildHarnessAtlasPacket, DEFAULT_ATLAS_MAX_CHARS } from "../../../export/atlas-packet";
import { resolveRoutePorts, type RouteHandlerContext } from "../../../server/graph-store";
import { toErrorResponse } from "../../../server/path-guard";
import type {
	NodeRef,
	NodeSelection,
	PacketScope,
	RevealMetaFile,
} from "../../../shared/contracts";

const MIN_MAX_CHARS = 512;

function sanitizeTitle(value: unknown): string {
	if (typeof value !== "string") {
		return "VERA Reveal Atlas Packet";
	}
	const trimmed = value.replace(/\s+/g, " ").trim();
	return trimmed === "" ? "VERA Reveal Atlas Packet" : trimmed;
}

function resolveMaxChars(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return DEFAULT_ATLAS_MAX_CHARS;
	}
	return Math.max(MIN_MAX_CHARS, Math.min(DEFAULT_ATLAS_MAX_CHARS, Math.trunc(value)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseNodeRef(value: unknown): NodeRef | null {
	if (!isRecord(value)) {
		return null;
	}
	const level = value["level"];
	const id = value["id"];
	if (
		typeof level !== "number" ||
		(level !== 1 && level !== 2 && level !== 3 && level !== 4) ||
		typeof id !== "number" ||
		!Number.isInteger(id) ||
		id < 0
	) {
		return null;
	}
	const c2Lens = value["c2Lens"];
	if (c2Lens === "crates" || c2Lens === "subsystems") {
		return { level, id, c2Lens };
	}
	return { level, id };
}

function parseScope(body: Record<string, unknown>): PacketScope {
	const source = isRecord(body["scope"]) ? body["scope"] : body;
	const kindRaw = source["kind"];
	const kind: PacketScope["kind"] =
		kindRaw === "frontier" ||
		kindRaw === "cutplane" ||
		kindRaw === "paths" ||
		kindRaw === "selection"
			? kindRaw
			: "selection";
	const nodeIdsRaw = source["nodeIds"];
	const nodeIds: NodeRef[] = [];
	if (Array.isArray(nodeIdsRaw)) {
		for (const entry of nodeIdsRaw) {
			const ref = parseNodeRef(entry);
			if (ref !== null) {
				nodeIds.push(ref);
			}
		}
	}
	const labelRaw = source["label"];
	const label =
		typeof labelRaw === "string" && labelRaw.trim() !== "" ? labelRaw.trim() : undefined;
	return label !== undefined ? { kind, nodeIds, label } : { kind, nodeIds };
}

function parsePartitions(body: Record<string, unknown>): NodeSelection[] {
	const raw = body["partitions"];
	if (!Array.isArray(raw)) {
		return [];
	}
	const partitions: NodeSelection[] = [];
	for (const entry of raw) {
		if (!isRecord(entry)) {
			continue;
		}
		const nodeIdsRaw = entry["nodeIds"];
		const nodeIds: NodeRef[] = [];
		if (Array.isArray(nodeIdsRaw)) {
			for (const node of nodeIdsRaw) {
				const ref = parseNodeRef(node);
				if (ref !== null) {
					nodeIds.push(ref);
				}
			}
		}
		if (nodeIds.length === 0) {
			continue;
		}
		const labelRaw = entry["label"];
		const label =
			typeof labelRaw === "string" && labelRaw.trim() !== "" ? labelRaw.trim() : undefined;
		partitions.push(label !== undefined ? { label, nodeIds } : { nodeIds });
	}
	return partitions;
}

function parsePrunedSymbolIds(body: Record<string, unknown>): number[] {
	const raw = body["prunedSymbolIds"];
	if (!Array.isArray(raw)) {
		return [];
	}
	const ids: number[] = [];
	for (const entry of raw) {
		if (typeof entry === "number" && Number.isInteger(entry) && entry >= 0) {
			ids.push(entry);
		}
	}
	return ids;
}

/**
 * POST /api/packet — build a deterministic, bounded Harness Atlas Packet.
 *
 * @param request - Incoming POST request with optional JSON packet options.
 * @param context - Optional route context with env or injected ports.
 * @returns JSON `{ markdown, mermaid, stats }` packet payload.
 */
export async function POST(request: Request, context?: RouteHandlerContext): Promise<Response> {
	try {
		let rawBody: unknown = {};
		try {
			rawBody = await request.json();
		} catch {
			return Response.json(
				{ error: { code: "SCHEMA_MISMATCH", message: "packet request body must be JSON" } },
				{ status: 400 },
			);
		}
		const body = isRecord(rawBody) ? rawBody : {};
		const title = sanitizeTitle(body["title"]);
		const maxChars = resolveMaxChars(body["maxChars"] ?? body["maxTokens"]);
		const graphStore = resolveRoutePorts(context).graphStore;
		const meta: RevealMetaFile = await graphStore.getMeta();
		let parsed: ParsedVeratop1 | null = null;
		try {
			const graphBuf = await graphStore.getBinaryPart("graph");
			parsed = parseVeratop1(graphBuf, meta.files.length);
		} catch {
			// Gracefully degrade to metadata-only packets when graph bytes are unavailable/corrupt.
			parsed = null;
		}
		const scope = parseScope(body);
		const partitions = parsePartitions(body);
		const prunedSymbolIds = parsePrunedSymbolIds(body);
		const packet = buildHarnessAtlasPacket({
			meta,
			parsed,
			scope,
			partitions,
			maxChars,
			title,
			c2Lens: body["c2Lens"] === "subsystems" ? "subsystems" : "crates",
			unwrapFacades: body["unwrapFacades"] === true,
			includeTests: body["includeTests"] !== false,
			...(prunedSymbolIds.length > 0 ? { prunedSymbolIds } : {}),
		});
		return Response.json(packet);
	} catch (error) {
		return toErrorResponse(error);
	}
}
