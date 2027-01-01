/**
 * Shim `window` to `globalThis` strictly inside Web Worker scopes before `elkjs`
 * evaluates (elkjs's GWT runtime probes `window.$gwt` without checking `typeof window`).
 */

const scope = globalThis as {
	window?: typeof globalThis;
	document?: unknown;
};

if (scope.window === undefined && scope.document === undefined && typeof self !== "undefined") {
	scope.window = globalThis;
}
