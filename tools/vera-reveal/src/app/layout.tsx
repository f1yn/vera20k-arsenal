import type { ReactNode } from "react";

import "../styles/tokens.scss";

/** Root document metadata for VERA Reveal. */
export const metadata = {
	title: "VERA Reveal",
	description: "Software Topography & HLD Atlas for VERA20K",
};

/** Disable browser page-level pinch zoom so touch zoom belongs solely to the canvas. */
export const viewport = {
	width: "device-width",
	initialScale: 1,
	maximumScale: 1,
	userScalable: false,
} as const;

/**
 * Root App Router layout loading strictly global `:root` tokens and base reset.
 *
 * @param props - Layout children.
 * @returns Root HTML document wrapper.
 */
export default function RootLayout(props: { readonly children: ReactNode }): ReactNode {
	return (
		<html lang="en">
			<body>{props.children}</body>
		</html>
	);
}
