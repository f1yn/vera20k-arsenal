"use client";

/**
 * Generalized single- and multi-subsystem Cut-Plane Workbench (Phase 5 Task 1).
 */

import { useMemo, type ReactNode } from "react";

import { readSymbolRecord } from "../../../engine/veratop-reader";
import { useI18n } from "../../../i18n/use-i18n";
import { useRevealStore } from "../../state/reveal-store";
import { PillButton } from "../Pill/Pill";

import "./CutPlanePanel.scss";

const PARTITION_MODS = [
	"",
	"reveal-cutplane__partition--p2",
	"reveal-cutplane__partition--p3",
	"reveal-cutplane__partition--p4",
] as const;

function nodeRefLabel(
	ref: { readonly level: number; readonly id: number; readonly c2Lens?: "crates" | "subsystems" },
	meta: NonNullable<ReturnType<typeof useRevealStore>["meta"]>,
	defaultLens: "crates" | "subsystems",
): string {
	if (ref.level === 1) {
		return meta.domains[ref.id]?.label ?? `C1:${ref.id}`;
	}
	if (ref.level === 2) {
		const lens = ref.c2Lens ?? defaultLens;
		return lens === "crates"
			? (meta.crates[ref.id]?.package ?? `crate:${ref.id}`)
			: (meta.subsystems[ref.id]?.name ?? `sub:${ref.id}`);
	}
	if (ref.level === 3) {
		const p = meta.files[ref.id]?.[0] ?? `file:${ref.id}`;
		return p.split("/").slice(-2).join("/");
	}
	return `sym:${ref.id}`;
}

/**
 * Render the multi-subsystem Cut-Plane Workbench inside the Right Inspector Drawer.
 *
 * @returns CutPlanePanel element.
 */
