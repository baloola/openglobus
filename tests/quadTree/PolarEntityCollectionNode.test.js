import { LonLat } from "../../src/LonLat";
import { EarthPolarQuadTreeStrategy } from "../../src/quadTree/polar/EarthPolarQuadTreeStrategy";
import {
    PolarEntityCollectionNodeNorth,
    PolarEntityCollectionNodeSouth
} from "../../src/quadTree/polar/PolarEntityCollectionNode";
import { EPSG3031, EPSG3413 } from "../../src/proj/PolarStereographic";
import { SegmentPolar } from "../../src/segment/SegmentPolar";
import { wgs84 } from "../../src/ellipsoid/wgs84";
import { createStrategy } from "./quadTreeScene";

const DEPTH = 5;

function entityAt(lon, lat) {
    return {
        _lonLat: new LonLat(lon, lat),
        _cartesian: { isZero: () => false }
    };
}

describe("PolarEntityCollectionNode", () => {
    const qts = createStrategy(EarthPolarQuadTreeStrategy),
        [, north, south] = qts.quadTreeList,
        strategy = {
            _layer: { _planet: { ellipsoid: wgs84 } },
            _renderingNodesNorth: {},
            _renderingNodesSouth: {}
        };

    const cases = [
        [PolarEntityCollectionNodeNorth, EPSG3413, north, [10, 87]],
        [PolarEntityCollectionNodeNorth, EPSG3413, north, [-170, 85.5]],
        [PolarEntityCollectionNodeSouth, EPSG3031, south, [120, -88.2]],
        [PolarEntityCollectionNodeSouth, EPSG3031, south, [-60, -85.3]]
    ];

    for (const [NodeClass, proj, root, [lon, lat]] of cases) {
        test(`${proj.code} entity at ${lon}, ${lat} is in the tile of the same id`, () => {
            const entity = entityAt(lon, lat);

            let ecNode = new NodeClass(strategy, 0, null, SegmentPolar.getRootExtent(proj), {}, 0),
                node = root;

            expect(ecNode.isNorth).toBe(proj.isNorth);
            expect(ecNode.isInside(entity)).toBe(true);

            for (let z = 0; z < DEPTH; z++) {
                ecNode.createChildNodes();
                if (!node.nodes.length) {
                    node.createChildNodes();
                }

                const k = ecNode.childNodes.findIndex((c) => c.isInside(entity));
                expect(k).toBeGreaterThanOrEqual(0);

                ecNode = ecNode.childNodes[k];
                node = node.nodes[k];

                expect(ecNode.nodeId).toBe(node.nodeId);
                expect(ecNode).toBeInstanceOf(NodeClass);
                expect(node.segment.isLonLatInside(entity._lonLat)).toBe(true);
                expect(ecNode.bsphere.radius).toBeGreaterThan(0);
            }
        });
    }
});
