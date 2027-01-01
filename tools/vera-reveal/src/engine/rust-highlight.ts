/**
 * Zero-dependency deterministic single-pass Rust lexer for bounded SourceExcerpt windows.
 */

/** Token category emitted by the bounded Rust lexer. */
export type RustTokenKind =
	| "plain"
	| "comment"
	| "attr"
	| "string"
	| "lifetime"
	| "keyword"
	| "macro"
	| "type"
	| "va"
	| "number";

/** One lossless token slice within a single source line. */
export interface RustToken {
	/** Semantic token category. */
	readonly kind: RustTokenKind;
	/** Exact source text covered by this token. */
	readonly text: string;
}

interface LexState {
	blockCommentDepth: number;
	stringMode: "normal" | "raw" | null;
	rawHashes: number;
}

interface RawStringStart {
	readonly hashes: number;
	readonly quoteIndex: number;
}

const KEYWORDS = new Set([
	"abstract",
	"as",
	"async",
	"await",
	"become",
	"box",
	"break",
	"const",
	"continue",
	"crate",
	"do",
	"dyn",
	"else",
	"enum",
	"extern",
	"false",
	"final",
	"fn",
	"for",
	"gen",
	"if",
	"impl",
	"in",
	"let",
	"loop",
	"macro",
	"match",
	"mod",
	"move",
	"mut",
	"override",
	"priv",
	"pub",
	"ref",
	"return",
	"self",
	"Self",
	"static",
	"struct",
	"super",
	"trait",
	"true",
	"try",
	"type",
	"typeof",
	"unsafe",
	"unsized",
	"use",
	"virtual",
	"where",
	"while",
	"yield",
]);

const PRIMITIVE_TYPES = new Set([
	"bool",
	"char",
	"str",
	"u8",
	"u16",
	"u32",
	"u64",
	"u128",
	"usize",
	"i8",
	"i16",
	"i32",
	"i64",
	"i128",
	"isize",
	"f32",
	"f64",
]);

function isIdentStart(ch: string | undefined): boolean {
	return ch !== undefined && /[A-Za-z_]/.test(ch);
}

