"use client";

/**
 * View B interactive ELK.js compound HLD subgraph canvas host.
 */

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

import type { ProjectedGraph } from "../../../engine/projection";
import { exportSubgraphToMermaid } from "../../../export/mermaid-exporter";
import { exportSubgraphToSvg } from "../../../export/svg-exporter";
import { panCamera, zoomAtCursor, zoomAtScreenPoint } from "../../../render/camera";
import {
	createElkSubgraphCanvasRenderer,
	type ElkSubgraphCanvasRenderer,
	type SubgraphHit,
} from "../../../render/elk-canvas";
import type {
	ElkEdgeRouting,
	ElkLayoutAlgorithm,
	ElkLayoutDensity,
	VirtualGroupMode,
} from "../../../shared/contracts";
import type { LaidOutSubgraph } from "../../../worker/elk-layout";
import { useI18n } from "../../../i18n/use-i18n";
import { useRevealStore } from "../../state/reveal-store";
import { PillButton } from "../Pill/Pill";

import "./SubgraphCanvas.scss";

interface DragState {
	readonly startX: number;
	readonly startY: number;
	lastX: number;
	lastY: number;
	moved: boolean;
}

function hashFrontierKey(
	frontier: {
		readonly c2Lens: string;
		readonly expandedC1: readonly number[];
		readonly expandedC2: readonly number[];
		readonly isolatedNodeIds?: readonly { readonly level: number; readonly id: number }[];
		readonly hopRadius?: { readonly up: number; readonly down: number };
		readonly includeTests: boolean;
	},
	unwrapFacades: boolean,
	guardFilterMask: number,
): string {
	const c1 = [...frontier.expandedC1].toSorted((a, b) => a - b).join(",");
	const c2 = [...frontier.expandedC2].toSorted((a, b) => a - b).join(",");
	const iso = (frontier.isolatedNodeIds ?? [])
		.map((n) => `${n.level}:${n.id}`)
		.toSorted()
		.join(",");
	const hop = frontier.hopRadius ? `${frontier.hopRadius.up}-${frontier.hopRadius.down}` : "none";
	return `${frontier.c2Lens}|c1:${c1}|c2:${c2}|iso:${iso}|hop:${hop}|t:${frontier.includeTests ? 1 : 0}|u:${unwrapFacades ? 1 : 0}|g:${guardFilterMask}`;
}

/**
 * Render View B — Off-thread ELK.js compound HLD subgraph canvas stage.
 *
 * @returns SubgraphCanvas stage element.
 */
