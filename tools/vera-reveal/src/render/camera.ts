/**
 * Pure 2D camera transform math for the WebGL2 macro topography viewport.
 */

/** Minimum allowed camera zoom factor. */
export const MIN_CAMERA_ZOOM = 0.06;
/** Maximum allowed camera zoom factor. */
export const MAX_CAMERA_ZOOM = 40;

/** Two-dimensional point coordinate. */
export interface Point2D {
	/** Horizontal coordinate. */
	readonly x: number;
	/** Vertical coordinate. */
	readonly y: number;
}

/** Axis-aligned world-space bounds. */
export interface Bounds2D {
	/** Minimum X coordinate. */
	readonly minX: number;
	/** Minimum Y coordinate. */
	readonly minY: number;
	/** Maximum X coordinate. */
	readonly maxX: number;
	/** Maximum Y coordinate. */
	readonly maxY: number;
}

/** Clamped pan/zoom camera state. */
export interface Camera2D {
	/** World-space X coordinate at the viewport center. */
	readonly centerX: number;
	/** World-space Y coordinate at the viewport center. */
	readonly centerY: number;
	/** Zoom factor in [MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM]. */
	readonly zoom: number;
	/** Viewport width in CSS pixels. */
	readonly viewportWidth: number;
	/** Viewport height in CSS pixels. */
	readonly viewportHeight: number;
}

/**
 * Clamp a zoom factor into the allowed [0.25, 40] range.
 *
 * @param zoom - Candidate zoom factor.
 * @returns Finite clamped zoom factor.
 */
export function clampZoom(zoom: number): number {
	if (!Number.isFinite(zoom)) {
		return 1;
	}
	return Math.max(MIN_CAMERA_ZOOM, Math.min(MAX_CAMERA_ZOOM, zoom));
}

/**
 * Create a normalized camera state.
 *
 * @param init - Optional partial camera fields.
 * @returns Immutable clamped Camera2D.
 */
export function createCamera2D(init?: Partial<Camera2D>): Camera2D {
	const centerX = Number.isFinite(init?.centerX) ? (init?.centerX ?? 0) : 0;
	const centerY = Number.isFinite(init?.centerY) ? (init?.centerY ?? 0) : 0;
	const viewportWidth = Math.max(1, init?.viewportWidth ?? 1);
	const viewportHeight = Math.max(1, init?.viewportHeight ?? 1);
	return {
		centerX,
		centerY,
		zoom: clampZoom(init?.zoom ?? 1),
		viewportWidth,
		viewportHeight,
	};
}

/**
 * Convert screen/CSS pixel coordinates to world coordinates.
 *
 * @param camera - Active camera state.
 * @param screenX - Screen X coordinate in CSS pixels.
 * @param screenY - Screen Y coordinate in CSS pixels.
 * @returns World-space point.
 */
export function screenToWorld(camera: Camera2D, screenX: number, screenY: number): Point2D {
	const zoom = clampZoom(camera.zoom);
	return {
		x: camera.centerX + (screenX - camera.viewportWidth / 2) / zoom,
		y: camera.centerY + (screenY - camera.viewportHeight / 2) / zoom,
	};
}

/**
 * Convert world coordinates to screen/CSS pixel coordinates.
 *
 * @param camera - Active camera state.
 * @param worldX - World X coordinate.
 * @param worldY - World Y coordinate.
 * @returns Screen-space point in CSS pixels.
 */
export function worldToScreen(camera: Camera2D, worldX: number, worldY: number): Point2D {
	const zoom = clampZoom(camera.zoom);
	return {
		x: (worldX - camera.centerX) * zoom + camera.viewportWidth / 2,
		y: (worldY - camera.centerY) * zoom + camera.viewportHeight / 2,
	};
}

/**
 * Compute a camera that fits world bounds inside the viewport with padding.
 *
 * @param bounds - World-space bounds to fit.
 * @param viewportWidth - Viewport width in CSS pixels.
 * @param viewportHeight - Viewport height in CSS pixels.
 * @param padding - Screen pixel padding on every side (default 24).
 * @returns Camera centered on the bounds with clamped zoom.
 */
