import { describe, expect, it } from "vitest";

import type { ProjectedGraph } from "../src/engine/projection";
import type { SalienceResult } from "../src/engine/salience";
import type { RevealWorkerRequest } from "../src/shared/contracts";
import { isRevealError } from "../src/shared/errors";
import { createRevealWorkerClient, type WorkerLike } from "../src/client/worker-client";
import {
	createWorkerMessageHandler,
	type EdgeDetailResult,
	type WorkerHandlerResult,
} from "../src/worker/reveal.worker";
import { buildSyntheticRevealBundle } from "./fixtures/synthetic-reveal";

const SMALL_OPTIONS = {
	nodeCount: 12,
	edgeCount: 60,
	symbolCount: 20,
	crateCount: 3,
	domainCount: 2,
	subsystemCount: 3,
	termCount: 100,
	vaCount: 3,
} as const;

function expectSuccess<T>(result: WorkerHandlerResult): T {
	expect(result.response.ok).toBe(true);
	if (!result.response.ok) {
		throw new Error(`worker failed: ${result.response.error.code}`);
	}
	return result.response.result as T;
}

describe("Web Worker RPC handler", () => {
	it("round-trips all Phase 2 request variants end-to-end", () => {
		const bundle = buildSyntheticRevealBundle(SMALL_OPTIONS);
		const handler = createWorkerMessageHandler();

		const init = expectSuccess<{
			initialized: boolean;
			nodeCount: number;
			edgeCount: number;
			termCount: number;
		}>(
			handler({
				id: 1,
				type: "INIT_BUNDLE",
				meta: bundle.meta,
				graphBuf: bundle.graphBuf,
				bm25Buf: bundle.bm25Buf,
			}),
		);
		expect(init.initialized).toBe(true);
		expect(init.nodeCount).toBe(12);
		expect(init.edgeCount).toBe(60);
		expect(init.termCount).toBe(100);

		const projected = expectSuccess<ProjectedGraph>(
			handler({
				id: 2,
				type: "PROJECT_FRONTIER",
				frontier: {
					c2Lens: "crates",
					expandedC1: [0, 1],
					expandedC2: [0, 1, 2],
					includeTests: true,
				},
				options: { unwrapFacades: false, minEdgeWeight: 1 },
			}),
		);
		expect(projected.nodeCount).toBe(12);
		expect(projected.edgeCount).toBeGreaterThan(0);

		const salienceResult = handler({
			id: 3,
			type: "SEARCH_SALIENCE",
			query: "sim",
			includeTests: false,
			topK: 5,
		});
		const salience = expectSuccess<SalienceResult>(salienceResult);
		expect(salience.salience).toHaveLength(12);
		expect(salience.topHits.length).toBeLessThanOrEqual(5);
		expect(salienceResult.transfer).toHaveLength(1);
		expect(salienceResult.transfer[0]).toBe(salience.salience.buffer);

		const cutPlane = expectSuccess<{ partitionCount: number; matrix: readonly unknown[] }>(
			handler({
				id: 4,
				type: "COMPUTE_CUT_PLANE",
				partitions: [
					{ nodeIds: [{ level: 2, id: 0, c2Lens: "crates" }] },
					{ nodeIds: [{ level: 2, id: 1, c2Lens: "crates" }] },
				],
				unwrapFacades: false,
			}),
		);
		expect(cutPlane.partitionCount).toBe(2);
		expect(cutPlane.matrix).toHaveLength(3);

		const traced = expectSuccess<{
			shortestPaths: readonly unknown[];
			paths: readonly unknown[];
		}>(
			handler({
				id: 5,
				type: "TRACE_PATHS",
				from: { level: 3, id: 0 },
				to: { level: 3, id: 7 },
				maxHops: 6,
				maxPaths: 8,
				unwrapFacades: false,
			}),
		);
		expect(traced.shortestPaths.length).toBeGreaterThan(0);
		expect(traced.paths.length).toBeGreaterThan(0);

		const edgeDetail = expectSuccess<EdgeDetailResult>(
			handler({
				id: 6,
				type: "GET_EDGE_DETAIL",
				src: { level: 3, id: 0 },
				dst: { level: 3, id: 7 },
				unwrapFacades: false,
			}),
		);
		expect(edgeDetail.totalEdges).toBeGreaterThan(0);
		expect(edgeDetail.edges.some((edge) => edge.srcFileId === 0 && edge.dstFileId === 7)).toBe(
			true,
		);
		expect(edgeDetail.totalSymbols).toBeGreaterThanOrEqual(0);
	});

	it("returns tagged failures for uninitialized or corrupt requests", () => {
		const bundle = buildSyntheticRevealBundle(SMALL_OPTIONS);
		const handler = createWorkerMessageHandler();
		const uninitialized = handler({
			id: 1,
			type: "PROJECT_FRONTIER",
			frontier: {
				c2Lens: "crates",
				expandedC1: [],
				expandedC2: [],
				includeTests: true,
			},
			options: { unwrapFacades: false, minEdgeWeight: 1 },
		});
		expect(uninitialized.response.ok).toBe(false);
		if (!uninitialized.response.ok) {
			expect(isRevealError(uninitialized.response.error)).toBe(true);
			expect(uninitialized.response.error.code).toBe("BRIDGE_UNAVAILABLE");
		}

		const badMagic = bundle.graphBuf.slice(0);
		new Uint8Array(badMagic)[0] = 0;
		const corrupt = handler({
			id: 2,
			type: "INIT_BUNDLE",
			meta: bundle.meta,
			graphBuf: badMagic,
			bm25Buf: bundle.bm25Buf,
		});
		expect(corrupt.response.ok).toBe(false);
		if (!corrupt.response.ok) {
			expect(corrupt.response.error.code).toBe("BAD_MAGIC");
		}
	});
});

describe("typed Worker client", () => {
	it("dispatches requests through a fake Worker transport", async () => {
		const bundle = buildSyntheticRevealBundle(SMALL_OPTIONS);
		const handler = createWorkerMessageHandler();
		const listeners: ((event: Event) => void)[] = [];
		const fakeWorker: WorkerLike = {
			postMessage: (message) => {
				const result = handler(message as RevealWorkerRequest);
				queueMicrotask(() => {
					const event = { data: result.response } as MessageEvent;
					for (const listener of listeners) {
						listener(event);
					}
				});
			},
			addEventListener: (_type, listener) => {
				if (typeof listener === "function") {
					listeners.push(listener);
				} else {
					listeners.push((event) => listener.handleEvent(event));
				}
			},
		};
		const client = createRevealWorkerClient(fakeWorker);
		const init = await client.initBundle(
			bundle.meta,
			bundle.graphBuf.slice(0),
			bundle.bm25Buf.slice(0),
		);
		expect(init.nodeCount).toBe(12);
		const salience = await client.searchSalience("sim", false, 3);
		expect(salience.salience).toHaveLength(12);
		const edge = await client.getEdgeDetail({ level: 3, id: 0 }, { level: 3, id: 7 }, false);
		expect(edge.totalEdges).toBeGreaterThan(0);
	});
});
