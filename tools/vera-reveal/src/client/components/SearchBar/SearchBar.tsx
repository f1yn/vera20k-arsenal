"use client";

/**
 * Global Cmd/Ctrl+K BM25 + structural salience search bar with quick facet chips.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";

import type { MessageKey } from "../../../i18n/messages";
import { useI18n } from "../../../i18n/use-i18n";
import { useRevealStore } from "../../state/reveal-store";
import { PillButton, type PillTone } from "../Pill/Pill";

import "./SearchBar.scss";

const QUICK_FACETS: readonly {
	readonly labelKey?: MessageKey;
	readonly label?: string;
	readonly token: string;
	readonly tone: PillTone;
}[] = [
	{ label: "&mut Sim", token: "guard:sim-mut", tone: "amber" },
	{ labelKey: "rail.ecsHot", token: "guard:ecs-hot", tone: "teal" },
	{ labelKey: "rail.pins", token: "guard:layer-pin", tone: "red" },
	{ labelKey: "rail.monolith", token: "guard:monolith", tone: "amber" },
	{ labelKey: "search.facetHasVa", token: "has:va", tone: "violet" },
];

/** Props for SearchBar. */
export interface SearchBarProps {
	/** Render in full-width compact sidebar mode instead of the topbar. */
	readonly compact?: boolean;
}

/**
 * Render the live search input and contextual facet/action popover.
 *
 * @param props - Optional compact layout flag.
 * @returns SearchBar element.
 */
export function SearchBar(props: SearchBarProps = {}): ReactNode {
	const { t } = useI18n();
	const {
		searchQuery,
		setSearchQuery,
		appendSearchFacet,
		salienceResult,
		brushedFileIds,
		isolateHitsToSubgraph,
	} = useRevealStore();
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [focused, setFocused] = useState(false);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent): void => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
				event.preventDefault();
				inputRef.current?.focus();
				inputRef.current?.select();
			} else if (event.key === "Escape" && document.activeElement === inputRef.current) {
				inputRef.current?.blur();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
		};
	}, []);

	const hitCount = salienceResult?.topHits.length ?? 0;

	return (
		<div className={`reveal-search${props.compact === true ? " reveal-search--compact" : ""}`}>
			<input
				ref={inputRef}
				id={props.compact === true ? "reveal-search-compact" : "reveal-search-input"}
				name="search"
				type="text"
				className="reveal-search__input"
				placeholder={t("search.placeholder")}
				value={searchQuery}
				onChange={(event) => {
					setSearchQuery(event.target.value);
				}}
				onFocus={() => {
					setFocused(true);
				}}
				onBlur={() => {
					window.setTimeout(() => {
						setFocused(false);
					}, 140);
				}}
				aria-label={t("search.ariaLabel")}
			/>
			{searchQuery !== "" ? (
				<PillButton
					onClick={() => {
						setSearchQuery("");
					}}
					aria-label={t("search.clear")}
				>
					×
				</PillButton>
			) : (
				<span
					className={`reveal-search__kbd${props.compact === true ? " reveal-search__kbd--compact" : ""}`}
				>
					⌘K
				</span>
			)}

			{focused ? (
				<div
					className={`reveal-search__popover${props.compact === true ? " reveal-search__popover--compact" : ""}`}
				>
					<div className="reveal-search__row">
						{QUICK_FACETS.map((facet) => (
							<PillButton
								key={facet.token}
								tone={facet.tone}
								onMouseDown={(event) => {
									event.preventDefault();
									appendSearchFacet(facet.token);
								}}
							>
								{facet.labelKey !== undefined ? t(facet.labelKey) : facet.label}
							</PillButton>
						))}
					</div>
					<div className="reveal-search__row">
						<span className="reveal-search__meta">
							{searchQuery.trim() === ""
								? t("search.facetsHint")
								: t("search.hitCount", { count: hitCount })}
						</span>
						<PillButton
							tone="teal"
							disabled={hitCount === 0 && brushedFileIds.size === 0}
							onMouseDown={(event) => {
								event.preventDefault();
								isolateHitsToSubgraph();
								setFocused(false);
							}}
						>
							{t("search.isolate")}
						</PillButton>
					</div>
				</div>
			) : null}
		</div>
	);
}
