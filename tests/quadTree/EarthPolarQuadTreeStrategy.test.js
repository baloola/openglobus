import { LonLat } from "../../src/LonLat";
import { EarthPolarQuadTreeStrategy } from "../../src/quadTree/polar/EarthPolarQuadTreeStrategy";
import { SegmentPolar, polarCapSink } from "../../src/segment/SegmentPolar";
import { EPSG3031, EPSG3413 } from "../../src/proj/PolarStereographic";
import { TILEGROUP_NORTH, TILEGROUP_SOUTH } from "../../src/segment/Segment";
import { MAX_LAT } from "../../src/mercator";
import { createStrategy } from "./quadTreeScene";

describe("EarthPolarQuadTreeStrategy", () => {
    const qts = createStrategy(EarthPolarQuadTreeStrategy);
    const [merc, north, south] = qts.quadTreeList;

    test("caps are polar stereographic squares around the 85.05 parallel", () => {
        expect(north.segment).toBeInstanceOf(SegmentPolar);
        expect(north.segment._projection).toBe(EPSG3413);
        expect(south.segment._projection).toBe(EPSG3031);
        expect(north.segment.tileGroup).toBe(TILEGROUP_NORTH);
        expect(south.segment.tileGroup).toBe(TILEGROUP_SOUTH);

        const e = north.segment._extentLonLat;
        // The square corners, under the surface out of the cap circle, are in the extent too
        const r = north.segment._capRadius;
        expect(e.southWest.lat).toBeCloseTo(EPSG3413.inverse(r, r)[1], 9);
        expect(e.southWest.lat).toBeLessThan(MAX_LAT);
        expect(e.northEast.lat).toBe(90);
        expect(e.southWest.lon).toBe(-180);
        expect(e.northEast.lon).toBe(180);

        const s = south.segment._extentLonLat;
        expect(s.southWest.lat).toBe(-90);
        const rs = south.segment._capRadius;
        expect(s.northEast.lat).toBeCloseTo(EPSG3031.inverse(rs, rs)[1], 9);
        expect(s.northEast.lat).toBeGreaterThan(-MAX_LAT);
    });

    test("children get the square grid indices", () => {
        north.createChildNodes();
        const [nw, ne, sw, se] = north.nodes.map((n) => n.segment);
        expect([nw.tileX, nw.tileY]).toEqual([0, 0]);
        expect([ne.tileX, ne.tileY]).toEqual([1, 0]);
        expect([sw.tileX, sw.tileY]).toEqual([0, 1]);
        expect([se.tileX, se.tileY]).toEqual([1, 1]);
        expect(nw._extentLonLat.northEast.lat).toBe(90);

        // The zoom 3 corner tile is out of the circle and stops dividing
        nw.node.createChildNodes();
        expect(nw.node.nodes[0].segment._isOutside).toBe(false);
        nw.node.nodes[0].createChildNodes();
        const corner = nw.node.nodes[0].nodes[0].segment;
        expect(corner._isOutside).toBe(true);
        expect(nw.node.nodes[0].nodes[3].segment._isOutside).toBe(false);
    });

    test("points are found in their trees", () => {
        expect(qts.getNodeByLonLat(new LonLat(10, 60), 0)).toBe(merc);
        expect(qts.getNodeByLonLat(new LonLat(10, 87), 0)).toBe(north);
        expect(qts.getNodeByLonLat(new LonLat(10, -87), 0)).toBe(south);
        expect(north.segment.isLonLatInside(new LonLat(10, -87))).toBe(false);
    });

    test("tile vertices are on the cap, out of its circle under the surface", () => {
        for (const node of [north, south]) {
            const seg = node.segment,
                r = seg._capRadius;
            for (const [x, y] of [
                [-r, -r],
                [r, r],
                [0, 0],
                [r, 0]
            ]) {
                const ll = seg.getLonLat(x, y),
                    out = Math.hypot(x, y) - r;
                if (out > 0) {
                    expect(Math.abs(ll.lat)).toBeLessThan(MAX_LAT);
                    expect(ll.height).toBeCloseTo(-polarCapSink(out, seg.getSinkRing()), 6);
                } else {
                    expect(Math.abs(ll.lat)).toBeGreaterThanOrEqual(MAX_LAT - 1e-9);
                    expect(ll.height || 0).toBe(0);
                }
            }
        }
    });
});

describe("the wall under the middle segment edge on the caps seam", () => {
    test("is on the middle segment rows of the 85.05 parallels only", () => {
        const qts = createStrategy(EarthPolarQuadTreeStrategy),
            [merc, north] = qts.quadTreeList,
            gs = merc.segment.gridSize;

        // The root has both edges
        expect(merc.segment._getPolarSeamRows()).toEqual([0, gs]);

        merc.createChildNodes();
        merc.nodes[0].createChildNodes();
        merc.nodes[3].createChildNodes();
        const nw = merc.nodes[0].nodes[0].segment,
            inner = merc.nodes[0].nodes[3].segment,
            se = merc.nodes[3].nodes[3].segment;
        expect(nw._getPolarSeamRows()).toEqual([0]);
        expect(inner._getPolarSeamRows()).toEqual([]);
        expect(se._getPolarSeamRows()).toEqual([se.gridSize]);

        // The caps themselves have none
        expect(north.segment._getPolarSeamRows()).toEqual([]);
    });

    test("isn't there with the lon/lat caps", async () => {
        const { EarthQuadTreeStrategy } = await import("../../src/quadTree/earth/EarthQuadTreeStrategy");
        const [merc] = createStrategy(EarthQuadTreeStrategy).quadTreeList;
        expect(merc.segment._getPolarSeamRows()).toEqual([]);
    });
});
