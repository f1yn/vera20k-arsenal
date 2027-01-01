"use client";

/**
 * Shared atomic vBEM Pill primitive controlled via parent --pill-* delegation or tone.
 */

import type { ButtonHTMLAttributes, ReactNode } from "react";

import "./Pill.scss";

/** Semantic data tone accepted by Pill. */
export type PillTone = "neutral" | "active" | "teal" | "amber" | "violet" | "red";

/** Props for the interactive Pill button primitive. */
export interface PillButtonProps extends Omit<
	ButtonHTMLAttributes<HTMLButtonElement>,
	"className"
> {
	/** Semantic tone modifier (default "neutral"). */
	readonly tone?: PillTone;
	/** Optional BEM Mix class applied by the owning parent block. */
	readonly mix?: string;
}

/** Props for the non-interactive Pill badge primitive. */
export interface PillBadgeProps {
	/** Semantic tone modifier (default "neutral"). */
	readonly tone?: PillTone;
	/** Optional BEM Mix class applied by the owning parent block. */
	readonly mix?: string;
	/** Badge contents. */
	readonly children: ReactNode;
}

function buildPillClass(tone: PillTone, mix?: string): string {
	const mod = tone === "neutral" ? "" : `reveal-pill--${tone}`;
	return ["reveal-pill", mod, mix ?? ""].filter((part) => part !== "").join(" ");
}

/**
 * Render an interactive button Pill controlled via delegated `--pill-*` CSS variables.
 *
 * @param props - Standard button attributes plus tone and optional BEM mix.
 * @returns Pill button element.
 */
export function PillButton(props: PillButtonProps): ReactNode {
	const { tone = "neutral", mix, type = "button", children, ...rest } = props;
	return (
		<button type={type} className={buildPillClass(tone, mix)} {...rest}>
			{children}
		</button>
	);
}

/**
 * Render a static badge Pill controlled via delegated `--pill-*` CSS variables.
 *
 * @param props - Tone, optional BEM mix, and children.
 * @returns Pill span element.
 */
export function PillBadge(props: PillBadgeProps): ReactNode {
	const { tone = "neutral", mix, children } = props;
	return <span className={buildPillClass(tone, mix)}>{children}</span>;
}
