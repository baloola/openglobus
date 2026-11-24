import { COPCSourceLoader } from "https://cdn.jsdelivr.net/npm/@loaders.gl/copc@5.0.0-alpha.12/+esm";
import { LonLat, MapterhornTerrain } from "../../lib/og.es.js";
import { createGlobe, esriImagery, setStatus, fmt, geoidHeight } from "./common.js";
import { RtcLayer, mat4Translation, isSphereVisible, screenSpaceError } from "./rtc.js";

// COPC (Cloud Optimized Point Cloud) streamed with the COPCSourceLoader of loaders.gl.
//
// A COPC file is a LAZ 1.4 file whose points are organized in an octree. The COPCTileSource of loaders.gl reads the
// octree hierarchy and the compressed nodes with HTTP range requests, decompresses them and reprojects the points to
// longitude/latitude with the WKT of the file. Here only the nodes that the camera needs are loaded: the nodes are
// visited from the root, and a node is refined while the spacing of its points is larger than a few pixels on the
// screen, within a point budget. The points are drawn by a small openglobus render node (rtc.js).
//
// @loaders.gl/copc only exists in the 5.0 alpha of loaders.gl for now, it is loaded with its own dependencies.

const DATASETS = {
    autzen: {
        name: "Autzen Stadium, Oregon (80 MB, 10.6 M points)",
        url: "https://s3.amazonaws.com/hobu-lidar/autzen-classified.copc.laz"
    }
};

const POINT_BUDGET = 3_000_000; // points drawn at most
const MAX_LOADED_POINTS = 6_000_000; // points kept in GPU memory
const MAX_REQUESTS = 4;

// ASPRS LAS classification colors
const CLASS_COLORS = {
    0: [0.6, 0.6, 0.6], // never classified
    1: [0.75, 0.75, 0.75], // unclassified
    2: [0.65, 0.45, 0.25], // ground
    3: [0.55, 0.8, 0.35], // low vegetation
    4: [0.3, 0.7, 0.25], // medium vegetation
    5: [0.1, 0.5, 0.15], // high vegetation
    6: [0.95, 0.35, 0.25], // building
    7: [1, 0, 1], // low point (noise)
    9: [0.2, 0.5, 1], // water
    17: [0.9, 0.9, 0.2], // bridge deck
    18: [1, 0, 1] // high noise
};
const CLASS_NAMES = {
    2: "ground",
    3: "low vegetation",
    4: "medium vegetation",
    5: "high vegetation",
    6: "building",
    9: "water",
    17: "bridge deck",
    7: "noise",
    1: "unclassified"
};

const globe = createGlobe(new LonLat(-123.07, 44.03, 3000), {
    layers: [esriImagery()],
    terrain: new MapterhornTerrain()
});
const planet = globe.planet;
const ellipsoid = planet.ellipsoid;

const layer = new RtcLayer("COPC points");
globe.renderer.addScene(layer);

const ui = {
    colorMode: document.getElementById("colorMode"),
    pointSize: document.getElementById("pointSize"),
    pointSizeValue: document.getElementById("pointSizeValue"),
    sse: document.getElementById("sse"),
    sseValue: document.getElementById("sseValue"),
    zoomTo: document.getElementById("zoomTo"),
    legend: document.getElementById("legend")
};

let source = null;
let copc = null;
let zScale = 1; // vertical units of the file to meters
let geoidOffset = 0; // the heights of the file are above the sea level, the terrain is drawn at ellipsoidal heights
let elevationRange = [0, 1];
let rootView = null;

const nodes = new Map(); // id -> node
let requests = 0;
let dirty = true;
let frame = 0;
let loadedPoints = 0;
let drawnPoints = 0;

