import { describe, expect, it } from "vitest";

import {
	EdgeFlags,
	NodeGuardFlags,
	REVEAL_SCHEMA_VERSION,
	type FrontierSpec,
	type RevealMetaFile,
} from "../src/shared/contracts";
import {
	REVEAL_ERROR_CODES,
	createRevealError,
	isRevealError,
	isRevealErrorCode,
} from "../src/shared/errors";

describe("shared contracts", () => {
	it("exposes schema version 1", () => {
		expect(REVEAL_SCHEMA_VERSION).toBe(1);
	});

	it("keeps NodeGuardFlags bit positions unique and positive", () => {
		const values = Object.values(NodeGuardFlags);
		expect(new Set(values).size).toBe(values.length);
		for (const value of values) {
			expect(value).toBeGreaterThan(0);
			expect(value & (value - 1)).toBe(0);
		}
		expect(NodeGuardFlags.IS_TEST).toBe(1);
		expect(NodeGuardFlags.IS_PROTECTED_PATH).toBe(1 << 12);
	});

	it("keeps EdgeFlags bit positions unique and positive", () => {
		const values = Object.values(EdgeFlags);
		expect(new Set(values).size).toBe(values.length);
		for (const value of values) {
			expect(value).toBeGreaterThan(0);
			expect(value & (value - 1)).toBe(0);
		}
		expect(EdgeFlags.CROSSES_CRATE).toBe(1);
		expect(EdgeFlags.IMPORTS_TRAIT).toBe(1 << 11);
	});

	it("builds and narrows tagged RevealError values", () => {
		const bare = createRevealError("BAD_MAGIC", "bad magic");
		expect(bare).toEqual({ code: "BAD_MAGIC", message: "bad magic" });
		expect("details" in bare).toBe(false);
		expect(isRevealError(bare)).toBe(true);

		const detailed = createRevealError("COUNT_MISMATCH", "node count mismatch", {
			nodeCount: 12,
			expected: 14,
		});
		expect(detailed.details).toEqual({ nodeCount: 12, expected: 14 });
		expect(isRevealError(detailed)).toBe(true);

		expect(isRevealError(null)).toBe(false);
		expect(isRevealError({ code: "UNKNOWN", message: "x" })).toBe(false);
		expect(isRevealError({ code: "BAD_MAGIC" })).toBe(false);
		expect(isRevealError({ code: "BAD_MAGIC", message: "x", details: { nested: {} } })).toBe(
			false,
		);
	});

	it("validates the literal error-code union", () => {
		expect(new Set(REVEAL_ERROR_CODES).size).toBe(REVEAL_ERROR_CODES.length);
		for (const code of REVEAL_ERROR_CODES) {
			expect(isRevealErrorCode(code)).toBe(true);
		}
		expect(isRevealErrorCode("NOPE")).toBe(false);
		expect(isRevealErrorCode(7)).toBe(false);
	});

	it("accepts canonical frontier and meta shapes", () => {
		const frontier: FrontierSpec = {
			c2Lens: "subsystems",
			expandedC1: [0],
			expandedC2: [3],
			hopRadius: { up: 1, down: 2 },
			includeTests: false,
		};
		expect(frontier.c2Lens).toBe("subsystems");

		const meta: RevealMetaFile = {
			schema_version: 1,
			meta: {
				commit_sha: "unknown",
				branch: "detached",
				generated_utc: "2026-01-01T00:00:00Z",
				domain_count: 0,
				crate_count: 0,
				subsystem_count: 0,
				prod_file_count: 0,
				test_file_count: 0,
				total_file_count: 0,
				edge_count: 0,
				pub_symbol_count: 0,
				va_count: 0,
				resolution_rate: 0,
			},
			domains: [],
			crates: [],
			subsystems: [],
			client_layers: [],
			layer_rules: {},
			docs: [],
			files: [],
		};
		expect(meta.schema_version).toBe(1);
	});
});
