"use client";

/**
 * Contextual Right Inspector Drawer — What / Why / Where evidence + bounded C4 source preview.
 */

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";

import { readSymbolRecord, type VeratopSymbolRecord } from "../../../engine/veratop-reader";
import { useI18n } from "../../../i18n/use-i18n";
import { EdgeFlags, NodeGuardFlags } from "../../../shared/contracts";
import type { EdgeDetailResult } from "../../../worker/reveal.worker";
import { useRevealStore } from "../../state/reveal-store";
import { CutPlanePanel } from "../CutPlanePanel/CutPlanePanel";
import { PathTracerPanel } from "../PathTracerPanel/PathTracerPanel";
import { PillBadge, PillButton, type PillTone } from "../Pill/Pill";
import { SourceExcerpt } from "../SourceExcerpt/SourceExcerpt";

import "./InspectorDrawer.scss";

function decodeNodeGuardBadges(flags: number): { label: string; tone: PillTone }[] {
	const out: { label: string; tone: PillTone }[] = [];
	if ((flags & NodeGuardFlags.IS_MONOLITH) !== 0) {
		out.push({ label: "MONOLITH", tone: "amber" });
	}
	if ((flags & NodeGuardFlags.TAKES_SIM_MUT) !== 0) {
		out.push({ label: "&mut Sim", tone: "amber" });
	}
	if ((flags & NodeGuardFlags.IS_HOT_PARALLEL_ECS) !== 0) {
		out.push({ label: "ECS HOT", tone: "teal" });
	}
	if ((flags & NodeGuardFlags.IS_COLD_ORCHESTRATOR) !== 0) {
		out.push({ label: "COLD ORCH", tone: "neutral" });
	}
	if ((flags & NodeGuardFlags.IS_POOL_ENTRY_PIN) !== 0) {
		out.push({ label: "POOL PIN", tone: "amber" });
	}
	if ((flags & NodeGuardFlags.HAS_LAYER_VIOLATION) !== 0) {
		out.push({ label: "LAYER VIOL", tone: "red" });
	}
	if ((flags & NodeGuardFlags.HAS_LAYER_PIN_DEBT) !== 0) {
		out.push({ label: "LAYER PIN", tone: "red" });
	}
	if ((flags & NodeGuardFlags.HAS_SIM_SCALE) !== 0) {
		out.push({ label: "sim-scale", tone: "amber" });
	}
	if ((flags & NodeGuardFlags.EXPOSES_PUB_TRAIT) !== 0) {
		out.push({ label: "pub trait", tone: "violet" });
	}
	if ((flags & NodeGuardFlags.IS_FACADE_REEXPORTER) !== 0) {
		out.push({ label: "facade", tone: "violet" });
	}
	if ((flags & NodeGuardFlags.HAS_VA_ANCHOR) !== 0) {
		out.push({ label: "VA", tone: "active" });
	}
	return out;
}

function decodeEdgeBadges(flags: number): { label: string; tone: PillTone }[] {
	const out: { label: string; tone: PillTone }[] = [];
	if ((flags & EdgeFlags.IS_FACADE_UNWRAPPED) !== 0) {
		out.push({ label: "UNWRAPPED", tone: "violet" });
	} else if ((flags & EdgeFlags.IS_FACADE_SYNTAX) !== 0) {
		out.push({ label: "FACADE", tone: "violet" });
	} else if ((flags & EdgeFlags.IS_GLOB_IMPORT) !== 0) {
		out.push({ label: "GLOB", tone: "amber" });
	} else if ((flags & EdgeFlags.IS_APPROX_MATCH) !== 0) {
		out.push({ label: "APPROX", tone: "amber" });
	} else {
		out.push({ label: "EXACT", tone: "teal" });
	}
	if ((flags & EdgeFlags.IS_LAYER_VIOLATION) !== 0) {
		out.push({ label: "LAYER VIOL", tone: "red" });
	}
	if ((flags & EdgeFlags.IS_LAYER_PIN_DEBT) !== 0) {
		out.push({ label: "LAYER PIN", tone: "red" });
	}
	if ((flags & EdgeFlags.USES_SIM_MUT_SYMBOL) !== 0) {
		out.push({ label: "&mut Sim", tone: "amber" });
	}
	if ((flags & EdgeFlags.CROSSES_ECS_HOT) !== 0) {
		out.push({ label: "ECS HOT", tone: "teal" });
	}
	if ((flags & EdgeFlags.IMPORTS_TRAIT) !== 0) {
		out.push({ label: "TRAIT", tone: "violet" });
	}
	return out;
}