export function fitBounds(
	bounds: Bounds2D,
	viewportWidth: number,
	viewportHeight: number,
	padding = 24,
): Camera2D {
	const minX = Math.min(bounds.minX, bounds.maxX);
	const maxX = Math.max(bounds.minX, bounds.maxX);
	const minY = Math.min(bounds.minY, bounds.maxY);
	const maxY = Math.max(bounds.minY, bounds.maxY);
	const safeWidth = Math.max(1, viewportWidth);
	const safeHeight = Math.max(1, viewportHeight);
	const safePadding = Math.max(0, Math.min(padding, Math.min(safeWidth, safeHeight) / 2 - 1));
	const availableWidth = Math.max(1, safeWidth - safePadding * 2);
	const availableHeight = Math.max(1, safeHeight - safePadding * 2);
	const spanX = maxX - minX;
	const spanY = maxY - minY;
	const zoomX = spanX > 0 ? availableWidth / spanX : MAX_CAMERA_ZOOM;
	const zoomY = spanY > 0 ? availableHeight / spanY : MAX_CAMERA_ZOOM;
	return createCamera2D({
		centerX: (minX + maxX) / 2,
		centerY: (minY + maxY) / 2,
		zoom: Math.min(zoomX, zoomY),
		viewportWidth: safeWidth,
		viewportHeight: safeHeight,
	});
}

/**
 * Pan the camera by a screen-pixel delta (drag gesture).
 *
 * @param camera - Current camera state.
 * @param deltaScreenX - Horizontal drag delta in CSS pixels.
 * @param deltaScreenY - Vertical drag delta in CSS pixels.
 * @returns Updated immutable camera state.
 */
export function panCamera(camera: Camera2D, deltaScreenX: number, deltaScreenY: number): Camera2D {
	const zoom = clampZoom(camera.zoom);
	return createCamera2D({
		...camera,
		centerX: camera.centerX - deltaScreenX / zoom,
		centerY: camera.centerY - deltaScreenY / zoom,
	});
}

/**
 * Zoom multiplicatively while keeping a screen-space cursor point fixed.
 *
 * @param camera - Current camera state.
 * @param factor - Multiplicative zoom factor (clamped to [0.25, 40]).
 * @param screenX - Cursor X coordinate in CSS pixels.
 * @param screenY - Cursor Y coordinate in CSS pixels.
 * @returns Updated immutable camera state.
 */
export function zoomAtScreenPoint(
	camera: Camera2D,
	factor: number,
	screenX: number,
	screenY: number,
): Camera2D {
	const targetZoom = clampZoom(camera.zoom * factor);
	const worldBefore = screenToWorld(camera, screenX, screenY);
	const centerX = worldBefore.x - (screenX - camera.viewportWidth / 2) / targetZoom;
	const centerY = worldBefore.y - (screenY - camera.viewportHeight / 2) / targetZoom;
	return createCamera2D({
		...camera,
		centerX,
		centerY,
		zoom: targetZoom,
	});
}

/**
 * Apply a smooth exponential wheel-zoom at a cursor position.
 *
 * @param camera - Current camera state.
 * @param wheelDeltaY - Wheel delta Y (positive zooms out, negative zooms in).
 * @param screenX - Cursor X coordinate in CSS pixels.
 * @param screenY - Cursor Y coordinate in CSS pixels.
 * @param sensitivity - Exponential factor per wheel unit (default 0.0015).
 * @returns Updated immutable camera state.
 */
export function zoomAtCursor(
	camera: Camera2D,
	wheelDeltaY: number,
	screenX: number,
	screenY: number,
	sensitivity = 0.0015,
): Camera2D {
	const delta = Number.isFinite(wheelDeltaY) ? wheelDeltaY : 0;
	const factor = Math.exp(-delta * sensitivity);
	return zoomAtScreenPoint(camera, factor, screenX, screenY);
}
