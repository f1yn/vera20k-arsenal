/**
 * Immutable 2D spatial quadtree for sub-millisecond pointer picking and brush queries.
 */

/** One indexed 2D point. */
export interface SpatialPoint {
	/** Stable point identifier (e.g. dense file ID). */
	readonly id: number;
	/** World X coordinate. */
	readonly x: number;
	/** World Y coordinate. */
	readonly y: number;
}

/** Quadtree bounding box. */
export interface QuadBounds {
	/** Minimum X coordinate. */
	readonly minX: number;
	/** Minimum Y coordinate. */
	readonly minY: number;
	/** Maximum X coordinate. */
	readonly maxX: number;
	/** Maximum Y coordinate. */
	readonly maxY: number;
}

/** Immutable spatial index over a fixed point set. */
export interface SpatialQuadtree {
	/** Bounding box covering every indexed point. */
	readonly bounds: QuadBounds;
	/** Number of indexed points. */
	readonly size: number;
	/**
	 * Find the nearest indexed point within an optional distance ceiling.
	 *
	 * @param wx - Query world X coordinate.
	 * @param wy - Query world Y coordinate.
	 * @param maxDist - Optional maximum Euclidean search distance.
	 * @returns Nearest point (ties broken by lower id), or null.
	 */
	pickNearest(wx: number, wy: number, maxDist?: number): SpatialPoint | null;
	/**
	 * Query all points inside an inclusive axis-aligned rectangle.
	 *
	 * @param x0 - First rectangle corner X.
	 * @param y0 - First rectangle corner Y.
	 * @param x1 - Opposite rectangle corner X.
	 * @param y1 - Opposite rectangle corner Y.
	 * @returns Matching points sorted by id ascending.
	 */
	queryRect(x0: number, y0: number, x1: number, y1: number): readonly SpatialPoint[];
}

const LEAF_CAPACITY = 8;
const MAX_DEPTH = 14;

interface QuadNode {
	readonly minX: number;
	readonly minY: number;
	readonly maxX: number;
	readonly maxY: number;
	readonly indices?: readonly number[];
	readonly children?: readonly (QuadNode | undefined)[];
}

function buildNode(
	points: readonly SpatialPoint[],
	indices: number[],
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
	depth: number,
): QuadNode {
	if (
		indices.length <= LEAF_CAPACITY ||
		depth >= MAX_DEPTH ||
		(maxX - minX <= 0 && maxY - minY <= 0)
	) {
		return { minX, minY, maxX, maxY, indices };
	}
	const midX = (minX + maxX) / 2;
	const midY = (minY + maxY) / 2;
	const buckets: number[][] = [[], [], [], []];
	for (const index of indices) {
		const point = points[index];
		if (point === undefined) {
			continue;
		}
		const bucketIndex = (point.x < midX ? 0 : 1) + (point.y < midY ? 0 : 2);
		buckets[bucketIndex]?.push(index);
	}
	let nonEmpty = 0;
	for (const bucket of buckets) {
		if (bucket.length > 0) {
			nonEmpty += 1;
		}
	}
	if (nonEmpty <= 1) {
		return { minX, minY, maxX, maxY, indices };
	}
	const children: (QuadNode | undefined)[] = [undefined, undefined, undefined, undefined];
	const boundsFor = [
		[minX, minY, midX, midY],
		[midX, minY, maxX, midY],
		[minX, midY, midX, maxY],
		[midX, midY, maxX, maxY],
	] as const;
	for (let bucketIndex = 0; bucketIndex < 4; bucketIndex += 1) {
		const bucket = buckets[bucketIndex];
		if (bucket === undefined || bucket.length === 0) {
			continue;
		}
		const bounds = boundsFor[bucketIndex];
		if (bounds === undefined) {
			continue;
		}
		children[bucketIndex] = buildNode(
			points,
			bucket,
			bounds[0],
			bounds[1],
			bounds[2],
			bounds[3],
			depth + 1,
		);
	}
	return { minX, minY, maxX, maxY, children };
}

function nodeDistanceSq(node: QuadNode, x: number, y: number): number {
	let dx = 0;
	if (x < node.minX) {
		dx = node.minX - x;
	} else if (x > node.maxX) {
		dx = x - node.maxX;
	}
	let dy = 0;
	if (y < node.minY) {
		dy = node.minY - y;
	} else if (y > node.maxY) {
		dy = y - node.maxY;
	}
	return dx * dx + dy * dy;
}

