/**
 * Phase 5 Task 5: i18n exhaustiveness and placeholder parity test (INV-18).
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { formatMessage, MESSAGES, type MessageKey } from "../src/i18n/messages";

function extractPlaceholders(text: string): string[] {
	return Array.from(text.matchAll(/\{([a-zA-Z0-9_]+)\}/g), (match) => match[1] ?? "").toSorted();
}

describe("EN / zh-CN i18n catalog exhaustiveness (INV-18)", () => {
	it("maintains 100% key parity, non-empty strings, and identical placeholders", () => {
		const enKeys = Object.keys(MESSAGES.en).toSorted() as MessageKey[];
		const zhKeys = Object.keys(MESSAGES["zh-CN"]).toSorted() as MessageKey[];
		expect(zhKeys).toEqual(enKeys);
		for (const key of enKeys) {
			const enVal = MESSAGES.en[key];
			const zhVal = MESSAGES["zh-CN"][key];
			expect(enVal.trim().length, `empty en string for ${key}`).toBeGreaterThan(0);
			expect(zhVal.trim().length, `empty zh-CN string for ${key}`).toBeGreaterThan(0);
			expect(extractPlaceholders(zhVal), `placeholder mismatch for ${key}`).toEqual(
				extractPlaceholders(enVal),
			);
		}
	});

	it("interpolates placeholders deterministically in both locales", () => {
		expect(formatMessage("en", "search.hitCount", { count: 42 })).toBe(
			"42 top hit(s) highlighted",
		);
		expect(formatMessage("zh-CN", "search.hitCount", { count: 42 })).toBe("已高亮前 42 个匹配");
	});

	it("wires every interactive panel component through useI18n()", () => {
		const root = process.cwd();
		const components = [
			"src/client/components/TopBar/TopBar.tsx",
			"src/client/components/TopographyRail/TopographyRail.tsx",
			"src/client/components/SearchBar/SearchBar.tsx",
			"src/client/components/MacroTopographyCanvas/MacroTopographyCanvas.tsx",
			"src/client/components/SubgraphCanvas/SubgraphCanvas.tsx",
			"src/client/components/InspectorDrawer/InspectorDrawer.tsx",
			"src/client/components/CutPlanePanel/CutPlanePanel.tsx",
			"src/client/components/PathTracerPanel/PathTracerPanel.tsx",
			"src/client/components/SourceExcerpt/SourceExcerpt.tsx",
			"src/client/components/PacketExportModal/PacketExportModal.tsx",
			"src/client/components/PrBlastRadiusModal/PrBlastRadiusModal.tsx",
		];
		for (const rel of components) {
			const source = readFileSync(path.join(root, rel), "utf8");
			expect(source, `${rel} must use useI18n()`).toContain("useI18n()");
			expect(source, `${rel} must translate via t(...)`).toContain("t(");
		}
	});
});
