import * as mercator from "../mercator";
import { Entity } from "../entity/Entity";
import { Extent } from "../Extent";
import { Layer } from "../layer/Layer";
import { LonLat } from "../LonLat";
import { Vec3 } from "../math/Vec3";
import { PlanetCamera } from "../camera/PlanetCamera";
import { Node } from "../quadTree/Node";
import { QuadTreeStrategy } from "../quadTree";
import { EPSG3031, EPSG3413, PolarStereographic } from "../proj/PolarStereographic";
import type { WebGLTextureExt } from "../webgl/Handler";
import { Segment, TILEGROUP_NORTH, TILEGROUP_SOUTH } from "./Segment";
import { blendPolarSeamHeights, touchesPolarSeam } from "../terrain/PolarSeamBlend";

/** The caps begin where the Web Mercator middle segment ends. */
export const POLAR_CAP_LAT = mercator.MAX_LAT;

/**
 * Meters the cap surface goes down per meter out of the cap circle. The points stay where the tile texture has them, so
 * the imagery is not squeezed at the edge, and the surface out of the circle goes under the Web Mercator middle
 * segment: it covers the crack along the seam, as a skirt does, the middle segment and the cap vertices don't meet
 * there.
 */
export const POLAR_CAP_SINK_SLOPE = 1.0;

/**
 * Meters per meter the cap goes down in the first grid cell out of the circle, see polarCapSink. The circle crosses
 * the cells, a triangle over it slopes from its last point in the circle to the first one out of it. With the steep
 * slope there, the cap is under the middle segment edge on the circle already, a step of up to a quarter of the cell.
 */
export const POLAR_CAP_SINK_RING_SLOPE = 0.1;

/**
 * Meters the cap surface is under the ground at the distance out of the cap circle: a gentle slope over the ring of one
 * grid cell next to the circle, so the cap meets the middle segment edge there, then the steep one, under the middle
 * segment. The same function is in utils/plainGrid, for the workers.
 * @param {number} d - Distance out of the circle, in the projected meters.
 * @param {number} ring - Ring width, the grid cell of the segment.
 */
export function polarCapSink(d: number, ring: number): number {
    if (d <= 0) return 0;
    if (d <= ring) return POLAR_CAP_SINK_RING_SLOPE * d;
    return POLAR_CAP_SINK_RING_SLOPE * ring + POLAR_CAP_SINK_SLOPE * (d - ring);
}

const _outsideLonLat = new LonLat(Infinity, Infinity);

/**
 * Polar cap segment, see EarthPolarQuadTreeStrategy. Its extent is a square in the meters of a polar stereographic
 * projection around the pole. The square of the root circumscribes the cap circle, the surface of the square out of the
 * circle goes under the Web Mercator middle segment, see POLAR_CAP_SINK_SLOPE, so the cap shows up to the 85.05
 * parallel where the middle segment begins.
 * @class
 * @extends {Segment}
 */
class SegmentPolar extends Segment {
    public override _projection: PolarStereographic;

    // Both are set in _assignTileIndexes, while the Segment constructor runs, so they are declared only

    /** Projected radius of the cap circle. */
    declare public _capRadius: number;

    /** True when the whole square is out of the cap circle, the tile is a sliver on the circle. */
    declare public _isOutside: boolean;

    constructor(
        node: Node,
        quadTreeStrategy: QuadTreeStrategy,
        tileZoom: number,
        extent: Extent,
        proj: PolarStereographic = EPSG3413
    ) {
        // _assignTileIndexes runs in the Segment constructor, it needs the projection
        SegmentPolar._pendingProj = proj;
        super(node, quadTreeStrategy, tileZoom, extent);
        SegmentPolar._pendingProj = null;

        this._projection = proj;
        this.isPole = true;
        this._isNorth = proj.isNorth;
    }

    protected static _pendingProj: PolarStereographic | null = null;

    protected _getProj(): PolarStereographic {
        return SegmentPolar._pendingProj || this._projection;
    }

    public static getCapRadius(proj: PolarStereographic): number {
        return proj.radiusAt(proj.sign * POLAR_CAP_LAT);
    }

    /**
     * Returns the cap root extent of the projection.
     */
    public static getRootExtent(proj: PolarStereographic): Extent {
        const r = SegmentPolar.getCapRadius(proj);
        return Extent.createFromArray([-r, -r, r, r]);
    }

    /**
     * Returns geodetic coordinates of the projected point. A point out of the cap circle is under the surface, its
     * height is negative, see POLAR_CAP_SINK_SLOPE.
     */
    public override getLonLat(x: number, y: number): LonLat {
        const ll = this._projection.toLonLat(x, y),
            r = Math.sqrt(x * x + y * y);
        if (r > this._capRadius) {
            ll.height = -polarCapSink(r - this._capRadius, this.getSinkRing());
        }
        return ll;
    }

    /**
     * Width of the ring out of the cap circle where the cap goes down gently, see polarCapSink: the coarsest grid
     * cell of the segment.
     */
    public getSinkRing(): number {
        const gs = this.planet?.terrain?.gridSizeByZoom[this.tileZoom] || 1;
        return this._extent.getWidth() / gs;
    }

