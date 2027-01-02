"use client";

/**
 * Collapsible left topography rail showing C1->C2->C3 hierarchy, salience meters, and index stats.
 */

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";

import { useI18n } from "../../../i18n/use-i18n";
import { NodeGuardFlags } from "../../../shared/contracts";
import { useRevealStore } from "../../state/reveal-store";
import { PillButton } from "../Pill/Pill";
import { SearchBar } from "../SearchBar/SearchBar";

import "./TopographyRail.scss";

const MAX_VISIBLE_C3_PER_CONTAINER = 40;

function formatRelativeCommitTime(
	iso: string,
	locale: string,
): { readonly relative: string; readonly exact: string } | null {
	const ms = Date.parse(iso);
	if (Number.isNaN(ms)) {
		return null;
	}
	const diffSec = Math.round((ms - Date.now()) / 1000);
	const absSec = Math.abs(diffSec);
	const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
	let relative: string;
	if (absSec < 60) {
		relative = rtf.format(diffSec, "second");
	} else if (absSec < 3600) {
		relative = rtf.format(Math.round(diffSec / 60), "minute");
	} else if (absSec < 86_400) {
		relative = rtf.format(Math.round(diffSec / 3600), "hour");
	} else if (absSec < 2_592_000) {
		relative = rtf.format(Math.round(diffSec / 86_400), "day");
	} else if (absSec < 31_536_000) {
		relative = rtf.format(Math.round(diffSec / 2_592_000), "month");
	} else {
		relative = rtf.format(Math.round(diffSec / 31_536_000), "year");
	}
	const exact = new Date(ms).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	});
	return { relative, exact };
}

/**
 * Render the Left Topography Rail.
 *
 * @returns TopographyRail aside element.
 */
