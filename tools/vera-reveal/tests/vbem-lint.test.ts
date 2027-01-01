/**
 * Strict repo-wide colocated vBEM (vbem.dev) 4-Part Block SCSS linter (INV-20).
 *
 * Enforces:
 * 1. Style colocation (only tokens.scss in src/styles/; every component owns <Name>.scss).
 * 2. Ordered 4-Part Block Structure on every root .reveal-* block.
 * 3. Zero dead Part 1 --* variance variables (excluding documented --pill-* delegation).
 * 4. Flat 0-1-0 compiled selectors via Sass (zero &.class doubling, zero descendant chains).
 */

import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import * as sass from "sass";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, "src");
const STYLES_DIR = path.join(SRC_DIR, "styles");
const COMPONENTS_DIR = path.join(SRC_DIR, "client/components");

function walkFiles(dir: string, ext: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...walkFiles(full, ext));
		} else if (entry.isFile() && entry.name.endsWith(ext)) {
			out.push(full);
		}
	}
	return out.toSorted();
}

function extractTopLevelBlocks(scss: string): { selector: string; body: string }[] {
	const blocks: { selector: string; body: string }[] = [];
	let i = 0;
	while (i < scss.length) {
		if (scss[i] === "/" && scss[i + 1] === "*") {
			const end = scss.indexOf("*/", i + 2);
			i = end === -1 ? scss.length : end + 2;
			continue;
		}
		const open = scss.indexOf("{", i);
		if (open === -1) {
			break;
		}
		const selector = scss.slice(i, open).trim();
		let depth = 1;
		let pos = open + 1;
		while (pos < scss.length && depth > 0) {
			if (scss[pos] === "{") {
				depth += 1;
			} else if (scss[pos] === "}") {
				depth -= 1;
			}
			pos += 1;
		}
		blocks.push({ selector, body: scss.slice(open + 1, pos - 1) });
		i = pos;
	}
	return blocks;
}

describe("Colocated vBEM 4-Part Block SCSS architecture (INV-20)", () => {
	it("restricts src/styles/ strictly to tokens.scss and scss.d.ts", () => {
		const entries = readdirSync(STYLES_DIR).toSorted();
		expect(entries).toEqual(["scss.d.ts", "tokens.scss"]);
		expect(walkFiles(SRC_DIR, ".css")).toEqual([]);
	});

	it("colocates every component stylesheet beside its owning TSX and imports it directly", () => {
		const scssFiles = walkFiles(COMPONENTS_DIR, ".scss");
		expect(scssFiles.length).toBeGreaterThanOrEqual(8);
		for (const scssPath of scssFiles) {
			const base = path.basename(scssPath, ".scss");
			const tsxPath = path.join(path.dirname(scssPath), `${base}.tsx`);
			expect(existsSync(tsxPath)).toBe(true);
			const tsx = readFileSync(tsxPath, "utf8");
			expect(tsx).toContain(`import "./${base}.scss";`);
		}
	});

	it("enforces ordered 4-Part Blocks, live variance properties, and flat compiled 0-1-0 selectors", () => {
		const allScss = walkFiles(SRC_DIR, ".scss").filter((p) => !p.endsWith("tokens.scss"));
		expect(allScss.length).toBeGreaterThanOrEqual(9);

		for (const filePath of allScss) {
			const rel = path.relative(ROOT, filePath);
			const raw = readFileSync(filePath, "utf8");

			// Forbid double-specificity &.class chains in source SCSS.
			expect(raw, `${rel} contains &.class double specificity`).not.toMatch(/&\.[a-z]/i);

			const blocks = extractTopLevelBlocks(raw);
			expect(blocks.length, `${rel} must define at least one root block`).toBeGreaterThan(0);

			for (const block of blocks) {
				expect(block.selector, `${rel} root selector must start with .reveal-`).toMatch(
					/^\.reveal-[a-z0-9-]+$/,
				);
				const i1 = block.body.indexOf("/* 1. Variance Properties */");
				const i2 = block.body.indexOf("/* 2. Static Properties */");
				const i3 = block.body.indexOf("/* 3. Property Set */");
				const i4 = block.body.indexOf("/* 4. Elements, Delegation & Modifiers */");
				expect(i1, `${rel} ${block.selector} missing Part 1`).toBeGreaterThanOrEqual(0);
				expect(i2, `${rel} ${block.selector} missing Part 2`).toBeGreaterThan(i1);
				expect(i3, `${rel} ${block.selector} missing Part 3`).toBeGreaterThan(i2);
				expect(i4, `${rel} ${block.selector} missing Part 4`).toBeGreaterThan(i3);

				const part1 = block.body.slice(i1, i2);
				const rest = block.body.slice(i2);
				for (const match of part1.matchAll(/(--[a-z0-9-]+)\s*:/gi)) {
					const varName = match[1] ?? "";
					// Delegation variables (--set-pill-*) are consumed by child Pill primitives via fallback.
					if (varName.startsWith("--set-pill-") && block.selector !== ".reveal-pill") {
						continue;
					}
					expect(
						rest.includes(`var(${varName})`),
						`${rel} ${block.selector} has unused variance property ${varName}`,
					).toBe(true);
				}

				const part4Content = block.body.slice(
					i4 + "/* 4. Elements, Delegation & Modifiers */".length,
				);
				expect(
					part4Content.trim().length,
					`${rel} ${block.selector} has empty Part 4 stub`,
				).toBeGreaterThan(0);
			}

			// Compile via Sass and assert zero descendant chains or doubled class selectors.
			const compiled = sass.compile(filePath).css.replace(/\/\*[\s\S]*?\*\//g, "");
			for (const match of compiled.matchAll(/^([^{}]+)\{/gm)) {
				const selectorList = match[1]?.trim() ?? "";
				if (selectorList === "" || selectorList.startsWith("@")) {
					continue;
				}
				for (const sel of selectorList.split(",")) {
					const trimmed = sel.trim();
					expect(
						trimmed,
						`${rel} compiled descendant selector "${trimmed}" violates flat vBEM`,
					).not.toMatch(/\s+/);
					expect(
						trimmed,
						`${rel} compiled doubled class "${trimmed}" violates 0-1-0 specificity`,
					).not.toMatch(/\.[a-z0-9_-]+\.[a-z0-9_-]+/i);
				}
			}
		}
	});
});
