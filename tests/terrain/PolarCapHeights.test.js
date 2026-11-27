import { PolarCapHeights } from "../../src/terrain/PolarCapHeights";
import { GlobusRgbTerrain } from "../../src/terrain/GlobusRgbTerrain";
import { EarthPolarQuadTreeStrategy } from "../../src/quadTree/polar/EarthPolarQuadTreeStrategy";
import { MAX_LAT, MIN_LAT } from "../../src/mercator";
import { createStrategy } from "../quadTree/quadTreeScene";

const SIZE = 16,
    CAP = 90 - MAX_LAT;

// A tile whose pixels keep their global column (r, g) and row (b, a) of the cap grid
function tilePixels(z, x, y) {
    const data = new Uint8ClampedArray(SIZE * SIZE * 4);
    for (let py = 0; py < SIZE; py++) {
        for (let px = 0; px < SIZE; px++) {
            const o = (py * SIZE + px) * 4,
                gx = x * SIZE + px,
                gy = y * SIZE + py;
            data[o] = gx & 255;
            data[o + 1] = gx >> 8;
            data[o + 2] = gy & 255;
            data[o + 3] = gy >> 8;
        }
    }
    return { data, width: SIZE, height: SIZE };
}

function makeSampler(decode, loaded) {
    return new PolarCapHeights({
        getUrl: (north, z, x, y) => `${north ? "n" : "s"}/${z}/${x}/${y}`,
        decode,
        maxZoom: 6,
        loadPixels: async (url) => {
            loaded.push(url);
            const [, z, x, y] = url.split("/").map(Number);
            return tilePixels(z, x, y);
        }
    });
}

describe("PolarCapHeights", () => {
    const qts = createStrategy(EarthPolarQuadTreeStrategy),
        [, north, south] = qts.quadTreeList;

    for (const [root, isNorth] of [
        [north, true],
        [south, false]
    ]) {
        // A tile off the pole at zoom 2 and the root around it
        const tiles = [root.segment];
        root.createChildNodes();
        root.nodes[1].createChildNodes();
        tiles.push(root.nodes[1].nodes[2].segment);

        for (const seg of tiles) {
            test(`${isNorth ? "north" : "south"} zoom ${seg.tileZoom} heights are the cap pixels`, async () => {
                const gs = 8,
                    // The decoded height is the global row of the pixel, the latitude of the cap grid
                    loaded = [],
                    rows = makeSampler((r, g, b) => b, loaded),
                    // bilinear of a linear function is exact, where it doesn't wrap or get clamped
                    heights = await rows.getHeights(seg, gs, isNorth, seg.tileZoom + 1),
                    e = seg.getExtent();

                expect(heights.length).toBe((gs + 1) ** 2);
                expect(loaded.length).toBeGreaterThan(0);
                expect(loaded.length).toBeLessThanOrEqual(16);

                const z = Number(loaded[0].split("/")[1]),
                    total = (1 << z) * SIZE;

                let checked = 0;
                for (let i = 0; i <= gs; i++) {
                    for (let j = 0; j <= gs; j++) {
                        const ll = seg.getLonLat(
                                e.southWest.lon + (j * e.getWidth()) / gs,
                                e.northEast.lat - (i * e.getHeight()) / gs
                            ),
                            lat = isNorth ? Math.max(ll.lat, MAX_LAT) : Math.min(ll.lat, MIN_LAT),
                            fy = isNorth ? (90 - lat) / CAP : (MIN_LAT - lat) / CAP,
                            gy = fy * total - 0.5;
                        if (gy < 0 || gy > total - 1) continue;
                        expect(heights[i * (gs + 1) + j]).toBeCloseTo(gy, 4);
                        checked++;
                    }
                }
                expect(checked).toBeGreaterThan(10);
            });
        }
    }

    test("tiles come from the cache the second time", async () => {
        const loaded = [],
            s = makeSampler((r, g, b) => b, loaded),
            seg = north.segment;
        await s.getHeights(seg, 4, true, 1);
        const n = loaded.length;
        await s.getHeights(seg, 4, true, 1);
        expect(loaded.length).toBe(n);
    });

    test("GlobusRgbTerrain supports the cap tiles", () => {
        const t = new GlobusRgbTerrain();
        expect(t.supportsSegment(north.segment)).toBe(true);
        expect(t._polarCaps).toBeInstanceOf(PolarCapHeights);
    });
});