function isIdentContinue(ch: string | undefined): boolean {
	return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function isDigit(ch: string | undefined): boolean {
	return ch !== undefined && ch >= "0" && ch <= "9";
}

function isHexDigit(ch: string | undefined): boolean {
	return (
		ch !== undefined &&
		((ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F"))
	);
}

function isPascalTypeName(text: string): boolean {
	const first = text[0];
	if (first === undefined || first < "A" || first > "Z" || text.includes("_")) {
		return false;
	}
	return /[a-z]/.test(text) || text.length <= 2;
}

function matchRawStringStart(line: string, start: number): RawStringStart | null {
	let cursor = start;
	if (line[cursor] === "b" || line[cursor] === "c") {
		if (line[cursor + 1] !== "r") {
			return null;
		}
		cursor += 2;
	} else if (line[cursor] === "r") {
		cursor += 1;
	} else {
		return null;
	}
	let hashes = 0;
	while (line[cursor] === "#") {
		hashes += 1;
		cursor += 1;
	}
	if (line[cursor] !== '"') {
		return null;
	}
	return { hashes, quoteIndex: cursor };
}

function matchCharLiteral(line: string, start: number): number {
	if (line[start] !== "'") {
		return -1;
	}
	const next = line[start + 1];
	if (next === undefined || next === "'") {
		return -1;
	}
	if (next === "\\") {
		let cursor = start + 2;
		const escaped = line[cursor];
		if (escaped === undefined) {
			return -1;
		}
		if (escaped === "u" && line[cursor + 1] === "{") {
			const close = line.indexOf("}", cursor + 2);
			if (close === -1) {
				return -1;
			}
			cursor = close + 1;
		} else if (escaped === "x") {
			cursor += 3;
		} else {
			cursor += 1;
		}
		return line[cursor] === "'" ? cursor + 1 : -1;
	}
	const codePoint = line.codePointAt(start + 1);
	if (codePoint === undefined) {
		return -1;
	}
	const width = codePoint > 0xffff ? 2 : 1;
	return line[start + 1 + width] === "'" ? start + 2 + width : -1;
}

function matchAttrEnd(line: string, start: number): number | null {
	let cursor = start + 1;
	if (line[cursor] === "!") {
		cursor += 1;
	}
	if (line[cursor] !== "[") {
		return null;
	}
	let depth = 0;
	while (cursor < line.length) {
		const ch = line[cursor];
		if (ch === '"') {
			cursor += 1;
			while (cursor < line.length) {
				const inner = line[cursor];
				if (inner === "\\") {
					cursor += 2;
					continue;
				}
				cursor += 1;
				if (inner === '"') {
					break;
				}
			}
			continue;
		}
		if (ch === "[") {
			depth += 1;
		} else if (ch === "]") {
			depth -= 1;
			if (depth === 0) {
				return cursor + 1;
			}
		}
		cursor += 1;
	}
	return null;
}

function matchVaLength(line: string, start: number): number {
	if (line[start] !== "0" || (line[start + 1] !== "x" && line[start + 1] !== "X")) {
		return 0;
	}
	let cursor = start + 2;
	while (isHexDigit(line[cursor])) {
		cursor += 1;
	}
	const digits = cursor - (start + 2);
	if (digits < 6 || digits > 8) {
		return 0;
	}
	const after = line[cursor];
	if (after === "_" || isIdentContinue(after)) {
		return 0;
	}
	return cursor - start;
}

function matchNumberEnd(line: string, start: number): number {
	let cursor = start;
	const radix = line[cursor + 1];
	if (line[cursor] === "0" && (radix === "x" || radix === "X")) {
		cursor += 2;
		while (isHexDigit(line[cursor]) || line[cursor] === "_") {
			cursor += 1;
		}
		while (isIdentContinue(line[cursor])) {
			cursor += 1;
		}
		return cursor;
	}
	if (line[cursor] === "0" && (radix === "b" || radix === "B")) {
		cursor += 2;
		while (line[cursor] === "0" || line[cursor] === "1" || line[cursor] === "_") {
			cursor += 1;
		}
		while (isIdentContinue(line[cursor])) {
			cursor += 1;
		}
		return cursor;
	}
	if (line[cursor] === "0" && (radix === "o" || radix === "O")) {
		cursor += 2;
		let octal = line[cursor];
		while (octal !== undefined && octal >= "0" && octal <= "7") {
			cursor += 1;
			octal = line[cursor];
		}
		while (line[cursor] === "_" || isIdentContinue(line[cursor])) {
			cursor += 1;
		}
		return cursor;
	}
	while (isDigit(line[cursor]) || line[cursor] === "_") {
		cursor += 1;
	}
	const dotNext = line[cursor + 1];
	if (line[cursor] === "." && dotNext !== undefined && dotNext !== "." && isDigit(dotNext)) {
		cursor += 1;
		while (isDigit(line[cursor]) || line[cursor] === "_") {
			cursor += 1;
		}
	}
	const exp = line[cursor];
	if (exp === "e" || exp === "E") {
		let probe = cursor + 1;
		const sign = line[probe];
		if (sign === "+" || sign === "-") {
			probe += 1;
		}
		if (isDigit(line[probe])) {
			cursor = probe + 1;
			while (isDigit(line[cursor]) || line[cursor] === "_") {
				cursor += 1;
			}
		}
	}
	while (isIdentContinue(line[cursor])) {
		cursor += 1;
	}
	return cursor;
}

function addToken(tokens: RustToken[], kind: RustTokenKind, text: string): void {
	if (text === "") {
		return;
	}
	const last = tokens[tokens.length - 1];
	if (kind === "plain" && last !== undefined && last.kind === "plain") {
		tokens[tokens.length - 1] = { kind: "plain", text: last.text + text };
		return;
	}
	tokens.push({ kind, text });
}

function scanBlockComment(line: string, start: number, state: LexState): number {
	let cursor = start;
	while (cursor < line.length && state.blockCommentDepth > 0) {
		if (line[cursor] === "/" && line[cursor + 1] === "*") {
			state.blockCommentDepth += 1;
			cursor += 2;
		} else if (line[cursor] === "*" && line[cursor + 1] === "/") {
			state.blockCommentDepth -= 1;
			cursor += 2;
		} else {
			cursor += 1;
		}
	}
	return cursor;
}

function tokenizeLine(line: string, state: LexState): RustToken[] {
	const tokens: RustToken[] = [];
	let index = 0;
	while (index < line.length) {
		if (state.blockCommentDepth > 0) {
			const start = index;
			index = scanBlockComment(line, index, state);
			addToken(tokens, "comment", line.slice(start, index));
			continue;
		}
		if (state.stringMode !== null) {
			const start = index;
			if (state.stringMode === "normal") {
				while (index < line.length) {
					const ch = line[index];
					if (ch === "\\") {
						index += 2;
						continue;
					}
					index += 1;
					if (ch === '"') {
						state.stringMode = null;
						break;
					}
				}
			} else {
				const terminator = `"${"#".repeat(state.rawHashes)}`;
				while (index < line.length) {
					if (line.startsWith(terminator, index)) {
						index += terminator.length;
						state.stringMode = null;
						break;
					}
					index += 1;
				}
			}
			addToken(tokens, "string", line.slice(start, index));
			continue;
		}

		const ch = line[index];
		if (ch === undefined) {
			break;
		}
		if (ch === "/" && line[index + 1] === "/") {
			addToken(tokens, "comment", line.slice(index));
			break;
		}
		if (ch === "/" && line[index + 1] === "*") {
			const start = index;
			state.blockCommentDepth = 1;
			index = scanBlockComment(line, index + 2, state);
			addToken(tokens, "comment", line.slice(start, index));
			continue;
		}
		if (
			ch === "#" &&
			(line[index + 1] === "[" || (line[index + 1] === "!" && line[index + 2] === "["))
		) {
			const attrEnd = matchAttrEnd(line, index);
			if (attrEnd === null) {
				addToken(tokens, "attr", line.slice(index));
				break;
			}
			addToken(tokens, "attr", line.slice(index, attrEnd));
			index = attrEnd;
			continue;
		}

		const rawStart = matchRawStringStart(line, index);
		if (rawStart !== null) {
			const start = index;
			state.stringMode = "raw";
			state.rawHashes = rawStart.hashes;
			index = rawStart.quoteIndex + 1;
			const terminator = `"${"#".repeat(rawStart.hashes)}`;
			while (index < line.length) {
				if (line.startsWith(terminator, index)) {
					index += terminator.length;
					state.stringMode = null;
					break;
				}
				index += 1;
			}
			addToken(tokens, "string", line.slice(start, index));
			continue;
		}

		if (ch === '"' || ((ch === "b" || ch === "c") && line[index + 1] === '"')) {
			const start = index;
			index += ch === '"' ? 1 : 2;
			state.stringMode = "normal";
			while (index < line.length) {
				const inner = line[index];
				if (inner === "\\") {
					index += 2;
					continue;
				}
				index += 1;
				if (inner === '"') {
					state.stringMode = null;
					break;
				}
			}
			addToken(tokens, "string", line.slice(start, index));
			continue;
		}

		if (ch === "b" && line[index + 1] === "'") {
			const charEnd = matchCharLiteral(line, index + 1);
			if (charEnd > 0) {
				addToken(tokens, "string", line.slice(index, charEnd));
				index = charEnd;
				continue;
			}
		}
		if (ch === "'") {
			const charEnd = matchCharLiteral(line, index);
			if (charEnd > 0) {
				addToken(tokens, "string", line.slice(index, charEnd));
				index = charEnd;
				continue;
			}
			if (isIdentStart(line[index + 1])) {
				const start = index;
				index += 1;
				while (isIdentContinue(line[index])) {
					index += 1;
				}
				addToken(tokens, "lifetime", line.slice(start, index));
				continue;
			}
			addToken(tokens, "plain", ch);
			index += 1;
			continue;
		}

		const vaLength = matchVaLength(line, index);
		if (vaLength > 0) {
			addToken(tokens, "va", line.slice(index, index + vaLength));
			index += vaLength;
			continue;
		}
		if (isDigit(ch)) {
			const end = matchNumberEnd(line, index);
			addToken(tokens, "number", line.slice(index, end));
			index = end;
			continue;
		}
		if (isIdentStart(ch)) {
			const start = index;
			index += 1;
			while (isIdentContinue(line[index])) {
				index += 1;
			}
			const word = line.slice(start, index);
			if (line[index] === "!" && line[index + 1] !== "=") {
				addToken(tokens, "macro", `${word}!`);
				index += 1;
				continue;
			}
			if (KEYWORDS.has(word)) {
				addToken(tokens, "keyword", word);
			} else if (PRIMITIVE_TYPES.has(word) || isPascalTypeName(word)) {
				addToken(tokens, "type", word);
			} else {
				addToken(tokens, "plain", word);
			}
			continue;
		}
		addToken(tokens, "plain", ch);
		index += 1;
	}
	return tokens;
}

/**
 * Tokenize bounded Rust source lines with cross-line block-comment and string awareness.
 *
 * @param lines - Source lines without trailing newlines.
 * @returns One lossless token array per input line.
 */
export function tokenizeRustLines(lines: readonly string[]): readonly (readonly RustToken[])[] {
	const state: LexState = { blockCommentDepth: 0, stringMode: null, rawHashes: 0 };
	return lines.map((line) => tokenizeLine(line, state));
}
