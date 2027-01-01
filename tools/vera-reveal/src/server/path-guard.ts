/**
 * Server-side path and commit-SHA validation guards (INV-12, INV-13).
 */

import { createRevealError, isRevealError } from "../shared/errors";

const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;

/**
 * Reject traversal, absolute paths, backslashes, and NUL bytes.
 *
 * @param relPath - Untrusted repository-relative path.
 * @returns Normalized POSIX relative path.
 * @throws RevealError with code FORBIDDEN_PATH when the path is unsafe.
 */
export function assertSafeRelativePath(relPath: string): string {
	if (!relPath || relPath.includes("\0")) {
		throw createRevealError("FORBIDDEN_PATH", "path is empty or contains NUL");
	}
	if (relPath.startsWith("/") || relPath.includes("\\")) {
		throw createRevealError("FORBIDDEN_PATH", "absolute or backslash path is forbidden");
	}
	const segments = relPath.split("/");
	for (const segment of segments) {
		if (segment === "" || segment === "." || segment === "..") {
			throw createRevealError("FORBIDDEN_PATH", "path traversal segment is forbidden");
		}
	}
	return relPath;
}

/**
 * Validate a path against the indexed-file allowlist and path safety rules.
 *
 * @param relPath - Untrusted repository-relative path.
 * @param indexedPaths - Set or list of allowlisted repository-relative paths.
 * @returns The validated relative path.
 * @throws RevealError with code FORBIDDEN_PATH when unsafe or unindexed.
 */
export function validateIndexedRepoPath(
	relPath: string,
	indexedPaths: ReadonlySet<string> | readonly string[],
): string {
	const safe = assertSafeRelativePath(relPath);
	const allowed =
		indexedPaths instanceof Set
			? indexedPaths.has(safe)
			: (indexedPaths as readonly string[]).includes(safe);
	if (!allowed) {
		throw createRevealError("FORBIDDEN_PATH", "path is not in the indexed allowlist");
	}
	return safe;
}

/**
 * Validate a 40-character lowercase hexadecimal git commit SHA.
 *
 * @param value - Untrusted commit SHA string.
 * @returns The validated 40-character SHA.
 * @throws RevealError with code SCHEMA_MISMATCH when the SHA is not 40 hex chars.
 */
export function assertCommitSha40(value: string): string {
	if (!COMMIT_SHA_RE.test(value)) {
		throw createRevealError("SCHEMA_MISMATCH", "commit SHA must be 40 lowercase hex chars");
	}
	return value;
}

/**
 * Map a tagged RevealError or unknown thrown value to an HTTP JSON response.
 *
 * @param error - Thrown error to convert.
 * @returns A safe HTTP Response without leaking secrets.
 */
export function toErrorResponse(error: unknown): Response {
	if (isRevealError(error)) {
		const status =
			error.code === "FORBIDDEN_PATH"
				? 403
				: error.code === "MISSING_CREDENTIAL"
					? 401
					: error.code === "BRIDGE_UNAVAILABLE"
						? 502
						: error.code === "SCHEMA_MISMATCH" || error.code === "COUNT_MISMATCH"
							? 422
							: 500;
		return Response.json({ error: { code: error.code, message: error.message } }, { status });
	}
	return Response.json(
		{ error: { code: "INTERNAL", message: "internal error" } },
		{ status: 500 },
	);
}
