import { describe, expect, it } from "vitest";

import {
	tokenizeRustLines,
	type RustToken,
	type RustTokenKind,
} from "../src/engine/rust-highlight";

function flattenLine(tokens: readonly RustToken[]): string {
	return tokens.map((token) => token.text).join("");
}

function tokensOfKind(lines: readonly (readonly RustToken[])[], kind: RustTokenKind): string[] {
	const out: string[] = [];
	for (const line of lines) {
		for (const token of line) {
			if (token.kind === kind) {
				out.push(token.text);
			}
		}
	}
	return out;
}

describe("zero-dependency Rust syntax tokenizer", () => {
	it("preserves lossless line round-trips across tricky Rust fixtures", () => {
		const lines = [
			"//! Module docs — 中文注释 ✅",
			"#[derive(Debug, Clone)]",
			"#![allow(dead_code)]",
			"/* outer /* nested */ still outer",
			"end */ pub fn borrow<'a>(sim: &mut Simulation) -> &'static str {",
			'\tlet url = r#"http://example.com // not comment"#;',
			'\tlet raw = br##"quoted "# // inside"##;',
			"\tlet ch = 'a'; let esc = '\\n'; let quote = '\\''; let life: &'a = &'static;",
			"\tlet bytes = b\"raw\\x00\"; let bch = b'\\x7f';",
			"\tlet addr = 0x00412340; let small = 0x1234;",
			"\tlet nums = 0b1010_u8 + 0o77 + 0x1234 + 1_000_u64 + 3.14_f64 + 1e-3;",
			'\tprintln!("{}", url); macro_rules! noop { () => {} }',
			"}",
		];
		const tokenized = tokenizeRustLines(lines);
		expect(tokenized).toHaveLength(lines.length);
		for (let index = 0; index < lines.length; index += 1) {
			const line = lines[index] ?? "";
			const tokens = tokenized[index] ?? [];
			expect(flattenLine(tokens), `line ${index + 1} must round-trip`).toBe(line);
			for (const token of tokens) {
				expect(token.text.length).toBeGreaterThan(0);
			}
		}
	});

	it("classifies nested block comments across lines and unicode comments", () => {
		const tokenized = tokenizeRustLines([
			"/* outer /* inner */ still comment",
			"end */ pub fn f() {}",
			"/// doc comment 中文",
		]);
		expect(tokenized[0]).toEqual([
			{ kind: "comment", text: "/* outer /* inner */ still comment" },
		]);
		expect(tokenized[1]?.[0]).toEqual({ kind: "comment", text: "end */" });
		expect(
			tokenized[1]?.some((token) => token.kind === "keyword" && token.text === "pub"),
		).toBe(true);
		expect(tokenized[2]).toEqual([{ kind: "comment", text: "/// doc comment 中文" }]);
	});

	it("classifies raw strings, attributes, macros, VAs, numbers, and types", () => {
		const tokenized = tokenizeRustLines([
			"#[derive(Debug, Clone)]",
			"#![allow(dead_code)]",
			"pub fn take(sim: &mut Simulation) -> u32 {",
			'\tlet url = r#"http://example.com // not comment"#;',
			"\tlet addr = 0x00412340; let small = 0x1234;",
			'\tprintln!("{}", url);',
			"}",
		]);
		expect(tokenized[0]?.[0]).toEqual({ kind: "attr", text: "#[derive(Debug, Clone)]" });
		expect(tokenized[1]?.[0]).toEqual({ kind: "attr", text: "#![allow(dead_code)]" });

		const kinds = tokenized.flat();
		expect(kinds.some((token) => token.kind === "comment")).toBe(false);
		expect(kinds.some((token) => token.kind === "keyword" && token.text === "pub")).toBe(true);
		expect(kinds.some((token) => token.kind === "keyword" && token.text === "fn")).toBe(true);
		expect(kinds.some((token) => token.kind === "keyword" && token.text === "mut")).toBe(true);
		expect(kinds.some((token) => token.kind === "type" && token.text === "Simulation")).toBe(
			true,
		);
		expect(kinds.some((token) => token.kind === "type" && token.text === "u32")).toBe(true);
		expect(kinds.some((token) => token.kind === "va" && token.text === "0x00412340")).toBe(
			true,
		);
		expect(kinds.some((token) => token.kind === "number" && token.text === "0x1234")).toBe(
			true,
		);
		expect(
			kinds.some(
				(token) =>
					token.kind === "string" &&
					token.text === 'r#"http://example.com // not comment"#',
			),
		).toBe(true);
		expect(kinds.some((token) => token.kind === "macro" && token.text === "println!")).toBe(
			true,
		);
	});

	it("cleanly separates lifetimes from char literals", () => {
		const tokenized = tokenizeRustLines([
			"fn borrow<'a>(x: &'a str) -> &'static str {",
			"\tlet ch = 'x'; let esc = '\\n'; let uni = '\\u{1F600}';",
			"\tlet quote = '\\''; let byte = b'z';",
			"\t'a",
			"}",
		]);
		const lifetimes = tokensOfKind(tokenized, "lifetime");
		expect(lifetimes).toEqual(["'a", "'a", "'static", "'a"]);
		const strings = tokensOfKind(tokenized, "string");
		expect(strings).toEqual(["'x'", "'\\n'", "'\\u{1F600}'", "'\\''", "b'z'"]);
	});

	it("classifies numeric bases, separators, floats, and suffixes", () => {
		const tokenized = tokenizeRustLines([
			"let nums = 0b1010_u8 + 0o77 + 0x1234 + 1_000_u64 + 3.14_f64 + 1e-3;",
		]);
		expect(tokensOfKind(tokenized, "number")).toEqual([
			"0b1010_u8",
			"0o77",
			"0x1234",
			"1_000_u64",
			"3.14_f64",
			"1e-3",
		]);
	});

	it("tokenizes a 200-line excerpt in under 2 ms on average", () => {
		const lines = Array.from({ length: 200 }, (_, index) =>
			index % 2 === 0
				? `/// doc line ${index} 中文`
				: `pub fn f_${index}(sim: &mut Simulation) -> u32 { let addr = 0x00412340; addr + ${index} }`,
		);
		tokenizeRustLines(lines);
		const started = performance.now();
		for (let run = 0; run < 5; run += 1) {
			tokenizeRustLines(lines);
		}
		const averageMs = (performance.now() - started) / 5;
		expect(averageMs).toBeLessThan(2);
	});
});
