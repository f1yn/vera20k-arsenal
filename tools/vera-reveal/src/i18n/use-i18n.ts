"use client";

/**
 * Lightweight React context hook exposing locale switching and typed `t()` formatting.
 */

import {
	createContext,
	createElement,
	useCallback,
	useContext,
	useMemo,
	useState,
	type ReactNode,
} from "react";

import { formatMessage, type Locale, type MessageKey } from "./messages";

/** Runtime i18n context surface. */
export interface I18nValue {
	/** Active UI locale. */
	readonly locale: Locale;
	/** Switch active UI locale. */
	readonly setLocale: (locale: Locale) => void;
	/** Toggle between English and Simplified Chinese. */
	readonly toggleLocale: () => void;
	/** Format a localized message key with optional placeholders. */
	readonly t: (key: MessageKey, params?: Readonly<Record<string, string | number>>) => string;
}

const I18nContext = createContext<I18nValue>({
	locale: "en",
	setLocale: () => {},
	toggleLocale: () => {},
	t: (key, params) => formatMessage("en", key, params),
});

/**
 * Provide active UI locale state to the VERA Reveal console tree.
 *
 * @param props - Optional initial locale and children.
 * @returns I18n context provider.
 */
export function I18nProvider(props: {
	readonly initialLocale?: Locale;
	readonly children: ReactNode;
}): ReactNode {
	const [locale, setLocale] = useState<Locale>(props.initialLocale ?? "en");
	const toggleLocale = useCallback(() => {
		setLocale((prev) => (prev === "en" ? "zh-CN" : "en"));
	}, []);
	const t = useCallback(
		(key: MessageKey, params?: Readonly<Record<string, string | number>>) =>
			formatMessage(locale, key, params),
		[locale],
	);
	const value = useMemo<I18nValue>(
		() => ({ locale, setLocale, toggleLocale, t }),
		[locale, toggleLocale, t],
	);
	return createElement(I18nContext.Provider, { value }, props.children);
}

/**
 * Consume the active i18n context.
 *
 * @returns Active I18nValue.
 */
export function useI18n(): I18nValue {
	return useContext(I18nContext);
}
