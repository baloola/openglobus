import { load } from "https://cdn.jsdelivr.net/npm/@loaders.gl/core@4.5.4/+esm";
import { Tiles3DLoader } from "https://cdn.jsdelivr.net/npm/@loaders.gl/3d-tiles@4.5.4/+esm";
import { LonLat, Vec3, MapterhornTerrain } from "../../lib/og.es.js";
import { createGlobe, esriImagery, setStatus, fmt, geoidHeight } from "./common.js";
import {
    RtcLayer,
    mat4Multiply,
    mat4Identity,
    mat4Translation,
    transformPoint,
    isSphereVisible,
    screenSpaceError
} from "./rtc.js";

// 3D Tiles loaded with the Tiles3DLoader of loaders.gl.
//
// loaders.gl parses the tileset JSON (and the external tilesets it references) into normalized tile headers, and the
// b3dm/glb contents into glTF with typed arrays; it also converts old glTF 1.0 contents to glTF 2.0. The tiles to
// draw are selected here with the screen space error of the 3D Tiles specification: a tile is refined into its
// children while its geometric error is larger than the given number of pixels on the screen. The triangles are
// drawn by a small openglobus render node (rtc.js).

const DATASETS = {
    swiss: {
        name: "swisstopo buildings, Switzerland",
        url: "https://vectortiles0.geo.admin.ch/3d-tiles/ch.swisstopo.swisstlm3d.3d/20190313/tileset.json",
        // the heights of this tileset are above the sea level, not above the ellipsoid
        heightsAboveSeaLevel: true,
        view: { from: [8.535, 47.358, 1100], to: [8.5417, 47.3725, 420] },
        color: [0.92, 0.9, 0.86, 1],
        maxSSE: 16,
        credits: '<a href="https://www.geo.admin.ch/" target="_blank">swisstopo</a> swissTLM3D buildings'
    },
    dragon: {
        name: "Discrete LOD sample (Cesium)",
        url: "https://raw.githubusercontent.com/CesiumGS/3d-tiles-samples/main/1.0/TilesetWithDiscreteLOD/tileset.json",
        clampToGround: true,
        color: null,
        maxSSE: 16,
        credits: '<a href="https://github.com/CesiumGS/3d-tiles-samples" target="_blank">3d-tiles-samples</a>'
    }
};

// Many b3dm of the swisstopo tileset declare the glTF version "1.0.1", which the glTF 1.0 to 2.0 conversion of
// loaders.gl does not know. The version is rewritten to "1.0" in the bytes, with the same length, before parsing.
async function fetchPatchingGltfVersion(url, init) {
    const response = await fetch(url, init);
    if (!response.ok || !/\.b3dm(\?|$)/.test(String(url))) return response;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 1 << 20)));
    const match = /"version"\s*:\s*"1\.0\.1"/.exec(text);
    if (match) {
        const at = match.index + match[0].lastIndexOf('"1.0.1"');
        bytes.set(new TextEncoder().encode('"1.0"  '), at);
    }
    return new Response(bytes, { status: response.status, headers: response.headers });
}

const LOADER_OPTIONS = {
    worker: false,
    fetch: fetchPatchingGltfVersion,
    "3d-tiles": { loadGLTF: true },
    gltf: { normalize: true, postProcess: true, loadImages: false }
};

const MAX_REQUESTS = 6;
const MAX_LOADED_TILES = 500;
const REFINE_ADD = 1;

// glTF is y-up, 3D Tiles are z-up
const Y_UP_TO_Z_UP = Float64Array.of(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);

const globe = createGlobe(new LonLat(8.54, 47.37, 30000), {
    layers: [esriImagery()],
    terrain: new MapterhornTerrain()
});
const planet = globe.planet;
const ellipsoid = planet.ellipsoid;

const layer = new RtcLayer("3D Tiles");
globe.renderer.addScene(layer);

