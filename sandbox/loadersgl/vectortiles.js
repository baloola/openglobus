import { load } from "https://cdn.jsdelivr.net/npm/@loaders.gl/core@4.5.4/+esm";
import { MVTLoader } from "https://cdn.jsdelivr.net/npm/@loaders.gl/mvt@4.5.4/+esm";
import { CanvasTiles, LonLat } from "../../lib/og.es.js";
import { createGlobe, esriDarkGray, setStatus, cleanProperties } from "./common.js";

// Mapbox Vector Tiles parsed with the MVTLoader of loaders.gl and drawn by an openglobus CanvasTiles layer.
//
// openglobus asks the CanvasTiles layer for a canvas for each of its Web Mercator tiles (segment.tileX/tileY/tileZoom).
// The vector tile of the same x/y/z is loaded and parsed by loaders.gl into GeoJSON features in tile coordinates
// (0..1, "local"), which are drawn on the canvas with a small style. Above the maximum zoom of the vector tiles,
// the parent tile is drawn with a scale, so the lines stay sharp. The parsed tiles are kept for the hover info.

const TILEJSON = "https://tiles.openfreemap.org/planet";
const CANVAS_SIZE = 512;
const CACHE_SIZE = 400;

const globe = createGlobe(new LonLat(2.3417, 48.8566, 30000), { layers: [esriDarkGray()] });
const planet = globe.planet;

let tileUrl = null;
let maxZoom = 14;

// The style: [layerName, filter, paint] drawn in this order. OpenMapTiles schema.
const C = {
    background: "#1d2026",
    water: "#203a52",
    waterLine: "#2c5373",
    park: "#22362a",
    wood: "#233a2b",
    grass: "#26352a",
    ice: "#3a4450",
    sand: "#3b3a31",
    residential: "#24262c",
    industrial: "#2a2830",
    building: "#3a3d46",
    buildingLine: "#4a4e59",
    motorway: "#d79a52",
    trunk: "#c2914f",
    primary: "#a8946a",
    secondary: "#8a8478",
    minor: "#5d5f66",
    path: "#4a4c52",
    rail: "#6b6470",
    boundary: "#8a6fa8",
    aeroway: "#3a3e48",
    label: "#d0d4dc",
    labelHalo: "#14161a"
};

const ROAD_WIDTH = {
    motorway: 3,
    trunk: 2.6,
    primary: 2.2,
    secondary: 1.8,
    tertiary: 1.5,
    minor: 1.1,
    service: 0.7,
    track: 0.6,
    path: 0.5,
    rail: 0.8
};

function roadColor(cls) {
    if (cls === "motorway") return C.motorway;
    if (cls === "trunk") return C.trunk;
    if (cls === "primary") return C.primary;
    if (cls === "secondary" || cls === "tertiary") return C.secondary;
    if (cls === "path" || cls === "track") return C.path;
    if (cls === "rail" || cls === "transit") return C.rail;
    return C.minor;
}

const STYLE = [
    ["water", null, { fill: C.water }],
    ["landcover", (p) => p.class === "wood", { fill: C.wood }],
    ["landcover", (p) => p.class === "grass" || p.class === "farmland", { fill: C.grass }],
    ["landcover", (p) => p.class === "ice", { fill: C.ice }],
    ["landcover", (p) => p.class === "sand", { fill: C.sand }],
    ["landuse", (p) => p.class === "residential", { fill: C.residential }],
    ["landuse", (p) => p.class === "industrial" || p.class === "commercial", { fill: C.industrial }],
    ["park", null, { fill: C.park }],
    ["waterway", null, { stroke: C.waterLine, width: (z) => (z > 12 ? 1.5 : 0.8) }],
    ["aeroway", null, { fill: C.aeroway, stroke: C.aeroway, width: () => 2 }],
    ["building", null, { fill: C.building, stroke: C.buildingLine, width: () => 0.5, minZoom: 13 }],
    [
        "transportation",
        null,
        {
            stroke: (p) => roadColor(p.class),
            width: (z, p) => (ROAD_WIDTH[p.class] || 1) * Math.max(0.5, Math.min(2.2, (z - 6) / 5)),
            dash: (p) => (p.class === "rail" ? [4, 3] : p.class === "path" ? [2, 2] : null)
        }
    ],
    [
        "boundary",
        (p) => p.admin_level <= 4 && !p.maritime,
        { stroke: C.boundary, width: (z, p) => (p.admin_level <= 2 ? 1.6 : 0.8), dash: () => [5, 3] }
    ],
    ["place", null, { label: true }]
];

