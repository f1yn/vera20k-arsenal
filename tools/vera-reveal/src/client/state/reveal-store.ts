"use client";

/**
 * Centralized reactive UI state provider for the VERA Reveal console.
 */

import {
	createContext,
	createElement,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from "react";

import type { CutPlaneResult } from "../../engine/cut-plane";
import { resolveNodeRefFileIds } from "../../engine/cut-plane";
import { applyDiffOverlay, type DiffOverlayResult } from "../../engine/path-tracer";
import {
	buildPrBlastRadiusFrontier,
	prBlastRadiusToOverlayPayload,
	type ParsedPrBlastRadius,
	type PrBlastFrontierResult,
	type PrSliceScopeMode,
} from "../../engine/pr-blast-radius";
import type { SalienceResult } from "../../engine/salience";
import { parseVeratop1, type ParsedVeratop1 } from "../../engine/veratop-reader";
import type {
	DiffOverlayPayload,
	FrontierSpec,
	NodeRef,
	NodeSelection,
	RefreshResult,
	RevealManifest,
	RevealMetaFile,
} from "../../shared/contracts";
import type { LaidOutEdge, LaidOutPort } from "../../worker/elk-layout";
import { createRevealWorkerClient, type RevealWorkerClient } from "../worker-client";
import {
	decodeUrlState,
	encodeUrlState,
	hydrateUrlState,
	type HydratedUrlState,
	type MissingUrlTarget,
	type SerializedPrBlastRadius,
	type SerializedUrlState,
	type UrlDensity,
	type UrlDirection,
	type UrlGroupMode,
	type UrlLayoutAlgorithm,
	type UrlRouting,
} from "./url-state";

/** Active right inspector drawer tab. */
export type InspectorTabMode = "inspect" | "cutplane" | "paths";

/** Active main canvas view mode. */
export type ActiveViewMode = "topography" | "subgraph";

/** Active C2 container lens. */
export type C2LensMode = "crates" | "subsystems";

/** Active UI color theme. */
export type ThemeMode = "dark" | "light";

/** Bundle load lifecycle state. */
export type LoadStatus = "loading" | "ready" | "error";

/** Active View B layout and routing configuration synced with semantic URLs. */
export interface LayoutConfigState {
	/** Active ELK layout algorithm. */
	readonly algorithm: UrlLayoutAlgorithm;
	/** Active virtual grouping mode. */
	readonly groupMode: UrlGroupMode;
	/** Active layout flow direction. */
	readonly direction: UrlDirection;
	/** Active layout spacing density. */
	readonly density: UrlDensity;
	/** Active edge routing mode. */
	readonly routing: UrlRouting;
	/** Whether C4 boundary ports are shown. */
	readonly showC4Ports: boolean;
}

/** Non-blocking URL drift diagnostics surfaced after hydrating a shared link. */
export interface UrlDriftNotice {
	/** Whether the URL provenance SHA differs from the loaded bundle commit. */
	readonly shaMismatch: boolean;
	/** 8-character provenance SHA from the URL, or null. */
	readonly urlSha: string | null;
	/** Unresolved semantic targets dropped cleanly during hydration. */
	readonly missingTargets: readonly MissingUrlTarget[];
}

/** Optional overrides when building a share URL (e.g. PR modal preview). */
export interface BuildShareUrlOptions {
	/** Parsed PR blast-radius report to embed instead of the store overlay. */
	readonly prBlastRadius?: ParsedPrBlastRadius | null;
	/** Slice scope to embed. */
	readonly prScope?: PrSliceScopeMode;
}

/** Centralized read/write context state exposed to console components. */
export interface RevealUiState {
	/** Bundle loading lifecycle status. */
	readonly status: LoadStatus;
	/** Optional load error message. */
	readonly errorMessage: string | null;
	/** Bundle manifest from /api/graph/manifest. */
	readonly manifest: RevealManifest | null;
	/** Parsed reveal-meta.json metadata document. */
	readonly meta: RevealMetaFile | null;
	/** Main-thread zero-copy VERATOP1 view used directly by WebGL2 buffer packers. */
	readonly parsedGraph: ParsedVeratop1 | null;
	/** Worker RPC client bound to the dedicated Web Worker. */
	readonly workerClient: RevealWorkerClient | null;
	/** Active UI color theme ("dark" or "light"). */
	readonly theme: ThemeMode;
	/** Active main canvas view ("topography" or "subgraph"). */
	readonly activeView: ActiveViewMode;
	/** Active C2 container lens ("crates" or "subsystems"). */
	readonly c2Lens: C2LensMode;
	/** Active mixed-resolution frontier specification. */
	readonly frontier: FrontierSpec;
	/** Current live search query text. */
	readonly searchQuery: string;
	/** Latest salience result from SEARCH_SALIENCE. */
	readonly salienceResult: SalienceResult | null;
	/** Currently hovered C3 file ID. */
	readonly hoveredFileId: number | null;
	/** Currently selected node reference. */
	readonly selectedNode: NodeRef | null;
	/** Currently selected View B edge bundle. */
	readonly selectedEdge: LaidOutEdge | null;
	/** Currently selected View B C4 boundary port. */
	readonly selectedPort: LaidOutPort | null;
	/** Rectangularly brushed C3 file IDs. */
	readonly brushedFileIds: ReadonlySet<number>;
	/** Whether facade-unwrapped edges are active. */
	readonly unwrapFacades: boolean;
	/** Whether test-only files participate. */
	readonly includeTests: boolean;
	/** Optional active NodeGuardFlags filter bitmask (0 = all). */
	readonly guardFilterMask: number;
	/** Left topography rail collapse toggle. */
	readonly railCollapsed: boolean;
	/** Right inspector drawer collapse toggle. */
	readonly drawerCollapsed: boolean;
	/** Active Right Inspector Drawer tab. */
	readonly inspectorTab: InspectorTabMode;
	/** Active View B layout, density, routing, and C4 port configuration. */
	readonly layoutConfig: LayoutConfigState;
	/** Whether initial URL query/hash hydration has completed. */
	readonly urlHydrated: boolean;
	/** Non-blocking URL drift diagnostics, or null when clean. */
	readonly urlDriftNotice: UrlDriftNotice | null;
	/** Named cut-plane partitions S1..Sm. */
	readonly cutPartitions: readonly NodeSelection[];
	/** Virtually pruned C4 symbol IDs. */
	readonly prunedSymbolIds: readonly number[];
	/** Latest computed generalized cut-plane result. */
	readonly cutPlaneResult: CutPlaneResult | null;
	/** Map from dense file ID to 0-based partition index. */
	readonly cutPartitionByFile: ReadonlyMap<number, number>;
	/** Active local git diff or imported PR blast-radius overlay payload. */
	readonly diffOverlay: DiffOverlayPayload | null;
	/** Active imported PR blast-radius metadata, if any. */
	readonly prBlastRadius: ParsedPrBlastRadius | null;
	/** Active PR blast-radius slice scope ("blast" includes collapsed C2 fan-out; "files" keeps changed files only). */
	readonly prSliceScope: PrSliceScopeMode;
	/** Computed PR mixed-resolution frontier metadata (counts & C2 highlight keys). */
	readonly prFrontierResult: PrBlastFrontierResult | null;
	/** Derived diff blast-radius overlay computed from changed paths. */
	readonly diffOverlayResult: DiffOverlayResult | null;
	/** Whether /api/diff is currently loading. */
	readonly diffLoading: boolean;
	/** Last diff overlay error message, if any. */
	readonly diffError: string | null;
	/** Whether /api/refresh is currently running. */
	readonly refreshing: boolean;
	/** Last refresh status message, if any. */
	readonly refreshNotice: string | null;
	/** Last refresh error message, if any. */
	readonly refreshError: string | null;
	/** Measured renderer FPS. */
	readonly fps: number;
	/** Toggle active color theme between dark and light. */
	readonly toggleTheme: () => void;
	/** Reset view, selection, filters, overlays, and URL back to initial defaults. */
	readonly resetToInitialState: () => void;
	/** Switch between View A topography and View B subgraph. */
	readonly setActiveView: (view: ActiveViewMode) => void;
	/** Switch between Crates and Subsystems C2 lenses. */
	readonly setC2Lens: (lens: C2LensMode) => void;
	/** Apply a named frontier preset. */
	readonly applyPreset: (preset: "c1" | "c2-crates" | "c2-subsystems") => void;
	/** Update the search query string (triggers debounced Worker search). */
	readonly setSearchQuery: (query: string) => void;
	/** Append a facet pill token to the search query. */
	readonly appendSearchFacet: (facet: string) => void;
	/** Expand or collapse a C1 domain ID in the frontier. */
	readonly toggleExpandC1: (domainId: number) => void;
	/** Expand or collapse a C2 container ID in the frontier. */
	readonly toggleExpandC2: (containerId: number) => void;
	/** Set hovered C3 file ID. */
	readonly setHoveredFileId: (fileId: number | null) => void;
	/** Set selected node reference. */
	readonly setSelectedNode: (node: NodeRef | null) => void;
	/** Set selected View B edge bundle. */
	readonly setSelectedEdge: (edge: LaidOutEdge | null) => void;
	/** Set selected View B C4 boundary port. */
	readonly setSelectedPort: (port: LaidOutPort | null) => void;
	/** Clear active neighborhood isolation filter. */
	readonly clearIsolation: () => void;
	/** Replace brushed C3 file IDs. */
	readonly setBrushedFileIds: (ids: readonly number[]) => void;
	/** Toggle facade unwrapping. */
	readonly toggleUnwrapFacades: () => void;
	/** Toggle test file inclusion. */
	readonly toggleIncludeTests: () => void;
	/** Set guard filter bitmask. */
	readonly setGuardFilterMask: (mask: number) => void;
	/** Toggle left rail visibility. */
	readonly toggleRail: () => void;
	/** Toggle right drawer visibility. */
	readonly toggleDrawer: () => void;
	/** Switch Right Inspector Drawer tab. */
	readonly setInspectorTab: (tab: InspectorTabMode) => void;
	/** Update one or more View B layout configuration fields. */
	readonly setLayoutConfig: (patch: Partial<LayoutConfigState>) => void;
	/** Dismiss the amber URL drift recovery notice. */
	readonly dismissUrlDriftNotice: () => void;
	/** Build the canonical semantic share URL (short link when SHARE_KV is bound). */
	readonly buildShareUrl: (options?: BuildShareUrlOptions) => Promise<string>;
	/** Add a new empty cut-plane partition. */
	readonly addCutPartition: () => void;
	/** Remove a cut-plane partition by index. */
	readonly removeCutPartition: (index: number) => void;
	/** Assign a node to a cut-plane partition (keeping partitions disjoint). */
	readonly assignToCutPartition: (index: number, node: NodeRef) => void;
	/** Remove a node from a cut-plane partition. */
	readonly removeCutNode: (index: number, node: NodeRef) => void;
	/** Clear all cut-plane partitions and pruned symbols. */
	readonly clearCutPlane: () => void;
	/** Toggle virtual seam pruning for a C4 symbol ID. */
	readonly togglePrunedSymbol: (symbolId: number) => void;
	/** Toggle local git diff blast-radius overlay on/off. */
	readonly toggleDiffOverlay: () => Promise<void>;
	/** Apply a pasted PR blast-radius report overlay and optionally slice the subgraph. */
	readonly applyPrBlastRadius: (parsed: ParsedPrBlastRadius, sliceSubgraph: boolean) => void;
	/** Switch active PR slice between full C2 blast fan-out and changed files only. */
	readonly setPrSliceScope: (mode: PrSliceScopeMode) => void;
	/** Clear the imported PR blast-radius overlay. */
	readonly clearPrBlastRadius: () => void;
	/** Trigger local bundle refresh and re-initialize the Worker seamlessly. */
	readonly refreshAtlas: () => Promise<void>;
	/** Update measured FPS telemetry. */
	readonly setFps: (fps: number) => void;
	/** Isolate top search hits or brushed IDs into View B frontier. */
	readonly isolateHitsToSubgraph: () => void;
	/** Isolate a traced path file chain in View B without resetting camera. */
	readonly isolatePathInSubgraph: (fileIds: readonly number[]) => void;
}

const DEFAULT_FRONTIER: FrontierSpec = {
	c2Lens: "crates",
	expandedC1: [],
	expandedC2: [],
	includeTests: false,
};

const DEFAULT_LAYOUT_CONFIG: LayoutConfigState = {
	algorithm: "layered",
	groupMode: "hierarchy",
	direction: "LR",
	density: "standard",
	routing: "orthogonal",
	showC4Ports: true,
};

function domainKeyById(meta: RevealMetaFile, id: number): string | null {
	return meta.domains.find((entry) => entry.id === id)?.key ?? null;
}

function cratePackageById(meta: RevealMetaFile, id: number): string | null {
	return meta.crates.find((entry) => entry.id === id)?.package ?? null;
}

function subsystemNameById(meta: RevealMetaFile, id: number): string | null {
	return meta.subsystems.find((entry) => entry.id === id)?.name ?? null;
}

function c2NameById(
	meta: RevealMetaFile,
	lens: "crates" | "subsystems",
	id: number,
): string | null {
	return lens === "crates" ? cratePackageById(meta, id) : subsystemNameById(meta, id);
}

function selectorForNodeRef(
	meta: RevealMetaFile,
	fallbackLens: "crates" | "subsystems",
	ref: NodeRef,
): string | null {
	if (ref.level === 1) {
		const key = domainKeyById(meta, ref.id);
		return key === null ? null : `c1:${key}`;
	}
	if (ref.level === 2) {
		const lens = ref.c2Lens ?? fallbackLens;
		const name = c2NameById(meta, lens, ref.id);
		if (name === null) {
			return null;
		}
		return `c2:${lens === "crates" ? "crates" : "subs"}:${name}`;
	}
	if (ref.level === 3) {
		const record = meta.files[ref.id];
		if (record === undefined) {
			return null;
		}
		return `c3:${record[0].replaceAll("\\", "/")}`;
	}
	return null;
}

function serializePrForUrl(
	meta: RevealMetaFile,
	parsed: ParsedPrBlastRadius,
	scope: PrSliceScopeMode,
): SerializedPrBlastRadius {
	const files =
		parsed.effectiveSeedPaths.length > 0 ? parsed.effectiveSeedPaths : parsed.filePaths;
	const downstream =
		parsed.downstreamCrates.length > 0
			? parsed.downstreamCrates
			: parsed.matchedDownstreamCrateIds
					.map((id) => cratePackageById(meta, id))
					.filter((value): value is string => value !== null);
	return {
		tier: parsed.tier,
		score: parsed.score,
		files: [...files],
		downstreamCrates: [...downstream],
		scope,
	};
}

function prUrlKey(pr: SerializedPrBlastRadius | null): string {
	if (pr === null) {
		return "";
	}
	return `${pr.tier ?? ""}|${pr.score ?? ""}|${pr.files.join(",")}|${pr.downstreamCrates.join(",")}|${pr.scope}`;
}

function hydratedPrToParsed(
	hydrated: HydratedUrlState["prBlastRadius"],
): ParsedPrBlastRadius | null {
	if (hydrated === null) {
		return null;
	}
	return {
		format: "paths",
		tier: hydrated.tier,
		score: hydrated.score,
		filePaths: [...hydrated.filePaths],
		matchedFileIds: [...hydrated.fileIds],
		unmatchedFilePaths: [],
		touchedCrates: [],
		matchedCrateIds: [],
		downstreamCrates: [...hydrated.downstreamCrates],
		matchedDownstreamCrateIds: [...hydrated.downstreamCrateIds],
		touchedSubsystems: [],
		matchedSubsystemIds: [],
		effectiveSeedFileIds: [...hydrated.fileIds],
		effectiveSeedPaths: [...hydrated.filePaths],
		seedSource: hydrated.fileIds.length > 0 ? "files" : "none",
	};
}

const RevealStoreContext = createContext<RevealUiState | null>(null);

interface LoadedBundleParts {
	readonly manifest: RevealManifest;
	readonly meta: RevealMetaFile;
	readonly parsed: ParsedVeratop1;
	readonly graphTransferBuf: ArrayBuffer;
	readonly bm25Buf: ArrayBuffer;
}

async function fetchBundleParts(): Promise<LoadedBundleParts> {
	const manifestRes = await fetch("/api/graph/manifest");
	if (!manifestRes.ok) {
		throw new Error(`manifest HTTP ${manifestRes.status}`);
	}
	const manifest = (await manifestRes.json()) as RevealManifest;
	const shaParam = encodeURIComponent(manifest.commit_sha);
	const [metaRes, graphRes, bm25Res] = await Promise.all([
		fetch(`/api/graph/bundle/meta?sha=${shaParam}`),
		fetch(`/api/graph/bundle/graph?sha=${shaParam}`),
		fetch(`/api/graph/bundle/bm25?sha=${shaParam}`),
	]);
	if (!metaRes.ok || !graphRes.ok || !bm25Res.ok) {
		throw new Error("failed to fetch atlas bundle parts");
	}
	const [meta, graphBuf, bm25Buf] = await Promise.all([
		metaRes.json() as Promise<RevealMetaFile>,
		graphRes.arrayBuffer(),
		bm25Res.arrayBuffer(),
	]);
	const mainThreadGraphBuf = graphBuf.slice(0);
	const parsed = parseVeratop1(mainThreadGraphBuf, meta.files.length);
	return { manifest, meta, parsed, graphTransferBuf: graphBuf, bm25Buf };
}

function sameNodeRef(a: NodeRef, b: NodeRef): boolean {
	return a.level === b.level && a.id === b.id && (a.c2Lens ?? "") === (b.c2Lens ?? "");
}

/**
 * Provider mounting the dedicated Web Worker, loading the initial bundle, and exposing UI state.
 *
 * @param props - Provider children.
 * @returns Context provider element.
 */
export function RevealStoreProvider(props: { readonly children: ReactNode }): ReactNode {
	const [status, setStatus] = useState<LoadStatus>("loading");
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const [manifest, setManifest] = useState<RevealManifest | null>(null);
	const [meta, setMeta] = useState<RevealMetaFile | null>(null);
	const [parsedGraph, setParsedGraph] = useState<ParsedVeratop1 | null>(null);
	const [workerClient, setWorkerClient] = useState<RevealWorkerClient | null>(null);

	const [theme, setTheme] = useState<ThemeMode>("dark");
	const [activeView, setActiveViewState] = useState<ActiveViewMode>("subgraph");
	const [c2Lens, setC2LensState] = useState<C2LensMode>("crates");
	const [frontier, setFrontier] = useState<FrontierSpec>(DEFAULT_FRONTIER);
	const [searchQuery, setSearchQueryState] = useState("");
	const [salienceResult, setSalienceResult] = useState<SalienceResult | null>(null);
	const [hoveredFileId, setHoveredFileId] = useState<number | null>(null);
	const [selectedNode, setSelectedNode] = useState<NodeRef | null>(null);
	const [selectedEdge, setSelectedEdge] = useState<LaidOutEdge | null>(null);
	const [selectedPort, setSelectedPort] = useState<LaidOutPort | null>(null);
	const [brushedFileIds, setBrushedSet] = useState<ReadonlySet<number>>(() => new Set<number>());
	const [unwrapFacades, setUnwrapFacades] = useState(false);
	const [includeTests, setIncludeTests] = useState(false);
	const [guardFilterMask, setGuardFilterMask] = useState(0);
	const [railCollapsed, setRailCollapsed] = useState(false);
	const [drawerCollapsed, setDrawerCollapsed] = useState(false);

	useEffect(() => {
		const width = window.innerWidth;
		if (width < 1300) {
			queueMicrotask(() => {
				setDrawerCollapsed(true);
				if (width < 900) {
					setRailCollapsed(true);
				}
			});
		}
	}, []);
	const [inspectorTab, setInspectorTab] = useState<InspectorTabMode>("inspect");
	const [layoutConfig, setLayoutConfigState] = useState<LayoutConfigState>(DEFAULT_LAYOUT_CONFIG);
	const [urlHydrated, setUrlHydrated] = useState(false);
	const [urlDriftNotice, setUrlDriftNotice] = useState<UrlDriftNotice | null>(null);
	const [urlHistoryTick, setUrlHistoryTick] = useState(0);
	const [cutPartitions, setCutPartitions] = useState<readonly NodeSelection[]>([]);
	const [prunedSymbolIds, setPrunedSymbolIds] = useState<readonly number[]>([]);
	const [cutPlaneResult, setCutPlaneResult] = useState<CutPlaneResult | null>(null);
	const [diffOverlay, setDiffOverlay] = useState<DiffOverlayPayload | null>(null);
	const [prBlastRadius, setPrBlastRadius] = useState<ParsedPrBlastRadius | null>(null);
	const [prSliceScope, setPrSliceScopeState] = useState<PrSliceScopeMode>("blast");
	const [diffLoading, setDiffLoading] = useState(false);
	const [diffError, setDiffError] = useState<string | null>(null);
	const [refreshing, setRefreshing] = useState(false);
	const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
	const [refreshError, setRefreshError] = useState<string | null>(null);
	const [fps, setFps] = useState(60);

	const searchTimerRef = useRef<number | null>(null);
	const hydrationStartedRef = useRef(false);
	const hydratedRef = useRef(false);
	const lastUrlStateRef = useRef<SerializedUrlState | null>(null);
	const popstateGuardRef = useRef(false);
	const historySeqRef = useRef(0);
	const popstateSeqRef = useRef(0);

	const applyUrlHydration = useCallback(
		(
			hydrated: HydratedUrlState,
			metaDoc: RevealMetaFile,
			graph: ParsedVeratop1 | null,
		): void => {
			const nextIncludeTests = hydrated.includeTests;
			const nextUnwrap = hydrated.unwrapFacades;
			const nextLens = hydrated.c2Lens;
			setC2LensState(nextLens);
			setInspectorTab(hydrated.tab);
			setSearchQueryState(hydrated.query);
			if (hydrated.query.trim() === "") {
				setSalienceResult(null);
			}
			setIncludeTests(nextIncludeTests);
			setUnwrapFacades(nextUnwrap);
			setLayoutConfigState((prev) => ({
				...prev,
				algorithm: hydrated.layout,
				groupMode: hydrated.groupMode,
				direction: hydrated.direction,
				density: hydrated.density,
				routing: hydrated.routing,
			}));
			setCutPartitions(hydrated.cutPartitions);
			setSelectedNode(hydrated.selected);
			setSelectedEdge(null);
			setSelectedPort(null);
			setBrushedSet(new Set<number>());

			let nextFrontier: FrontierSpec = {
				c2Lens: nextLens,
				expandedC1: [...hydrated.expandedC1],
				expandedC2: [...hydrated.expandedC2],
				includeTests: nextIncludeTests,
			};
			const parsedPr = hydratedPrToParsed(hydrated.prBlastRadius);
			if (parsedPr !== null && graph !== null && parsedPr.effectiveSeedFileIds.length > 0) {
				const payload = prBlastRadiusToOverlayPayload(parsedPr);
				const overlay = applyDiffOverlay(graph, metaDoc, payload.changed_paths, {
					includeTests: nextIncludeTests,
					unwrapFacades: nextUnwrap,
				});
				const scope = hydrated.prBlastRadius?.scope ?? "blast";
				setPrBlastRadius(parsedPr);
				setPrSliceScopeState(scope);
				setDiffOverlay(payload);
				setDiffError(null);
				nextFrontier = buildPrBlastRadiusFrontier(parsedPr, overlay, metaDoc, graph, {
					c2Lens: nextLens,
					includeTests: nextIncludeTests,
					unwrapFacades: nextUnwrap,
					scopeMode: scope,
				}).frontier;
				setActiveViewState("subgraph");
			} else {
				setActiveViewState(hydrated.view);
				setPrBlastRadius(null);
				setDiffOverlay(null);
				setDiffError(null);
			}
			setFrontier(nextFrontier);
			setUrlDriftNotice(
				hydrated.missingTargets.length > 0 || hydrated.shaMismatch
					? {
							shaMismatch: hydrated.shaMismatch,
							urlSha: hydrated.sha,
							missingTargets: hydrated.missingTargets,
						}
					: null,
			);
			setUrlHistoryTick((prev) => prev + 1);
		},
		[],
	);

	const buildSerializedUrlState = useCallback(
		(options?: BuildShareUrlOptions): SerializedUrlState | null => {
			if (meta === null) {
				return null;
			}
			const expandedC1 = frontier.expandedC1
				.map((id) => domainKeyById(meta, id))
				.filter((value): value is string => value !== null);
			const expandedC2 = frontier.expandedC2
				.map((id) => c2NameById(meta, c2Lens, id))
				.filter((value): value is string => value !== null);
			const selected =
				selectedNode === null ? null : selectorForNodeRef(meta, c2Lens, selectedNode);
			const partitions = cutPartitions.map((partition) =>
				partition.nodeIds
					.map((ref) => selectorForNodeRef(meta, c2Lens, ref))
					.filter((value): value is string => value !== null),
			);
			const effectivePr =
				options?.prBlastRadius !== undefined ? options.prBlastRadius : prBlastRadius;
			const effectiveScope = options?.prScope ?? prSliceScope;
			const prBlastRadiusForUrl =
				effectivePr === null ? null : serializePrForUrl(meta, effectivePr, effectiveScope);
			return {
				view: activeView,
				lens: c2Lens === "subsystems" ? "subs" : "crates",
				tab: inspectorTab,
				expandedC1,
				expandedC2,
				selected,
				query: searchQuery,
				unwrapFacades,
				includeTests,
				layout: layoutConfig.algorithm,
				groupMode: layoutConfig.groupMode,
				direction: layoutConfig.direction,
				density: layoutConfig.density,
				routing: layoutConfig.routing,
				cutPartitions: partitions,
				prBlastRadius: prBlastRadiusForUrl,
				sha: null,
			};
		},
		[
			meta,
			activeView,
			c2Lens,
			inspectorTab,
			frontier,
			selectedNode,
			cutPartitions,
			prBlastRadius,
			prSliceScope,
			searchQuery,
			unwrapFacades,
			includeTests,
			layoutConfig,
		],
	);

	const buildShareUrl = useCallback(
		async (options?: BuildShareUrlOptions): Promise<string> => {
			const serialized = buildSerializedUrlState(options);
			const encoded = serialized === null ? "" : await encodeUrlState(serialized);
			const origin = window.location.origin;
			const basePath = window.location.pathname.startsWith("/s/")
				? "/"
				: window.location.pathname || "/";
			return `${origin}${basePath}${encoded}`;
		},
		[buildSerializedUrlState],
	);

	const setActiveView = useCallback((view: ActiveViewMode) => {
		setActiveViewState(view);
	}, []);

	const setLayoutConfig = useCallback((patch: Partial<LayoutConfigState>) => {
		setLayoutConfigState((prev) => ({ ...prev, ...patch }));
	}, []);

	const dismissUrlDriftNotice = useCallback(() => {
		setUrlDriftNotice(null);
	}, []);

	useEffect(() => {
		let cancelled = false;
		const worker = new Worker(new URL("../../worker/reveal.worker.ts", import.meta.url), {
			type: "module",
		});
		const client = createRevealWorkerClient(worker);

		const loadInitial = async (): Promise<void> => {
			try {
				const parts = await fetchBundleParts();
				if (cancelled) {
					return;
				}
				await client.initBundle(parts.meta, parts.graphTransferBuf, parts.bm25Buf);
				if (cancelled) {
					return;
				}
				setManifest(parts.manifest);
				setMeta(parts.meta);
				setParsedGraph(parts.parsed);
				setWorkerClient(client);
				setStatus("ready");
			} catch (err) {
				if (cancelled) {
					return;
				}
				setErrorMessage(err instanceof Error ? err.message : "failed to load bundle");
				setStatus("error");
			}
		};
		void loadInitial();

		return () => {
			cancelled = true;
			worker.terminate();
		};
	}, []);

	// Debounced (16 ms) Worker salience query whenever searchQuery / includeTests changes.
	useEffect(() => {
		if (status !== "ready" || workerClient === null) {
			return;
		}
		if (searchTimerRef.current !== null) {
			window.clearTimeout(searchTimerRef.current);
		}
		const trimmed = searchQuery.trim();
		if (trimmed === "") {
			return;
		}
		searchTimerRef.current = window.setTimeout(() => {
			searchTimerRef.current = null;
			void workerClient
				.searchSalience(trimmed, includeTests, 60)
				.then((result) => {
					setSalienceResult(result);
				})
				.catch(() => {
					// Keep previous salience result if superseded/failed.
				});
		}, 16);
		return () => {
			if (searchTimerRef.current !== null) {
				window.clearTimeout(searchTimerRef.current);
				searchTimerRef.current = null;
			}
		};
	}, [status, workerClient, searchQuery, includeTests]);

	useEffect(() => {
		document.documentElement.dataset.theme = theme;
	}, [theme]);

	useEffect(() => {
		if (
			hydrationStartedRef.current ||
			status !== "ready" ||
			meta === null ||
			parsedGraph === null
		) {
			return;
		}
		hydrationStartedRef.current = true;
		let cancelled = false;
		let applied = false;
		void (async () => {
			try {
				const decoded = await decodeUrlState(
					`${window.location.search}${window.location.hash}`,
				);
				if (cancelled) {
					return;
				}
				const hydrated = hydrateUrlState(decoded, meta);
				hydratedRef.current = true;
				applyUrlHydration(hydrated, meta, parsedGraph);
				setUrlHydrated(true);
				applied = true;
			} catch {
				if (!cancelled) {
					hydratedRef.current = true;
					setUrlHydrated(true);
					setUrlHistoryTick((prev) => prev + 1);
					applied = true;
				}
			} finally {
				if (!applied && !cancelled) {
					hydrationStartedRef.current = false;
				}
			}
		})();
		return () => {
			cancelled = true;
			if (!applied) {
				hydrationStartedRef.current = false;
			}
		};
	}, [status, meta, parsedGraph, applyUrlHydration]);

	useEffect(() => {
		if (status !== "ready" || meta === null) {
			return;
		}
		const onPopState = (): void => {
			const seq = popstateSeqRef.current + 1;
			popstateSeqRef.current = seq;
			void (async () => {
				const decoded = await decodeUrlState(
					`${window.location.search}${window.location.hash}`,
				);
				if (seq !== popstateSeqRef.current) {
					return;
				}
				const hydrated = hydrateUrlState(decoded, meta);
				popstateGuardRef.current = true;
				lastUrlStateRef.current = decoded;
				applyUrlHydration(hydrated, meta, parsedGraph);
			})();
		};
		window.addEventListener("popstate", onPopState);
		return () => {
			window.removeEventListener("popstate", onPopState);
		};
	}, [status, meta, parsedGraph, applyUrlHydration]);

	useEffect(() => {
		if (!hydratedRef.current || status !== "ready" || meta === null) {
			return;
		}
		const serialized = buildSerializedUrlState();
		if (serialized === null) {
			return;
		}
		const seq = historySeqRef.current + 1;
		historySeqRef.current = seq;
		void encodeUrlState(serialized).then((encoded) => {
			if (seq !== historySeqRef.current) {
				return;
			}
			const current = `${window.location.search}${window.location.hash}`;
			const prev = lastUrlStateRef.current;
			const suppressed = popstateGuardRef.current;
			popstateGuardRef.current = false;
			const isNavJump =
				!suppressed &&
				prev !== null &&
				(serialized.view !== prev.view ||
					serialized.lens !== prev.lens ||
					serialized.expandedC1.join("\u0000") !== prev.expandedC1.join("\u0000") ||
					serialized.expandedC2.join("\u0000") !== prev.expandedC2.join("\u0000") ||
					prUrlKey(serialized.prBlastRadius) !== prUrlKey(prev.prBlastRadius));
			lastUrlStateRef.current = serialized;
			if (encoded === current) {
				return;
			}
			const nextUrl = `${window.location.pathname}${encoded}`;
			if (isNavJump) {
				window.history.pushState(null, "", nextUrl);
			} else {
				window.history.replaceState(null, "", nextUrl);
			}
		});
	}, [status, meta, urlHistoryTick, buildSerializedUrlState]);

	const toggleTheme = useCallback(() => {
		setTheme((prev) => (prev === "dark" ? "light" : "dark"));
	}, []);

	const resetToInitialState = useCallback(() => {
		setActiveViewState("subgraph");
		setC2LensState("crates");
		setFrontier(DEFAULT_FRONTIER);
		setSearchQueryState("");
		setSalienceResult(null);
		setHoveredFileId(null);
		setSelectedNode(null);
		setSelectedEdge(null);
		setSelectedPort(null);
		setBrushedSet(new Set<number>());
		setUnwrapFacades(false);
		setIncludeTests(false);
		setGuardFilterMask(0);
		setInspectorTab("inspect");
		setLayoutConfigState(DEFAULT_LAYOUT_CONFIG);
		setUrlDriftNotice(null);
		setCutPartitions([]);
		setPrunedSymbolIds([]);
		setCutPlaneResult(null);
		setDiffOverlay(null);
		setDiffError(null);
		setPrBlastRadius(null);
		setPrSliceScopeState("blast");
		if (typeof window !== "undefined") {
			window.history.replaceState(null, "", window.location.pathname);
		}
	}, []);

	const setC2Lens = useCallback((lens: C2LensMode) => {
		setC2LensState(lens);
		setFrontier((prev) => ({ ...prev, c2Lens: lens, expandedC2: [] }));
	}, []);

	const applyPreset = useCallback(
		(preset: "c1" | "c2-crates" | "c2-subsystems") => {
			if (meta === null) {
				return;
			}
			if (preset === "c1") {
				setFrontier({
					c2Lens,
					expandedC1: [],
					expandedC2: [],
					includeTests,
				});
				return;
			}
			if (preset === "c2-crates") {
				setC2LensState("crates");
				setFrontier({
					c2Lens: "crates",
					expandedC1: meta.domains.map((d) => d.id),
					expandedC2: [],
					includeTests,
				});
				return;
			}
			setC2LensState("subsystems");
			setFrontier({
				c2Lens: "subsystems",
				expandedC1: meta.domains.map((d) => d.id),
				expandedC2: [],
				includeTests,
			});
		},
		[meta, c2Lens, includeTests],
	);

	const setSearchQuery = useCallback((query: string) => {
		setSearchQueryState(query);
		if (query.trim() === "") {
			setSalienceResult(null);
		}
	}, []);

	const appendSearchFacet = useCallback((facet: string) => {
		setSearchQueryState((prev) => {
			if (prev.includes(facet)) {
				return prev;
			}
			return prev.trim() === "" ? facet : `${prev.trim()} ${facet}`;
		});
	}, []);

	const toggleExpandC1 = useCallback((domainId: number) => {
		setFrontier((prev) => {
			const exists = prev.expandedC1.includes(domainId);
			return {
				...prev,
				expandedC1: exists
					? prev.expandedC1.filter((id) => id !== domainId)
					: [...prev.expandedC1, domainId],
			};
		});
	}, []);

	const toggleExpandC2 = useCallback((containerId: number) => {
		setFrontier((prev) => {
			const exists = prev.expandedC2.includes(containerId);
			return {
				...prev,
				expandedC2: exists
					? prev.expandedC2.filter((id) => id !== containerId)
					: [...prev.expandedC2, containerId],
			};
		});
	}, []);

	const setBrushedFileIds = useCallback((ids: readonly number[]) => {
		setBrushedSet(new Set(ids));
	}, []);

	const clearIsolation = useCallback(() => {
		setFrontier((prev) => {
			const { isolatedNodeIds: _iso, hopRadius: _hop, ...rest } = prev;
			void _iso;
			void _hop;
			return rest;
		});
	}, []);

	const toggleUnwrapFacades = useCallback(() => {
		setUnwrapFacades((prev) => !prev);
	}, []);

	const toggleIncludeTests = useCallback(() => {
		setIncludeTests((prev) => {
			const next = !prev;
			setFrontier((f) => ({ ...f, includeTests: next }));
			return next;
		});
	}, []);

	const toggleRail = useCallback(() => {
		setRailCollapsed((prev) => !prev);
	}, []);

	const toggleDrawer = useCallback(() => {
		setDrawerCollapsed((prev) => !prev);
	}, []);

	// Recompute generalized cut-plane whenever partitions, facade mode, or pruned symbols change.
	useEffect(() => {
		if (status !== "ready" || workerClient === null) {
			return;
		}
		const nonEmpty = cutPartitions.filter((p) => p.nodeIds.length > 0);
		if (nonEmpty.length === 0) {
			queueMicrotask(() => {
				setCutPlaneResult(null);
			});
			return;
		}
		let cancelled = false;
		void workerClient
			.computeCutPlane(nonEmpty, unwrapFacades, prunedSymbolIds)
			.then((res) => {
				if (!cancelled) {
					setCutPlaneResult(res);
				}
			})
			.catch(() => {
				// Leave previous cut-plane visible on transient error.
			});
		return () => {
			cancelled = true;
		};
	}, [status, workerClient, cutPartitions, unwrapFacades, prunedSymbolIds]);

	const cutPartitionByFile = useMemo<ReadonlyMap<number, number>>(() => {
		const map = new Map<number, number>();
		if (meta === null) {
			return map;
		}
		const limit = includeTests ? meta.files.length : meta.meta.prod_file_count;
		for (let pIdx = 0; pIdx < cutPartitions.length; pIdx += 1) {
			const partition = cutPartitions[pIdx];
			if (partition === undefined) {
				continue;
			}
			for (const ref of partition.nodeIds) {
				for (const fileId of resolveNodeRefFileIds(ref, meta, limit)) {
					map.set(fileId, pIdx);
				}
			}
		}
		return map;
	}, [meta, cutPartitions, includeTests]);

	const addCutPartition = useCallback(() => {
		setCutPartitions((prev) => [...prev, { label: `S${prev.length + 1}`, nodeIds: [] }]);
		setInspectorTab("cutplane");
	}, []);

	const removeCutPartition = useCallback((index: number) => {
		setCutPartitions((prev) =>
			prev.filter((_, i) => i !== index).map((part, i) => ({ ...part, label: `S${i + 1}` })),
		);
	}, []);

	const assignToCutPartition = useCallback((index: number, node: NodeRef) => {
		setCutPartitions((prev) => {
			const next: NodeSelection[] = prev.map((part) => ({
				...part,
				nodeIds: part.nodeIds.filter((existing) => !sameNodeRef(existing, node)),
			}));
			while (next.length <= index) {
				next.push({ label: `S${next.length + 1}`, nodeIds: [] });
			}
			const target = next[index];
			if (target !== undefined) {
				next[index] = {
					...target,
					label: target.label ?? `S${index + 1}`,
					nodeIds: [...target.nodeIds, node],
				};
			}
			return next;
		});
		setDrawerCollapsed(false);
		setInspectorTab("cutplane");
	}, []);

	const removeCutNode = useCallback((index: number, node: NodeRef) => {
		setCutPartitions((prev) =>
			prev.map((part, i) =>
				i === index
					? {
							...part,
							nodeIds: part.nodeIds.filter(
								(existing) => !sameNodeRef(existing, node),
							),
						}
					: part,
			),
		);
	}, []);

	const clearCutPlane = useCallback(() => {
		setCutPartitions([]);
		setPrunedSymbolIds([]);
		setCutPlaneResult(null);
	}, []);

	const togglePrunedSymbol = useCallback((symbolId: number) => {
		setPrunedSymbolIds((prev) =>
			prev.includes(symbolId) ? prev.filter((id) => id !== symbolId) : [...prev, symbolId],
		);
	}, []);

	const refreshAtlas = useCallback(async () => {
		if (workerClient === null) {
			return;
		}
		setRefreshing(true);
		setRefreshError(null);
		setRefreshNotice(null);
		try {
			const response = await fetch("/api/refresh", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: "{}",
			});
			if (!response.ok) {
				throw new Error(`refresh HTTP ${response.status}`);
			}
			const result = (await response.json()) as RefreshResult;
			if (!result.ok) {
				throw new Error("refresh failed");
			}
			const parts = await fetchBundleParts();
			await workerClient.initBundle(parts.meta, parts.graphTransferBuf, parts.bm25Buf);
			setManifest(parts.manifest);
			setMeta(parts.meta);
			setParsedGraph(parts.parsed);
			setRefreshNotice(
				`Refreshed · ${result.total_files ?? parts.meta.meta.total_file_count} files`,
			);
		} catch (err) {
			setRefreshError(err instanceof Error ? err.message : "refresh failed");
		} finally {
			setRefreshing(false);
		}
	}, [workerClient]);

	const toggleDiffOverlay = useCallback(async () => {
		if (diffOverlay !== null) {
			setDiffOverlay(null);
			setPrBlastRadius(null);
			setDiffError(null);
			return;
		}
		if (diffLoading) {
			return;
		}
		if (manifest !== null && manifest.mode !== "local") {
			setDiffError("diff overlay is local-mode only");
			return;
		}
		setDiffLoading(true);
		setDiffError(null);
		try {
			const response = await fetch("/api/diff?base=HEAD");
			if (response.status === 204) {
				setDiffOverlay(null);
				setDiffError("no local diff available");
				return;
			}
			if (!response.ok) {
				throw new Error(`diff HTTP ${response.status}`);
			}
			const payload = (await response.json()) as DiffOverlayPayload;
			setPrBlastRadius(null);
			setDiffOverlay(payload);
		} catch (err) {
			setDiffError(err instanceof Error ? err.message : "diff overlay failed");
		} finally {
			setDiffLoading(false);
		}
	}, [diffOverlay, diffLoading, manifest]);

	const diffOverlayResult = useMemo<DiffOverlayResult | null>(() => {
		if (diffOverlay === null || parsedGraph === null || meta === null) {
			return null;
		}
		return applyDiffOverlay(parsedGraph, meta, diffOverlay.changed_paths, {
			includeTests,
			unwrapFacades,
		});
	}, [diffOverlay, parsedGraph, meta, includeTests, unwrapFacades]);

	const prFrontierResult = useMemo<PrBlastFrontierResult | null>(() => {
		if (prBlastRadius === null || meta === null) {
			return null;
		}
		return buildPrBlastRadiusFrontier(prBlastRadius, diffOverlayResult, meta, parsedGraph, {
			c2Lens,
			includeTests,
			unwrapFacades,
			scopeMode: prSliceScope,
		});
	}, [
		prBlastRadius,
		diffOverlayResult,
		meta,
		parsedGraph,
		c2Lens,
		includeTests,
		unwrapFacades,
		prSliceScope,
	]);

	const isolatePathInSubgraph = useCallback(
		(fileIds: readonly number[]) => {
			if (meta === null || fileIds.length === 0) {
				return;
			}
			const seeds: NodeRef[] = fileIds.slice(0, 120).map((id) => ({ level: 3, id }));
			setFrontier((prev) => {
				const expandedC1 = new Set(prev.expandedC1);
				const expandedC2 = new Set(prev.expandedC2);
				const limit = prev.includeTests
					? Math.min(meta.files.length, meta.meta.total_file_count)
					: Math.min(meta.meta.prod_file_count, meta.files.length);
				for (const fileId of fileIds) {
					if (fileId < 0 || fileId >= limit) {
						continue;
					}
					const record = meta.files[fileId];
					if (record === undefined) {
						continue;
					}
					expandedC1.add(record[3]);
					expandedC2.add(prev.c2Lens === "crates" ? record[1] : record[2]);
				}
				return {
					...prev,
					expandedC1: Array.from(expandedC1).toSorted((left, right) => left - right),
					expandedC2: Array.from(expandedC2).toSorted((left, right) => left - right),
					isolatedNodeIds: seeds,
					hopRadius: { up: 0, down: 0 },
				};
			});
			setActiveView("subgraph");
		},
		[meta, setActiveView],
	);

	const clearPrBlastRadius = useCallback(() => {
		setPrBlastRadius(null);
		setDiffOverlay(null);
		setDiffError(null);
		clearIsolation();
	}, [clearIsolation]);

	const setPrSliceScope = useCallback(
		(mode: PrSliceScopeMode) => {
			setPrSliceScopeState(mode);
			if (prBlastRadius === null || meta === null) {
				return;
			}
			const nextFrontier = buildPrBlastRadiusFrontier(
				prBlastRadius,
				diffOverlayResult,
				meta,
				parsedGraph,
				{
					c2Lens,
					includeTests,
					unwrapFacades,
					scopeMode: mode,
				},
			);
			setFrontier(nextFrontier.frontier);
			setActiveView("subgraph");
		},
		[
			prBlastRadius,
			diffOverlayResult,
			meta,
			parsedGraph,
			c2Lens,
			includeTests,
			unwrapFacades,
			setActiveView,
		],
	);

	const applyPrBlastRadius = useCallback(
		(parsed: ParsedPrBlastRadius, sliceSubgraph: boolean) => {
			if (parsed.effectiveSeedFileIds.length === 0) {
				return;
			}
			const payload = prBlastRadiusToOverlayPayload(parsed);
			const nextOverlay =
				parsedGraph !== null && meta !== null
					? applyDiffOverlay(parsedGraph, meta, payload.changed_paths, {
							includeTests,
							unwrapFacades,
						})
					: null;
			setPrBlastRadius(parsed);
			setPrSliceScopeState("blast");
			setDiffOverlay(payload);
			setDiffError(null);
			if (sliceSubgraph && meta !== null) {
				const nextFrontier = buildPrBlastRadiusFrontier(
					parsed,
					nextOverlay,
					meta,
					parsedGraph,
					{
						c2Lens,
						includeTests,
						unwrapFacades,
						scopeMode: "blast",
					},
				);
				setFrontier(nextFrontier.frontier);
				setActiveView("subgraph");
			}
		},
		[parsedGraph, meta, c2Lens, includeTests, unwrapFacades, setActiveView],
	);

	const isolateHitsToSubgraph = useCallback(() => {
		const seeds: NodeRef[] = [];
		if (brushedFileIds.size > 0) {
			for (const id of Array.from(brushedFileIds).slice(0, 40)) {
				seeds.push({ level: 3, id });
			}
		} else if (salienceResult !== null && salienceResult.topHits.length > 0) {
			for (const hit of salienceResult.topHits.slice(0, 24)) {
				seeds.push({ level: 3, id: hit.fileId });
			}
		}
		if (seeds.length === 0) {
			return;
		}
		setFrontier((prev) => ({
			...prev,
			isolatedNodeIds: seeds,
			hopRadius: { up: 1, down: 1 },
		}));
		setActiveView("subgraph");
	}, [brushedFileIds, salienceResult, setActiveView]);

	const value = useMemo<RevealUiState>(
		() => ({
			status,
			errorMessage,
			manifest,
			meta,
			parsedGraph,
			workerClient,
			theme,
			activeView,
			c2Lens,
			frontier,
			searchQuery,
			salienceResult,
			hoveredFileId,
			selectedNode,
			selectedEdge,
			selectedPort,
			brushedFileIds,
			unwrapFacades,
			includeTests,
			guardFilterMask,
			railCollapsed,
			drawerCollapsed,
			inspectorTab,
			cutPartitions,
			prunedSymbolIds,
			cutPlaneResult,
			cutPartitionByFile,
			diffOverlay,
			prBlastRadius,
			prSliceScope,
			prFrontierResult,
			diffOverlayResult,
			diffLoading,
			diffError,
			refreshing,
			refreshNotice,
			refreshError,
			fps,
			toggleTheme,
			resetToInitialState,
			setActiveView,
			setC2Lens,
			applyPreset,
			setSearchQuery,
			appendSearchFacet,
			toggleExpandC1,
			toggleExpandC2,
			setHoveredFileId,
			setSelectedNode,
			setSelectedEdge,
			setSelectedPort,
			clearIsolation,
			setBrushedFileIds,
			toggleUnwrapFacades,
			toggleIncludeTests,
			setGuardFilterMask,
			toggleRail,
			toggleDrawer,
			setInspectorTab,
			addCutPartition,
			removeCutPartition,
			assignToCutPartition,
			removeCutNode,
			clearCutPlane,
			togglePrunedSymbol,
			toggleDiffOverlay,
			applyPrBlastRadius,
			setPrSliceScope,
			clearPrBlastRadius,
			refreshAtlas,
			setFps,
			isolateHitsToSubgraph,
			isolatePathInSubgraph,
			layoutConfig,
			urlHydrated,
			urlDriftNotice,
			setLayoutConfig,
			dismissUrlDriftNotice,
			buildShareUrl,
		}),
		[
			status,
			errorMessage,
			manifest,
			meta,
			parsedGraph,
			workerClient,
			theme,
			activeView,
			c2Lens,
			frontier,
			searchQuery,
			salienceResult,
			hoveredFileId,
			selectedNode,
			selectedEdge,
			selectedPort,
			brushedFileIds,
			unwrapFacades,
			includeTests,
			guardFilterMask,
			railCollapsed,
			drawerCollapsed,
			inspectorTab,
			cutPartitions,
			prunedSymbolIds,
			cutPlaneResult,
			cutPartitionByFile,
			diffOverlay,
			prBlastRadius,
			prSliceScope,
			prFrontierResult,
			diffOverlayResult,
			diffLoading,
			diffError,
			refreshing,
			refreshNotice,
			refreshError,
			fps,
			toggleTheme,
			resetToInitialState,
			setC2Lens,
			applyPreset,
			setSearchQuery,
			appendSearchFacet,
			toggleExpandC1,
			toggleExpandC2,
			setBrushedFileIds,
			clearIsolation,
			toggleUnwrapFacades,
			toggleIncludeTests,
			toggleRail,
			toggleDrawer,
			addCutPartition,
			removeCutPartition,
			assignToCutPartition,
			removeCutNode,
			clearCutPlane,
			togglePrunedSymbol,
			toggleDiffOverlay,
			applyPrBlastRadius,
			setPrSliceScope,
			clearPrBlastRadius,
			refreshAtlas,
			isolateHitsToSubgraph,
			isolatePathInSubgraph,
			layoutConfig,
			urlHydrated,
			urlDriftNotice,
			setActiveView,
			setLayoutConfig,
			dismissUrlDriftNotice,
			buildShareUrl,
		],
	);

	return createElement(RevealStoreContext.Provider, { value }, props.children);
}

/**
 * Consume the centralized VERA Reveal console UI state.
 *
 * @returns Active RevealUiState context value.
 */
export function useRevealStore(): RevealUiState {
	const value = useContext(RevealStoreContext);
	if (value === null) {
		throw new Error("useRevealStore must be used inside RevealStoreProvider");
	}
	return value;
}