function intersectsRect(
	node: QuadNode,
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): boolean {
	return !(node.maxX < minX || node.minX > maxX || node.maxY < minY || node.minY > maxY);
}

/**
 * Build an immutable spatial quadtree over a fixed point set.
 *
 * @param points - Points to index (read-only snapshot retained by closure).
 * @returns Immutable SpatialQuadtree supporting nearest and rectangle queries.
 */
export function createSpatialQuadtree(points: readonly SpatialPoint[]): SpatialQuadtree {
	const stored = points.slice();
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	const finiteIndices: number[] = [];
	for (let index = 0; index < stored.length; index += 1) {
		const point = stored[index];
		if (point === undefined || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
			continue;
		}
		finiteIndices.push(index);
		if (point.x < minX) {
			minX = point.x;
		}
		if (point.y < minY) {
			minY = point.y;
		}
		if (point.x > maxX) {
			maxX = point.x;
		}
		if (point.y > maxY) {
			maxY = point.y;
		}
	}
	const bounds: QuadBounds =
		finiteIndices.length > 0
			? { minX, minY, maxX, maxY }
			: { minX: 0, minY: 0, maxX: 0, maxY: 0 };
	const root =
		finiteIndices.length > 0
			? buildNode(stored, finiteIndices, minX, minY, maxX, maxY, 0)
			: { minX: 0, minY: 0, maxX: 0, maxY: 0, indices: [] };
	const size = finiteIndices.length;
	return {
		bounds,
		size,
		pickNearest(
			wx: number,
			wy: number,
			maxDist = Number.POSITIVE_INFINITY,
		): SpatialPoint | null {
			if (size === 0 || !Number.isFinite(wx) || !Number.isFinite(wy)) {
				return null;
			}
			const maxDistSq =
				Number.isFinite(maxDist) && maxDist >= 0
					? maxDist * maxDist
					: Number.POSITIVE_INFINITY;
			let bestDistanceSq = Number.POSITIVE_INFINITY;
			let bestId = Number.POSITIVE_INFINITY;
			let bestPoint: SpatialPoint | null = null;
			const stack: QuadNode[] = [root];
			while (stack.length > 0) {
				const node = stack.pop();
				if (node === undefined) {
					continue;
				}
				if (nodeDistanceSq(node, wx, wy) > bestDistanceSq) {
					continue;
				}
				const indices = node.indices;
				if (indices !== undefined) {
					for (const index of indices) {
						const point = stored[index];
						if (point === undefined) {
							continue;
						}
						const dx = point.x - wx;
						const dy = point.y - wy;
						const distanceSq = dx * dx + dy * dy;
						if (distanceSq > maxDistSq) {
							continue;
						}
						if (
							distanceSq < bestDistanceSq ||
							(distanceSq === bestDistanceSq && point.id < bestId)
						) {
							bestDistanceSq = distanceSq;
							bestId = point.id;
							bestPoint = point;
						}
					}
					continue;
				}
				const children = node.children;
				if (children !== undefined) {
					for (const child of children) {
						if (child !== undefined) {
							stack.push(child);
						}
					}
				}
			}
			return bestPoint;
		},
		queryRect(x0: number, y0: number, x1: number, y1: number): readonly SpatialPoint[] {
			if (
				size === 0 ||
				!Number.isFinite(x0) ||
				!Number.isFinite(y0) ||
				!Number.isFinite(x1) ||
				!Number.isFinite(y1)
			) {
				return [];
			}
			const rectMinX = Math.min(x0, x1);
			const rectMaxX = Math.max(x0, x1);
			const rectMinY = Math.min(y0, y1);
			const rectMaxY = Math.max(y0, y1);
			const results: SpatialPoint[] = [];
			const stack: QuadNode[] = [root];
			while (stack.length > 0) {
				const node = stack.pop();
				if (
					node === undefined ||
					!intersectsRect(node, rectMinX, rectMinY, rectMaxX, rectMaxY)
				) {
					continue;
				}
				const indices = node.indices;
				if (indices !== undefined) {
					for (const index of indices) {
						const point = stored[index];
						if (
							point !== undefined &&
							point.x >= rectMinX &&
							point.x <= rectMaxX &&
							point.y >= rectMinY &&
							point.y <= rectMaxY
						) {
							results.push(point);
						}
					}
					continue;
				}
				for (const child of node.children ?? []) {
					if (child !== undefined) {
						stack.push(child);
					}
				}
			}
			results.sort((left, right) => left.id - right.id);
			return results;
		},
	};
}