// Vector tiles by "z/x/y", the parsed features or the promise of them
const cache = new Map();

function getTile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let entry = cache.get(key);
    if (entry) {
        cache.delete(key); // LRU: move to the end
        cache.set(key, entry);
        return entry.promise;
    }
    const url = tileUrl.replace("{z}", z).replace("{x}", x).replace("{y}", y);
    entry = {
        features: null,
        promise: load(url, MVTLoader, {
            worker: false,
            mvt: { shape: "geojson", coordinates: "local" }
        })
            .then((features) => {
                entry.features = features;
                stats.parsed++;
                return features;
            })
            .catch((err) => {
                console.warn(url, err.message);
                entry.features = [];
                return [];
            })
    };
    cache.set(key, entry);
    stats.requested++;
    while (cache.size > CACHE_SIZE) {
        cache.delete(cache.keys().next().value);
    }
    return entry.promise;
}

const stats = { requested: 0, parsed: 0, drawn: 0 };

// Polygons and lines in tile coordinates 0..1 to the canvas, with the transform of an overzoomed tile
function tracePath(ctx, geometry, tx) {
    const { type, coordinates } = geometry;
    const ring = (pts, close) => {
        for (let i = 0; i < pts.length; i++) {
            const x = (pts[i][0] - tx.x0) * tx.scale;
            const y = (pts[i][1] - tx.y0) * tx.scale;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        if (close) ctx.closePath();
    };
    if (type === "Polygon") coordinates.forEach((r) => ring(r, true));
    else if (type === "MultiPolygon") coordinates.forEach((p) => p.forEach((r) => ring(r, true)));
    else if (type === "LineString") ring(coordinates, false);
    else if (type === "MultiLineString") coordinates.forEach((l) => ring(l, false));
}

function drawFeatures(ctx, features, z, tx) {
    const byLayer = new Map();
    for (const f of features) {
        const name = f.properties.layerName;
        if (!byLayer.has(name)) byLayer.set(name, []);
        byLayer.get(name).push(f);
    }
    const lineScale = CANVAS_SIZE / 256;
    const labels = [];
    for (const [layerName, filter, paint] of STYLE) {
        const list = byLayer.get(layerName);
        if (!list) continue;
        if (paint.minZoom && z < paint.minZoom) continue;
        for (const f of list) {
            const p = f.properties;
            if (filter && !filter(p)) continue;
            const g = f.geometry;
            if (paint.label) {
                labels.push(f);
                continue;
            }
            ctx.beginPath();
            tracePath(ctx, g, tx);
            const isArea = g.type === "Polygon" || g.type === "MultiPolygon";
            if (paint.fill && isArea) {
                ctx.fillStyle = paint.fill;
                ctx.fill("evenodd");
            }
            if (paint.stroke && (!isArea || paint.fill)) {
                ctx.strokeStyle = typeof paint.stroke === "function" ? paint.stroke(p) : paint.stroke;
                // overzoomed tiles: the lines grow a little with the zoom
                ctx.lineWidth = paint.width(z, p) * lineScale * Math.min(Math.sqrt(tx.scale / CANVAS_SIZE), 3);
                ctx.setLineDash(paint.dash ? paint.dash(p) || [] : []);
                ctx.stroke();
            }
        }
    }
    ctx.setLineDash([]);

    // the most important places first, a label is skipped where it would overlap another one
    labels.sort((a, b) => placeRank(a.properties) - placeRank(b.properties));
    const boxes = [];
    for (const f of labels) drawLabel(ctx, f, z, tx, boxes);
}

const PLACE_RANK = { country: 1, state: 3, city: 4, town: 7, village: 10, suburb: 12, neighbourhood: 14 };
function placeRank(p) {
    return (PLACE_RANK[p.class] ?? 99) * 100 + (p.rank ?? 50);
}

// Place labels only if they fit inside the tile, labels cut by the tile edges look broken on the globe
function drawLabel(ctx, f, z, tx, boxes) {
    const p = f.properties;
    if (f.geometry.type !== "Point") return;
    const rank = PLACE_RANK[p.class];
    if (rank === undefined || z < rank) return;
    const name = p["name:en"] || p["name:latin"] || p.name;
    if (!name) return;
    const x = (f.geometry.coordinates[0] - tx.x0) * tx.scale;
    const y = (f.geometry.coordinates[1] - tx.y0) * tx.scale;
    const size = (p.class === "country" ? 15 : p.class === "city" ? 14 : 12) * (CANVAS_SIZE / 256) * 0.75;
    ctx.font = `${p.class === "country" || p.class === "city" ? "bold " : ""}${size}px Arial, sans-serif`;
    const w = ctx.measureText(name).width;
    if (x - w / 2 < 2 || x + w / 2 > CANVAS_SIZE - 2 || y - size < 2 || y + size / 2 > CANVAS_SIZE - 2) return;
    const box = [x - w / 2 - 4, y - size / 2 - 4, x + w / 2 + 4, y + size / 2 + 4];
    if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return;
    boxes.push(box);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3;
    ctx.strokeStyle = C.labelHalo;
    ctx.strokeText(name, x, y);
    ctx.fillStyle = C.label;
    ctx.fillText(name, x, y);
}

function emptyCanvas() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    return canvas;
}

