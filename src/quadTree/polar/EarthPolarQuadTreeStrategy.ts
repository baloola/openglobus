import { Extent } from "../../Extent";
import { Node } from "../Node";
import { QuadTreeStrategy, QuadTreeStrategyParams } from "../QuadTreeStrategy";
import { Segment } from "../../segment/Segment";
import { SegmentPolar, SegmentPolarNorth, SegmentPolarSouth } from "../../segment/SegmentPolar";
import { EPSG3031, EPSG3413 } from "../../proj/PolarStereographic";
import { EarthQuadTreeStrategy } from "../earth/EarthQuadTreeStrategy";
import { PlanetCamera } from "../../camera";
import type { Vector } from "../../layer/Vector";
import { EarthPolarEntityCollectionsTreeStrategy } from "./EarthPolarEntityCollectionsTreeStrategy";

/**
 * Earth quad tree with the polar caps cut in the polar stereographic projections: the Web Mercator middle segment
 * between 85.05S and 85.05N, the north cap in EPSG:3413 and the south one in EPSG:3031. The cap tiles are squares in
 * the meters of their projection, so imagery is requested in it with no reprojection, see WMS and XYZ polar options.
 *
 * The terrains sampled through the segment points (GeoTiffTerrain, ProceduralTerrain) make the cap heights, the
 * tiled ones are in other grids and leave the caps flat.
 */
export class EarthPolarQuadTreeStrategy extends EarthQuadTreeStrategy {
    constructor(params: QuadTreeStrategyParams) {
        super({ name: "EarthPolar", ...params });
        this.hasPolarCaps = true;
    }

    public override createEntityCollectionsTreeStrategy(
        layer: Vector,
        nodeCapacity: number
    ): EarthPolarEntityCollectionsTreeStrategy {
        return new EarthPolarEntityCollectionsTreeStrategy(this, layer, nodeCapacity);
    }

    public override init(camera: PlanetCamera) {
        const merc = new Node(
            Segment,
            this,
            0,
            null,
            0,
            Extent.createFromArray([-20037508.34, -20037508.34, 20037508.34, 20037508.34])
        );

        const north = new Node(SegmentPolarNorth, this, 0, null, 0, SegmentPolar.getRootExtent(EPSG3413));

        const south = new Node(SegmentPolarSouth, this, 0, null, 0, SegmentPolar.getRootExtent(EPSG3031));

        // The cap grids don't follow the middle segment one: the cap surface goes under the middle segment, and the
        // middle segment edge draws a wall down in the color pass, see Segment._drawPolarSeamWall
        merc.rootNeighbors = [null, merc, null, merc];
        north.rootNeighbors = [null, null, null, null];
        south.rootNeighbors = [null, null, null, null];

        this._quadTreeList = [merc, north, south];

        // EarthQuadTreeStrategy.init makes its own roots, so it is skipped
        QuadTreeStrategy.prototype.init.call(this, camera);
    }
}
