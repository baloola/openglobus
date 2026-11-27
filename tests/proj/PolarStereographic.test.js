import { EPSG3031, EPSG3413 } from "../../src/proj/PolarStereographic";
import { proj4 } from "../../src/proj/proj4";
import { MAX_LAT } from "../../src/mercator";

const POINTS = [
    [0, 90],
    [-45, 85.05],
    [12.5, 88.3],
    [135, 70],
    [-170, 60],
    [179.9, 86]
];

describe("PolarStereographic", () => {
    for (const [proj, sign] of [
        [EPSG3413, 1],
        [EPSG3031, -1]
    ]) {
        test(`${proj.code} matches proj4`, () => {
            for (const [lon, lat] of POINTS) {
                const [x, y] = proj.forward(lon, sign * lat),
                    [px, py] = proj4("EPSG:4326", proj.code, [lon, sign * lat]);
                expect(Math.abs(x - px)).toBeLessThan(1e-3);
                expect(Math.abs(y - py)).toBeLessThan(1e-3);
            }
        });

        test(`${proj.code} inverse round trip`, () => {
            for (const [lon, lat] of POINTS) {
                if (Math.abs(lat) === 90) continue;
                const [x, y] = proj.forward(lon, sign * lat),
                    [l, b] = proj.inverse(x, y);
                expect(Math.abs(((l - lon + 540) % 360) - 180)).toBeLessThan(1e-9);
                expect(Math.abs(b - sign * lat)).toBeLessThan(1e-9);
            }
        });

        test(`${proj.code} cap radius is the 85.05 parallel`, () => {
            const r = proj.radiusAt(sign * MAX_LAT),
                [, lat] = proj.inverse(r, 0);
            expect(Math.abs(lat - sign * MAX_LAT)).toBeLessThan(1e-9);
            expect(r).toBeGreaterThan(500000);
            expect(r).toBeLessThan(600000);
        });
    }
});
