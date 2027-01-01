/**
 * Tagged, narrowable error contract shared by Worker, API routes, and UI.
 */

/** Stable machine-readable error discriminants for VERA Reveal. */
export type RevealErrorCode =
	| "BAD_MAGIC"
	| "SCHEMA_MISMATCH"
	| "COUNT_MISMATCH"
	| "FORBIDDEN_PATH"
	| "MISSING_CREDENTIAL"
	| "BRIDGE_UNAVAILABLE";

/** Ordered list of every valid RevealErrorCode value. */
export const REVEAL_ERROR_CODES: readonly RevealErrorCode[] = [
	"BAD_MAGIC",
	"SCHEMA_MISMATCH",
	"COUNT_MISMATCH",
	"FORBIDDEN_PATH",
	"MISSING_CREDENTIAL",
	"BRIDGE_UNAVAILABLE",
] as const;

/**
 * Tagged narrowable error object replacing ad-hoc Error subclasses across boundaries.
 *
 * @remarks
 * Messages never contain secrets or tokens; structured debugging metadata lives in `details`.
 */
export interface RevealError {
	/** Stable machine-readable error discriminant. */
	readonly code: RevealErrorCode;
	/** Human-readable diagnostic summary (never contains secrets or tokens). */
	readonly message: string;
	/** Optional safe structured metadata for debugging. */
	readonly details?: Readonly<Record<string, string | number | boolean>>;
}

/**
 * Narrow an arbitrary value to a valid RevealErrorCode.
 *
 * @param value - Value to test.
 * @returns True when value is one of the six canonical error codes.
 */
export function isRevealErrorCode(value: unknown): value is RevealErrorCode {
	return typeof value === "string" && (REVEAL_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * Create a tagged RevealError value.
 *
 * @param code - Stable machine-readable error discriminant.
 * @param message - Human-readable diagnostic summary.
 * @param details - Optional safe structured metadata.
 * @returns A frozen-shaped RevealError object.
 */
export function createRevealError(
	code: RevealErrorCode,
	message: string,
	details?: Readonly<Record<string, string | number | boolean>>,
): RevealError {
	return details === undefined ? { code, message } : { code, message, details };
}

/**
 * Narrow an arbitrary thrown or decoded value to a RevealError.
 *
 * @param value - Value to test.
 * @returns True when value matches the tagged RevealError contract.
 */
export function isRevealError(value: unknown): value is RevealError {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const candidate = value as Record<string, unknown>;
	if (!isRevealErrorCode(candidate["code"])) {
		return false;
	}
	if (typeof candidate["message"] !== "string") {
		return false;
	}
	if ("details" in candidate && candidate["details"] !== undefined) {
		const details = candidate["details"];
		if (typeof details !== "object" || details === null || Array.isArray(details)) {
			return false;
		}
		for (const detailValue of Object.values(details as Record<string, unknown>)) {
			if (
				typeof detailValue !== "string" &&
				typeof detailValue !== "number" &&
				typeof detailValue !== "boolean"
			) {
				return false;
			}
		}
	}
	return true;
}