// The vector tile that covers an openglobus tile, the tile itself up to maxZoom, its ancestor above
function sourceTile(z, x, y) {
    if (z <= maxZoom) return { z, x, y, tx: { x0: 0, y0: 0, scale: CANVAS_SIZE } };
    const d = z - maxZoom;
    const n = 1 << d;
    const px = x >> d,
        py = y >> d;
    return {
        z: maxZoom,
        x: px,
        y: py,
        tx: { x0: (x - px * n) / n, y0: (y - py * n) / n, scale: CANVAS_SIZE * n }
    };
}

const layer = new CanvasTiles("OpenFreeMap vector tiles", {
    isBaseLayer: false,
    visibility: true,
    opacity: 1,
    attribution:
        '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © OpenMapTiles © OpenStreetMap contributors',
    drawTile: (material, applyCanvas) => {
        const seg = material.segment;
        // the polar caps of the globe are not Web Mercator tiles
        if (seg.isPole || !tileUrl) {
            applyCanvas(emptyCanvas());
            return;
        }
        const { tileZoom: z, tileX: x, tileY: y } = seg;
        const src = sourceTile(z, x, y);
        getTile(src.z, src.x, src.y).then((features) => {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = CANVAS_SIZE;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = C.background;
            ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
            ctx.lineJoin = ctx.lineCap = "round";
            drawFeatures(ctx, features, z, src.tx);
            stats.drawn++;
            applyCanvas(canvas);
            updateStatus();
        });
    }
});

let statusTimer = 0;
function updateStatus() {
    if (statusTimer) return;
    statusTimer = setTimeout(() => {
        statusTimer = 0;
        setStatus(
            `${stats.parsed} vector tiles parsed (${cache.size} cached), ${stats.drawn} canvas tiles drawn\n` +
                `Vector tiles up to zoom ${maxZoom}, overzoomed above`
        );
    }, 200);
}

// Hover: the features under the mouse in the vector tile of the current zoom
const info = document.getElementById("info");
const HOVER_LAYERS = new Set([
    "building",
    "transportation",
    "park",
    "water",
    "landuse",
    "landcover",
    "waterway",
    "aeroway",
    "place"
]);

function pointInRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

