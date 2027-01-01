"use client";

/**
 * Interactive WebGL2 Macro Stratified Topography canvas host with pan, zoom, pick, and Shift-brush.
 */

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

import { panCamera, zoomAtCursor, zoomAtScreenPoint } from "../../../render/camera";
import {
	createWebGlTopographyRenderer,
	type WebGlTopographyRenderer,
} from "../../../render/webgl-topography";
import { useI18n } from "../../../i18n/use-i18n";
import { useRevealStore } from "../../state/reveal-store";
import { PillButton } from "../Pill/Pill";

import "./MacroTopographyCanvas.scss";

interface DragState {
	readonly mode: "pan" | "brush";
	readonly startX: number;
	readonly startY: number;
	lastX: number;
	lastY: number;
	moved: boolean;
}

/**
 * Render View A — WebGL2 Stratified Macro Topography canvas stage.
 *
 * @returns MacroTopographyCanvas stage element.
 */
export function MacroTopographyCanvas(): ReactNode {
	const { t } = useI18n();
	const {
		status,
		errorMessage,
		meta,
		parsedGraph,
		theme,
		c2Lens,
		includeTests,
		unwrapFacades,
		searchQuery,
		salienceResult,
		hoveredFileId,
		selectedNode,
		brushedFileIds,
		guardFilterMask,
		cutPartitionByFile,
		diffOverlayResult,
		setHoveredFileId,
		setSelectedNode,
		setBrushedFileIds,
		setFps,
	} = useRevealStore();

	const stageRef = useRef<HTMLDivElement | null>(null);
	const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
	const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
	const rendererRef = useRef<WebGlTopographyRenderer | null>(null);
	const dragRef = useRef<DragState | null>(null);
	const hasFitRef = useRef(false);
	const frameCountRef = useRef(0);
	const fpsWindowStartRef = useRef(0);
	const [webglError, setWebglError] = useState<string | null>(null);
	const [brushRect, setBrushRect] = useState<{
		readonly x0: number;
		readonly y0: number;
		readonly x1: number;
		readonly y1: number;
	} | null>(null);

	useEffect(() => {
		const stage = stageRef.current;
		const glCanvas = glCanvasRef.current;
		const overlayCanvas = overlayCanvasRef.current;
		if (stage === null || glCanvas === null || overlayCanvas === null) {
			return;
		}
		let renderer: WebGlTopographyRenderer;
		try {
			renderer = createWebGlTopographyRenderer(glCanvas, overlayCanvas);
		} catch (err) {
			const msg = err instanceof Error ? err.message : "WebGL2 init failed";
			queueMicrotask(() => {
				setWebglError(msg);
			});
			return;
		}
		rendererRef.current = renderer;
		const rect = stage.getBoundingClientRect();
		renderer.resize(rect.width, rect.height);

		const observer = new ResizeObserver((entries) => {
			const entry = entries[0];
			if (entry === undefined) {
				return;
			}
			renderer.resize(entry.contentRect.width, entry.contentRect.height);
		});
		observer.observe(stage);

		const onWheel = (event: WheelEvent): void => {
			event.preventDefault();
			const bounds = stage.getBoundingClientRect();
			const nextCam = zoomAtCursor(
				renderer.getCamera(),
				event.deltaY,
				event.clientX - bounds.left,
				event.clientY - bounds.top,
			);
			renderer.setCamera(nextCam);
			frameCountRef.current += 1;
			const now = performance.now();
			if (fpsWindowStartRef.current === 0) {
				fpsWindowStartRef.current = now;
			} else if (now - fpsWindowStartRef.current >= 400) {
				const measured =
					(frameCountRef.current * 1000) / Math.max(1, now - fpsWindowStartRef.current);
				setFps(Math.min(120, Math.max(1, measured)));
				frameCountRef.current = 0;
				fpsWindowStartRef.current = now;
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
		const renderer = rendererRef.current;
		if (renderer === null || meta === null || parsedGraph === null) {
			return;
		}
		renderer.setScene({
			parsed: parsedGraph,
			meta,
			includeTests,
			unwrapFacades,
			c2Lens,
		});
		if (!hasFitRef.current) {
			renderer.fitWorld(42);
			hasFitRef.current = true;
		}
	}, [meta, parsedGraph, includeTests, unwrapFacades, c2Lens]);

	useEffect(() => {
		const renderer = rendererRef.current;
		if (renderer === null) {
			return;
		}
		renderer.setHighlight({
			salience: salienceResult?.salience ?? null,
			hasSearch: searchQuery.trim() !== "" && salienceResult !== null,
			hoveredFileId,
			selectedFileId: selectedNode?.level === 3 ? selectedNode.id : null,
			brushedFileIds,
			guardFilterMask,
			brushRect,
			cutPartitionByFile,
			...(diffOverlayResult !== null
				? {
						diffFileIds: new Set(diffOverlayResult.nodes.map((node) => node.fileId)),
					}
				: {}),
		});
	}, [
		salienceResult,
		searchQuery,
		hoveredFileId,
		selectedNode,
		brushedFileIds,
		guardFilterMask,
		brushRect,
		cutPartitionByFile,
		diffOverlayResult,
	]);

	const handlePointerDown = (event: PointerEvent<HTMLDivElement>): void => {
		const stage = stageRef.current;
		if (stage === null) {
			return;
		}
		const bounds = stage.getBoundingClientRect();
		const x = event.clientX - bounds.left;
		const y = event.clientY - bounds.top;
		stage.setPointerCapture(event.pointerId);
		dragRef.current = {
			mode: event.shiftKey ? "brush" : "pan",
			startX: x,
			startY: y,
			lastX: x,
			lastY: y,
			moved: false,
		};
		if (event.shiftKey) {
			setBrushRect({ x0: x, y0: y, x1: x, y1: y });
		}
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
			const hit = renderer.pickAtScreen(x, y, 14);
			if (hit !== hoveredFileId) {
				setHoveredFileId(hit);
			}
			return;
		}
		const dx = x - drag.lastX;
		const dy = y - drag.lastY;
		if (Math.abs(x - drag.startX) > 3 || Math.abs(y - drag.startY) > 3) {
			drag.moved = true;
		}
		drag.lastX = x;
		drag.lastY = y;
		if (drag.mode === "brush") {
			setBrushRect({ x0: drag.startX, y0: drag.startY, x1: x, y1: y });
			return;
		}
		renderer.setCamera(panCamera(renderer.getCamera(), dx, dy));
		const frameMs = renderer.lastFrameMs;
		if (frameMs > 0) {
			setFps(Math.min(120, 1000 / Math.max(frameMs, 8.3)));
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
		if (renderer === null || drag === null) {
			return;
		}
		if (drag.mode === "brush") {
			if (drag.moved) {
				const ids = renderer.queryBrushScreen(
					drag.startX,
					drag.startY,
					drag.lastX,
					drag.lastY,
				);
				setBrushedFileIds(ids);
			}
			setBrushRect(null);
			return;
		}
		if (!drag.moved) {
			const hit = renderer.pickAtScreen(drag.lastX, drag.lastY, 14);
			setSelectedNode(hit !== null ? { level: 3, id: hit } : null);
			if (hit === null && brushedFileIds.size > 0) {
				setBrushedFileIds([]);
			}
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

	return (
		<div
			ref={stageRef}
			className="reveal-stage"
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={handlePointerUp}
			onPointerLeave={() => {
				if (dragRef.current === null) {
					setHoveredFileId(null);
				}
			}}
		>
			<canvas ref={glCanvasRef} className="reveal-stage__gl" />
			<canvas ref={overlayCanvasRef} className="reveal-stage__overlay" />

			{status === "loading" ? (
				<div className="reveal-stage__banner">{t("stage.loading")}</div>
			) : null}
			{status === "error" || webglError !== null ? (
				<div className="reveal-stage__banner reveal-stage__banner--error">
					{webglError ?? errorMessage ?? t("stage.initError")}
				</div>
			) : null}

			<div className="reveal-stage__legend">
				<span className="reveal-stage__legend-item">
					<span className="reveal-stage__dot" />
					DAG
				</span>
				<span className="reveal-stage__legend-item">
					<span className="reveal-stage__dot reveal-stage__dot--teal" />
					{t("stage.legendClean")}
				</span>
				<span className="reveal-stage__legend-item">
					<span className="reveal-stage__dot reveal-stage__dot--violet" />
					{t("stage.legendTrait")}
				</span>
				<span className="reveal-stage__legend-item">
					<span className="reveal-stage__dot reveal-stage__dot--amber" />
					{t("stage.legendMut")}
				</span>
				<span className="reveal-stage__legend-item">
					<span className="reveal-stage__dot reveal-stage__dot--red" />
					{t("stage.legendDebt")}
				</span>
				<span className="reveal-stage__legend-item">{t("stage.legendBrush")}</span>
			</div>

			<div className="reveal-stage__controls">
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
						rendererRef.current?.fitWorld(42);
					}}
					title={t("canvas.fitTopography")}
				>
					{t("canvas.fit")}
				</PillButton>
			</div>
		</div>
	);
}
