"use client";

/**
 * Interactive Why-Path Tracer A ⇝ B panel (Phase 5 Task 2).
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";

import type { PathTraceResult } from "../../../engine/path-tracer";
import { readSymbolRecord, type VeratopSymbolRecord } from "../../../engine/veratop-reader";
import { useI18n } from "../../../i18n/use-i18n";
import type { NodeRef, RevealMetaFile } from "../../../shared/contracts";
import { useRevealStore } from "../../state/reveal-store";
import { PillButton } from "../Pill/Pill";
import { SourceExcerpt } from "../SourceExcerpt/SourceExcerpt";

import "./PathTracerPanel.scss";

type PathMode = "shortest" | "widest";

interface PickerOption {
	readonly ref: NodeRef;
	readonly label: string;
}

function refKey(ref: NodeRef | null): string {
	if (ref === null) {
		return "";
	}
	if (ref.level === 1) {
		return `c1:${ref.id}`;
	}
	if (ref.level === 2) {
		return `c2:${ref.c2Lens ?? "crates"}:${ref.id}`;
	}
	return `c3:${ref.id}`;
}

function shortPath(path: string | undefined): string {
	if (path === undefined) {
		return "unknown";
	}
	const parts = path.split("/");
	return parts.length <= 2 ? path : parts.slice(-2).join("/");
}

function describeRef(
	ref: NodeRef | null,
	meta: RevealMetaFile | null,
	c2Lens: "crates" | "subsystems",
	notSetLabel: string,
): string {
	if (ref === null) {
		return notSetLabel;
	}
	if (meta === null) {
		return refKey(ref);
	}
	if (ref.level === 1) {
		return meta.domains[ref.id]?.label ?? `C1:${ref.id}`;
	}
	if (ref.level === 2) {
		const lens = ref.c2Lens ?? c2Lens;
		if (lens === "crates") {
			return meta.crates[ref.id]?.package ?? `crate:${ref.id}`;
		}
		return meta.subsystems[ref.id]?.name ?? `sub:${ref.id}`;
	}
	if (ref.level === 3) {
		return shortPath(meta.files[ref.id]?.[0]) ?? `file:${ref.id}`;
	}
	return `sym:${ref.id}`;
}

function symbolsForHop(
	symbolIds: readonly number[],
	parsedGraph: ReturnType<typeof useRevealStore>["parsedGraph"],
): VeratopSymbolRecord[] {
	if (parsedGraph === null) {
		return [];
	}
	const out: VeratopSymbolRecord[] = [];
	for (const symbolId of symbolIds.slice(0, 6)) {
		if (symbolId >= 0 && symbolId < parsedGraph.symbolCount) {
			out.push(readSymbolRecord(parsedGraph, symbolId));
		}
	}
	return out;
}

/**
 * Render the Why-Path Tracer panel for the active Source A → Target B selection.
 *
 * @returns PathTracerPanel element.
 */