export function CutPlanePanel(): ReactNode {
	const { t } = useI18n();
	const {
		meta,
		parsedGraph,
		c2Lens,
		cutPartitions,
		prunedSymbolIds,
		cutPlaneResult,
		addCutPartition,
		removeCutPartition,
		removeCutNode,
		clearCutPlane,
		togglePrunedSymbol,
	} = useRevealStore();

	const prunedSet = useMemo(() => new Set(prunedSymbolIds), [prunedSymbolIds]);

	if (meta === null || parsedGraph === null) {
		return <span className="reveal-cutplane__note">{t("cutplane.loading")}</span>;
	}

	const sw = cutPlaneResult?.surfaceWidth;
	const showMatrix = cutPlaneResult !== null && cutPlaneResult.partitionCount >= 2;
	const labels = [t("cutplane.extLabel"), ...cutPartitions.map((p, i) => p.label ?? `S${i + 1}`)];

	return (
		<div className="reveal-cutplane">
			<div className="reveal-cutplane__section">
				<span className="reveal-cutplane__title">
					<span>{t("cutplane.partitions", { count: cutPartitions.length })}</span>
					<div className="reveal-cutplane__actions">
						<PillButton tone="teal" onClick={addCutPartition}>
							+ S{cutPartitions.length + 1}
						</PillButton>
						{cutPartitions.length > 0 ? (
							<PillButton onClick={clearCutPlane}>{t("cutplane.clear")}</PillButton>
						) : null}
					</div>
				</span>

				{cutPartitions.length === 0 ? (
					<span className="reveal-cutplane__note">
						{t("cutplane.emptyBefore")}
						<strong>+ S1</strong> / <strong>+ S2</strong>
						{t("cutplane.emptyAfter")}
					</span>
				) : (
					cutPartitions.map((partition, pIdx) => {
						const mod = PARTITION_MODS[pIdx % PARTITION_MODS.length] ?? "";
						return (
							<div key={pIdx} className={`reveal-cutplane__partition ${mod}`}>
								<span className="reveal-cutplane__title">
									<span>{partition.label ?? `S${pIdx + 1}`}</span>
									<PillButton
										onClick={() => {
											removeCutPartition(pIdx);
										}}
									>
										×
									</PillButton>
								</span>
								{partition.nodeIds.length === 0 ? (
									<span className="reveal-cutplane__subtitle">
										{t("cutplane.emptyPartition", { index: pIdx + 1 })}
									</span>
								) : (
									<div className="reveal-cutplane__actions">
										{partition.nodeIds.map((ref) => (
											<PillButton
												key={`${ref.level}:${ref.c2Lens ?? ""}:${ref.id}`}
												onClick={() => {
													removeCutNode(pIdx, ref);
												}}
												title={t("cutplane.removeNodeTitle")}
											>
												{nodeRefLabel(ref, meta, c2Lens)} ×
											</PillButton>
										))}
									</div>
								)}
							</div>
						);
					})
				)}
			</div>

			{cutPlaneResult !== null && sw !== undefined ? (
				<>
					<div className="reveal-cutplane__section">
						<span className="reveal-cutplane__title">{t("cutplane.surfaceWidth")}</span>
						<div className="reveal-cutplane__kpis">
							<div className="reveal-cutplane__kpi reveal-cutplane__kpi--teal">
								<span className="reveal-cutplane__kpi-val">
									{sw.ingressFiles} / {sw.ingressSymbols}
								</span>
								<span className="reveal-cutplane__kpi-label">
									{t("cutplane.ingressLabel")}
								</span>
							</div>
							<div className="reveal-cutplane__kpi">
								<span className="reveal-cutplane__kpi-val">
									{sw.egressCrates} / {sw.egressSymbols}
								</span>
								<span className="reveal-cutplane__kpi-label">
									{t("cutplane.egressLabel")}
								</span>
							</div>
							<div className="reveal-cutplane__kpi reveal-cutplane__kpi--amber">
								<span className="reveal-cutplane__kpi-val">
									{sw.simMutEntryPoints}
								</span>
								<span className="reveal-cutplane__kpi-label">
									{t("cutplane.simMutLabel")}
								</span>
							</div>
							<div
								className={`reveal-cutplane__kpi ${sw.layerViolations > 0 ? "reveal-cutplane__kpi--red" : ""}`}
							>
								<span className="reveal-cutplane__kpi-val">
									{sw.layerViolations} / {sw.layerPinDebt}
								</span>
								<span className="reveal-cutplane__kpi-label">
									{t("cutplane.violPinsLabel")}
								</span>
							</div>
						</div>
						{prunedSymbolIds.length > 0 ? (
							<>
								<div className="reveal-cutplane__kv">
									<span className="reveal-cutplane__key">
										{t("cutplane.virtualPruning")}
									</span>
									<span>
										{t("cutplane.severedSummary", {
											pct: sw.virtualReductionPct.toFixed(1),
											count: cutPlaneResult.severedEdgeCount,
										})}
									</span>
								</div>
								<div className="reveal-cutplane__actions">
									{prunedSymbolIds.map((symId) => (
										<PillButton
											key={symId}
											tone="violet"
											onClick={() => {
												togglePrunedSymbol(symId);
											}}
											title={t("cutplane.restoreSymbolTitle")}
										>
											{readSymbolRecord(parsedGraph, symId).name} ×
										</PillButton>
									))}
								</div>
							</>
						) : null}
					</div>

					<div className="reveal-cutplane__section">
						<span className="reveal-cutplane__title">{t("cutplane.egressClass")}</span>
						<div className="reveal-cutplane__kv">
							<span className="reveal-cutplane__key">
								{t("cutplane.foundationVocab")}
							</span>
							<span>
								{t("cutplane.edgesSyms", {
									edges: cutPlaneResult.egress.foundationFileCrossings,
									syms: cutPlaneResult.egress.foundationSymbols,
								})}
							</span>
						</div>
						<div className="reveal-cutplane__kv">
							<span className="reveal-cutplane__key">
								{t("cutplane.statefulCoupling")}
							</span>
							<span>
								{t("cutplane.edgesSyms", {
									edges: cutPlaneResult.egress.statefulFileCrossings,
									syms: cutPlaneResult.egress.statefulSymbols,
								})}
							</span>
						</div>
					</div>

					{showMatrix ? (
						<div className="reveal-cutplane__section">
							<span className="reveal-cutplane__title">
								{t("cutplane.matrixTitle")}
							</span>
							<table className="reveal-cutplane__matrix">
								<thead>
									<tr>
										<th className="reveal-cutplane__cell reveal-cutplane__cell--head">
											→
										</th>
										{labels.map((lbl) => (
											<th
												key={lbl}
												className="reveal-cutplane__cell reveal-cutplane__cell--head"
											>
												{lbl}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{cutPlaneResult.matrix.map((row, rIdx) => (
										<tr key={rIdx}>
											<th className="reveal-cutplane__cell reveal-cutplane__cell--head">
												{labels[rIdx] ?? rIdx}
											</th>
											{row.map((cell, cIdx) => {
												const mod =
													rIdx === cIdx
														? ""
														: cell.violationCount > 0
															? "reveal-cutplane__cell--viol"
															: cell.simMutCount > 0
																? "reveal-cutplane__cell--hot"
																: cell.fileCrossings > 0
																	? "reveal-cutplane__cell--active"
																	: "";
												return (
													<td
														key={cIdx}
														className={`reveal-cutplane__cell ${mod}`}
													>
														{rIdx === cIdx
															? "—"
															: cell.fileCrossings > 0
																? `${cell.fileCrossings}/${cell.uniquePubSymbols}`
																: "0"}
													</td>
												);
											})}
										</tr>
									))}
								</tbody>
							</table>
						</div>
					) : null}

					<div className="reveal-cutplane__section">
						<span className="reveal-cutplane__title">
							<span>{t("cutplane.leakTitle")}</span>
							<span>{cutPlaneResult.leakRanking.length}</span>
						</span>
						{cutPlaneResult.leakRanking.slice(0, 16).map((item) => {
							const sym = readSymbolRecord(parsedGraph, item.symbolId);
							const pruned = prunedSet.has(item.symbolId);
							return (
								<label
									key={item.symbolId}
									className={`reveal-cutplane__leak ${pruned ? "reveal-cutplane__leak--pruned" : ""}`}
								>
									<input
										type="checkbox"
										checked={pruned}
										onChange={() => {
											togglePrunedSymbol(item.symbolId);
										}}
									/>
									<span className="reveal-cutplane__leak-body">
										<span className="reveal-cutplane__leak-name">
											{sym.name}
										</span>
										<span className="reveal-cutplane__subtitle">
											{t("cutplane.callerStats", {
												count: item.externalCallerFiles,
												weight: item.leakWeight.toFixed(1),
											})}
											{item.simMut ? " · &mut Sim" : ""}
											{item.layerViolation ? " · VIOL" : ""}
											{item.layerPin ? " · PIN" : ""}
										</span>
									</span>
								</label>
							);
						})}
					</div>
				</>
			) : null}
		</div>
	);
}
