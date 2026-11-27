import * as mercator from "../mercator";
import { LonLat } from "../LonLat";
import type { EmptyTerrain } from "./EmptyTerrain";
import type { SegmentPolar } from "../segment/SegmentPolar";

/**
 * Meters in the cap circle where the cap heights go over to the heights of the Web Mercator middle segment edge, see
 * blendPolarSeamHeights.
 */
export const POLAR_SEAM_BLEND_WIDTH = 30000.0;

/** Milliseconds a middle segment height is waited for, the point keeps the cap height after it. */
const MIDDLE_SEGMENT_HEIGHT_TIMEOUT = 15000;

/**
 * Weight of the middle segment heights at the projected distance from the pole: 0 farther than the blend width in the
 * circle, 1 on the circle and out of it, smooth between.
 * @param {number} r - Distance from the pole.
 * @param {number} capRadius - Cap circle radius.
 * @param {number} [width] - Blend width.
 */
export function polarSeamWeight(r: number, capRadius: number, width: number = POLAR_SEAM_BLEND_WIDTH): number {
    const t = (r - (capRadius - width)) / width;
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return t * t * (3 - 2 * t);
}

/**
 * True when some point of the segment square is in the blend ring, see polarSeamWeight.
 */
export function touchesPolarSeam(segment: SegmentPolar, width: number = POLAR_SEAM_BLEND_WIDTH): boolean {
    const e = segment._extent,
        // The farthest from the pole corner
        x = Math.max(Math.abs(e.southWest.lon), Math.abs(e.northEast.lon)),
        y = Math.max(Math.abs(e.southWest.lat), Math.abs(e.northEast.lat));
    return Math.sqrt(x * x + y * y) > segment._capRadius - width;
}

/**
 * Zoom of the middle segment tiles the heights are read from: a middle segment tile on 85.05 is about four times as
 * wide as the cap tile of the same zoom.
 */
function middleSegmentZoom(terrain: EmptyTerrain, segment: SegmentPolar): number {
    const max = Math.min(terrain.maxNativeZoom, terrain.maxZoom);
    return Math.max(1, Math.min(segment.tileZoom + 2, max));
}

function middleSegmentHeight(terrain: EmptyTerrain, lonLat: LonLat, zoom: number): Promise<number> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(NaN), MIDDLE_SEGMENT_HEIGHT_TIMEOUT);
        try {
            terrain.getHeightAsync(
                lonLat,
                (h: number) => {
                    clearTimeout(timer);
                    resolve(h);
                },
                zoom
            );
        } catch (err) {
            clearTimeout(timer);
            resolve(NaN);
        }
    });
}

/**
 * The cap and the middle segment heights come from different sources, the pole tiles or none for the cap, the Web
 * Mercator tiles for the middle segment, so they don't meet on the 85.05 parallel. The cap heights go over to the
 * middle segment ones, read from the terrain Web Mercator tiles:
 * - in the circle, over the blend width, to the middle segment height on the circle at the point longitude;
 * - out of the circle, the cap is under the middle segment there, the middle segment height of the point itself.
 *
 * The heights are changed in place. A height that the terrain doesn't give stays.
 * @param {EmptyTerrain} terrain - Terrain with the middle segment tiles.
 * @param {SegmentPolar} segment - Cap segment.
 * @param {Float32Array} heights - (gridSize + 1)² heights, rows from the north edge of the square, columns from the
 * west one.
 * @param {number} gridSize - Grid cells.
 */
export async function blendPolarSeamHeights(
    terrain: EmptyTerrain,
    segment: SegmentPolar,
    heights: Float32Array | number[],
    gridSize: number
): Promise<void> {
    const qts = segment.quadTreeStrategy,
        e = segment._extent,
        R = segment._capRadius,
        isNorth = segment._projection.isNorth,
        zoom = middleSegmentZoom(terrain, segment),
        // Just in the middle segment, on the circle
        edgeLat = isNorth ? mercator.MAX_LAT - 1e-6 : mercator.MIN_LAT + 1e-6,
        west = e.southWest.lon,
        top = e.northEast.lat,
        dx = e.getWidth() / gridSize,
        dy = e.getHeight() / gridSize,
        gs1 = gridSize + 1;

    const points: { k: number; w: number; lonLat: LonLat }[] = [];

    for (let i = 0, k = 0; i < gs1; i++) {
        for (let j = 0; j < gs1; j++, k++) {
            const x = west + j * dx,
                y = top - i * dy,
                r = Math.sqrt(x * x + y * y),
                w = polarSeamWeight(r, R);
            if (w === 0) continue;
            const ll = segment._projection.toLonLat(x, y),
                lat = r > R ? ll.lat : edgeLat;
            points.push({ k, w, lonLat: new LonLat(ll.lon, lat) });
        }
    }

    if (!points.length) return;

    // A point of every middle segment tile first: the tile comes once, the other points read its cache then
    const firsts = new Map<string, LonLat>();
    for (const p of points) {
        const [x, y, z] = qts.getTileXY(p.lonLat, zoom),
            key = `${x}_${y}_${z}`;
        if (!firsts.has(key)) firsts.set(key, p.lonLat);
    }
    await Promise.all([...firsts.values()].map((ll) => middleSegmentHeight(terrain, ll, zoom)));

    const middle = await Promise.all(points.map((p) => middleSegmentHeight(terrain, p.lonLat, zoom)));

    for (let n = 0; n < points.length; n++) {
        const h = middle[n];
        if (!Number.isFinite(h)) continue;
        const { k, w } = points[n];
        heights[k] = heights[k] + w * (h - heights[k]);
    }
}