export function PathTracerPanel(): ReactNode {
	const { t } = useI18n();
	const {
		meta,
		parsedGraph,
		workerClient,
		selectedNode,
		unwrapFacades,
		c2Lens,
		isolatePathInSubgraph,
	} = useRevealStore();

	const [fromRef, setFromRef] = useState<NodeRef | null>(null);
	const [toRef, setToRef] = useState<NodeRef | null>(null);
	const [mode, setMode] = useState<PathMode>("shortest");
	const [result, setResult] = useState<PathTraceResult | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [showAllPaths, setShowAllPaths] = useState(false);

	const traceableSelection =
		selectedNode !== null && (selectedNode.level === 2 || selectedNode.level === 3)
			? selectedNode
			: null;

	const containerOptions = useMemo<PickerOption[]>(() => {
		if (meta === null) {
			return [];
		}
		if (c2Lens === "crates") {
			return meta.crates.map((crate) => ({
				ref: { level: 2, id: crate.id, c2Lens: "crates" },
				label: crate.package,
			}));
		}
		return meta.subsystems.map((sub) => ({
			ref: { level: 2, id: sub.id, c2Lens: "subsystems" },
			label: `${sub.name} — ${sub.title}`,
		}));
	}, [meta, c2Lens]);

	useEffect(() => {
		let cancelled = false;
		if (fromRef === null || toRef === null || workerClient === null) {
			queueMicrotask(() => {
				if (!cancelled) {
					setResult(null);
					setError(null);
					setLoading(false);
				}
			});
			return () => {
				cancelled = true;
			};
		}
		queueMicrotask(() => {
			if (!cancelled) {
				setLoading(true);
				setError(null);
			}
		});
		void workerClient
			.tracePaths(fromRef, toRef, 6, 8, unwrapFacades)
			.then((next) => {
				if (!cancelled) {
					setResult(next);
					setLoading(false);
				}
			})
			.catch((err: unknown) => {
				if (!cancelled) {
					setResult(null);
					setLoading(false);
					setError(err instanceof Error ? err.message : "path trace failed");
				}
			});
		return () => {
			cancelled = true;
		};
	}, [fromRef, toRef, workerClient, unwrapFacades]);

	const paths =
		result === null ? [] : mode === "shortest" ? result.shortestPaths : result.widestPaths;
	const visiblePaths = showAllPaths ? paths.slice(0, 8) : paths.slice(0, 4);

	const optionsFor = (current: NodeRef | null): PickerOption[] => {
		if (current === null) {
			return containerOptions;
		}
		const currentKey = refKey(current);
		if (current.level === 1 || containerOptions.some((opt) => refKey(opt.ref) === currentKey)) {
			return containerOptions;
		}
		return [
			{ ref: current, label: describeRef(current, meta, c2Lens, t("paths.notSet")) },
			...containerOptions,
		];
	};

	const renderPicker = (
		label: string,
		value: NodeRef | null,
		onChange: (ref: NodeRef | null) => void,
		setButtonLabel: string,
		tone: "teal" | "violet",
	): ReactNode => {
		const options = optionsFor(value);
		return (
			<div className="reveal-pathtrace__field">
				<span className="reveal-pathtrace__label">{label}</span>
				<select
					className="reveal-pathtrace__select"
					value={refKey(value)}
					onChange={(event) => {
						const nextKey = event.currentTarget.value;
						const match = options.find((opt) => refKey(opt.ref) === nextKey);
						onChange(match?.ref ?? null);
					}}
				>
					<option value="">{t("paths.selectPlaceholder")}</option>
					{options.map((opt) => (
						<option key={refKey(opt.ref)} value={refKey(opt.ref)}>
							{opt.label}
						</option>
					))}
				</select>
				<span className="reveal-pathtrace__meta">
					{describeRef(value, meta, c2Lens, t("paths.notSet"))}
				</span>
				<PillButton
					tone={tone}
					disabled={traceableSelection === null}
					onClick={() => {
						if (traceableSelection !== null) {
							onChange(traceableSelection);
						}
					}}
				>
					{setButtonLabel}
				</PillButton>
			</div>
		);
	};

	return (
		<div className="reveal-pathtrace">
			<div className="reveal-drawer__section">
				<span className="reveal-drawer__title">
					<span>{t("paths.title")}</span>
					<span>
						{loading
							? "…"
							: result !== null
								? t("paths.modeCount", {
										count: paths.length,
										mode:
											mode === "shortest"
												? t("paths.shortest")
												: t("paths.widest"),
									})
								: "A ⇝ B"}
					</span>
				</span>
				<span className="reveal-pathtrace__note">{t("paths.note")}</span>
				<div className="reveal-pathtrace__grid">
					{renderPicker(t("paths.sourceA"), fromRef, setFromRef, t("paths.setA"), "teal")}
					{renderPicker(t("paths.targetB"), toRef, setToRef, t("paths.setB"), "violet")}
				</div>
				<div className="reveal-pathtrace__actions">
					<PillButton
						tone={mode === "shortest" ? "teal" : "neutral"}
						onClick={() => {
							setMode("shortest");
						}}
					>
						{t("paths.shortest")}
					</PillButton>
					<PillButton
						tone={mode === "widest" ? "amber" : "neutral"}
						onClick={() => {
							setMode("widest");
						}}
					>
						{t("paths.widest")}
					</PillButton>
					{fromRef !== null || toRef !== null ? (
						<PillButton
							onClick={() => {
								setFromRef(null);
								setToRef(null);
							}}
						>
							{t("paths.clear")}
						</PillButton>
					) : null}
				</div>
				{error !== null ? (
					<span className="reveal-pathtrace__note reveal-pathtrace__note--error">
						{error}
					</span>
				) : null}
			</div>

			{result !== null ? (
				<div className="reveal-drawer__section">
					<span className="reveal-drawer__title">
						<span>
							{mode === "shortest"
								? t("paths.shortestChains")
								: t("paths.widestChains")}
						</span>
						<span>
							{result.fromFiles.length} → {result.toFiles.length}
						</span>
					</span>
					{!loading && paths.length === 0 ? (
						<span className="reveal-pathtrace__note">{t("paths.emptyResult")}</span>
					) : null}
					{visiblePaths.map((path, pathIndex) => (
						<div
							key={`${path.kind}-${pathIndex}-${path.fileIds.join("-")}`}
							className="reveal-pathtrace__card"
						>
							<div className="reveal-pathtrace__card-head">
								<span className="reveal-pathtrace__meta">
									{t("paths.hopSummary", {
										hops: path.hops.length,
										syms: path.bottleneckUniqueSymbols,
									})}
								</span>
								<PillButton
									tone="teal"
									onClick={() => {
										isolatePathInSubgraph(path.fileIds);
									}}
								>
									{t("paths.isolateDag")}
								</PillButton>
							</div>
							{path.hops.map((hop, hopIndex) => {
								const srcRec = meta?.files[hop.srcFileId];
								const dstRec = meta?.files[hop.dstFileId];
								const symbols = symbolsForHop(hop.symbolIds, parsedGraph);
								const sourceLine = symbols[0]?.line ?? 1;
								return (
									<div
										key={`${hop.srcFileId}-${hop.dstFileId}-${hopIndex}`}
										className="reveal-pathtrace__hop"
									>
										<span className="reveal-pathtrace__hop-head">
											L{hopIndex + 1} {shortPath(srcRec?.[0])} →{" "}
											{shortPath(dstRec?.[0])} ·{" "}
											{t("paths.symsCount", { count: hop.uniqueSymbolCount })}
										</span>
										<span className="reveal-pathtrace__symbols">
											{symbols.map((symbol) => (
												<span
													key={symbol.index}
													className="reveal-pathtrace__sig"
												>
													{symbol.signature !== ""
														? symbol.signature
														: symbol.name}{" "}
													<span className="reveal-pathtrace__meta">
														@L{symbol.line}
													</span>
												</span>
											))}
										</span>
										{dstRec !== undefined ? (
											<SourceExcerpt
												key={`${dstRec[0]}:${sourceLine}:${hopIndex}`}
												relPath={dstRec[0]}
												line={sourceLine}
											/>
										) : null}
									</div>
								);
							})}
						</div>
					))}
					{paths.length > 4 && !showAllPaths ? (
						<PillButton
							onClick={() => {
								setShowAllPaths(true);
							}}
						>
							{t("paths.showMore", { count: Math.min(paths.length, 8) - 4 })}
						</PillButton>
					) : null}
				</div>
			) : null}
		</div>
	);
}