// The vertical unit of the WKT, e.g. UNIT["US survey foot",0.304800609601219] in VERT_CS
function verticalUnitToMeters(wkt) {
    if (!wkt) return 1;
    const vert = wkt.indexOf("VERT_CS[") >= 0 ? wkt.slice(wkt.indexOf("VERT_CS[")) : null;
    const m = (vert || wkt).match(/UNIT\["[^"]*",\s*([0-9.eE+-]+)/g);
    if (!m) return 1;
    // the last UNIT of the vertical CS, or of the whole WKT (the linear unit of a PROJCS comes after its GEOGCS)
    const last = m[m.length - 1].match(/,\s*([0-9.eE+-]+)/);
    const f = parseFloat(last[1]);
    return f > 0.1 && f < 10 ? f : 1;
}

function toCartesian(lon, lat, z) {
    return ellipsoid.geodeticToCartesian(lon, lat, z * zScale + geoidOffset);
}

// Bounding sphere of a node from its cartographic bounds [[lonMin, latMin, zMin], [lonMax, latMax, zMax]]
function nodeSphere(header) {
    const [min, max] = header.boundingVolume.cartographicBounds;
    const c = toCartesian((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const lat = ((min[1] + max[1]) / 2) * (Math.PI / 180);
    const dx = (max[0] - min[0]) * 111320 * Math.cos(lat);
    const dy = (max[1] - min[1]) * 110540;
    const dz = (max[2] - min[2]) * zScale;
    return { center: [c.x, c.y, c.z], radius: 0.5 * Math.hypot(dx, dy, dz), width: Math.max(dx, dy) };
}

function createNode(header, parent) {
    const node = {
        id: header.id,
        header,
        parent,
        level: header.level,
        pointCount: header.pointCount,
        ...nodeSphere(header),
        children: null, // null: not requested, Promise: loading, Array: known
        state: "none", // none | loading | ready | failed
        item: null,
        attributes: null,
        lastUsed: 0
    };
    // point spacing of the node in meters: COPC halves the spacing at each level
    node.spacing = (copc.info.spacing / Math.pow(2, node.level)) * (rootView.metersPerUnit || zScale);
    nodes.set(node.id, node);
    return node;
}

function requestChildren(node) {
    if (node.children) return;
    node.children = source
        .getChildren(node.header)
        .then((headers) => {
            node.children = headers.filter((h) => h.pointCount > 0).map((h) => createNode(h, node));
            dirty = true;
        })
        .catch((err) => {
            console.error(err);
            node.children = [];
        });
}

async function loadNode(node) {
    node.state = "loading";
    requests++;
    try {
        const content = await source.loadTileContent(
            { id: node.id },
            { columns: ["POSITION", "COLOR_0", "classification", "intensity"] }
        );
        const table = content.data.data;
        const positions = table.getChild("POSITION").data[0].children[0].values;
        const colorColumn = table.getChild("COLOR_0");
        const classColumn = table.getChild("classification");
        const intensityColumn = table.getChild("intensity");
        const count = content.pointCount;

        // lnglat-offsets: degrees from the origin, z in the vertical unit of the file
        const [lon0, lat0, z0] = content.cartographicOrigin;
        const origin = toCartesian(lon0, lat0, z0);
        const local = new Float32Array(count * 3);
        const heights = new Float32Array(count);
        for (let i = 0; i < count; i++) {
            const z = z0 + positions[i * 3 + 2];
            const p = toCartesian(lon0 + positions[i * 3], lat0 + positions[i * 3 + 1], z);
            local[i * 3] = p.x - origin.x;
            local[i * 3 + 1] = p.y - origin.y;
            local[i * 3 + 2] = p.z - origin.z;
            heights[i] = z * zScale;
        }

        node.attributes = {
            count,
            heights,
            rgb: colorColumn ? colorColumn.data[0].children[0].values : null,
            classification: classColumn ? classColumn.data[0].values : null,
            intensity: intensityColumn ? intensityColumn.data[0].values : null
        };
        node.item = layer.addPoints(mat4Translation(origin.x, origin.y, origin.z), local, computeColors(node));
        node.item.visible = false;
        node.state = "ready";
        loadedPoints += count;
    } catch (err) {
        console.error(`COPC node ${node.id}`, err);
        node.state = "failed";
    } finally {
        requests--;
        dirty = true;
    }
}

function unloadNode(node) {
    if (node.item) {
        layer.remove(node.item);
        loadedPoints -= node.attributes.count;
    }
    node.item = null;
    node.attributes = null;
    node.state = "none";
}

// Colors of the points of a node, in the selected mode
function computeColors(node) {
    const { count, rgb, classification, intensity, heights } = node.attributes;
    const colors = new Float32Array(count * 3);
    let mode = ui.colorMode.value;
    if (mode === "rgb" && !rgb) mode = "elevation";
    const [h0, h1] = elevationRange;
    for (let i = 0; i < count; i++) {
        let r, g, b;
        if (mode === "rgb") {
            r = rgb[i * 3] / 65535;
            g = rgb[i * 3 + 1] / 65535;
            b = rgb[i * 3 + 2] / 65535;
        } else if (mode === "classification") {
            [r, g, b] = CLASS_COLORS[classification[i]] || [1, 1, 1];
        } else if (mode === "intensity") {
            r = g = b = Math.min(1, Math.sqrt(intensity[i] / 65535) * 2.2);
        } else {
            const t = Math.min(1, Math.max(0, (heights[i] - h0) / (h1 - h0)));
            [r, g, b] = turbo(t);
        }
        colors[i * 3] = r;
        colors[i * 3 + 1] = g;
        colors[i * 3 + 2] = b;
    }
    return colors;
}

// A polynomial approximation of the Turbo colormap
function turbo(t) {
    const r = 0.1357 + t * (4.5974 - t * (42.3277 - t * (130.5887 - t * (150.5666 - t * 58.1375))));
    const g = 0.0914 + t * (2.1856 + t * (4.8052 - t * (14.0195 - t * (4.2109 + t * 2.7747))));
    const b = 0.1067 + t * (12.5925 - t * (60.1097 - t * (109.0745 - t * (88.5066 - t * 26.8183))));
    return [Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, b))];
}

// Selects the nodes to draw: the most important first (largest point spacing on the screen), within the budget
function update() {
    frame++;
    const camera = planet.camera;
    const maxSpacingPx = parseFloat(ui.sse.value);
    const root = nodes.get("0-0-0-0");
    const queue = [root];
    const selected = [];
    let budget = POINT_BUDGET;

    while (queue.length) {
        // pop the node with the largest screen spacing
        let best = 0;
        for (let i = 1; i < queue.length; i++) if (queue[i].priority > queue[best].priority) best = i;
        const node = queue[best];
        queue[best] = queue[queue.length - 1];
        queue.pop();

        if (!isSphereVisible(camera, node.center, node.radius)) continue;
        if (budget < node.pointCount) continue;
        budget -= node.pointCount;
        node.lastUsed = frame;
        selected.push(node);

        const spacingPx = screenSpaceError(camera, node.spacing, node.center, node.radius);
        if (spacingPx > maxSpacingPx) {
            if (!node.children) {
                requestChildren(node);
            } else if (Array.isArray(node.children)) {
                for (const child of node.children) {
                    child.priority = screenSpaceError(camera, child.spacing, child.center, child.radius);
                    queue.push(child);
                }
            }
        }
    }
    root.priority = Infinity;

    // show the loaded selected nodes, request the missing ones by priority
    const selectedSet = new Set(selected);
    drawnPoints = 0;
    for (const node of nodes.values()) {
        if (node.item) {
            node.item.visible = selectedSet.has(node);
            if (node.item.visible) drawnPoints += node.pointCount;
        }
    }
    const missing = selected.filter((n) => n.state === "none");
    for (const node of missing) {
        if (requests >= MAX_REQUESTS) break;
        loadNode(node);
    }

    // free the least recently used nodes over the memory budget
    if (loadedPoints > MAX_LOADED_POINTS) {
        const loaded = [...nodes.values()]
            .filter((n) => n.item && !selectedSet.has(n))
            .sort((a, b) => a.lastUsed - b.lastUsed);
        for (const node of loaded) {
            if (loadedPoints <= MAX_LOADED_POINTS) break;
            unloadNode(node);
        }
    }

    setStatus(
        `${selected.length} nodes selected, ${fmt(drawnPoints)} points drawn\n` +
            `${fmt(loadedPoints)} points loaded, ${requests} nodes loading`
    );
    if (missing.length > MAX_REQUESTS || requests) dirty = true;
}

function updateColors() {
    for (const node of nodes.values()) {
        if (node.item) layer.setColors(node.item, computeColors(node));
    }
    updateLegend();
}

function updateLegend() {
    const mode = ui.colorMode.value;
    if (mode === "classification") {
        ui.legend.innerHTML = Object.entries(CLASS_NAMES)
            .map(([c, name]) => {
                const [r, g, b] = CLASS_COLORS[c].map((v) => Math.round(v * 255));
                return `<span><i style="background:rgb(${r},${g},${b})"></i>${name}</span>`;
            })
            .join("");
    } else if (mode === "elevation") {
        const stops = Array.from({ length: 11 }, (_, i) => {
            const [r, g, b] = turbo(i / 10).map((v) => Math.round(v * 255));
            return `rgb(${r},${g},${b})`;
        });
        ui.legend.innerHTML =
            `<div class="ramp" style="background:linear-gradient(to right,${stops.join(",")})"></div>` +
            `<div class="ramp-labels"><span>${Math.round(elevationRange[0])} m</span><span>${Math.round(elevationRange[1])} m</span></div>`;
    } else {
        ui.legend.innerHTML = "";
    }
}

function zoomToData() {
    const { center, width } = rootView;
    const d = Math.max(width, 200);
    planet.camera.setLonLat(
        new LonLat(center[0], center[1] - (d * 0.9) / 110540, center[2] * zScale + d * 0.55),
        new LonLat(center[0], center[1], center[2] * zScale)
    );
    dirty = true;
}

// loaders.gl reads the total file size from the Content-Range header of the range responses. Many servers (like the
// S3 bucket here) send the header but do not list it in Access-Control-Expose-Headers, so the browser hides it from
// the script. This fetch puts the header back, with the file size from a HEAD request (Content-Length is always
// readable).
const fileSizes = new Map();
async function corsSafeRangeFetch(input, init) {
    const response = await fetch(input, init);
    const range = new Headers(init?.headers).get("Range");
    if (response.status !== 206 || !range || response.headers.get("Content-Range")) {
        return response;
    }
    const url = typeof input === "string" ? input : input.url;
    if (!fileSizes.has(url)) {
        fileSizes.set(
            url,
            fetch(url, { method: "HEAD" }).then((r) => Number(r.headers.get("Content-Length")))
        );
    }
    const size = await fileSizes.get(url);
    const start = Number(range.match(/bytes=(\d+)-/)[1]);
    const body = await response.arrayBuffer();
    const headers = new Headers(response.headers);
    headers.set("Content-Range", `bytes ${start}-${start + body.byteLength - 1}/${size}`);
    return new Response(body, { status: 206, headers });
}

async function open(dataset) {
    setStatus(`Opening ${dataset.url.split("/").pop()}…`);
    source = COPCSourceLoader.createDataSource(
        dataset.url,
        { core: { worker: false, fetch: corsSafeRangeFetch }, fetch: corsSafeRangeFetch },
        undefined
    );
    await source.initialize();
    const metadata = await source.getMetadata();
    copc = metadata.formatSpecificMetadata;
    zScale = verticalUnitToMeters(copc.wkt);
    elevationRange = [copc.header.min[2] * zScale, copc.header.max[2] * zScale];

    const root = await source.getRootTile();
    const [min, max] = root.boundingVolume.cartographicBounds;
    const lat = ((min[1] + max[1]) / 2) * (Math.PI / 180);
    const widthMeters = (max[0] - min[0]) * 111320 * Math.cos(lat);
    rootView = {
        center: metadata.viewState.cartographicCenter,
        width: Math.max(widthMeters, (max[1] - min[1]) * 110540),
        // horizontal units of the file to meters, from the extent in meters and in the native units
        metersPerUnit: widthMeters / (copc.header.max[0] - copc.header.min[0])
    };
    // a vertical datum like NAVD88 is a height above the sea level: moved up by the geoid height to the terrain
    const hasVerticalDatum = /VERT_CS|VERTCRS/.test(copc.wkt || "");
    geoidOffset = hasVerticalDatum ? await geoidHeight(planet, rootView.center[0], rootView.center[1]) : 0;
    const rootNode = createNode(root, null);
    rootNode.priority = Infinity;

    document.getElementById("info").innerHTML =
        `<b>${dataset.name}</b><br>` +
        `${fmt(copc.header.pointCount)} points, LAS point format ${copc.header.pointDataRecordFormat}, ` +
        `root spacing ${copc.info.spacing.toFixed(2)} (file units), vertical unit ${zScale.toFixed(4)} m, ` +
        `geoid ${geoidOffset.toFixed(1)} m<br>` +
        `<span class="dim">${(copc.wkt || "no WKT").slice(0, 90)}…</span>`;

    zoomToData();
    updateLegend();
}

ui.pointSize.oninput = () => {
    layer.pointSize = parseFloat(ui.pointSize.value);
    ui.pointSizeValue.textContent = ui.pointSize.value;
};
ui.sse.oninput = () => {
    ui.sseValue.textContent = ui.sse.value;
    dirty = true;
};
ui.colorMode.onchange = updateColors;
ui.zoomTo.onclick = zoomToData;
layer.pointSize = parseFloat(ui.pointSize.value);

planet.camera.events.on("viewchange", () => (dirty = true));
globe.renderer.events.on("draw", () => {
    if (dirty && nodes.size) {
        dirty = false;
        update();
    }
});

try {
    await open(DATASETS.autzen);
} catch (err) {
    console.error(err);
    setStatus(`Failed: ${err.message}`);
}
