/**
 * @module og/proj/PolarStereographic
 *
 * WGS84 polar stereographic projection (EPSG method 9829, "Polar Stereographic (variant B)"), with the scale
 * true at a standard parallel. One class serves both poles:
 *
 *  - EPSG:3413, NSIDC Sea Ice Polar Stereographic North, lat_ts 70, lon_0 -45
 *  - EPSG:3031, Antarctic Polar Stereographic, lat_ts -71, lon_0 0
 *
 * No single map projection is regular at both poles and served by map servers, so the polar caps of
 * EarthPolarQuadTreeStrategy are cut in the two of them, with the same math.
 */

import { LonLat } from "../LonLat";
import { DEGREES, RADIANS } from "../math";
import { Proj, Units } from "./Proj";

const WGS84_A = 6378137.0;
const WGS84_E2 = 0.00669437999014;

const HALF_PI = Math.PI * 0.5;
const QUARTER_PI = Math.PI * 0.25;

export interface IPolarStereographicParams {
    code: string;
    /** Latitude of true scale in degrees, its sign picks the pole. */
    latTs: number;
    /** Longitude straight down from the pole, in degrees. */
    lon0: number;
    a?: number;
    e2?: number;
}

function _t(phi: number, e: number): number {
    const es = e * Math.sin(phi);
    return Math.tan(QUARTER_PI - phi * 0.5) / Math.pow((1.0 - es) / (1.0 + es), e * 0.5);
}

class PolarStereographic extends Proj {
    /** True for the north pole. */
    public readonly isNorth: boolean;

    /** +1 for the north pole, -1 for the south one. */
    public readonly sign: number;

    /** Longitude straight down from the pole, in degrees. */
    public readonly lon0: number;

    public readonly latTs: number;

    public readonly a: number;

    public readonly e: number;

    /** rho = k * t, see _t. */
    public readonly k: number;

    constructor(params: IPolarStereographicParams) {
        super({ code: params.code, units: Units.METERS });

        this.a = params.a ?? WGS84_A;
        this.e = Math.sqrt(params.e2 ?? WGS84_E2);
        this.isNorth = params.latTs > 0;
        this.sign = this.isNorth ? 1 : -1;
        this.lon0 = params.lon0;
        this.latTs = params.latTs;

        const phic = Math.abs(params.latTs) * RADIANS,
            sc = Math.sin(phic),
            mc = Math.cos(phic) / Math.sqrt(1.0 - this.e * this.e * sc * sc);

        this.k = (this.a * mc) / _t(phic, this.e);
    }

    /**
     * Projected distance from the pole of the parallel.
     * @param {number} lat - Latitude in degrees, on the side of the pole.
     * @returns {number} -
     */
    public radiusAt(lat: number): number {
        return this.k * _t(this.sign * lat * RADIANS, this.e);
    }

    /**
     * Projects geodetic coordinates, the result holds x in lon and y in lat.
     * @param {LonLat} lonLat - Geodetic coordinates.
     * @returns {LonLat} -
     */
    public fromLonLat(lonLat: LonLat): LonLat {
        const [x, y] = this.forward(lonLat.lon, lonLat.lat);
        return new LonLat(x, y);
    }

    /**
     * Returns geodetic coordinates of the projected point.
     * @param {number} x - Easting.
     * @param {number} y - Northing.
     * @returns {LonLat} -
     */
    public toLonLat(x: number, y: number): LonLat {
        const [lon, lat] = this.inverse(x, y);
        return new LonLat(lon, lat);
    }

    public forward(lon: number, lat: number): [number, number] {
        const rho = this.radiusAt(lat),
            dl = (lon - this.lon0) * RADIANS;
        return [rho * Math.sin(dl), -this.sign * rho * Math.cos(dl)];
    }

    public inverse(x: number, y: number): [number, number] {
        const rho = Math.sqrt(x * x + y * y);

        if (rho === 0.0) {
            return [this.lon0, this.sign * 90.0];
        }

        const t = rho / this.k,
            e = this.e,
            he = e * 0.5;

        let phi = HALF_PI - 2.0 * Math.atan(t);
        for (let i = 0; i < 8; i++) {
            const es = e * Math.sin(phi),
                next = HALF_PI - 2.0 * Math.atan(t * Math.pow((1.0 - es) / (1.0 + es), he));
            if (Math.abs(next - phi) < 1e-12) {
                phi = next;
                break;
            }
            phi = next;
        }

        let lon = this.lon0 + Math.atan2(x, -this.sign * y) * DEGREES;
        if (lon > 180.0) lon -= 360.0;
        else if (lon < -180.0) lon += 360.0;

        return [lon, this.sign * phi * DEGREES];
    }

    /** proj4 definition of the projection. */
    public get proj4Def(): string {
        return (
            `+proj=stere +lat_0=${this.sign * 90} +lat_ts=${this.latTs} +lon_0=${this.lon0} ` +
            `+k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs +type=crs`
        );
    }
}

export function isPolarProj(proj: Proj | null | undefined): proj is PolarStereographic {
    return proj instanceof PolarStereographic;
}

/** NSIDC Sea Ice Polar Stereographic North. */
export const EPSG3413 = new PolarStereographic({ code: "EPSG:3413", latTs: 70, lon0: -45 });

/** Antarctic Polar Stereographic. */
export const EPSG3031 = new PolarStereographic({ code: "EPSG:3031", latTs: -71, lon0: 0 });

export { PolarStereographic };
