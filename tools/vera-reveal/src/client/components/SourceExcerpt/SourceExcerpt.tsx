"use client";

/**
 * Lazy bounded Rust source excerpt reader backed by GET /api/source.
 */

import { useMemo, useState, type ReactNode } from "react";

import { tokenizeRustLines, type RustTokenKind } from "../../../engine/rust-highlight";
import { useI18n } from "../../../i18n/use-i18n";
import type { SourceWindow } from "../../../shared/contracts";
import { PillButton } from "../Pill/Pill";

import "./SourceExcerpt.scss";

function tokenClassName(kind: RustTokenKind): string {
	return kind === "plain"
		? "reveal-source__tok"
		: `reveal-source__tok reveal-source__tok--${kind}`;
}

/** Props for the SourceExcerpt component. */
export interface SourceExcerptProps {
	/** Repository-relative Rust path. */
	readonly relPath: string;
	/** 1-based target line number. */
	readonly line: number;
	/** Optional line radius (default 35). */
	readonly radius?: number;
	/** Whether to fetch immediately on mount/change. */
	readonly autoOpen?: boolean;
}

/**
 * Render a collapsible bounded Rust source window with line numbers and anchor copy.
 *
 * @param props - Target path, line number, and radius.
 * @returns SourceExcerpt element.
 */
export function SourceExcerpt(props: SourceExcerptProps): ReactNode {
	const { t } = useI18n();
	const { relPath, line, radius = 35, autoOpen = false } = props;
	const [open, setOpen] = useState(autoOpen);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [excerpt, setExcerpt] = useState<SourceWindow | null>(null);
	const [copied, setCopied] = useState(false);
	const tokenizedLines = useMemo(
		() => (excerpt === null ? [] : tokenizeRustLines(excerpt.lines)),
		[excerpt],
	);

	const loadExcerpt = async (): Promise<void> => {
		setOpen(true);
		setLoading(true);
		setError(null);
		try {
			const res = await fetch(
				`/api/source?path=${encodeURIComponent(relPath)}&line=${encodeURIComponent(String(line))}&radius=${encodeURIComponent(String(radius))}`,
			);
			if (!res.ok) {
				throw new Error(`source HTTP ${res.status}`);
			}
			const payload = (await res.json()) as SourceWindow;
			setExcerpt(payload);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load source");
		} finally {
			setLoading(false);
		}
	};

	const copyAnchor = async (): Promise<void> => {
		try {
			await navigator.clipboard.writeText(`${relPath}:${line}`);
			setCopied(true);
			window.setTimeout(() => {
				setCopied(false);
			}, 1200);
		} catch {
			// Ignore clipboard permission errors.
		}
	};

	if (!open) {
		return (
			<div className="reveal-source__triggers">
				<PillButton
					onClick={() => {
						void loadExcerpt();
					}}
				>
					{t("source.openLine", { line })}
				</PillButton>
				<PillButton
					onClick={() => {
						void copyAnchor();
					}}
				>
					{copied ? t("source.copied") : t("source.copyAnchor")}
				</PillButton>
			</div>
		);
	}

	return (
		<div className="reveal-source">
			<div className="reveal-source__head">
				<span className="reveal-source__path" title={`${relPath}:${line}`}>
					{relPath.split("/").slice(-2).join("/")}:{line}
				</span>
				<div className="reveal-source__actions">
					<PillButton
						onClick={() => {
							void copyAnchor();
						}}
					>
						{copied ? t("source.copied") : t("source.copy")}
					</PillButton>
					<PillButton
						onClick={() => {
							setOpen(false);
						}}
					>
						×
					</PillButton>
				</div>
			</div>
			{loading ? (
				<div className="reveal-source__note">{t("source.loading")}</div>
			) : error !== null ? (
				<div className="reveal-source__note">{error}</div>
			) : excerpt !== null ? (
				<pre className="reveal-source__body">
					{excerpt.lines.map((_text, idx) => {
						const lineNum = excerpt.startLine + idx;
						const isTarget = lineNum === line;
						const tokens = tokenizedLines[idx] ?? [];
						return (
							<div
								key={lineNum}
								className={`reveal-source__line ${isTarget ? "reveal-source__line--target" : ""}`}
							>
								<span className="reveal-source__num">{lineNum}</span>
								<span>
									{tokens.map((token, tokenIdx) => (
										<span
											key={`${lineNum}:${tokenIdx}`}
											className={tokenClassName(token.kind)}
										>
											{token.text}
										</span>
									))}
								</span>
							</div>
						);
					})}
				</pre>
			) : (
				<PillButton
					onClick={() => {
						void loadExcerpt();
					}}
				>
					{t("source.loadLine", { line })}
				</PillButton>
			)}
		</div>
	);
}