const ui = {
    dataset: document.getElementById("dataset"),
    sse: document.getElementById("sse"),
    sseValue: document.getElementById("sseValue"),
    colorMode: document.getElementById("colorMode"),
    zoomTo: document.getElementById("zoomTo"),
    credits: document.getElementById("dataCredits")
};

let dataset = null;
let root = null;
let rootTransform = mat4Identity();
let generation = 0; // the tiles of a previous dataset are ignored when they arrive
let tiles = new Set();
let requests = 0;
let frame = 0;
let dirty = true;
let stats = { selected: 0, triangles: 0, loaded: 0 };

class Tile {
    constructor(header, parent, parentTransform) {
        this.header = header;
        this.parent = parent;
        this.type = header.type; // scenegraph | pointcloud | json | empty
        this.refine = header.refine ?? parent?.refine ?? REFINE_ADD;
        this.geometricError = header.lodMetricValue ?? header.geometricError ?? 0;
        this.transform = header.transformMatrix
            ? mat4Multiply(parentTransform, Float64Array.from(header.transformMatrix))
            : parentTransform;
        this.children = null;
        this.state = "none"; // none | loading | ready | failed
        this.items = [];
        this.triangles = 0;
        this.lastUsed = 0;
        this.priority = 0;
        this.generation = generation;
        this.hasContent = Boolean(header.contentUrl) && this.type !== "empty";
        this.isExternal = this.type === "json";
        Object.assign(this, boundingSphere(header.boundingVolume, this.transform));
        tiles.add(this);
    }

    getChildren() {
        if (!this.children && !this.isExternal) {
            this.children = (this.header.children || []).map((h) => new Tile(h, this, this.transform));
        }
        return this.children || [];
    }
}

// Bounding sphere {center, radius} in ECEF of a 3D Tiles bounding volume
function boundingSphere(bv, transform) {
    if (bv.region) {
        // [west, south, east, north, minHeight, maxHeight] in radians and meters, not transformed
        const [w, s, e, n, h0, h1] = bv.region;
        const d = 180 / Math.PI;
        const pts = [];
        for (const lon of [w, (w + e) / 2, e])
            for (const lat of [s, (s + n) / 2, n])
                for (const h of [h0, h1]) {
                    const p = ellipsoid.geodeticToCartesian(lon * d, lat * d, h);
                    pts.push(transformPoint(rootTransform, p.x, p.y, p.z));
                }
        const c = ellipsoid.geodeticToCartesian(((w + e) / 2) * d, ((s + n) / 2) * d, (h0 + h1) / 2);
        const center = transformPoint(rootTransform, c.x, c.y, c.z);
        const radius = Math.max(...pts.map((p) => Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2])));
        return { center, radius };
    }
    const m = mat4Multiply(rootTransform, transform);
    if (bv.box) {
        const b = bv.box;
        const center = transformPoint(m, b[0], b[1], b[2]);
        const axis = (x, y, z) => {
            const p = transformPoint(m, b[0] + x, b[1] + y, b[2] + z);
            return Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]);
        };
        const radius = Math.hypot(axis(b[3], b[4], b[5]), axis(b[6], b[7], b[8]), axis(b[9], b[10], b[11]));
        return { center, radius };
    }
    if (bv.sphere) {
        const [x, y, z, r] = bv.sphere;
        const center = transformPoint(m, x, y, z);
        const scale = Math.max(
            Math.hypot(m[0], m[1], m[2]),
            Math.hypot(m[4], m[5], m[6]),
            Math.hypot(m[8], m[9], m[10])
        );
        return { center, radius: r * scale };
    }
    return { center: [0, 0, 0], radius: 7e6 };
}

// --- content: glTF to meshes ---