    protected override _assignTileIndexes() {
        const proj = this._getProj(),
            r = SegmentPolar.getCapRadius(proj),
            e = this._extent,
            size = e.getWidth(),
            c = e.getCenter(),
            p2 = this.powTileZoom;

        this._capRadius = r;

        this.tileGroup = proj.isNorth ? TILEGROUP_NORTH : TILEGROUP_SOUTH;
        this.tileX = Math.floor((c.lon + r) / size);
        this.tileY = Math.floor((r - c.lat) / size);

        this.tileXE = Math.min(this.tileX + 1, p2 - 1);
        this.tileXW = Math.max(this.tileX - 1, 0);
        this.tileYN = this.tileY - 1;
        this.tileYS = this.tileY + 1;

        this.tileIndex = Layer.getTileIndex(this.tileX, this.tileY, this.tileZoom, this.tileGroup);

        // The nearest to the pole point of the square
        const nx = Math.min(Math.max(0, e.southWest.lon), e.northEast.lon),
            ny = Math.min(Math.max(0, e.southWest.lat), e.northEast.lat);

        this._isOutside = nx * nx + ny * ny >= r * r;
    }

    /**
     * Native points that reach the farthest in any direction: the corners, the side middles, the center and the
     * nearest to the pole point.
     */
    protected _getExtremePoints(): [number, number][] {
        const e = this._extent,
            w = e.southWest.lon,
            s = e.southWest.lat,
            east = e.northEast.lon,
            n = e.northEast.lat,
            cx = (w + east) * 0.5,
            cy = (s + n) * 0.5,
            px = Math.min(Math.max(0, w), east),
            py = Math.min(Math.max(0, s), n);

        return [
            [w, s],
            [w, n],
            [east, n],
            [east, s],
            [cx, s],
            [cx, n],
            [w, cy],
            [east, cy],
            [cx, cy],
            [px, py]
        ];
    }

    public override _setExtentLonLat() {
        const e = this._extent,
            proj = this._projection,
            containsPole = e.southWest.lon <= 0 && e.northEast.lon >= 0 && e.southWest.lat <= 0 && e.northEast.lat >= 0;

        let lonMin = 180,
            lonMax = -180,
            latMin = 90,
            latMax = -90;

        for (const [x, y] of this._getExtremePoints()) {
            const ll = this.getLonLat(x, y);
            lonMin = Math.min(lonMin, ll.lon);
            lonMax = Math.max(lonMax, ll.lon);
            latMin = Math.min(latMin, ll.lat);
            latMax = Math.max(latMax, ll.lat);
        }

        if (containsPole || lonMax - lonMin > 180) {
            lonMin = -180;
            lonMax = 180;
        }

        if (containsPole) {
            if (proj.isNorth) latMax = 90;
            else latMin = -90;
        }

        this._extentLonLat = new Extent(new LonLat(lonMin, latMin), new LonLat(lonMax, latMax));

        this._extentMerc = new Extent(
            this._extentLonLat.southWest.forwardMercatorEPS01(),
            this._extentLonLat.northEast.forwardMercatorEPS01()
        );
    }

    protected _isOnCap(lonLat: LonLat): boolean {
        return this._projection.isNorth ? lonLat.lat >= POLAR_CAP_LAT : lonLat.lat <= -POLAR_CAP_LAT;
    }

    public override projectNative(lonLat: LonLat): LonLat {
        return this._projection.fromLonLat(lonLat);
    }

    public override getInsideLonLat(obj: Entity | PlanetCamera): LonLat {
        return this._isOnCap(obj._lonLat) ? this._projection.fromLonLat(obj._lonLat) : _outsideLonLat;
    }

    public override isLonLatInside(lonLat: LonLat): boolean {
        return this._isOnCap(lonLat) && this._extent.isInside(this._projection.fromLonLat(lonLat));
    }

    public override checkZoom(): boolean {
        return !this._isOutside && super.checkZoom();
    }

    /**
     * A terrain that samples its source through the segment points (GeoTiffTerrain, ProceduralTerrain) makes the cap
     * heights, GlobusRgbTerrain reads its pole tiles. The cap stays flat with the other tiled terrains, their tiles are
     * in another grid, but the tiles next to the 85.05 parallel go over to the middle segment heights there, see
     * terrain/PolarSeamBlend, so the middle segment edge doesn't stand over a flat cap.
     */
    public override loadTerrain(forceLoading: boolean = false) {
        const terrain = this.planet.terrain!;
        if (terrain.supportsSegment(this)) {
            super.loadTerrain(forceLoading);
            return;
        }
        if (
            terrain.blendsPolarSeam() &&
            !terrain.isEmpty &&
            this.tileZoom >= terrain.minZoom &&
            this.tileZoom <= terrain.maxZoom &&
            touchesPolarSeam(this)
        ) {
            if (!this.terrainIsLoading && !this.terrainReady) {
                this._loadSeamTerrain();
            }
            return;
        }
        this.terrainIsLoading = true;
        this.elevationsNotExists();
        if (!this._inTheQueue) {
            this.planet._normalMapCreator.queue(this);
        }
    }