export function SubgraphCanvas(): ReactNode {
	const { t } = useI18n();
	const {
		status,
		meta,
		workerClient,
		theme,
		frontier,
		c2Lens,
		unwrapFacades,
		guardFilterMask,
		salienceResult,
		searchQuery,
		selectedNode,
		selectedEdge,
		selectedPort,
		cutPartitions,
		prunedSymbolIds,
		prBlastRadius,
		prSliceScope,
		prFrontierResult,
		diffOverlayResult,
		layoutConfig,
		urlHydrated,
		urlDriftNotice,
		dismissUrlDriftNotice,
		setSearchQuery,
		setLayoutConfig,
		toggleExpandC1,
		toggleExpandC2,
		setSelectedNode,
		setSelectedEdge,
		setSelectedPort,
		setPrSliceScope,
		clearPrBlastRadius,
		clearIsolation,
		setFps,
	} = useRevealStore();

	const stageRef = useRef<HTMLDivElement | null>(null);
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const rendererRef = useRef<ElkSubgraphCanvasRenderer | null>(null);
	const dragRef = useRef<DragState | null>(null);
	const lastTapRef = useRef<{
		readonly time: number;
		readonly x: number;
		readonly y: number;
		readonly level: 1 | 2;
		readonly id: number;
	} | null>(null);
	const hasFitRef = useRef(false);
	const lastLayoutHashRef = useRef("");

	const [layout, setLayout] = useState<LaidOutSubgraph | null>(null);
	const [projected, setProjected] = useState<ProjectedGraph | null>(null);
	const [layoutLoading, setLayoutLoading] = useState(false);
	const [layoutError, setLayoutError] = useState<string | null>(null);
	const [hovered, setHovered] = useState<SubgraphHit | null>(null);
	const [mermaidCopied, setMermaidCopied] = useState(false);

	const { algorithm, groupMode, direction, density, routing, showC4Ports } = layoutConfig;
	const edgeRouting: ElkEdgeRouting = routing === "polyline" ? "POLYLINE" : "ORTHOGONAL";
	const radialSeedKey =
		algorithm === "radial" && prBlastRadius?.effectiveSeedFileIds[0] !== undefined
			? `c3:${prBlastRadius.effectiveSeedFileIds[0]}`
			: undefined;
	const activeCutPartitions = groupMode === "cutplane" ? cutPartitions : undefined;
	const cutPartitionsKey =
		activeCutPartitions !== undefined && activeCutPartitions.length > 0
			? activeCutPartitions
					.map((p) => p.nodeIds.map((n) => `${n.level}:${n.id}`).join(","))
					.join("|")
			: "";

	useEffect(() => {
		const stage = stageRef.current;
		const canvas = canvasRef.current;
		if (stage === null || canvas === null) {
			return;
		}
		let renderer: ElkSubgraphCanvasRenderer;
		try {
			renderer = createElkSubgraphCanvasRenderer(canvas);
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Canvas unavailable";
			queueMicrotask(() => {
				setLayoutError(msg);
			});
			return;
		}
		rendererRef.current = renderer;
		const rect = stage.getBoundingClientRect();
		renderer.resize(rect.width, rect.height);

		const observer = new ResizeObserver((entries) => {
			const entry = entries[0];
			if (entry !== undefined) {
				renderer.resize(entry.contentRect.width, entry.contentRect.height);
			}
		});
		observer.observe(stage);

		const onWheel = (event: WheelEvent): void => {
			event.preventDefault();
			const bounds = stage.getBoundingClientRect();
			renderer.setCamera(
				zoomAtCursor(
					renderer.getCamera(),
					event.deltaY,
					event.clientX - bounds.left,
					event.clientY - bounds.top,
				),
			);
			const ms = renderer.lastFrameMs;
			if (ms > 0) {
				setFps(Math.min(120, 1000 / Math.max(ms, 8.3)));
			}
		};
		stage.addEventListener("wheel", onWheel, { passive: false });

		return () => {
			stage.removeEventListener("wheel", onWheel);
			observer.disconnect();
			renderer.destroy();
			rendererRef.current = null;
		};
	}, [setFps]);

	useEffect(() => {
		const renderer = rendererRef.current;
		if (renderer === null) {
			return;
		}
		renderer.setTheme(theme);
	}, [theme]);

	useEffect(() => {
		if (status !== "ready" || !urlHydrated || workerClient === null || meta === null) {
			return;
		}
		let cancelled = false;
		const pHash = hashFrontierKey(frontier, unwrapFacades, guardFilterMask);
		const fitKey = `${pHash}|alg:${algorithm}|grp:${groupMode}|dir:${direction}|den:${density}|rt:${edgeRouting}|cp:${cutPartitionsKey}`;
		queueMicrotask(() => {
			if (!cancelled) {
				setLayoutLoading(true);
				setLayoutError(null);
			}
		});
		void workerClient
			.projectFrontier(frontier, {
				unwrapFacades,
				minEdgeWeight: 1,
				...(guardFilterMask !== 0 ? { guardFilterMask } : {}),
			})
			.then(async (nextProjected) => {
				const nextLayout = await workerClient.layoutElk(pHash, direction, showC4Ports, {
					algorithm,
					groupMode,
					density,
					edgeRouting,
					...(activeCutPartitions !== undefined && activeCutPartitions.length > 0
						? { cutPartitions: activeCutPartitions }
						: {}),
					...(radialSeedKey !== undefined ? { radialCenterKey: radialSeedKey } : {}),
				});
				return { nextProjected, nextLayout };
			})
			.then(({ nextProjected, nextLayout }) => {
				if (cancelled) {
					return;
				}
				setProjected(nextProjected);
				setLayout(nextLayout);
				setLayoutLoading(false);
				const renderer = rendererRef.current;
				if (renderer !== null) {
					renderer.setLayout(nextLayout, meta);
					if (!hasFitRef.current || lastLayoutHashRef.current !== fitKey) {
						renderer.fitLayout(44);
						hasFitRef.current = true;
						lastLayoutHashRef.current = fitKey;
					}
				}
			})
			.catch((err: unknown) => {
				if (cancelled) {
					return;
				}
				setLayoutLoading(false);
				setLayoutError(
					err instanceof Error
						? err.message
						: typeof err === "object" &&
							  err !== null &&
							  "message" in err &&
							  typeof (err as { message?: unknown }).message === "string"
							? (err as { message: string }).message
							: "ELK layout failed",
				);
			});
		return () => {
			cancelled = true;
		};
	}, [
		status,
		urlHydrated,
		workerClient,
		meta,
		frontier,
		unwrapFacades,
		guardFilterMask,
		direction,
		showC4Ports,
		algorithm,
		groupMode,
		density,
		edgeRouting,
		activeCutPartitions,
		cutPartitionsKey,
		radialSeedKey,
	]);

	useEffect(() => {
		const renderer = rendererRef.current;
		if (renderer === null) {
			return;
		}
		const selectedNodeKey =
			selectedNode === null
				? null
				: selectedNode.level === 1
					? `c1:${selectedNode.id}`
					: selectedNode.level === 2
						? `c2:${selectedNode.c2Lens ?? c2Lens}:${selectedNode.id}`
						: selectedNode.level === 3
							? `c3:${selectedNode.id}`
							: null;
		const cutPartitionByNodeKey = new Map<string, number>();
		for (let pIdx = 0; pIdx < cutPartitions.length; pIdx += 1) {
			const part = cutPartitions[pIdx];
			if (part === undefined) {
				continue;
			}
			for (const ref of part.nodeIds) {
				const key =
					ref.level === 1
						? `c1:${ref.id}`
						: ref.level === 2
							? `c2:${ref.c2Lens ?? c2Lens}:${ref.id}`
							: `c3:${ref.id}`;
				cutPartitionByNodeKey.set(key, pIdx);
			}
		}
		renderer.setHighlight({
			hovered,
			selectedNodeKey,
			selectedEdgeId: selectedEdge?.id ?? null,
			selectedPortId: selectedPort?.id ?? null,
			salience: salienceResult?.salience ?? null,
			hasSearch: searchQuery.trim() !== "" && salienceResult !== null,
			cutPartitionByNodeKey,
			prunedSymbolIds: new Set(prunedSymbolIds),
			...(diffOverlayResult !== null
				? {
						diffFileIds: new Set(diffOverlayResult.nodes.map((node) => node.fileId)),
						diffChangedFileIds: new Set(diffOverlayResult.changedFileIds),
					}
				: {}),
			...(prFrontierResult !== null
				? {
						diffDownstreamContainerKeys: new Set(
							prFrontierResult.downstreamContainerKeys,
						),
						diffUpstreamContainerKeys: new Set(
							prFrontierResult.upstreamDepContainerKeys,
						),
					}
				: {}),
		});
	}, [
		hovered,
		selectedNode,
		selectedEdge,
		selectedPort,
		salienceResult,
		searchQuery,
		c2Lens,
		cutPartitions,
		prunedSymbolIds,
		diffOverlayResult,
		prFrontierResult,
	]);

	const toggleNodeExpand = (level: 1 | 2 | 3, id: number): void => {
		if (level === 1) {
			toggleExpandC1(id);
		} else if (level === 2) {
			toggleExpandC2(id);
		}
	};

	const handlePointerDown = (event: PointerEvent<HTMLDivElement>): void => {
		const stage = stageRef.current;
		if (stage === null) {
			return;
		}
		const bounds = stage.getBoundingClientRect();
		const x = event.clientX - bounds.left;
		const y = event.clientY - bounds.top;
		stage.setPointerCapture(event.pointerId);
		dragRef.current = { startX: x, startY: y, lastX: x, lastY: y, moved: false };
	};

	const handlePointerMove = (event: PointerEvent<HTMLDivElement>): void => {
		const stage = stageRef.current;
		const renderer = rendererRef.current;
		if (stage === null || renderer === null) {
			return;
		}
		const bounds = stage.getBoundingClientRect();
		const x = event.clientX - bounds.left;
		const y = event.clientY - bounds.top;
		const drag = dragRef.current;
		if (drag === null) {
			setHovered(renderer.hitTestScreen(x, y));
			return;
		}
		const dx = x - drag.lastX;
		const dy = y - drag.lastY;
		if (Math.abs(x - drag.startX) > 3 || Math.abs(y - drag.startY) > 3) {
			drag.moved = true;
		}
		drag.lastX = x;
		drag.lastY = y;
		renderer.setCamera(panCamera(renderer.getCamera(), dx, dy));
		const ms = renderer.lastFrameMs;
		if (ms > 0) {
			setFps(Math.min(120, 1000 / Math.max(ms, 8.3)));
		}
	};

	const handlePointerUp = (event: PointerEvent<HTMLDivElement>): void => {
		const stage = stageRef.current;
		const renderer = rendererRef.current;
		const drag = dragRef.current;
		dragRef.current = null;
		if (stage !== null && stage.hasPointerCapture(event.pointerId)) {
			stage.releasePointerCapture(event.pointerId);
		}
		if (renderer === null || drag === null || drag.moved) {
			return;
		}
		const hit = renderer.hitTestScreen(drag.lastX, drag.lastY);
		if (hit === null) {
			lastTapRef.current = null;
			setSelectedNode(null);
			setSelectedEdge(null);
			setSelectedPort(null);
			return;
		}
		if (hit.kind === "toggle") {
			lastTapRef.current = null;
			toggleNodeExpand(hit.node.level, hit.node.id);
			return;
		}
		if (hit.kind === "port") {
			lastTapRef.current = null;
			setSelectedPort(hit.port);
			setSelectedEdge(null);
			setSelectedNode({ level: 3, id: hit.node.id });
			return;
		}
		if (hit.kind === "edge") {
			lastTapRef.current = null;
			setSelectedEdge(hit.edge);
			setSelectedPort(null);
			setSelectedNode(null);
			return;
		}
		if (event.pointerType !== "mouse" && (hit.node.level === 1 || hit.node.level === 2)) {
			const now = performance.now();
			const prev = lastTapRef.current;
			if (
				prev !== null &&
				prev.level === hit.node.level &&
				prev.id === hit.node.id &&
				now - prev.time <= 350 &&
				Math.hypot(drag.lastX - prev.x, drag.lastY - prev.y) <= 28
			) {
				lastTapRef.current = null;
				toggleNodeExpand(hit.node.level, hit.node.id);
				return;
			}
			lastTapRef.current = {
				time: now,
				x: drag.lastX,
				y: drag.lastY,
				level: hit.node.level,
				id: hit.node.id,
			};
		} else {
			lastTapRef.current = null;
		}
		setSelectedEdge(null);
		setSelectedPort(null);
		setSelectedNode({
			level: hit.node.level,
			id: hit.node.id,
			...(hit.node.level === 2 ? { c2Lens } : {}),
		});
	};

	const handleDoubleClick = (event: PointerEvent<HTMLDivElement>): void => {
		const stage = stageRef.current;
		const renderer = rendererRef.current;
		if (stage === null || renderer === null) {
			return;
		}
		const bounds = stage.getBoundingClientRect();
		const hit = renderer.hitTestScreen(event.clientX - bounds.left, event.clientY - bounds.top);
		if (hit !== null && hit.kind === "node" && (hit.node.level === 1 || hit.node.level === 2)) {
			toggleNodeExpand(hit.node.level, hit.node.id);
		}
	};

	const zoomBy = (factor: number): void => {
		const renderer = rendererRef.current;
		if (renderer === null) {
			return;
		}
		const cam = renderer.getCamera();
		renderer.setCamera(
			zoomAtScreenPoint(cam, factor, cam.viewportWidth / 2, cam.viewportHeight / 2),
		);
	};

	const handleCopyMermaid = async (): Promise<void> => {
		if (projected === null || layout === null || meta === null) {
			return;
		}
		try {
			const mermaid = exportSubgraphToMermaid(projected, layout, meta);
			await navigator.clipboard.writeText(mermaid);
			setMermaidCopied(true);
			window.setTimeout(() => {
				setMermaidCopied(false);
			}, 1400);
		} catch {
			// Ignore clipboard failures in headless/restricted contexts.
		}
	};

	const handleDownloadSvg = (): void => {
		if (projected === null || layout === null || meta === null) {
			return;
		}
		const svg = exportSubgraphToSvg(projected, layout, meta);
		const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = `vera-reveal-${meta.meta.commit_sha.slice(0, 8)}-${c2Lens}.svg`;
		anchor.click();
		URL.revokeObjectURL(url);
	};

	const isoCount = frontier.isolatedNodeIds?.length ?? 0;
	const firstMissingTarget = urlDriftNotice?.missingTargets[0] ?? null;
	const driftMessage =
		urlDriftNotice === null
			? null
			: urlDriftNotice.missingTargets.length > 0
				? t("urlDrift.missing", { count: urlDriftNotice.missingTargets.length })
				: t("urlDrift.shaMismatch", { sha: urlDriftNotice.urlSha ?? "" });

	return (
		<div
			ref={stageRef}
			className="reveal-subgraph"
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={handlePointerUp}
			onDoubleClick={handleDoubleClick}
			onPointerLeave={() => {
				if (dragRef.current === null) {
					setHovered(null);
				}
			}}
		>
			<canvas ref={canvasRef} className="reveal-subgraph__canvas" />

			<div className="reveal-subgraph__hud">
				<div
					className="reveal-subgraph__bar"
					onPointerDown={(e) => {
						e.stopPropagation();
					}}
				>
					<div className="reveal-subgraph__group">
						<span className="reveal-subgraph__crumb reveal-subgraph__crumb--strong">
							{c2Lens === "crates"
								? t("subgraph.lensCrates")
								: t("subgraph.lensSubs")}
						</span>
						<span className="reveal-subgraph__crumb">
							{t("subgraph.counts", {
								nodes: layout?.nodeCount ?? 0,
								edges: layout?.edgeCount ?? 0,
							})}
							{showC4Ports && (layout?.portCount ?? 0) > 0
								? t("subgraph.portsCount", { ports: layout?.portCount ?? 0 })
								: ""}
						</span>
						{layout?.truncated ? (
							<span className="reveal-subgraph__crumb reveal-subgraph__crumb--warn">
								{t("subgraph.capped", { count: layout.omittedNodeCount })}
							</span>
						) : null}
						{isoCount > 0 ? (
							<PillButton
								tone="teal"
								onClick={
									prBlastRadius !== null ? clearPrBlastRadius : clearIsolation
								}
							>
								{t("subgraph.isolated", { count: isoCount })}
							</PillButton>
						) : null}
						{prBlastRadius !== null ? (
							<>
								<PillButton
									tone={prSliceScope === "blast" ? "amber" : "neutral"}
									onClick={() => {
										setPrSliceScope("blast");
									}}
								>
									{t("prBar.scopeBlast")}
								</PillButton>
								<PillButton
									tone={prSliceScope === "files" ? "active" : "neutral"}
									onClick={() => {
										setPrSliceScope("files");
									}}
								>
									{t("prBar.scopeFiles")}
								</PillButton>
								{prBlastRadius.unmatchedFilePaths.length > 0 ? (
									<span
										className="reveal-subgraph__crumb reveal-subgraph__crumb--warn"
										title={prBlastRadius.unmatchedFilePaths.join("\n")}
									>
										{t("prBar.unindexed", {
											count: prBlastRadius.unmatchedFilePaths.length,
										})}
									</span>
								) : null}
							</>
						) : null}
					</div>

					<div className="reveal-subgraph__group">
						<select
							id="reveal-layout-algorithm"
							name="layoutAlgorithm"
							className="reveal-subgraph__select"
							aria-label={t("layout.algAria")}
							value={algorithm}
							onChange={(event) => {
								const nextAlg = event.currentTarget.value as ElkLayoutAlgorithm;
								const nextRouting =
									nextAlg === "stress" ||
									nextAlg === "radial" ||
									nextAlg === "force"
										? "polyline"
										: "orthogonal";
								setLayoutConfig({ algorithm: nextAlg, routing: nextRouting });
							}}
						>
							<option value="layered">{t("layout.algLayered")}</option>
							<option value="stress">{t("layout.algStress")}</option>
							<option value="radial">{t("layout.algRadial")}</option>
							<option value="force">{t("layout.algForce")}</option>
							<option value="compact">{t("layout.algCompact")}</option>
						</select>
						<select
							id="reveal-layout-group"
							name="layoutGroup"
							className="reveal-subgraph__select"
							aria-label={t("layout.groupAria")}
							value={groupMode}
							onChange={(event) => {
								setLayoutConfig({
									groupMode: event.currentTarget.value as VirtualGroupMode,
								});
							}}
						>
							<option value="hierarchy">{t("layout.groupHierarchy")}</option>
							<option value="clusters">{t("layout.groupClusters")}</option>
							<option value="cutplane">{t("layout.groupCutplane")}</option>
							<option value="seam">{t("layout.groupSeam")}</option>
						</select>
						<select
							id="reveal-layout-density"
							name="layoutDensity"
							className="reveal-subgraph__select"
							aria-label={t("layout.densityAria")}
							value={density}
							onChange={(event) => {
								setLayoutConfig({
									density: event.currentTarget.value as ElkLayoutDensity,
								});
							}}
						>
							<option value="compact">{t("layout.densityCompact")}</option>
							<option value="standard">{t("layout.densityStandard")}</option>
							<option value="spacious">{t("layout.densitySpacious")}</option>
						</select>
						<PillButton
							tone={routing === "polyline" ? "active" : "neutral"}
							title={t("layout.routingAria")}
							onClick={() => {
								setLayoutConfig({
									routing: routing === "polyline" ? "orthogonal" : "polyline",
								});
							}}
						>
							{routing === "polyline"
								? t("layout.routingPoly")
								: t("layout.routingOrtho")}
						</PillButton>
						<PillButton
							tone={direction === "LR" ? "active" : "neutral"}
							onClick={() => {
								setLayoutConfig({ direction: "LR" });
							}}
						>
							LR
						</PillButton>
						<PillButton
							tone={direction === "TB" ? "active" : "neutral"}
							onClick={() => {
								setLayoutConfig({ direction: "TB" });
							}}
						>
							TB
						</PillButton>
						<PillButton
							tone={showC4Ports ? "violet" : "neutral"}
							onClick={() => {
								setLayoutConfig({ showC4Ports: !showC4Ports });
							}}
						>
							{t("subgraph.c4Ports")}
						</PillButton>
						<PillButton
							disabled={projected === null || meta === null}
							onClick={() => {
								void handleCopyMermaid();
							}}
						>
							{mermaidCopied
								? t("subgraph.copiedMermaid")
								: t("subgraph.copyMermaid")}
						</PillButton>
						<PillButton
							disabled={layout === null || meta === null}
							onClick={handleDownloadSvg}
						>
							{t("subgraph.downloadSvg")}
						</PillButton>
					</div>
				</div>

				{urlDriftNotice !== null && driftMessage !== null ? (
					<div
						className="reveal-subgraph__drift"
						onPointerDown={(event) => {
							event.stopPropagation();
						}}
					>
						<span className="reveal-subgraph__drift-text">{driftMessage}</span>
						{firstMissingTarget !== null ? (
							<PillButton
								tone="amber"
								onClick={() => {
									setSearchQuery(firstMissingTarget.stem);
									dismissUrlDriftNotice();
								}}
							>
								{t("urlDrift.searchPill", { stem: firstMissingTarget.stem })}
							</PillButton>
						) : null}
						{urlDriftNotice.missingTargets.length > 1 ? (
							<span className="reveal-subgraph__drift-text">
								{t("urlDrift.more", {
									count: urlDriftNotice.missingTargets.length - 1,
								})}
							</span>
						) : null}
						<PillButton onClick={dismissUrlDriftNotice} title={t("urlDrift.dismiss")}>
							×
						</PillButton>
					</div>
				) : null}
			</div>

			{(status === "loading" || !urlHydrated || layoutLoading) && layoutError === null ? (
				<div className="reveal-subgraph__banner">{t("subgraph.loading")}</div>
			) : null}
			{layoutError !== null ? (
				<div className="reveal-subgraph__banner reveal-subgraph__banner--error">
					{layoutError}
				</div>
			) : null}

			<div
				className="reveal-subgraph__controls"
				onPointerDown={(e) => {
					e.stopPropagation();
				}}
			>
				<PillButton
					onClick={() => {
						zoomBy(1.35);
					}}
					title={t("canvas.zoomIn")}
				>
					+
				</PillButton>
				<PillButton
					onClick={() => {
						zoomBy(1 / 1.35);
					}}
					title={t("canvas.zoomOut")}
				>
					−
				</PillButton>
				<PillButton
					onClick={() => {
						rendererRef.current?.fitLayout(44);
					}}
					title={t("canvas.fitSubgraph")}
				>
					{t("canvas.fit")}
				</PillButton>
			</div>
		</div>
	);
}