function nodeMatrix(node) {
    if (node.matrix) return Float64Array.from(node.matrix);
    const [tx, ty, tz] = node.translation || [0, 0, 0];
    const [x, y, z, w] = node.rotation || [0, 0, 0, 1];
    const [sx, sy, sz] = node.scale || [1, 1, 1];
    return Float64Array.of(
        (1 - 2 * (y * y + z * z)) * sx,
        2 * (x * y + z * w) * sx,
        2 * (x * z - y * w) * sx,
        0,
        2 * (x * y - z * w) * sy,
        (1 - 2 * (x * x + z * z)) * sy,
        2 * (y * z + x * w) * sy,
        0,
        2 * (x * z + y * w) * sz,
        2 * (y * z - x * w) * sz,
        (1 - 2 * (x * x + y * y)) * sz,
        0,
        tx,
        ty,
        tz,
        1
    );
}

function computeNormals(positions, indices) {
    const normals = new Float32Array(positions.length);
    const count = indices ? indices.length : positions.length / 3;
    for (let i = 0; i < count; i += 3) {
        const a = indices ? indices[i] : i,
            b = indices ? indices[i + 1] : i + 1,
            c = indices ? indices[i + 2] : i + 2;
        const ax = positions[a * 3],
            ay = positions[a * 3 + 1],
            az = positions[a * 3 + 2];
        const e1x = positions[b * 3] - ax,
            e1y = positions[b * 3 + 1] - ay,
            e1z = positions[b * 3 + 2] - az;
        const e2x = positions[c * 3] - ax,
            e2y = positions[c * 3 + 1] - ay,
            e2z = positions[c * 3 + 2] - az;
        const nx = e1y * e2z - e1z * e2y,
            ny = e1z * e2x - e1x * e2z,
            nz = e1x * e2y - e1y * e2x;
        for (const v of [a, b, c]) {
            normals[v * 3] += nx;
            normals[v * 3 + 1] += ny;
            normals[v * 3 + 2] += nz;
        }
    }
    return normals;
}

function materialColor(material) {
    const diffuse = material?.values?.diffuse; // glTF 1.0 KHR_materials_common
    if (Array.isArray(diffuse)) return [diffuse[0], diffuse[1], diffuse[2], 1];
    const base = material?.pbrMetallicRoughness?.baseColorFactor;
    if (base && !material?.pbrMetallicRoughness?.baseColorTexture) return [base[0], base[1], base[2], base[3] ?? 1];
    return [0.8, 0.8, 0.8, 1];
}

function contentToItems(tile, content) {
    const gltf = content.gltf;
    if (!gltf) return [];
    let base = mat4Multiply(rootTransform, tile.transform);
    if (content.rtcCenter) base = mat4Multiply(base, mat4Translation(...content.rtcCenter));
    if ((content.gltfUpAxis || "Y").toUpperCase() === "Y") base = mat4Multiply(base, Y_UP_TO_Z_UP);

    // glTF 1.0 nodes have a list of meshes, which the conversion to glTF 2.0 keeps (as indices or ids) next to the
    // single "mesh" of glTF 2.0
    const resolveMesh = (mesh) =>
        typeof mesh === "number"
            ? gltf.meshes[mesh]
            : typeof mesh === "string"
              ? gltf.meshes.find((m) => m.id === mesh)
              : mesh;
    const nodeMeshes = (node) =>
        (Array.isArray(node.meshes) ? node.meshes : [node.mesh]).map(resolveMesh).filter((m) => m?.primitives);

    const items = [];
    const visit = (node, parent) => {
        const m = mat4Multiply(parent, nodeMatrix(node));
        const primitives = nodeMeshes(node).flatMap((mesh) => mesh.primitives);
        for (const primitive of primitives) {
            if (primitive.mode !== undefined && primitive.mode !== 4) continue; // triangles only
            const positions = primitive.attributes.POSITION?.value;
            if (!(positions instanceof Float32Array)) continue;
            let indices = primitive.indices?.value || null;
            if (indices instanceof Uint8Array) indices = Uint16Array.from(indices);
            const normals =
                primitive.attributes.NORMAL?.value instanceof Float32Array
                    ? primitive.attributes.NORMAL.value
                    : computeNormals(positions, indices);
            const materialRgba = materialColor(primitive.material);
            const item = layer.addMesh(m, positions, normals, indices, colorFor(materialRgba));
            item.materialColor = materialRgba;
            item.visible = false;
            tile.triangles += (indices ? indices.length : positions.length / 3) / 3;
            items.push(item);
        }
        for (const child of node.children || []) visit(child, m);
    };
    const scene = gltf.scene || gltf.scenes?.[0];
    for (const node of scene?.nodes || []) visit(node, base);
    return items;
}