    /**
     * Flat cap heights that go over to the middle segment heights at the seam.
     */
    protected _loadSeamTerrain() {
        const planet = this.planet,
            terrain = planet.terrain!;

        if (!planet.terrainLock.isFree()) {
            return;
        }

        this.terrainReady = false;
        this.terrainIsLoading = true;

        const gs = terrain.plainGridSize,
            heights = new Float32Array((gs + 1) * (gs + 1));

        blendPolarSeamHeights(terrain, this, heights, gs).then(
            () => {
                if (!this.planet || !this.plainReady || !this.terrainIsLoading) {
                    // Loaded again when the segment is ready
                    this.terrainIsLoading = false;
                    return;
                }
                this.applyTerrain(heights);
            },
            (err) => {
                console.error(err);
                this.terrainIsLoading = false;
            }
        );
    }

    protected override _getExtentCorners(): [Vec3, Vec3, Vec3, Vec3] {
        const el = this.planet.ellipsoid,
            sw = this._extent.southWest,
            ne = this._extent.northEast;

        return [
            el.lonLatToCartesian(this.getLonLat(sw.lon, sw.lat)),
            el.lonLatToCartesian(this.getLonLat(sw.lon, ne.lat)),
            el.lonLatToCartesian(this.getLonLat(ne.lon, ne.lat)),
            el.lonLatToCartesian(this.getLonLat(ne.lon, sw.lat))
        ];
    }

    protected override _getBoundsPoints(): Vec3[] {
        const el = this.planet.ellipsoid;
        return this._getExtremePoints().map(([x, y]) => el.lonLatToCartesian(this.getLonLat(x, y)));
    }

    public override createBoundsByExtent() {
        this._createExtentNormals();

        const min = new Vec3(Infinity, Infinity, Infinity),
            max = new Vec3(-Infinity, -Infinity, -Infinity);

        for (const v of this._getBoundsPoints()) {
            min.set(Math.min(min.x, v.x), Math.min(min.y, v.y), Math.min(min.z, v.z));
            max.set(Math.max(max.x, v.x), Math.max(max.y, v.y), Math.max(max.z, v.z));
        }

        this.setBoundingVolume3v(min, max);
    }

    /**
     * The corners don't span the tile with the pole and the tiles out of the cap circle, all the extreme points do.
     */
    public override _createPlainBounds() {
        const points = this._getBoundsPoints();

        let xmin = Infinity,
            ymin = Infinity,
            zmin = Infinity,
            xmax = -Infinity,
            ymax = -Infinity,
            zmax = -Infinity,
            r = 0;

        for (const p of points) {
            xmin = Math.min(xmin, p.x);
            ymin = Math.min(ymin, p.y);
            zmin = Math.min(zmin, p.z);
            xmax = Math.max(xmax, p.x);
            ymax = Math.max(ymax, p.y);
            zmax = Math.max(zmax, p.z);
            r += p.length();
        }

        const dx = xmax - xmin,
            dy = ymax - ymin,
            dz = zmax - zmin;

        this._plainCenter.set(xmin + dx * 0.5, ymin + dy * 0.5, zmin + dz * 0.5);
        this._plainRadius = 0.5 * Math.sqrt(dx * dx + dy * dy + dz * dz);
        this._plainSurfaceRadius = r / points.length;

        this.lodCenter.copy(this._plainCenter);
    }

    public override layerOverlap(layer: Layer): boolean {
        const segmentExtent = this._extentLonLat,
            layerExtent = layer._extent;

        if (segmentExtent.overlaps(layerExtent)) {
            return true;
        }

        if (
            segmentExtent.southWest.lat > layerExtent.northEast.lat ||
            segmentExtent.northEast.lat < layerExtent.southWest.lat
        ) {
            return false;
        }

        const lonShift = this._getCyclicLonShift(layerExtent, segmentExtent, 360.0);

        return (
            segmentExtent.southWest.lon <= layerExtent.northEast.lon + lonShift &&
            segmentExtent.northEast.lon >= layerExtent.southWest.lon + lonShift
        );
    }

    // The night and specular textures are in the Web Mercator, the caps are out of them
    protected override _assignGlobalTextureCoordinates() {}

    public override getDefaultTexture(): WebGLTextureExt | null {
        return this._isNorth ? this.planet.solidTextureOne : this.planet.solidTextureTwo;
    }

    public override getExtentLonLat(): Extent {
        return this._extentLonLat;
    }
}

/** North cap segment, EPSG:3413. */
class SegmentPolarNorth extends SegmentPolar {
    constructor(node: Node, quadTreeStrategy: QuadTreeStrategy, tileZoom: number, extent: Extent) {
        super(node, quadTreeStrategy, tileZoom, extent, EPSG3413);
    }
}

/** South cap segment, EPSG:3031. */
class SegmentPolarSouth extends SegmentPolar {
    constructor(node: Node, quadTreeStrategy: QuadTreeStrategy, tileZoom: number, extent: Extent) {
        super(node, quadTreeStrategy, tileZoom, extent, EPSG3031);
    }
}

export { SegmentPolar, SegmentPolarNorth, SegmentPolarSouth };
