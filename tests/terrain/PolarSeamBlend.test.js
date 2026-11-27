import {
    POLAR_SEAM_BLEND_WIDTH,
    blendPolarSeamHeights,
    polarSeamWeight,
    touchesPolarSeam
} from "../../src/terrain/PolarSeamBlend";
import { EarthPolarQuadTreeStrategy } from "../../src/quadTree/polar/EarthPolarQuadTreeStrategy";
import { Segment } from "../../src/segment/Segment";
import { MAX_LAT } from "../../src/mercator";
import { createStrategy } from "../quadTree/quadTreeScene";

// Middle segment heights of a terrain: the longitude plus a kilometer per degree from the seam, a tick later
function middleSegmentTerrain(calls) {
    return {
        maxNativeZoom: 10,
        maxZoom: 10,
        getHeightAsync(lonLat, callback, zoom) {
            calls.push({ lonLat, zoom });
            setTimeout(() => callback(lonLat.lon + 1000 * (MAX_LAT - Math.abs(lonLat.lat))), 0);
            return false;
        }
    };
}

describe("polar seam blend", () => {
    const qts = createStrategy(EarthPolarQuadTreeStrategy),
        [, north, south] = qts.quadTreeList;

    test("the middle segment weight is 0 in the cap, 1 from the circle out, smooth between", () => {
        const R = 500000,
            W = POLAR_SEAM_BLEND_WIDTH;
        expect(polarSeamWeight(R - W - 1, R)).toBe(0);
        expect(polarSeamWeight(R - W / 2, R)).toBeCloseTo(0.5, 9);
        expect(polarSeamWeight(R, R)).toBe(1);
        expect(polarSeamWeight(R + 10, R)).toBe(1);
        expect(polarSeamWeight(R - 0.25 * W, R)).toBeGreaterThan(0.75);
    });

    test("only the tiles at the seam blend", () => {
        expect(touchesPolarSeam(north.segment)).toBe(true);
        north.createChildNodes();
        north.nodes[0].createChildNodes();
        // The zoom 2 tile at the pole corner
        const inner = north.nodes[0].nodes[3].segment;
        expect(touchesPolarSeam(inner)).toBe(false);
        expect(touchesPolarSeam(north.nodes[0].nodes[0].segment)).toBe(true);
    });

    for (const [root, isNorth] of [
        [north, true],
        [south, false]
    ]) {
        test(`${isNorth ? "north" : "south"} cap heights go over to the middle segment ones`, async () => {
            const seg = root.segment,
                R = seg._capRadius,
                gs = 16,
                heights = new Float32Array((gs + 1) ** 2).fill(-50),
                calls = [],
                terrain = middleSegmentTerrain(calls);

            await blendPolarSeamHeights(terrain, seg, heights, gs);

            const e = seg._extent;
            let inner = 0,
                outer = 0,
                ring = 0;
            for (let i = 0, k = 0; i <= gs; i++) {
                for (let j = 0; j <= gs; j++, k++) {
                    const x = e.southWest.lon + (j * e.getWidth()) / gs,
                        y = e.northEast.lat - (i * e.getHeight()) / gs,
                        r = Math.hypot(x, y),
                        ll = seg._projection.toLonLat(x, y),
                        w = polarSeamWeight(r, R);
                    if (w === 0) {
                        expect(heights[k]).toBe(-50);
                        inner++;
                    } else if (r >= R) {
                        // The middle segment height of the point itself
                        expect(heights[k]).toBeCloseTo(ll.lon + 1000 * (MAX_LAT - Math.abs(ll.lat)), 1);
                        outer++;
                    } else {
                        // To the middle segment height on the circle at the point longitude
                        const edge = ll.lon + 1000 * 1e-6;
                        expect(heights[k]).toBeCloseTo(-50 + w * (edge + 50), 1);
                        ring++;
                    }
                }
            }
            expect(inner).toBeGreaterThan(0);
            expect(outer).toBeGreaterThan(0);
            expect(ring).toBeGreaterThan(0);

            // The middle segment tiles, not the cap ones
            for (const c of calls) {
                expect(Math.abs(c.lonLat.lat)).toBeLessThan(MAX_LAT);
                expect(c.zoom).toBe(2);
            }
        });
    }

    test("a height that doesn't come keeps the cap one", async () => {
        vi.useFakeTimers();
        const heights = new Float32Array(17 * 17).fill(7),
            terrain = { maxNativeZoom: 10, maxZoom: 10, getHeightAsync: () => false },
            done = blendPolarSeamHeights(terrain, north.segment, heights, 16);
        await vi.runAllTimersAsync();
        await done;
        vi.useRealTimers();
        expect([...heights].every((h) => h === 7)).toBe(true);
    });

    test("a flat cap tile of a tiled terrain at the seam loads the blended heights", () => {
        const seg = north.segment,
            terrain = seg.planet.terrain,
            base = vi.spyOn(Segment.prototype, "loadTerrain").mockImplementation(() => {}),
            seam = vi.spyOn(seg, "_loadSeamTerrain").mockImplementation(() => {}),
            flat = vi.spyOn(seg, "elevationsNotExists").mockImplementation(() => {});

        Object.assign(terrain, {
            supportsSegment: () => false,
            blendsPolarSeam: () => true,
            isEmpty: false,
            minZoom: 0,
            maxZoom: 10
        });
        seg._inTheQueue = true;
        seg.terrainIsLoading = false;
        seg.terrainReady = false;

        seg.loadTerrain();
        expect(seam).toHaveBeenCalledTimes(1);
        expect(flat).not.toHaveBeenCalled();

        // A tile away from the seam stays flat
        const inner = north.nodes[0].nodes[3].segment;
        const innerFlat = vi.spyOn(inner, "elevationsNotExists").mockImplementation(() => {});
        inner._inTheQueue = true;
        inner.loadTerrain();
        expect(innerFlat).toHaveBeenCalledTimes(1);

        base.mockRestore();
        seam.mockRestore();
        flat.mockRestore();
        innerFlat.mockRestore();
    });
});
