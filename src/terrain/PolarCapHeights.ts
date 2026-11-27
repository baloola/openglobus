import * as mercator from "../mercator";
import type { Segment } from "../segment/Segment";

/**
 * RGBA pixels of a tile, null when the tile has no data.
 */
export type CapTilePixels = { data: Uint8ClampedArray | Uint8Array; width: number; height: number } | null;

export interface IPolarCapHeightsParams {
    /** Url of a tile of the lon/lat cap grid, see SegmentLonLat; north is true for the north cap. */
    getUrl: (north: boolean, z: number, x: number, y: number) => string;
    /** Height of the pixel color. */
    decode: (r: number, g: number, b: number) => number;
    /** Deepest zoom of the cap tiles. */
    maxZoom: number;
    /** Most tiles one segment reads, a coarser zoom is taken otherwise. */
    maxTiles?: number;
    /** Tiles kept in memory. */
    cacheSize?: number;
    /** Loads the tile pixels, fetch and canvas by default. */
    loadPixels?: (url: string) => Promise<CapTilePixels>;
}

const CAP_HEIGHT = 90.0 - mercator.MAX_LAT;

async function fetchPixels(url: string): Promise<CapTilePixels> {
    const response = await fetch(url);
    if (!response.ok) {
        return null;
    }
    const bitmap = await createImageBitmap(await response.blob()),
        canvas = new OffscreenCanvas(bitmap.width, bitmap.height),
        ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Heights of a polar cap segment (any grid with getLonLat, see SegmentPolar) resampled from the tiles of the
 * lon/lat cap grid, the grid of SegmentLonLat the Earth strategy has for the caps: zoom z has 2^z x 2^z tiles over
 * 360° of longitude and 90° - 85.05° of latitude, the rows go from the pole for the north cap and from the 85.05°S
 * parallel for the south one. The heights are bilinear between the pixel centers, across the tile edges too.
 */
export class PolarCapHeights {
    protected _params: Required<IPolarCapHeightsParams>;

    protected _tiles: Map<string, Promise<CapTilePixels>>;

    constructor(params: IPolarCapHeightsParams) {
        this._params = {
            maxTiles: 16,
            cacheSize: 256,
            loadPixels: fetchPixels,
            ...params
        };
        this._tiles = new Map();
    }

    protected _getTile(north: boolean, z: number, x: number, y: number): Promise<CapTilePixels> {
        const key = `${north ? "n" : "s"}${z}_${x}_${y}`;
        let tile = this._tiles.get(key);
        if (tile) {
            // Most recently used goes last
            this._tiles.delete(key);
        } else {
            tile = this._params.loadPixels(this._params.getUrl(north, z, x, y)).catch(() => null);
            if (this._tiles.size >= this._params.cacheSize) {
                this._tiles.delete(this._tiles.keys().next().value!);
            }
        }
        this._tiles.set(key, tile);
        return tile;
    }

    /**
     * Returns (gridSize + 1)² heights of the segment grid, rows from its north edge, columns from its west edge.
     * @param {Segment} segment - Cap segment.
     * @param {number} gridSize - Grid cells.
     * @param {boolean} north - North cap.
     * @param {number} zoom - Zoom of the cap tiles to read, a coarser one is taken when it needs too many tiles.
     */
    public async getHeights(segment: Segment, gridSize: number, north: boolean, zoom: number): Promise<Float32Array> {
        const gs1 = gridSize + 1,
            n = gs1 * gs1,
            e = segment.getExtent(),
            west = e.southWest.lon,
            top = e.northEast.lat,
            dx = e.getWidth() / gridSize,
            dy = e.getHeight() / gridSize,
            // Fractions of the cap: x of 360° longitude, y of the cap latitude from the first row
            fx = new Float64Array(n),
            fy = new Float64Array(n);

        for (let i = 0, k = 0; i < gs1; i++) {
            for (let j = 0; j < gs1; j++, k++) {
                const ll = segment.getLonLat(west + j * dx, top - i * dy),
                    // Out of the cap, under the middle segment, the edge row stands
                    lat = north ? Math.max(ll.lat, mercator.MAX_LAT) : Math.min(ll.lat, mercator.MIN_LAT);
                fx[k] = (ll.lon + 180.0) / 360.0;
                fy[k] = north ? (90.0 - lat) / CAP_HEIGHT : (mercator.MIN_LAT - lat) / CAP_HEIGHT;
            }
        }

        // The zoom with not too many tiles
        let z = Math.max(0, Math.min(zoom, this._params.maxZoom)),
            needed: Set<number>;
        for (;;) {
            needed = this._neededTiles(fx, fy, z);
            if (needed.size <= this._params.maxTiles || z === 0) break;
            z--;
        }

        const tiles = 1 << z,
            keys = [...needed],
            pixels = await Promise.all(keys.map((t) => this._getTile(north, z, t % tiles, Math.floor(t / tiles)))),
            byKey = new Map<number, CapTilePixels>();
        keys.forEach((t, i) => byKey.set(t, pixels[i]));

        const out = new Float32Array(n),
            decode = this._params.decode;

        // Height of the cap pixel, the column wraps around the cap, the row stays in it
        const pixelHeight = (px: number, py: number, size: number): number => {
            const total = tiles * size;
            px = ((px % total) + total) % total;
            py = Math.min(Math.max(py, 0), total - 1);
            const tx = Math.floor(px / size),
                ty = Math.floor(py / size),
                tile = byKey.get(ty * tiles + tx);
            if (!tile) return 0.0;
            const o = ((py - ty * size) * tile.width + (px - tx * size)) * 4;
            return decode(tile.data[o], tile.data[o + 1], tile.data[o + 2]);
        };

        const size = this._tileSize(byKey);
        if (!size) return out;

        for (let k = 0; k < n; k++) {
            const gx = fx[k] * tiles * size - 0.5,
                gy = fy[k] * tiles * size - 0.5,
                x0 = Math.floor(gx),
                y0 = Math.floor(gy),
                u = gx - x0,
                v = gy - y0;
            out[k] =
                (1 - v) * ((1 - u) * pixelHeight(x0, y0, size) + u * pixelHeight(x0 + 1, y0, size)) +
                v * ((1 - u) * pixelHeight(x0, y0 + 1, size) + u * pixelHeight(x0 + 1, y0 + 1, size));
        }

        return out;
    }

    protected _tileSize(tiles: Map<number, CapTilePixels>): number {
        for (const t of tiles.values()) {
            if (t) return t.width;
        }
        return 0;
    }

    /**
     * Tiles (y * 2^z + x) the bilinear samples of the points read. The pixel size isn't known before the load, the
     * neighbour tile is taken when a point is in the outer 1/64 of a tile.
     */
    protected _neededTiles(fx: Float64Array, fy: Float64Array, z: number): Set<number> {
        const tiles = 1 << z,
            margin = 1 / 64,
            out = new Set<number>();
        for (let k = 0; k < fx.length; k++) {
            const gx = fx[k] * tiles,
                gy = Math.min(Math.max(fy[k] * tiles, 0), tiles - 1e-9),
                x0 = Math.floor(gx - margin),
                x1 = Math.floor(gx + margin),
                y0 = Math.max(Math.floor(gy - margin), 0),
                y1 = Math.min(Math.floor(gy + margin), tiles - 1);
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    out.add(y * tiles + (((x % tiles) + tiles) % tiles));
                }
            }
        }
        return out;
    }
}
