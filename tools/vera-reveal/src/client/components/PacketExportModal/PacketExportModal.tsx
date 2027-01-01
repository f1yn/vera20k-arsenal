"use client";

/**
 * Harness Atlas Packet Export Modal (Phase 5 Task 4) — live budget control & preview.
 */

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";

import { buildHarnessAtlasPacket, type AtlasPacketOutput } from "../../../export/atlas-packet";
import { useI18n } from "../../../i18n/use-i18n";
import type { PacketScope } from "../../../shared/contracts";
import { copyTextToClipboard } from "../../clipboard";
import { useRevealStore } from "../../state/reveal-store";
import { PillButton } from "../Pill/Pill";

import "./PacketExportModal.scss";

/** Props for PacketExportModal. */
export interface PacketExportModalProps {
	/** Callback closing the modal. */
	readonly onClose: () => void;
}

/**
 * Render the Harness Atlas Packet export modal with character/token budget slider.
 *
 * @param props - Close callback.
 * @returns PacketExportModal overlay element.
 */
export function PacketExportModal(props: PacketExportModalProps): ReactNode {
	const { onClose } = props;
	const { t } = useI18n();
	const {
		meta,
		parsedGraph,
		c2Lens,
		frontier,
		unwrapFacades,
		includeTests,
		cutPartitions,
		prunedSymbolIds,
		cutPlaneResult,
		selectedNode,
	} = useRevealStore();

	const [limitEnabled, setLimitEnabled] = useState(false);
	const [maxChars, setMaxChars] = useState(60_000);
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				onClose();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [onClose]);

	const activePartitions = useMemo(
		() => cutPartitions.filter((p) => p.nodeIds.length > 0),
		[cutPartitions],
	);

	const scope = useMemo<PacketScope>(() => {
		if (activePartitions.length > 0) {
			return {
				kind: "cutplane",
				nodeIds: activePartitions.flatMap((p) => p.nodeIds),
				label: `${activePartitions.length}-Partition Cut-Plane`,
			};
		}
		if (selectedNode !== null) {
			return {
				kind: "selection",
				nodeIds: [selectedNode],
				label: `Focused C${selectedNode.level} Node`,
			};
		}
		return {
			kind: "frontier",
			nodeIds: [],
			label: `VERA Reveal ${c2Lens === "crates" ? "Crates" : "Subsystems"}`,
		};
	}, [activePartitions, selectedNode, c2Lens]);

	const scopeLabel = useMemo<string>(() => {
		if (activePartitions.length > 0) {
			return activePartitions
				.map((part, idx) => `${part.label ?? `S${idx + 1}`} (${part.nodeIds.length})`)
				.join(" · ");
		}
		if (selectedNode !== null && meta !== null) {
			if (selectedNode.level === 1) {
				return meta.domains[selectedNode.id]?.label ?? `C1:${selectedNode.id}`;
			}
			if (selectedNode.level === 2) {
				const lens = selectedNode.c2Lens ?? c2Lens;
				return lens === "crates"
					? (meta.crates[selectedNode.id]?.package ?? `crate:${selectedNode.id}`)
					: (meta.subsystems[selectedNode.id]?.name ?? `sub:${selectedNode.id}`);
			}
			if (selectedNode.level === 3) {
				return meta.files[selectedNode.id]?.[0] ?? `file:${selectedNode.id}`;
			}
		}
		const isoCount = frontier.isolatedNodeIds?.length ?? 0;
		if (isoCount > 0) {
			return t("modal.scopeIsolated", { count: isoCount });
		}
		if (meta !== null) {
			return frontier.expandedC1.length === 0 && frontier.expandedC2.length === 0
				? `${meta.meta.domain_count} C1`
				: c2Lens === "crates"
					? `${meta.meta.crate_count} C2`
					: `${meta.meta.subsystem_count} C2`;
		}
		return "";
	}, [activePartitions, selectedNode, meta, c2Lens, frontier, t]);

	const packet = useMemo<AtlasPacketOutput | null>(() => {
		if (meta === null) {
			return null;
		}
		return buildHarnessAtlasPacket({
			meta,
			parsed: parsedGraph,
			scope,
			partitions: activePartitions.length > 0 ? activePartitions : null,
			cutPlaneResult,
			maxChars: limitEnabled ? maxChars : Number.POSITIVE_INFINITY,
			c2Lens,
			unwrapFacades,
			includeTests,
			prunedSymbolIds,
		});
	}, [
		meta,
		parsedGraph,
		scope,
		activePartitions,
		cutPlaneResult,
		limitEnabled,
		maxChars,
		c2Lens,
		unwrapFacades,
		includeTests,
		prunedSymbolIds,
	]);

	const charsUsed = packet?.stats.chars ?? 0;
	const ratio = limitEnabled ? Math.min(1, charsUsed / Math.max(1, maxChars)) : 0;
	const meterStyle = { "--modal-meter-scale": ratio } as CSSProperties;
	const approxTokens = Math.round(charsUsed / 4);

	const handleCopy = async (): Promise<void> => {
		if (packet === null) {
			return;
		}
		const ok = await copyTextToClipboard(packet.markdown);
		if (ok) {
			setCopied(true);
			window.setTimeout(() => {
				setCopied(false);
			}, 1400);
		}
	};

	const handleDownload = (): void => {
		if (packet === null || meta === null) {
			return;
		}
		const blob = new Blob([packet.markdown], { type: "text/markdown;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = `vera-reveal-packet-${meta.meta.commit_sha.slice(0, 8)}.md`;
		anchor.click();
		URL.revokeObjectURL(url);
	};

	return (
		<div
			className="reveal-modal"
			role="dialog"
			aria-modal="true"
			aria-label={t("modal.title")}
			onClick={(event) => {
				if (event.target === event.currentTarget) {
					onClose();
				}
			}}
		>
			<div className="reveal-modal__dialog">
				<div className="reveal-modal__head">
					<div>
						<div className="reveal-modal__title">{t("modal.title")}</div>
						{scopeLabel !== "" ? (
							<div className="reveal-modal__scope">{scopeLabel}</div>
						) : null}
					</div>
					<PillButton onClick={onClose}>{t("modal.close")}</PillButton>
				</div>

				<div className="reveal-modal__controls">
					<PillButton
						tone={limitEnabled ? "active" : "neutral"}
						onClick={() => {
							setLimitEnabled((prev) => !prev);
						}}
					>
						{limitEnabled ? t("modal.limitBudget") : t("modal.unlimited")}
					</PillButton>
					{limitEnabled ? (
						<>
							<input
								type="range"
								className="reveal-modal__slider"
								min={4_000}
								max={60_000}
								step={2_000}
								value={maxChars}
								onChange={(event) => {
									setMaxChars(Number(event.target.value));
								}}
								aria-label={t("modal.budget")}
							/>
							<span
								className={`reveal-modal__meter ${packet?.stats.truncated ? "reveal-modal__meter--warn" : ""}`}
							>
								<span className="reveal-modal__meter-fill" style={meterStyle} />
							</span>
						</>
					) : null}
					<span className="reveal-modal__meta">
						{limitEnabled
							? t("modal.charsUsed", {
									used: charsUsed.toLocaleString(),
									max: maxChars.toLocaleString(),
								})
							: t("modal.charsUnlimited", {
									used: charsUsed.toLocaleString(),
								})}{" "}
						· {t("modal.approxTokens", { tokens: approxTokens.toLocaleString() })}
					</span>
				</div>

				<pre className="reveal-modal__preview">
					{packet !== null ? packet.markdown : t("modal.generating")}
				</pre>

				<div className="reveal-modal__foot">
					<span className="reveal-modal__meta">
						{packet?.stats.truncated ? t("modal.truncated") : ""}
					</span>
					<div className="reveal-modal__actions">
						<PillButton
							disabled={packet === null}
							onClick={() => {
								void handleCopy();
							}}
						>
							{copied ? t("modal.copied") : t("modal.copy")}
						</PillButton>
						<PillButton tone="teal" disabled={packet === null} onClick={handleDownload}>
							{t("modal.download")}
						</PillButton>
					</div>
				</div>
			</div>
		</div>
	);
}
