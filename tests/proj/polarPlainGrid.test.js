import { createPlainGrid } from "../../src/utils/plainGrid";
import { EPSG3031, EPSG3413 } from "../../src/proj/PolarStereographic";
import { MAX_LAT } from "../../src/mercator";
import { Ellipsoid } from "../../src/ellipsoid/Ellipsoid";
import { POLAR_CAP_SINK_RING_SLOPE, POLAR_CAP_SINK_SLOPE, polarCapSink } from "../../src/segment/SegmentPolar";

const el = new Ellipsoid(6378137.0, 6356752.3142451793);

function params(proj, x0, y0, x1, y1, ring) {
    const r = proj.radiusAt(proj.sign * MAX_LAT);
    return new Float64Array([
        0,
        4,
        0,
        0,
        x0,
        y0,
        x1,
        y1,
        el._e2,
        el.equatorialSize,
        el._invRadii2.x,
        el._invRadii2.y,
        el._invRadii2.z,
        1,
        0,
        0,
        0,
        proj.sign,
        proj.lon0,
        proj.k,
        proj.e,
        r,
        POLAR_CAP_SINK_SLOPE,
        ring,
        POLAR_CAP_SINK_RING_SLOPE
    ]);
}

describe("polar plain grid", () => {
    for (const proj of [EPSG3413, EPSG3031]) {
        test(`${proj.code} vertices are the projection points, under the surface out of the cap circle`, () => {
            const r = proj.radiusAt(proj.sign * MAX_LAT),
                gs = 4,
                n = (gs + 1) * (gs + 1) * 3,
                verts = new Float64Array(n),
                norms = new Float32Array(n),
                ring = (2 * r) / gs;

            createPlainGrid(params(proj, -r, -r, r, r, ring), gs, verts, norms);

            for (let i = 0; i <= gs; i++) {
                for (let j = 0; j <= gs; j++) {
                    const x = -r + (2 * r * j) / gs,
                        y = r - (2 * r * i) / gs,
                        d = Math.hypot(x, y),
                        height = -polarCapSink(d - r, ring),
                        [lon, lat] = proj.inverse(x, y),
                        v = el.lonLatToCartesian({ lon, lat, height }),
                        k = 3 * (i * (gs + 1) + j);
                    expect(Math.hypot(verts[k] - v.x, verts[k + 1] - v.y, verts[k + 2] - v.z)).toBeLessThan(1e-3);
                    // Inside the circle on the cap, out of it under the surface
                    expect(Math.abs(lat) >= MAX_LAT - 1e-9).toBe(d <= r + 1e-6);
                }
            }
        });
    }

    test("the cap goes down gently over a ring of a cell out of the circle, steeply then", () => {
        const ring = 1000;
        expect(polarCapSink(-5, ring)).toBe(0);
        expect(polarCapSink(500, ring)).toBeCloseTo(POLAR_CAP_SINK_RING_SLOPE * 500, 9);
        expect(polarCapSink(3000, ring)).toBeCloseTo(
            POLAR_CAP_SINK_RING_SLOPE * ring + POLAR_CAP_SINK_SLOPE * 2000,
            9
        );
    });
});