function colorFor(materialRgba) {
    if (ui.colorMode.value === "material" || !dataset.color) return materialRgba;
    return dataset.color;
}

async function loadContent(tile) {
    tile.state = "loading";
    requests++;
    try {
        const content = await load(tile.header.contentUrl, Tiles3DLoader, LOADER_OPTIONS);
        if (tile.generation !== generation) return;
        if (tile.isExternal) {
            // an external tileset: its root becomes the only child of this tile
            tile.children = [new Tile(content.root, tile, tile.transform)];
        } else if (content.type === "i3dm") {
            console.warn("i3dm (instanced) contents are not drawn in this example", tile.header.contentUrl);
        } else {
            tile.items = contentToItems(tile, content);
            stats.loaded++;
        }
        tile.state = "ready";
    } catch (err) {
        console.error(tile.header.contentUrl, err);
        tile.state = "failed";
    } finally {
        requests--;
        dirty = true;
    }
}

function unloadContent(tile) {
    for (const item of tile.items) layer.remove(item);
    tile.items = [];
    tile.triangles = 0;
    tile.state = "none";
    stats.loaded--;
}

// --- selection ---

function update() {
    frame++;
    const camera = planet.camera;
    const maxSSE = parseFloat(ui.sse.value);
    const selected = [];
    const wanted = [];

    const visible = (t) => isSphereVisible(camera, t.center, t.radius);
    const sse = (t) => screenSpaceError(camera, t.geometricError, t.center, t.radius);
    const ready = (t) => !t.hasContent || t.isExternal || t.state === "ready" || t.state === "failed";
    const want = (t) => {
        t.lastUsed = frame;
        if (t.state === "ready") selected.push(t);
        else if (t.state === "none") {
            t.priority = sse(t);
            wanted.push(t);
        }
    };

    const traverse = (tile) => {
        if (!visible(tile)) return;
        tile.lastUsed = frame;
        if (tile.isExternal) {
            if (tile.state === "none") want(tile);
            for (const child of tile.children || []) traverse(child);
            return;
        }
        const children = tile.getChildren();
        const refine = children.length > 0 && sse(tile) > maxSSE;
        if (!refine) {
            if (tile.hasContent) want(tile);
            return;
        }
        if (tile.refine === REFINE_ADD) {
            if (tile.hasContent) want(tile);
            children.forEach(traverse);
            return;
        }
        // REPLACE: the children replace this tile when all of them are loaded
        const visibleChildren = children.filter(visible);
        if (!tile.hasContent || visibleChildren.every(ready)) {
            visibleChildren.forEach(traverse);
        } else {
            want(tile);
            for (const child of visibleChildren) if (!ready(child)) want(child);
        }
    };
    traverse(root);

    // draw the selected tiles only
    const selectedSet = new Set(selected);
    stats.triangles = 0;
    for (const tile of tiles) {
        const show = selectedSet.has(tile);
        for (const item of tile.items) item.visible = show;
        if (show) stats.triangles += tile.triangles;
    }
    stats.selected = selected.length;

    // load the most important missing tiles first
    wanted.sort((a, b) => b.priority - a.priority);
    for (const tile of wanted) {
        if (requests >= MAX_REQUESTS) break;
        loadContent(tile);
    }

    // free the least recently used tiles
    if (stats.loaded > MAX_LOADED_TILES) {
        const loaded = [...tiles]
            .filter((t) => t.items.length && !selectedSet.has(t))
            .sort((a, b) => a.lastUsed - b.lastUsed);
        for (const tile of loaded) {
            if (stats.loaded <= MAX_LOADED_TILES) break;
            unloadContent(tile);
        }
    }

    setStatus(
        `${stats.selected} tiles drawn, ${fmt(Math.round(stats.triangles))} triangles\n` +
            `${stats.loaded} tile contents in memory, ${tiles.size} tiles known, ${requests} loading`
    );
    if (wanted.length || requests) dirty = true;
}

