"use client";

import { useState, type ReactNode } from "react";

import { InspectorDrawer } from "../client/components/InspectorDrawer/InspectorDrawer";
import { MacroTopographyCanvas } from "../client/components/MacroTopographyCanvas/MacroTopographyCanvas";
import { PacketExportModal } from "../client/components/PacketExportModal/PacketExportModal";
import { PrBlastRadiusModal } from "../client/components/PrBlastRadiusModal/PrBlastRadiusModal";
import { SubgraphCanvas } from "../client/components/SubgraphCanvas/SubgraphCanvas";
import { TopBar } from "../client/components/TopBar/TopBar";
import { TopographyRail } from "../client/components/TopographyRail/TopographyRail";
import { RevealStoreProvider, useRevealStore } from "../client/state/reveal-store";
import { I18nProvider } from "../i18n/use-i18n";

import "./RevealConsole.scss";

function RevealConsoleShell(): ReactNode {
	const { activeView, railCollapsed, drawerCollapsed } = useRevealStore();
	const [packetOpen, setPacketOpen] = useState(false);
	const [prModalOpen, setPrModalOpen] = useState(false);

	const shellModifiers = [
		railCollapsed ? "reveal-shell--rail-collapsed" : "",
		drawerCollapsed ? "reveal-shell--drawer-collapsed" : "",
	]
		.filter((value) => value !== "")
		.join(" ");

	return (
		<div className={`reveal-shell ${shellModifiers}`}>
			<TopBar
				onOpenPacket={() => {
					setPacketOpen(true);
				}}
				onOpenPrBlastRadius={() => {
					setPrModalOpen(true);
				}}
			/>
			<TopographyRail />
			{activeView === "topography" ? <MacroTopographyCanvas /> : <SubgraphCanvas />}
			<InspectorDrawer
				onOpenPacket={() => {
					setPacketOpen(true);
				}}
				onOpenPrBlastRadius={() => {
					setPrModalOpen(true);
				}}
			/>
			{packetOpen ? (
				<PacketExportModal
					onClose={() => {
						setPacketOpen(false);
					}}
				/>
			) : null}
			{prModalOpen ? (
				<PrBlastRadiusModal
					onClose={() => {
						setPrModalOpen(false);
					}}
				/>
			) : null}
		</div>
	);
}

/**
 * Primary VERA Reveal App Router page mounting the CAD console shell.
 *
 * @returns Console page wrapped in I18nProvider and RevealStoreProvider.
 */
export default function RevealPage(): ReactNode {
	return (
		<I18nProvider>
			<RevealStoreProvider>
				<RevealConsoleShell />
			</RevealStoreProvider>
		</I18nProvider>
	);
}
