"use client";

/**
 * Import PR Blast Radius modal — paste a PR comment, JSON report, or file paths
 * to highlight and slice impacted nodes directly in the graph (local & static CF builds).
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";

import { parsePrBlastRadius } from "../../../engine/pr-blast-radius";
import { useI18n } from "../../../i18n/use-i18n";
import { copyTextToClipboard } from "../../clipboard";
import { useRevealStore } from "../../state/reveal-store";
import { PillButton } from "../Pill/Pill";

import "./PrBlastRadiusModal.scss";

/** Props for PrBlastRadiusModal. */
export interface PrBlastRadiusModalProps {
	/** Callback closing the modal. */
	readonly onClose: () => void;
}

/**
 * Render the Import PR Blast Radius modal with live parse summary and slice actions.
 *
 * @param props - Close callback.
 * @returns PrBlastRadiusModal overlay element.
 */
export function PrBlastRadiusModal(props: PrBlastRadiusModalProps): ReactNode {
	const { onClose } = props;
	const { t } = useI18n();
	const {
		meta,
		includeTests,
		prBlastRadius,
		applyPrBlastRadius,
		clearPrBlastRadius,
		buildShareUrl,
	} = useRevealStore();

	const [rawText, setRawText] = useState("");
	const [linkCopied, setLinkCopied] = useState(false);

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

	const parsed = useMemo(() => {
		if (meta === null || rawText.trim() === "") {
			return null;
		}
		return parsePrBlastRadius(rawText, meta, includeTests);
	}, [meta, rawText, includeTests]);

	const canApply = parsed !== null && parsed.effectiveSeedFileIds.length > 0;
	const tierModifier =
		parsed?.tier === "CRITICAL" || parsed?.tier === "HIGH"
			? "reveal-pr-modal__tier--critical"
			: parsed?.tier === "LOW" || parsed?.tier === "TRIVIAL"
				? "reveal-pr-modal__tier--low"
				: "";

	const handleApply = (slice: boolean): void => {
		if (!canApply || parsed === null) {
			return;
		}
		applyPrBlastRadius(parsed, slice);
		onClose();
	};

	const handleCopyShareLink = async (): Promise<void> => {
		if (!canApply || parsed === null) {
			return;
		}
		const url = await buildShareUrl({ prBlastRadius: parsed, prScope: "blast" });
		const ok = await copyTextToClipboard(url);
		if (ok) {
			setLinkCopied(true);
			window.setTimeout(() => {
				setLinkCopied(false);
			}, 1400);
		}
	};

	return (
		<div
			className="reveal-pr-modal"
			role="dialog"
			aria-modal="true"
			aria-label={t("prModal.title")}
			onClick={(event) => {
				if (event.target === event.currentTarget) {
					onClose();
				}
			}}
		>
			<div className="reveal-pr-modal__dialog">
				<div className="reveal-pr-modal__head">
					<div>
						<div className="reveal-pr-modal__title">{t("prModal.title")}</div>
						<div className="reveal-pr-modal__subtitle">{t("prModal.subtitle")}</div>
					</div>
					<PillButton onClick={onClose}>{t("modal.close")}</PillButton>
				</div>

				<div className="reveal-pr-modal__body">
					<textarea
						className="reveal-pr-modal__textarea"
						value={rawText}
						onChange={(event) => {
							setRawText(event.target.value);
						}}
						placeholder={t("prModal.placeholder")}
						aria-label={t("prModal.title")}
						autoFocus
					/>

					<div className="reveal-pr-modal__summary">
						{parsed === null ? (
							<span>{t("prModal.statsEmpty")}</span>
						) : (
							<>
								{parsed.tier !== null ? (
									<span className={`reveal-pr-modal__tier ${tierModifier}`}>
										{parsed.score !== null
											? `${parsed.tier} · ${parsed.score}`
											: parsed.tier}
									</span>
								) : null}
								<span>{t("prModal.statsFormat", { format: parsed.format })}</span>
								<span>
									{t("prModal.statsMatched", {
										files: parsed.matchedFileIds.length,
										crates: parsed.matchedCrateIds.length,
										subs: parsed.matchedSubsystemIds.length,
									})}
								</span>
								{parsed.unmatchedFilePaths.length > 0 ? (
									<span>
										{t("prModal.statsUnmatched", {
											count: parsed.unmatchedFilePaths.length,
										})}
									</span>
								) : null}
							</>
						)}
					</div>

					{parsed !== null && parsed.seedSource === "crates" ? (
						<div className="reveal-pr-modal__note">{t("prModal.statsSeedCrates")}</div>
					) : null}
					{parsed !== null && parsed.seedSource === "subsystems" ? (
						<div className="reveal-pr-modal__note">{t("prModal.statsSeedSubs")}</div>
					) : null}
					{parsed !== null && parsed.seedSource === "none" ? (
						<div className="reveal-pr-modal__note reveal-pr-modal__note--warn">
							{t("prModal.statsNoMatch")}
						</div>
					) : null}
				</div>

				<div className="reveal-pr-modal__foot">
					<div>
						{prBlastRadius !== null ? (
							<PillButton
								onClick={() => {
									clearPrBlastRadius();
									onClose();
								}}
							>
								{t("prModal.clear")}
							</PillButton>
						) : null}
					</div>
					<div className="reveal-pr-modal__actions">
						<PillButton
							tone={linkCopied ? "teal" : "neutral"}
							disabled={!canApply}
							onClick={() => {
								void handleCopyShareLink();
							}}
						>
							{linkCopied ? t("prModal.copiedLink") : t("prModal.copyLink")}
						</PillButton>
						<PillButton
							disabled={!canApply}
							onClick={() => {
								handleApply(false);
							}}
						>
							{t("prModal.apply")}
						</PillButton>
						<PillButton
							tone="amber"
							disabled={!canApply}
							onClick={() => {
								handleApply(true);
							}}
						>
							{t("prModal.applySlice")}
						</PillButton>
					</div>
				</div>
			</div>
		</div>
	);
}