// --- datasets ---

function clear() {
    generation++;
    for (const tile of tiles) for (const item of tile.items) layer.remove(item);
    tiles = new Set();
    root = null;
    requests = 0;
    stats = { selected: 0, triangles: 0, loaded: 0 };
}

function zoomTo() {
    if (dataset.view) {
        const { from, to } = dataset.view;
        planet.camera.setLonLat(new LonLat(...from), new LonLat(...to));
    } else {
        const c = planet.ellipsoid.cartesianToLonLat(new Vec3(...root.center));
        const d = Math.max(root.radius * 3, 60);
        planet.camera.setLonLat(
            new LonLat(c.lon, c.lat - d / 110540, c.height + d * 0.7),
            new LonLat(c.lon, c.lat, c.height)
        );
    }
    dirty = true;
}

async function open(key) {
    clear();
    dataset = DATASETS[key];
    const gen = generation;
    ui.sse.value = dataset.maxSSE;
    ui.sseValue.textContent = dataset.maxSSE;
    ui.credits.innerHTML = dataset.credits;
    setStatus(`Loading ${dataset.url.split("/").pop()}…`);

    const tileset = await load(dataset.url, Tiles3DLoader, LOADER_OPTIONS);
    if (gen !== generation) return;

    rootTransform = mat4Identity();
    root = new Tile(tileset.root, null, mat4Identity());

    // move the tileset along the up direction at its center
    const up = root.center.map((v) => v / Math.hypot(...root.center));
    const c = ellipsoid.cartesianToLonLat(new Vec3(...root.center));
    let offset = 0;
    if (dataset.heightsAboveSeaLevel) {
        offset = await geoidHeight(planet, c.lon, c.lat);
    } else if (dataset.clampToGround) {
        // the samples are not placed on the ground: the bottom of the root bounding sphere on the terrain
        zoomTo();
        const ground = await planet.getHeightAboveELL(new LonLat(c.lon, c.lat)).catch(() => 0);
        offset = (ground || 0) - (c.height - root.radius * 0.5);
    }
    if (gen !== generation) return;
    if (offset) {
        rootTransform = mat4Translation(up[0] * offset, up[1] * offset, up[2] * offset);
        tiles = new Set();
        root = new Tile(tileset.root, null, mat4Identity());
    }
    document.getElementById("info").innerHTML =
        `<b>${dataset.name}</b><br>3D Tiles ${tileset.asset?.version}, geometric error ${Math.round(tileset.lodMetricValue ?? 0)} m` +
        (offset
            ? `<br>moved up by ${offset.toFixed(1)} m (${dataset.heightsAboveSeaLevel ? "geoid height" : "clamped to the terrain"})`
            : "");
    zoomTo();
}

ui.sse.oninput = () => {
    ui.sseValue.textContent = ui.sse.value;
    dirty = true;
};
ui.colorMode.onchange = () => {
    for (const tile of tiles) for (const item of tile.items) item.color = colorFor(item.materialColor);
};
ui.dataset.onchange = () => open(ui.dataset.value).catch(onError);
ui.zoomTo.onclick = zoomTo;

planet.camera.events.on("viewchange", () => (dirty = true));
globe.renderer.events.on("draw", () => {
    if (dirty && root) {
        dirty = false;
        update();
    }
});

function onError(err) {
    console.error(err);
    setStatus(`Failed: ${err.message}`);
}

open(ui.dataset.value).catch(onError);