function parseNodeKeyRef(
	key: string,
): { level: 1 | 2 | 3; id: number; c2Lens?: "crates" | "subsystems" } | null {
	const parts = key.split(":");
	if (parts[0] === "c1") {
		const id = Number(parts[1]);
		return Number.isInteger(id) ? { level: 1, id } : null;
	}
	if (parts[0] === "c2") {
		const lens = parts[1] === "subsystems" ? "subsystems" : "crates";
		const id = Number(parts[2]);
		return Number.isInteger(id) ? { level: 2, id, c2Lens: lens } : null;
	}
	if (parts[0] === "c3") {
		const id = Number(parts[1]);
		return Number.isInteger(id) ? { level: 3, id } : null;
	}
	return null;
}

/** Props for InspectorDrawer. */
export interface InspectorDrawerProps {
	/** Callback opening the Harness Atlas Packet export modal. */
	readonly onOpenPacket?: () => void;
	/** Callback opening the Import PR Blast Radius modal. */
	readonly onOpenPrBlastRadius?: () => void;
}

/**
 * Render the contextual Right Inspector Drawer.
 *
 * @param props - Optional modal trigger callback.
 * @returns InspectorDrawer aside element.
 */
export function InspectorDrawer(props: InspectorDrawerProps = {}): ReactNode {
	const { t } = useI18n();
	const {
		manifest,
		meta,
		parsedGraph,
		workerClient,
		c2Lens,
		unwrapFacades,
		selectedNode,
		selectedEdge,
		selectedPort,
		salienceResult,
		brushedFileIds,
		drawerCollapsed,
		inspectorTab,
		cutPartitions,
		diffOverlay,
		diffLoading,
		diffError,
		refreshing,
		refreshNotice,
		refreshError,
		prBlastRadius,
		prFrontierResult,
		clearPrBlastRadius,
		toggleDiffOverlay,
		refreshAtlas,
		setSelectedNode,
		setSelectedEdge,
		setSelectedPort,
		setInspectorTab,
		assignToCutPartition,
		toggleExpandC1,
		toggleExpandC2,
		isolateHitsToSubgraph,
	} = useRevealStore();

	const [edgeDetail, setEdgeDetail] = useState<EdgeDetailResult | null>(null);
	const [edgeLoading, setEdgeLoading] = useState(false);
	const [symFilter, setSymFilter] = useState<"all" | "trait" | "sim-mut">("all");

	useEffect(() => {
		if (selectedEdge === null || workerClient === null) {
			return;
		}
		const srcRef = parseNodeKeyRef(selectedEdge.srcKey);
		const dstRef = parseNodeKeyRef(selectedEdge.dstKey);
		if (srcRef === null || dstRef === null) {
			return;
		}
		let cancelled = false;
		queueMicrotask(() => {
			if (!cancelled) {
				setEdgeLoading(true);
			}
		});
		void workerClient
			.getEdgeDetail(srcRef, dstRef, unwrapFacades)
			.then((detail) => {
				if (!cancelled) {
					setEdgeDetail(detail);
					setEdgeLoading(false);
				}
			})
			.catch(() => {
				if (!cancelled) {
					setEdgeLoading(false);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [selectedEdge, workerClient, unwrapFacades]);

	const fileSymbols = useMemo<VeratopSymbolRecord[]>(() => {
		if (selectedNode?.level !== 3 || parsedGraph === null) {
			return [];
		}
		const targetFile = selectedNode.id;
		const out: VeratopSymbolRecord[] = [];
		const view = new DataView(parsedGraph.buffer);
		for (let idx = 0; idx < parsedGraph.symbolCount; idx += 1) {
			const recFileId = view.getUint16(parsedGraph.symbolRecordsOffset + idx * 16, true);
			if (recFileId === targetFile) {
				out.push(readSymbolRecord(parsedGraph, idx));
				if (out.length >= 60) {
					break;
				}
			}
		}
		return out;
	}, [selectedNode, parsedGraph]);

	const filteredSymbols = useMemo(() => {
		if (symFilter === "trait") {
			return fileSymbols.filter((s) => (s.kindAndFlags & 0x0f) === 3);
		}
		if (symFilter === "sim-mut") {
			return fileSymbols.filter((s) => (s.kindAndFlags & (1 << 5)) !== 0);
		}
		return fileSymbols;
	}, [fileSymbols, symFilter]);

	if (drawerCollapsed) {
		return <aside className="reveal-drawer reveal-drawer--collapsed" aria-hidden="true" />;
	}

	const headerTag =
		selectedPort !== null
			? t("inspector.tagPort")
			: selectedEdge !== null
				? t("inspector.tagEdge")
				: selectedNode !== null
					? `C${selectedNode.level}`
					: t("inspector.tagAtlas");

	const selectedFileRec =
		selectedNode?.level === 3 && meta !== null ? meta.files[selectedNode.id] : undefined;
	const selectedCrate =
		selectedNode?.level === 2 && (selectedNode.c2Lens ?? c2Lens) === "crates" && meta !== null
			? meta.crates[selectedNode.id]
			: undefined;
	const selectedSub =
		selectedNode?.level === 2 &&
		(selectedNode.c2Lens ?? c2Lens) === "subsystems" &&
		meta !== null
			? meta.subsystems[selectedNode.id]
			: undefined;
	const selectedDomain =
		selectedNode?.level === 1 && meta !== null ? meta.domains[selectedNode.id] : undefined;
	const totalCutNodes = cutPartitions.reduce((acc, p) => acc + p.nodeIds.length, 0);

	return (
		<aside className="reveal-drawer">
			{manifest?.mode === "local" || props.onOpenPacket !== undefined ? (
				<div className="reveal-drawer__compact-actions">
					{manifest?.mode === "local" ? (
						<>
							<PillButton
								disabled={refreshing}
								onClick={() => {
									void refreshAtlas();
								}}
								title={refreshError ?? refreshNotice ?? t("topbar.refresh")}
							>
								{refreshing ? t("topbar.refreshing") : t("topbar.refresh")}
							</PillButton>
							<PillButton
								tone={
									diffOverlay !== null && prBlastRadius === null
										? "amber"
										: "neutral"
								}
								disabled={diffLoading}
								onClick={() => {
									void toggleDiffOverlay();
								}}
								title={diffError ?? t("topbar.diff")}
							>
								{diffLoading ? t("topbar.diffLoading") : t("topbar.diff")}
							</PillButton>
						</>
					) : null}
					{props.onOpenPacket !== undefined ? (
						<PillButton tone="teal" onClick={props.onOpenPacket}>
							{t("topbar.exportPacket")}
						</PillButton>
					) : null}
					{props.onOpenPrBlastRadius !== undefined ? (
						<PillButton
							mix="reveal-drawer__mobile-only"
							tone={prBlastRadius !== null ? "amber" : "neutral"}
							onClick={props.onOpenPrBlastRadius}
						>
							{t("topbar.importPrBr")}
						</PillButton>
					) : null}
				</div>
			) : null}

			<div className="reveal-drawer__head">
				<span>{t("inspector.title")}</span>
				<span>
					{inspectorTab === "cutplane"
						? t("inspector.tabCutPlane")
						: inspectorTab === "paths"
							? t("inspector.tabPaths")
							: headerTag}
				</span>
			</div>

			<div className="reveal-drawer__tabs">
				<button
					type="button"
					className={`reveal-drawer__tab ${inspectorTab === "inspect" ? "reveal-drawer__tab--active" : ""}`}
					onClick={() => {
						setInspectorTab("inspect");
					}}
				>
					{t("inspector.tabInspect")}
				</button>
				<button
					type="button"
					className={`reveal-drawer__tab ${inspectorTab === "cutplane" ? "reveal-drawer__tab--active" : ""}`}
					onClick={() => {
						setInspectorTab("cutplane");
					}}
				>
					{t("inspector.tabCutPlane")}
					{totalCutNodes > 0 ? ` (${totalCutNodes})` : ""}
				</button>
				<button
					type="button"
					className={`reveal-drawer__tab ${inspectorTab === "paths" ? "reveal-drawer__tab--active" : ""}`}
					onClick={() => {
						setInspectorTab("paths");
					}}
				>
					{t("inspector.tabPaths")}
				</button>
			</div>

			<div className="reveal-drawer__body">
				{inspectorTab === "paths" ? (
					<PathTracerPanel />
				) : inspectorTab === "cutplane" ? (
					<CutPlanePanel />
				) : selectedPort !== null && meta !== null ? (
					<>
						<div className="reveal-drawer__section">
							<span className="reveal-drawer__title">{t("inspector.portTitle")}</span>
							<span className="reveal-drawer__heading">{selectedPort.name}</span>
							<div className="reveal-drawer__badges">
								<PillBadge tone="active">{selectedPort.kind}</PillBadge>
								{selectedPort.takesSimMut ? (
									<PillBadge tone="amber">&amp;mut Sim</PillBadge>
								) : null}
								{selectedPort.takesSimRef && !selectedPort.takesSimMut ? (
									<PillBadge>&amp;Sim</PillBadge>
								) : null}
							</div>
							<div className="reveal-drawer__card">
								<span className="reveal-drawer__sig">{selectedPort.signature}</span>
							</div>
							<PillButton
								onClick={() => {
									setSelectedPort(null);
								}}
							>
								{t("inspector.backToFile")}
							</PillButton>
						</div>
						{selectedFileRec !== undefined ? (
							<div className="reveal-drawer__section">
								<span className="reveal-drawer__title">
									{t("inspector.sourceAnchor")}
								</span>
								<SourceExcerpt
									key={`${selectedFileRec[0]}:${selectedPort.symbolId}`}
									relPath={selectedFileRec[0]}
									line={1}
									autoOpen
								/>
							</div>
						) : null}
					</>
				) : selectedEdge !== null && meta !== null && parsedGraph !== null ? (
					<>
						<div className="reveal-drawer__section">
							<span className="reveal-drawer__title">
								<span>{t("inspector.couplingBundle")}</span>
								<PillButton
									onClick={() => {
										setSelectedEdge(null);
									}}
								>
									×
								</PillButton>
							</span>
							<span className="reveal-drawer__heading">
								{selectedEdge.srcKey} → {selectedEdge.dstKey}
							</span>
							<span className="reveal-drawer__subtitle">{selectedEdge.label}</span>
							<div className="reveal-drawer__badges">
								{decodeEdgeBadges(selectedEdge.flags).map((badge) => (
									<PillBadge key={badge.label} tone={badge.tone}>
										{badge.label}
									</PillBadge>
								))}
							</div>
						</div>

						<div className="reveal-drawer__section">
							<span className="reveal-drawer__title">
								<span>{t("inspector.fileCrossings")}</span>
								<span>
									{edgeLoading
										? "…"
										: t("inspector.edgeSummary", {
												edges: edgeDetail?.totalEdges ?? 0,
												syms: edgeDetail?.totalSymbols ?? 0,
											})}
								</span>
							</span>
							{edgeDetail?.edges.slice(0, 20).map((edge, idx) => {
								const sRec = meta.files[edge.srcFileId];
								const dRec = meta.files[edge.dstFileId];
								return (
									<div
										key={`${edge.srcFileId}-${edge.dstFileId}-${idx}`}
										className="reveal-drawer__card"
									>
										<span className="reveal-drawer__subtitle">
											{sRec?.[0].split("/").slice(-2).join("/") ??
												edge.srcFileId}{" "}
											→{" "}
											{dRec?.[0].split("/").slice(-2).join("/") ??
												edge.dstFileId}
										</span>
										{edge.symbolIds.slice(0, 4).map((symId) => {
											const sym = readSymbolRecord(parsedGraph, symId);
											return (
												<span key={symId} className="reveal-drawer__sig">
													{sym.signature}
												</span>
											);
										})}
										{sRec !== undefined ? (
											<SourceExcerpt relPath={sRec[0]} line={1} />
										) : null}
									</div>
								);
							})}
						</div>
					</>
				) : selectedFileRec !== undefined && meta !== null ? (
					<>
						<div className="reveal-drawer__section">
							<span className="reveal-drawer__title">{t("inspector.c3Module")}</span>
							<span className="reveal-drawer__heading">{selectedFileRec[0]}</span>
							<div className="reveal-drawer__badges">
								{decodeNodeGuardBadges(selectedFileRec[9]).map((badge) => (
									<PillBadge key={badge.label} tone={badge.tone}>
										{badge.label}
									</PillBadge>
								))}
							</div>
							<div className="reveal-drawer__kv">
								<span className="reveal-drawer__key">{t("inspector.crate")}</span>
								<span>{meta.crates[selectedFileRec[1]]?.package ?? "unknown"}</span>
							</div>
							<div className="reveal-drawer__kv">
								<span className="reveal-drawer__key">
									{t("inspector.subsystem")}
								</span>
								<span>
									{meta.subsystems[selectedFileRec[2]]?.name ?? "unknown"}
								</span>
							</div>
							{selectedFileRec[4] >= 0 ? (
								<div className="reveal-drawer__kv">
									<span className="reveal-drawer__key">
										{t("inspector.clientLayer")}
									</span>
									<span>{meta.client_layers[selectedFileRec[4]] ?? "-"}</span>
								</div>
							) : null}
							<div className="reveal-drawer__kv">
								<span className="reveal-drawer__key">{t("inspector.sloc")}</span>
								<span>
									{selectedFileRec[5].toLocaleString()} /{" "}
									{selectedFileRec[6].toLocaleString()}
								</span>
							</div>
							<div className="reveal-drawer__kv">
								<span className="reveal-drawer__key">
									{t("inspector.unsafeUnwrap")}
								</span>
								<span>
									{selectedFileRec[7]} / {selectedFileRec[8]}
								</span>
							</div>
							<div className="reveal-drawer__kv">
								<span className="reveal-drawer__key">
									{t("inspector.simMutFns")}
								</span>
								<span>{selectedFileRec[11]}</span>
							</div>
							<div className="reveal-drawer__kv">
								<span className="reveal-drawer__key">
									{t("inspector.layerPins")}
								</span>
								<span>{selectedFileRec[10]}</span>
							</div>
							{selectedFileRec[12].length > 0 ? (
								<div className="reveal-drawer__kv">
									<span className="reveal-drawer__key">sim-scale</span>
									<span>L{selectedFileRec[12].slice(0, 6).join(", L")}</span>
								</div>
							) : null}
							{selectedNode !== null ? (
								<div className="reveal-drawer__badges">
									<PillButton
										tone="teal"
										onClick={() => {
											assignToCutPartition(0, {
												level: 3,
												id: selectedNode.id,
											});
										}}
									>
										+ S1
									</PillButton>
									<PillButton
										tone="violet"
										onClick={() => {
											assignToCutPartition(1, {
												level: 3,
												id: selectedNode.id,
											});
										}}
									>
										+ S2
									</PillButton>
									<PillButton
										tone="amber"
										onClick={() => {
											assignToCutPartition(2, {
												level: 3,
												id: selectedNode.id,
											});
										}}
									>
										+ S3
									</PillButton>
								</div>
							) : null}
							<SourceExcerpt
								key={selectedFileRec[0]}
								relPath={selectedFileRec[0]}
								line={1}
							/>
						</div>

						{selectedFileRec[13].length > 0 ? (
							<div className="reveal-drawer__section">
								<span className="reveal-drawer__title">
									{t("inspector.pairedDocs")}
								</span>
								{selectedFileRec[13].slice(0, 6).map((docId) => {
									const doc = meta.docs[docId];
									return doc !== undefined ? (
										<span key={doc.id} className="reveal-drawer__subtitle">
											{doc.rel_path} — {doc.title}
										</span>
									) : null;
								})}
							</div>
						) : null}

						<div className="reveal-drawer__section">
							<span className="reveal-drawer__title">
								<span>
									{t("inspector.pubSymbols", { count: fileSymbols.length })}
								</span>
							</span>
							<div className="reveal-drawer__badges">
								<PillButton
									tone={symFilter === "all" ? "active" : "neutral"}
									onClick={() => {
										setSymFilter("all");
									}}
								>
									{t("inspector.filterAll")}
								</PillButton>
								<PillButton
									tone={symFilter === "trait" ? "violet" : "neutral"}
									onClick={() => {
										setSymFilter("trait");
									}}
								>
									trait
								</PillButton>
								<PillButton
									tone={symFilter === "sim-mut" ? "amber" : "neutral"}
									onClick={() => {
										setSymFilter("sim-mut");
									}}
								>
									&amp;mut Sim
								</PillButton>
							</div>
							{filteredSymbols.slice(0, 20).map((sym) => (
								<div key={sym.index} className="reveal-drawer__card">
									<span className="reveal-drawer__subtitle">
										L{sym.line} · {sym.name}
									</span>
									<span className="reveal-drawer__sig">{sym.signature}</span>
									<SourceExcerpt relPath={selectedFileRec[0]} line={sym.line} />
								</div>
							))}
						</div>
					</>
				) : selectedCrate !== undefined ? (
					<div className="reveal-drawer__section">
						<span className="reveal-drawer__title">{t("inspector.c2Crate")}</span>
						<span className="reveal-drawer__heading">{selectedCrate.package}</span>
						<span className="reveal-drawer__subtitle">{selectedCrate.dir}</span>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("inspector.stratum")}</span>
							<span>L{selectedCrate.stratum}</span>
						</div>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("inspector.files")}</span>
							<span>{selectedCrate.files}</span>
						</div>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("inspector.sloc")}</span>
							<span>
								{selectedCrate.prod_sloc.toLocaleString()} /{" "}
								{selectedCrate.test_sloc.toLocaleString()}
							</span>
						</div>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("inspector.depsRdeps")}</span>
							<span>
								{selectedCrate.deps.length} / {selectedCrate.rdeps.length}
							</span>
						</div>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">
								{t("inspector.transitiveRdeps")}
							</span>
							<span>{selectedCrate.transitive_rdeps}</span>
						</div>
						<div className="reveal-drawer__badges">
							<PillButton
								tone="teal"
								onClick={() => {
									assignToCutPartition(0, {
										level: 2,
										id: selectedCrate.id,
										c2Lens: "crates",
									});
								}}
							>
								+ S1
							</PillButton>
							<PillButton
								tone="violet"
								onClick={() => {
									assignToCutPartition(1, {
										level: 2,
										id: selectedCrate.id,
										c2Lens: "crates",
									});
								}}
							>
								+ S2
							</PillButton>
							<PillButton
								tone="amber"
								onClick={() => {
									assignToCutPartition(2, {
										level: 2,
										id: selectedCrate.id,
										c2Lens: "crates",
									});
								}}
							>
								+ S3
							</PillButton>
						</div>
						<PillButton
							tone="teal"
							onClick={() => {
								toggleExpandC2(selectedCrate.id);
							}}
						>
							{t("inspector.toggleExpandC3")}
						</PillButton>
					</div>
				) : selectedSub !== undefined ? (
					<div className="reveal-drawer__section">
						<span className="reveal-drawer__title">{t("inspector.c2Sub")}</span>
						<span className="reveal-drawer__heading">{selectedSub.name}</span>
						<span className="reveal-drawer__subtitle">{selectedSub.title}</span>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("inspector.files")}</span>
							<span>{selectedSub.files}</span>
						</div>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("inspector.sloc")}</span>
							<span>
								{selectedSub.prod_sloc.toLocaleString()} /{" "}
								{selectedSub.test_sloc.toLocaleString()}
							</span>
						</div>
						{selectedSub.grade !== undefined ? (
							<>
								<div className="reveal-drawer__kv">
									<span className="reveal-drawer__key">
										{t("inspector.overallGrade")}
									</span>
									<span>{selectedSub.grade.overall.toFixed(1)}</span>
								</div>
								{Object.entries(selectedSub.grade.pillars).map(
									([pillar, score]) => {
										const style = {
											"--drawer-bar-scale": Math.max(
												0,
												Math.min(1, score / 100),
											),
										} as CSSProperties;
										return (
											<div key={pillar} className="reveal-drawer__kv">
												<span className="reveal-drawer__key">{pillar}</span>
												<span className="reveal-drawer__bar">
													<span
														className="reveal-drawer__bar-fill"
														style={style}
													/>
												</span>
												<span>{score.toFixed(0)}</span>
											</div>
										);
									},
								)}
							</>
						) : null}
						<div className="reveal-drawer__badges">
							<PillButton
								tone="teal"
								onClick={() => {
									assignToCutPartition(0, {
										level: 2,
										id: selectedSub.id,
										c2Lens: "subsystems",
									});
								}}
							>
								+ S1
							</PillButton>
							<PillButton
								tone="violet"
								onClick={() => {
									assignToCutPartition(1, {
										level: 2,
										id: selectedSub.id,
										c2Lens: "subsystems",
									});
								}}
							>
								+ S2
							</PillButton>
							<PillButton
								tone="amber"
								onClick={() => {
									assignToCutPartition(2, {
										level: 2,
										id: selectedSub.id,
										c2Lens: "subsystems",
									});
								}}
							>
								+ S3
							</PillButton>
						</div>
						<PillButton
							tone="teal"
							onClick={() => {
								toggleExpandC2(selectedSub.id);
							}}
						>
							{t("inspector.toggleExpandC3")}
						</PillButton>
					</div>
				) : selectedDomain !== undefined ? (
					<div className="reveal-drawer__section">
						<span className="reveal-drawer__title">{t("inspector.c1Domain")}</span>
						<span className="reveal-drawer__heading">{selectedDomain.label}</span>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("inspector.strataRange")}</span>
							<span>
								L{selectedDomain.stratum_min} – L{selectedDomain.stratum_max}
							</span>
						</div>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("inspector.files")}</span>
							<span>{selectedDomain.file_count}</span>
						</div>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("inspector.prodSloc")}</span>
							<span>{selectedDomain.prod_sloc.toLocaleString()}</span>
						</div>
						<div className="reveal-drawer__badges">
							<PillButton
								tone="teal"
								onClick={() => {
									assignToCutPartition(0, { level: 1, id: selectedDomain.id });
								}}
							>
								+ S1
							</PillButton>
							<PillButton
								tone="violet"
								onClick={() => {
									assignToCutPartition(1, { level: 1, id: selectedDomain.id });
								}}
							>
								+ S2
							</PillButton>
							<PillButton
								tone="amber"
								onClick={() => {
									assignToCutPartition(2, { level: 1, id: selectedDomain.id });
								}}
							>
								+ S3
							</PillButton>
						</div>
						<PillButton
							tone="teal"
							onClick={() => {
								toggleExpandC1(selectedDomain.id);
							}}
						>
							{t("inspector.toggleExpandC2")}
						</PillButton>
					</div>
				) : salienceResult !== null &&
				  salienceResult.topHits.length > 0 &&
				  meta !== null ? (
					<div className="reveal-drawer__section">
						<span className="reveal-drawer__title">
							<span>{t("inspector.topHits")}</span>
							<span>{salienceResult.topHits.length}</span>
						</span>
						{salienceResult.topHits.slice(0, 14).map((hit) => {
							const rec = meta.files[hit.fileId];
							return (
								<button
									key={hit.fileId}
									type="button"
									className="reveal-tree-row"
									onClick={() => {
										setSelectedNode({ level: 3, id: hit.fileId });
									}}
								>
									<span className="reveal-tree-row__label">
										{rec?.[0].split("/").slice(-2).join("/") ?? hit.fileId}
									</span>
									<span className="reveal-tree-row__count reveal-tree-row__count--hit">
										{hit.salience.toFixed(2)}
									</span>
								</button>
							);
						})}
						<PillButton tone="teal" onClick={isolateHitsToSubgraph}>
							{t("search.isolate")}
						</PillButton>
					</div>
				) : brushedFileIds.size > 0 ? (
					<div className="reveal-drawer__section">
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">
								{t("inspector.brushedFiles")}
							</span>
							<span>{brushedFileIds.size}</span>
						</div>
						<PillButton tone="teal" onClick={isolateHitsToSubgraph}>
							{t("inspector.isolateBrushed")}
						</PillButton>
					</div>
				) : prBlastRadius !== null && meta !== null ? (
					<div className="reveal-drawer__section">
						<span className="reveal-drawer__title">
							<span>{t("prBar.cardTitle")}</span>
							<PillButton onClick={clearPrBlastRadius}>×</PillButton>
						</span>
						{prBlastRadius.tier !== null ? (
							<div className="reveal-drawer__badges">
								<PillBadge
									tone={
										prBlastRadius.tier === "CRITICAL" ||
										prBlastRadius.tier === "HIGH"
											? "red"
											: prBlastRadius.tier === "LOW" ||
												  prBlastRadius.tier === "TRIVIAL"
												? "teal"
												: "amber"
									}
								>
									{prBlastRadius.score !== null
										? `${prBlastRadius.tier} · ${prBlastRadius.score}`
										: prBlastRadius.tier}
								</PillBadge>
							</div>
						) : null}
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("prBar.matchedFiles")}</span>
							<span>{prBlastRadius.matchedFileIds.length}</span>
						</div>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">
								{t("prBar.downstreamCrates")}
							</span>
							<span>{prFrontierResult?.downstreamContainerCount ?? 0}</span>
						</div>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("prBar.revImporters")}</span>
							<span>{prFrontierResult?.reverseImporterCount ?? 0}</span>
						</div>
						<div className="reveal-drawer__kv">
							<span className="reveal-drawer__key">{t("prBar.outboundDeps")}</span>
							<span>{prFrontierResult?.upstreamDepContainerCount ?? 0}</span>
						</div>
						{prBlastRadius.effectiveSeedPaths.slice(0, 12).map((relPath) => (
							<span key={relPath} className="reveal-drawer__subtitle">
								{relPath}
							</span>
						))}
						{prBlastRadius.unmatchedFilePaths.length > 0 ? (
							<div className="reveal-drawer__card">
								<span className="reveal-drawer__key">
									{t("prBar.unmatchedFiles")} (
									{prBlastRadius.unmatchedFilePaths.length})
								</span>
								{prBlastRadius.unmatchedFilePaths.map((missingPath) => (
									<span key={missingPath} className="reveal-drawer__sig">
										{missingPath}
									</span>
								))}
							</div>
						) : null}
					</div>
				) : (
					<span className="reveal-drawer__note">{t("inspector.empty")}</span>
				)}
			</div>

			<div className="reveal-drawer__foot">
				<a
					className="reveal-drawer__foot-link"
					href="https://github.com/f1yn/vera20k-arsenal/tree/main/tools/vera-reveal"
					target="_blank"
					rel="noreferrer"
					title={t("inspector.footerGithub")}
					aria-label={t("inspector.footerGithub")}
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						width="20"
						height="20"
						viewBox="10 10 82 82"
						aria-hidden="true"
					>
						<path
							fill="currentColor"
							fillRule="evenodd"
							d="M49.998 11.963C28.461 11.963 11 29.425 11 50.965c0 17.231 11.172 31.849 26.671 37.003c1.952.361 2.662-.84 2.662-1.877c0-.924-.034-3.375-.051-6.633c-10.849 2.359-13.138-5.229-13.138-5.229c-1.774-4.505-4.331-5.703-4.331-5.703c-3.541-2.418.269-2.371.269-2.371c3.914.277 5.974 4.018 5.974 4.018c3.478 5.96 9.129 4.235 11.35 3.243c.353-2.525 1.363-4.24 2.476-5.217c-8.659-.984-17.763-4.33-17.763-19.274c0-4.259 1.519-7.741 4.013-10.468c-.399-.982-1.74-4.947.383-10.319c0 0 3.274-1.048 10.726 4.001c3.109-.869 6.446-1.303 9.763-1.316c3.312.014 6.65.447 9.763 1.316c7.447-5.049 10.716-4.001 10.716-4.001c2.128 5.372.788 9.337.388 10.319c2.5 2.727 4.008 6.209 4.008 10.468c0 14.979-9.117 18.279-17.805 19.241c1.398 1.205 2.646 3.59 2.646 7.229c0 5.211-.047 9.416-.047 10.695c0 1.045.701 2.26 2.681 1.873C77.836 82.798 89 68.191 89 50.965c0-21.54-17.461-39.002-39.002-39.002"
							clipRule="evenodd"
						/>
					</svg>
				</a>
			</div>
		</aside>
	);
}
