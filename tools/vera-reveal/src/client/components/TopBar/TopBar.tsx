"use client";

/**
 * Compact flat CAD top command bar hosting brand, views, presets, search, export, theme, and i18n.
 */

import { useState, type ReactNode } from "react";

import { useI18n } from "../../../i18n/use-i18n";
import { copyTextToClipboard } from "../../clipboard";
import { useRevealStore } from "../../state/reveal-store";
import { PillButton } from "../Pill/Pill";
import { SearchBar } from "../SearchBar/SearchBar";

import "./TopBar.scss";

/** Props for TopBar. */
export interface TopBarProps {
	/** Callback opening the Harness Atlas Packet export modal. */
	readonly onOpenPacket?: () => void;
	/** Callback opening the Import PR Blast Radius modal. */
	readonly onOpenPrBlastRadius?: () => void;
}

/**
 * Render the console Top Command Bar.
 *
 * @param props - Optional modal trigger callback.
 * @returns TopBar header element.
 */
export function TopBar(props: TopBarProps): ReactNode {
	const { t, toggleLocale } = useI18n();
	const {
		manifest,
		theme,
		activeView,
		c2Lens,
		frontier,
		railCollapsed,
		drawerCollapsed,
		diffOverlay,
		prBlastRadius,
		diffLoading,
		diffError,
		refreshing,
		refreshNotice,
		refreshError,
		setActiveView,
		applyPreset,
		toggleTheme,
		toggleRail,
		toggleDrawer,
		toggleDiffOverlay,
		refreshAtlas,
		resetToInitialState,
		buildShareUrl,
	} = useRevealStore();
	const [linkCopied, setLinkCopied] = useState(false);

	const handleCopyLink = async (): Promise<void> => {
		const url = await buildShareUrl();
		const ok = await copyTextToClipboard(url);
		if (ok) {
			setLinkCopied(true);
			window.setTimeout(() => {
				setLinkCopied(false);
			}, 1400);
		}
	};

	const isC1 = frontier.expandedC1.length === 0 && frontier.expandedC2.length === 0;

	return (
		<header className="reveal-topbar">
			<div className="reveal-topbar__brand">
				<PillButton
					tone={railCollapsed ? "neutral" : "active"}
					mix="reveal-topbar__icon-btn"
					onClick={toggleRail}
					title={t("topbar.toggleRail")}
				>
					☰
				</PillButton>
				<span>{t("brand.title")}</span>
			</div>

			<span className="reveal-topbar__divider" aria-hidden="true" />

			<div className="reveal-topbar__group">
				<PillButton
					mix="reveal-topbar__icon-btn"
					onClick={resetToInitialState}
					title={t("topbar.reset")}
					aria-label={t("topbar.reset")}
				>
					↺
				</PillButton>
				<PillButton
					mix="reveal-topbar__compact-hidden"
					tone={activeView === "subgraph" ? "active" : "neutral"}
					onClick={() => {
						setActiveView("subgraph");
					}}
				>
					{t("nav.subgraph")}
				</PillButton>
				<PillButton
					mix="reveal-topbar__compact-hidden"
					tone={activeView === "topography" ? "active" : "neutral"}
					onClick={() => {
						setActiveView("topography");
					}}
				>
					{t("nav.topography")}
				</PillButton>
				<PillButton
					mix="reveal-topbar__compact-only"
					tone="active"
					onClick={() => {
						setActiveView(activeView === "subgraph" ? "topography" : "subgraph");
					}}
					title={activeView === "subgraph" ? t("nav.topography") : t("nav.subgraph")}
				>
					{activeView === "subgraph" ? t("nav.subgraph") : t("nav.topography")}
				</PillButton>
			</div>

			<span
				className="reveal-topbar__divider reveal-topbar__divider--compact-hidden"
				aria-hidden="true"
			/>

			<div className="reveal-topbar__group reveal-topbar__group--compact-hidden">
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

			<div className="reveal-topbar__group reveal-topbar__group--search">
				<SearchBar />
			</div>

			<div className="reveal-topbar__group reveal-topbar__group--actions">
				{manifest?.mode === "local" ? (
					<>
						<PillButton
							mix="reveal-topbar__compact-hidden"
							disabled={refreshing}
							onClick={() => {
								void refreshAtlas();
							}}
							title={refreshError ?? refreshNotice ?? t("topbar.refresh")}
						>
							{refreshing ? t("topbar.refreshing") : t("topbar.refresh")}
						</PillButton>
						<PillButton
							mix="reveal-topbar__compact-hidden"
							tone={
								diffOverlay !== null && prBlastRadius === null ? "amber" : "neutral"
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
				{props.onOpenPrBlastRadius !== undefined ? (
					<PillButton
						mix="reveal-topbar__mobile-hidden"
						tone={prBlastRadius !== null ? "amber" : "neutral"}
						onClick={props.onOpenPrBlastRadius}
					>
						{t("topbar.importPrBr")}
					</PillButton>
				) : null}
			</div>

			<div className="reveal-topbar__group">
				<PillButton
					mix="reveal-topbar__mobile-hidden"
					tone={linkCopied ? "teal" : "neutral"}
					onClick={() => {
						void handleCopyLink();
					}}
				>
					{linkCopied ? t("topbar.copiedLink") : t("topbar.copyLink")}
				</PillButton>
				{props.onOpenPacket !== undefined ? (
					<PillButton
						mix="reveal-topbar__compact-hidden"
						tone="teal"
						onClick={props.onOpenPacket}
					>
						{t("topbar.exportPacket")}
					</PillButton>
				) : null}
				<PillButton
					mix="reveal-topbar__icon-btn"
					onClick={toggleTheme}
					title={theme === "dark" ? t("topbar.themeLight") : t("topbar.themeDark")}
					aria-label={theme === "dark" ? t("topbar.themeLight") : t("topbar.themeDark")}
				>
					{theme === "dark" ? "☀" : "☾"}
				</PillButton>
				<PillButton mix="reveal-topbar__icon-btn" onClick={toggleLocale}>
					{t("topbar.langToggle")}
				</PillButton>
				<PillButton
					tone={drawerCollapsed ? "neutral" : "active"}
					mix="reveal-topbar__icon-btn"
					onClick={toggleDrawer}
					title={t("topbar.toggleDrawer")}
				>
					◧
				</PillButton>
			</div>
		</header>
	);
}