function distToLine(x, y, line) {
    let best = Infinity;
    for (let i = 1; i < line.length; i++) {
        const [x1, y1] = line[i - 1];
        const [x2, y2] = line[i];
        const dx = x2 - x1,
            dy = y2 - y1;
        const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)));
        best = Math.min(best, Math.hypot(x - x1 - t * dx, y - y1 - t * dy));
    }
    return best;
}

function hitFeature(f, x, y, tol) {
    const { type, coordinates: c } = f.geometry;
    if (type === "Polygon") return pointInRing(x, y, c[0]) && !c.slice(1).some((r) => pointInRing(x, y, r));
    if (type === "MultiPolygon")
        return c.some((p) => pointInRing(x, y, p[0]) && !p.slice(1).some((r) => pointInRing(x, y, r)));
    if (type === "LineString") return distToLine(x, y, c) < tol;
    if (type === "MultiLineString") return c.some((l) => distToLine(x, y, l) < tol);
    if (type === "Point") return Math.hypot(x - c[0], y - c[1]) < tol * 3;
    return false;
}

// the order in which the hits are shown: the most specific first
const HOVER_ORDER = [
    "place",
    "building",
    "transportation",
    "waterway",
    "aeroway",
    "park",
    "water",
    "landuse",
    "landcover"
];

globe.renderer.events.on("mousemove", (e) => {
    if (!layer.getVisibility()) return;
    const ll = planet.getLonLatFromPixelTerrain(e);
    if (!ll || Math.abs(ll.lat) > 85) {
        info.innerHTML = "";
        return;
    }
    // the most detailed parsed vector tile under the mouse
    const latRad = (ll.lat * Math.PI) / 180;
    const mx = (ll.lon + 180) / 360;
    const my = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2;
    let entry = null,
        fx = 0,
        fy = 0,
        x = 0,
        y = 0;
    for (let z = maxZoom; z >= 0 && !entry; z--) {
        const n = 1 << z;
        fx = mx * n;
        fy = my * n;
        x = Math.floor(fx);
        y = Math.floor(fy);
        const e = cache.get(`${z}/${x}/${y}`);
        if (e && e.features) entry = e;
    }
    if (!entry) {
        info.innerHTML = "";
        return;
    }
    const lx = fx - x,
        ly = fy - y;
    const hits = entry.features.filter((f) => HOVER_LAYERS.has(f.properties.layerName) && hitFeature(f, lx, ly, 0.006));
    hits.sort((a, b) => HOVER_ORDER.indexOf(a.properties.layerName) - HOVER_ORDER.indexOf(b.properties.layerName));
    info.innerHTML = hits
        .slice(0, 3)
        .map((f) => {
            const p = cleanProperties(f.properties);
            const name = p["name:en"] || p.name || "";
            const details = ["class", "subclass", "render_height"]
                .filter((k) => p[k] !== undefined)
                .map((k) => `${k}: ${p[k]}`)
                .join(", ");
            return `<b>${p.layerName}</b> ${name} <span class="dim">${details}</span>`;
        })
        .join("<br>");
});

const ui = {
    visible: document.getElementById("visible"),
    opacity: document.getElementById("opacity"),
    opacityValue: document.getElementById("opacityValue")
};
ui.visible.onchange = () => layer.setVisibility(ui.visible.checked);
ui.opacity.oninput = () => {
    layer.opacity = parseFloat(ui.opacity.value);
    ui.opacityValue.textContent = ui.opacity.value;
};

for (const button of document.querySelectorAll("[data-goto]")) {
    button.onclick = () => {
        const [lon, lat, h] = button.dataset.goto.split(",").map(Number);
        planet.flyLonLat(new LonLat(lon, lat, h));
    };
}

setStatus("Loading the TileJSON…");
try {
    const tilejson = await (await fetch(TILEJSON)).json();
    tileUrl = tilejson.tiles[0];
    maxZoom = tilejson.maxzoom ?? 14;
    layer.addTo(planet);
    updateStatus();
} catch (err) {
    console.error(err);
    setStatus(`TileJSON: ${err.message}`);
}