export function TopographyRail(): ReactNode {
	const { t, locale } = useI18n();
	const {
		manifest,
		meta,
		c2Lens,
		frontier,
		salienceResult,
		selectedNode,
		unwrapFacades,
		includeTests,
		guardFilterMask,
		fps,
		railCollapsed,
		toggleExpandC1,
		toggleExpandC2,
		applyPreset,
		setSelectedNode,
		assignToCutPartition,
		toggleUnwrapFacades,
		toggleIncludeTests,
		setGuardFilterMask,
	} = useRevealStore();
	const [commitTime, setCommitTime] = useState<{
		readonly relative: string;
		readonly exact: string;
	} | null>(null);
	const generatedUtc = meta?.meta.generated_utc ?? null;

	useEffect(() => {
		if (generatedUtc === null) {
			return;
		}
		const update = (): void => {
			setCommitTime(formatRelativeCommitTime(generatedUtc, locale));
		};
		queueMicrotask(update);
		const timer = window.setInterval(update, 60_000);
		return () => {
			window.clearInterval(timer);
		};
	}, [generatedUtc, locale]);

	const childrenByDomain = useMemo(() => {
		const map = new Map<
			number,
			{ readonly id: number; readonly label: string; readonly count: number }[]
		>();
		if (meta === null) {
			return map;
		}
		if (c2Lens === "crates") {
			for (const crate of meta.crates) {
				const list = map.get(crate.domain_id) ?? [];
				list.push({ id: crate.id, label: crate.package, count: crate.files });
				map.set(crate.domain_id, list);
			}
		} else {
			for (const sub of meta.subsystems) {
				const list = map.get(sub.domain_id) ?? [];
				list.push({ id: sub.id, label: sub.name, count: sub.files });
				map.set(sub.domain_id, list);
			}
		}
		for (const list of map.values()) {
			list.sort((a, b) => b.count - a.count || a.id - b.id);
		}
		return map;
	}, [meta, c2Lens]);

	const filesByContainer = useMemo(() => {
		const map = new Map<
			number,
			{ readonly id: number; readonly label: string; readonly sloc: number }[]
		>();
		if (meta === null) {
			return map;
		}
		const limit = includeTests ? meta.files.length : meta.meta.prod_file_count;
		for (let fileId = 0; fileId < limit; fileId += 1) {
			const rec = meta.files[fileId];
			if (rec === undefined) {
				continue;
			}
			const cid = c2Lens === "crates" ? rec[1] : rec[2];
			if (!frontier.expandedC2.includes(cid)) {
				continue;
			}
			const list = map.get(cid) ?? [];
			const parts = rec[0].split("/");
			const shortName = parts[parts.length - 1] ?? rec[0];
			list.push({ id: fileId, label: shortName, sloc: rec[5] });
			map.set(cid, list);
		}
		for (const list of map.values()) {
			list.sort((a, b) => b.sloc - a.sloc || a.id - b.id);
		}
		return map;
	}, [meta, c2Lens, frontier.expandedC2, includeTests]);

	if (railCollapsed) {
		return <aside className="reveal-rail reveal-rail--collapsed" aria-hidden="true" />;
	}

	const containerSal = salienceResult?.containerSalience;
	const fileSal = salienceResult?.salience;

	const toggleGuardBit = (bit: number): void => {
		setGuardFilterMask(
			(guardFilterMask & bit) !== 0 ? guardFilterMask & ~bit : guardFilterMask | bit,
		);
	};

	const fullSha = manifest?.commit_sha ?? "";
	const shortSha = fullSha !== "" ? fullSha.slice(0, 8) : "--------";
	const commitTreeUrl = /^[0-9a-f]{7,40}$/i.test(fullSha)
		? `https://github.com/YuriPlanet/vera20k/tree/${fullSha}`
		: null;
	const crateCount = meta?.meta.crate_count ?? 0;
	const fileCount = includeTests
		? (meta?.meta.total_file_count ?? 0)
		: (meta?.meta.prod_file_count ?? 0);
	const edgeCount = meta?.meta.edge_count ?? 0;
	const isC1 = frontier.expandedC1.length === 0 && frontier.expandedC2.length === 0;

	return (
		<aside className="reveal-rail">
			<div className="reveal-rail__compact-nav">
				<div className="reveal-rail__presets">
					<PillButton
						tone={isC1 ? "active" : "neutral"}
						onClick={() => {
							applyPreset("c1");
						}}
					>
						{t("preset.c1")}
					</PillButton>
					<PillButton
						tone={!isC1 && c2Lens === "crates" ? "active" : "neutral"}
						onClick={() => {
							applyPreset("c2-crates");
						}}
					>
						{t("preset.c2Crates")}
					</PillButton>
					<PillButton
						tone={!isC1 && c2Lens === "subsystems" ? "active" : "neutral"}
						onClick={() => {
							applyPreset("c2-subsystems");
						}}
					>
						{t("preset.c2Subs")}
					</PillButton>
				</div>
				<SearchBar compact />
			</div>

			<div className="reveal-rail__head">
				<span>{c2Lens === "crates" ? t("rail.titleCrates") : t("rail.titleSubs")}</span>
				<span>{meta?.meta.domain_count ?? 0} C1</span>
			</div>

			<div className="reveal-rail__controls">
				<PillButton
					tone={unwrapFacades ? "violet" : "neutral"}
					onClick={toggleUnwrapFacades}
				>
					{t("rail.unwrap")}
				</PillButton>
				<PillButton tone={includeTests ? "active" : "neutral"} onClick={toggleIncludeTests}>
					{t("rail.tests")}
				</PillButton>
				<PillButton
					tone={
						(guardFilterMask & NodeGuardFlags.TAKES_SIM_MUT) !== 0 ? "amber" : "neutral"
					}
					onClick={() => {
						toggleGuardBit(NodeGuardFlags.TAKES_SIM_MUT);
					}}
				>
					&amp;mut Sim
				</PillButton>
				<PillButton
					tone={
						(guardFilterMask & NodeGuardFlags.IS_MONOLITH) !== 0 ? "amber" : "neutral"
					}
					onClick={() => {
						toggleGuardBit(NodeGuardFlags.IS_MONOLITH);
					}}
				>
					{t("rail.monolith")}
				</PillButton>
				<PillButton
					tone={
						(guardFilterMask & NodeGuardFlags.HAS_LAYER_PIN_DEBT) !== 0
							? "red"
							: "neutral"
					}
					onClick={() => {
						toggleGuardBit(NodeGuardFlags.HAS_LAYER_PIN_DEBT);
					}}
				>
					{t("rail.pins")}
				</PillButton>
				<PillButton
					tone={
						(guardFilterMask & NodeGuardFlags.IS_HOT_PARALLEL_ECS) !== 0
							? "teal"
							: "neutral"
					}
					onClick={() => {
						toggleGuardBit(NodeGuardFlags.IS_HOT_PARALLEL_ECS);
					}}
				>
					{t("rail.ecsHot")}
				</PillButton>
				{selectedNode !== null ? (
					<>
						<PillButton
							tone="teal"
							onClick={() => {
								assignToCutPartition(0, selectedNode);
							}}
						>
							+S1
						</PillButton>
						<PillButton
							tone="violet"
							onClick={() => {
								assignToCutPartition(1, selectedNode);
							}}
						>
							+S2
						</PillButton>
					</>
				) : null}
			</div>

			<div className="reveal-rail__tree">
				{meta?.domains.map((domain) => {
					const isDomOpen = frontier.expandedC1.includes(domain.id);
					const domStats = containerSal?.get(`c1:${domain.id}`);
					const domMeterStyle = {
						"--row-meter-scale": domStats?.maxSalience ?? 0,
					} as CSSProperties;
					const domSelected = selectedNode?.level === 1 && selectedNode.id === domain.id;
					const children = childrenByDomain.get(domain.id) ?? [];

					return (
						<div key={domain.id}>
							<button
								type="button"
								className={`reveal-tree-row reveal-tree-row--c1 ${domSelected ? "reveal-tree-row--selected" : ""}`}
								onClick={() => {
									toggleExpandC1(domain.id);
									setSelectedNode({ level: 1, id: domain.id });
								}}
							>
								<span>{isDomOpen ? "▾" : "▸"}</span>
								<span className="reveal-tree-row__label">{domain.label}</span>
								{domStats !== undefined ? (
									<>
										<span className="reveal-tree-row__meter">
											<span
												className="reveal-tree-row__meter-fill"
												style={domMeterStyle}
											/>
										</span>
										<span className="reveal-tree-row__count reveal-tree-row__count--hit">
											{domStats.hits}
										</span>
									</>
								) : (
									<span className="reveal-tree-row__count">
										{domain.file_count}
									</span>
								)}
							</button>

							{isDomOpen
								? children.map((child) => {
										const isChildOpen = frontier.expandedC2.includes(child.id);
										const c2Stats = containerSal?.get(
											`c2:${c2Lens}:${child.id}`,
										);
										const c2MeterStyle = {
											"--row-meter-scale": c2Stats?.maxSalience ?? 0,
										} as CSSProperties;
										const c2Selected =
											selectedNode?.level === 2 &&
											selectedNode.id === child.id;
										const files = isChildOpen
											? (filesByContainer.get(child.id) ?? []).slice(
													0,
													MAX_VISIBLE_C3_PER_CONTAINER,
												)
											: [];

										return (
											<div key={child.id}>
												<button
													type="button"
													className={`reveal-tree-row reveal-tree-row--c2 ${c2Selected ? "reveal-tree-row--selected" : ""}`}
													onClick={() => {
														toggleExpandC2(child.id);
														setSelectedNode({
															level: 2,
															id: child.id,
															c2Lens,
														});
													}}
												>
													<span>{isChildOpen ? "▾" : "▸"}</span>
													<span className="reveal-tree-row__label">
														{child.label}
													</span>
													{c2Stats !== undefined ? (
														<>
															<span className="reveal-tree-row__meter">
																<span
																	className="reveal-tree-row__meter-fill"
																	style={c2MeterStyle}
																/>
															</span>
															<span className="reveal-tree-row__count reveal-tree-row__count--hit">
																{c2Stats.hits}
															</span>
														</>
													) : (
														<span className="reveal-tree-row__count">
															{child.count}
														</span>
													)}
												</button>

												{isChildOpen
													? files.map((file) => {
															const fSal =
																fileSal !== undefined
																	? (fileSal[file.id] ?? 0)
																	: 0;
															const fSelected =
																selectedNode?.level === 3 &&
																selectedNode.id === file.id;
															return (
																<button
																	key={file.id}
																	type="button"
																	className={`reveal-tree-row reveal-tree-row--c3 ${fSelected ? "reveal-tree-row--selected" : ""}`}
																	onClick={() => {
																		setSelectedNode({
																			level: 3,
																			id: file.id,
																		});
																	}}
																>
																	<span className="reveal-tree-row__label">
																		{file.label}
																	</span>
																	<span
																		className={`reveal-tree-row__count ${fSal > 0 ? "reveal-tree-row__count--hit" : ""}`}
																	>
																		{fSal > 0
																			? fSal.toFixed(2)
																			: file.sloc}
																	</span>
																</button>
															);
														})
													: null}
											</div>
										);
									})
								: null}
						</div>
					);
				})}
			</div>

			<div className="reveal-rail__stats" aria-label={t("stats.ariaLabel")}>
				<div className="reveal-rail__stats-row">
					<span className="reveal-rail__stats-key">{t("stats.commit")}</span>
					<span
						className="reveal-rail__stats-commit"
						title={commitTime !== null ? commitTime.exact : undefined}
					>
						{commitTreeUrl !== null ? (
							<a
								className="reveal-rail__stats-link"
								href={commitTreeUrl}
								target="_blank"
								rel="noopener noreferrer"
							>
								{shortSha}
							</a>
						) : (
							<span className="reveal-rail__stats-val reveal-rail__stats-val--strong">
								{shortSha}
							</span>
						)}
						{commitTime !== null ? (
							<span className="reveal-rail__stats-time">{commitTime.relative}</span>
						) : null}
					</span>
				</div>
				<div className="reveal-rail__stats-grid">
					<span className="reveal-rail__stats-cell">
						<span className="reveal-rail__stats-key">{t("stats.crates")}</span>
						<span className="reveal-rail__stats-val">{crateCount}</span>
					</span>
					<span className="reveal-rail__stats-cell">
						<span className="reveal-rail__stats-key">{t("stats.files")}</span>
						<span className="reveal-rail__stats-val">{fileCount.toLocaleString()}</span>
					</span>
					<span className="reveal-rail__stats-cell">
						<span className="reveal-rail__stats-key">{t("stats.edges")}</span>
						<span className="reveal-rail__stats-val">{edgeCount.toLocaleString()}</span>
					</span>
					<span className="reveal-rail__stats-cell">
						<span className="reveal-rail__stats-key">{t("stats.fps")}</span>
						<span
							className={`reveal-rail__stats-val ${fps >= 55 ? "reveal-rail__stats-val--fps" : "reveal-rail__stats-val--warn"}`}
						>
							{Math.round(fps)}
						</span>
					</span>
				</div>
			</div>
		</aside>
	);
}
