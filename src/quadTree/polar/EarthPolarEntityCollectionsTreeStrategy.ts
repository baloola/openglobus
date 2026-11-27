import * as quadTree from "../quadTree";
import type { Vector } from "../../layer/Vector";
import type { QuadTreeStrategy } from "../QuadTreeStrategy";
import { EPSG3031, EPSG3413 } from "../../proj/PolarStereographic";
import { SegmentPolar } from "../../segment/SegmentPolar";
import { EarthEntityCollectionsTreeStrategy } from "../earth/EarthEntityCollectionsTreeStrategy";
import { PolarEntityCollectionNodeNorth, PolarEntityCollectionNodeSouth } from "./PolarEntityCollectionNode";

/**
 * Entity collections tree of EarthPolarQuadTreeStrategy: the Web Mercator tree of the middle segment and the polar
 * stereographic trees of the caps, in the grids of the planet tiles.
 */
export class EarthPolarEntityCollectionsTreeStrategy extends EarthEntityCollectionsTreeStrategy {
    constructor(quadTreeStrategy: QuadTreeStrategy, layer: Vector, nodeCapacity: number) {
        super(quadTreeStrategy, layer, nodeCapacity);

        const planet = layer._planet!;

        this._entityCollectionsTreeNorth = new PolarEntityCollectionNodeNorth(
            this,
            quadTree.NW,
            null,
            SegmentPolar.getRootExtent(EPSG3413),
            planet,
            0
        );

        this._entityCollectionsTreeSouth = new PolarEntityCollectionNodeSouth(
            this,
            quadTree.NW,
            null,
            SegmentPolar.getRootExtent(EPSG3031),
            planet,
            0
        );
    }
}
