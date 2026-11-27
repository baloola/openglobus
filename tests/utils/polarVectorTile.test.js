import { getPolarTileParams, polarTileProj } from "../../src/utils/VectorTileCreator";
import { EPSG3031, EPSG3413 } from "../../src/proj/PolarStereographic";
import { SegmentPolar } from "../../src/segment/SegmentPolar";
import { Extent } from "../../src/Extent";
import { LonLat } from "../../src/LonLat";
import { MAX_LAT } from "../../src/mercator";

const RADIANS = Math.PI / 180;

function toDirection(lon, lat) {
    const c = Math.cos(lat * RADIANS);
    return [c * Math.cos(lon * RADIANS), c * Math.sin(lon * RADIANS), Math.sin(lat * RADIANS)];
}

// The tile of the zoom around the native point, with getLonLat as SegmentPolar has it
function tileAt(proj, x, y, zoom) {
    const r = SegmentPolar.getCapRadius(proj),
        size = (2 * r) / 2 ** zoom,
        x0 = -r + Math.floor((x + r) / size) * size,
        y0 = -r + Math.floor((y + r) / size) * size,
        extent = new Extent(new LonLat(x0, y0), new LonLat(x0 + size, y0 + size));

    return {
        _projection: proj,
        getExtent: () => extent,
        getLonLat: (px, py) => proj.toLonLat(px, py),
        extent,
        size
    };
}

describe("polar vector tile projection", () => {
    for (const proj of [EPSG3413, EPSG3031]) {
        for (const zoom of [0, 2, 8, 12, 16]) {
            test(`${proj.code} zoom ${zoom} matches the projection`, () => {
                const s = proj.sign;
                // A point inside the cap, off the pole
                const [ax, ay] = proj.forward(30, s * 87.3),
                    tile = tileAt(proj, ax, ay, zoom),
                    params = getPolarTileParams(tile),
                    e = tile.extent,
                    pixel = tile.size / 256;

                // Points of the tile and some around it
                for (let i = 0; i <= 4; i++) {
                    for (let j = 0; j <= 4; j++) {
                        const x = e.southWest.lon + ((i - 0.5) * tile.size) / 3,
                            y = e.southWest.lat + ((j - 0.5) * tile.size) / 3,
                            ll = proj.toLonLat(x, y);

                        if (Math.abs(ll.lat) < MAX_LAT) continue;

                        const [u, v] = polarTileProj(params, toDirection(ll.lon, ll.lat)),
                            mx = (e.southWest.lon + e.northEast.lon) * 0.5,
                            my = (e.southWest.lat + e.northEast.lat) * 0.5,
                            px = mx + (u * tile.size) / 2,
                            py = my + (v * tile.size) / 2;

                        expect(Math.abs(px - x) / pixel).toBeLessThan(0.01);
                        expect(Math.abs(py - y) / pixel).toBeLessThan(0.01);
                    }
                }
            });
        }
    }
});
