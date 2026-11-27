import { Extent } from "../../Extent";
import { LonLat } from "../../LonLat";
import type { Entity } from "../../entity/Entity";
import type { EntityCollection } from "../../entity/EntityCollection";
import type { Planet } from "../../scene/Planet";
import { EPSG3031, EPSG3413, PolarStereographic } from "../../proj/PolarStereographic";
import { SegmentPolar } from "../../segment/SegmentPolar";
import { NE, NW, RENDERING, SE, SW } from "../quadTree";
import type { NodesDict } from "../EntityCollectionNode";
import { EarthEntityCollectionNodeLonLat } from "../earth/EarthEntityCollectionNodeLonLat";
import type { EarthEntityCollectionsTreeStrategy } from "../earth/EarthEntityCollectionsTreeStrategy";

type PolarNodeConstructor = new (
    strategy: EarthEntityCollectionsTreeStrategy,
    partId: number,
    parent: PolarEntityCollectionNode | null,
    extent: Extent,
    planet: Planet,
    zoom: number
) => PolarEntityCollectionNode;

/**
 * Node of the entity collections tree of a polar cap. Its extent is in the meters of the cap projection, as the
 * SegmentPolar tiles are, so the node ids are the ones of the cap tiles.
 * @class
 */
export class PolarEntityCollectionNode extends EarthEntityCollectionNodeLonLat {
    constructor(
        strategy: EarthEntityCollectionsTreeStrategy,
        partId: number,
        parent: PolarEntityCollectionNode | null,
        extent: Extent,
        planet: Planet,
        zoom: number
    ) {
        super(strategy, partId, parent, extent, planet, zoom);
        // The lon/lat node constructor resets it after the bounds are set
        this.isNorth = this.projection.isNorth;
    }

    /** Cap projection, the north one, see PolarEntityCollectionNodeSouth. */
    public get projection(): PolarStereographic {
        return EPSG3413;
    }

    // The children are of the node class: north or south
    public override createChildNodes() {
        const ext = this.extent,
            sw = ext.southWest,
            ne = ext.northEast,
            cx = (sw.lon + ne.lon) * 0.5,
            cy = (sw.lat + ne.lat) * 0.5,
            p = this.layer._planet!,
            z = this.zoom + 1,
            s = this.strategy,
            ChildNode = this.constructor as PolarNodeConstructor,
            nd = this.childNodes;

        nd[NW] = new ChildNode(s, NW, this, new Extent(new LonLat(sw.lon, cy), new LonLat(cx, ne.lat)), p, z);
        nd[NE] = new ChildNode(s, NE, this, new Extent(new LonLat(cx, cy), new LonLat(ne.lon, ne.lat)), p, z);
        nd[SW] = new ChildNode(s, SW, this, new Extent(new LonLat(sw.lon, sw.lat), new LonLat(cx, cy)), p, z);
        nd[SE] = new ChildNode(s, SE, this, new Extent(new LonLat(cx, sw.lat), new LonLat(ne.lon, cy)), p, z);
    }

    // The corners, the side middles, the center and the point nearest to the pole, pulled onto the cap circle
    protected override _setExtentBounds() {
        const proj = this.projection;

        this.isNorth = proj.isNorth;

        const ellipsoid = this.layer._planet!.ellipsoid,
            rc = SegmentPolar.getCapRadius(proj),
            { southWest: sw, northEast: ne } = this.extent,
            px = Math.min(Math.max(0, sw.lon), ne.lon),
            py = Math.min(Math.max(0, sw.lat), ne.lat),
            xs = [sw.lon, (sw.lon + ne.lon) * 0.5, ne.lon, px],
            ys = [sw.lat, (sw.lat + ne.lat) * 0.5, ne.lat, py];

        const bounds: [number, number, number, number, number, number] = [
            Infinity,
            Infinity,
            Infinity,
            -Infinity,
            -Infinity,
            -Infinity
        ];

        for (const x of xs) {
            for (const y of ys) {
                const r = Math.hypot(x, y),
                    k = r > rc ? rc / r : 1.0,
                    v = ellipsoid.lonLatToCartesian(proj.toLonLat(x * k, y * k));
                bounds[0] = Math.min(bounds[0], v.x);
                bounds[1] = Math.min(bounds[1], v.y);
                bounds[2] = Math.min(bounds[2], v.z);
                bounds[3] = Math.max(bounds[3], v.x);
                bounds[4] = Math.max(bounds[4], v.y);
                bounds[5] = Math.max(bounds[5], v.z);
            }
        }

        this.bsphere.setFromBounds(bounds);
    }

    public override __setLonLat__(entity: Entity): LonLat {
        if (entity._lonLat.isZero() && !entity._cartesian.isZero()) {
            entity._lonLat = this.layer._planet!.ellipsoid.cartesianToLonLat(entity._cartesian);
        }
        return this.projection.fromLonLat(entity._lonLat);
    }

    public override isInside(entity: Entity): boolean {
        return this.extent.isInside(this.projection.fromLonLat(entity._lonLat));
    }

    /**
     * As EntityCollectionNode.renderCollection, with the rendering flags of the cap. The node ids are the cap tile
     * ones, so the entities are clamped to the ground of the cap tiles.
     */
    public override renderCollection(outArr: EntityCollection[], visibleNodes: NodesDict, renderingNodeId?: number) {
        const s = this.strategy;

        if (this.isNorth) {
            s._renderingNodesNorth[this.nodeId] = true;
        } else {
            s._renderingNodesSouth[this.nodeId] = true;
        }

        if (this.deferredEntities.length && !this._inTheQueue) {
            if (this.layer.async) {
                s._queueDeferredNode(this);
            } else {
                this.applyCollection();
            }
        }

        const ec = this.entityCollection!,
            l = this.layer;

        ec._fadingOpacity = l._fadingOpacity;
        ec.scaleByDistance = l.scaleByDistance;
        ec.pickingScale = l.pickingScale;
        ec.depthOffset = l.depthOffset;
        ec.receiveProjectors = l.receiveProjectors;
        ec.receiveFrameTransparency = l.receiveFrameTransparency;
        ec.receiveShadows = l.receiveShadows;

        outArr.push(ec);

        if (l.clampToGround || l.relativeToGround) {
            const own = visibleNodes[this.nodeId],
                node =
                    own && own.state === RENDERING ? own : renderingNodeId ? visibleNodes[renderingNodeId] : undefined;

            if (node) {
                const e = ec._entities;
                let i = e.length;
                while (i--) {
                    this.alignEntityToTheGround(e[i], node.segment);
                }
            }
        }
    }
}

/** North cap node, EPSG:3413. */
export class PolarEntityCollectionNodeNorth extends PolarEntityCollectionNode {}

/** South cap node, EPSG:3031. */
export class PolarEntityCollectionNodeSouth extends PolarEntityCollectionNode {
    public override get projection(): PolarStereographic {
        return EPSG3031;
    }
}
