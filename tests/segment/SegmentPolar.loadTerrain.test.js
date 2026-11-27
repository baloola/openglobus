import { EarthPolarQuadTreeStrategy } from "../../src/quadTree/polar/EarthPolarQuadTreeStrategy";
import { Segment } from "../../src/segment/Segment";
import { GlobusTerrain } from "../../src/terrain/GlobusTerrain";
import { EmptyTerrain } from "../../src/terrain/EmptyTerrain";
import { createStrategy } from "../quadTree/quadTreeScene";

describe("SegmentPolar.loadTerrain", () => {
    const qts = createStrategy(EarthPolarQuadTreeStrategy),
        [merc, north] = qts.quadTreeList;

    test("tiled terrains don't support the cap tiles", () => {
        const globus = new GlobusTerrain();
        expect(globus.supportsSegment(north.segment)).toBe(false);
        expect(globus.supportsSegment(merc.segment)).toBe(true);
        expect(new EmptyTerrain().supportsSegment(north.segment)).toBe(true);
    });

    test("a terrain that supports the cap tile loads it", () => {
        const seg = north.segment,
            base = vi.spyOn(Segment.prototype, "loadTerrain").mockImplementation(() => {});

        seg.planet.terrain.supportsSegment = () => true;
        seg.loadTerrain();
        expect(base).toHaveBeenCalledTimes(1);

        base.mockClear();
        seg.planet.terrain.supportsSegment = () => false;
        seg.planet.terrain.blendsPolarSeam = () => false;
        const flat = vi.spyOn(seg, "elevationsNotExists").mockImplementation(() => {});
        seg._inTheQueue = true;
        seg.loadTerrain();
        expect(base).not.toHaveBeenCalled();
        expect(flat).toHaveBeenCalledTimes(1);

        base.mockRestore();
        flat.mockRestore();
    });
});
