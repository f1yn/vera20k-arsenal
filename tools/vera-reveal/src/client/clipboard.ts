/**
 * Clipboard copy helper safe across both HTTPS/localhost and HTTP LAN origins.
 *
 * Uses `navigator.clipboard.writeText` when available and falls back to a hidden
 * textarea + `document.execCommand("copy")` when the async Clipboard API is
 * unavailable (non-secure origins) or rejected after an async microtask.
 */

/**
 * Copy plain text to the system clipboard.
 *
 * @param text - Text to copy.
 * @returns `true` if the copy succeeded, `false` otherwise.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
	if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
		try {
			await navigator.clipboard.writeText(text);
			return true;
		} catch {
			// Fall through to legacy execCommand fallback.
		}
	}
	if (typeof document === "undefined") {
		return false;
	}
	try {
		const textarea = document.createElement("textarea");
		textarea.value = text;
		textarea.setAttribute("readonly", "");
		textarea.style.position = "fixed";
		textarea.style.left = "-9999px";
		textarea.style.top = "0";
		textarea.style.opacity = "0";
		document.body.appendChild(textarea);
		textarea.focus();
		textarea.select();
		const copied = document.execCommand("copy");
		document.body.removeChild(textarea);
		return copied;
	} catch {
		return false;
	}
}
