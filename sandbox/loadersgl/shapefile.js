import { load } from "https://cdn.jsdelivr.net/npm/@loaders.gl/core@4.5.4/+esm";
import { ShapefileLoader } from "https://cdn.jsdelivr.net/npm/@loaders.gl/shapefile@4.5.4/+esm";
import {
    createGlobe,
    createVectorLayer,
    featuresToEntities,
    addHover,
    addLayerSwitch,
    setStatus,
    fmt,
    MAPCOLOR7
} from "./common.js";

// Shapefiles of Natural Earth, loaded with the ShapefileLoader of loaders.gl.
//
// The loader is given the url of the .shp file, it loads the sidecar files itself: .shx (the index), .dbf (the
// attributes), .prj (the projection) and .cpg (the encoding of the attributes). With the "geojson-table" shape it
// gives {features, prj, header, ...}. Set gis: {reproject: true} for shapefiles that are not in WGS84, the .prj is
// then used to reproject the coordinates.
const NE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master";

const LOADER_OPTIONS = {
    // The sandbox loads the modules from a CDN, parse on the main thread instead of the loaders.gl workers
    worker: false,
    shapefile: { shape: "geojson-table" }
};

const globe = createGlobe();

async function loadShapefile(url) {
    const t0 = performance.now();
    const table = await load(url, ShapefileLoader, LOADER_OPTIONS);
    const ms = Math.round(performance.now() - t0);
    console.log(url.split("/").pop(), table);
    return { features: table.features, ms };
}

const DATASETS = [
    {
        name: "Countries (polygons)",
        url: `${NE}/110m_cultural/ne_110m_admin_0_countries.shp`,
        options: { zIndex: 1 },
        style: {
            geometry: (p) => ({
                fillColor: MAPCOLOR7[(p.MAPCOLOR7 - 1) % 7] || "#999999",
                lineColor: "rgba(20,20,20,0.8)",
                lineWidth: 1
            })
        },
        info: (p) => `<b>${p.NAME}</b> — ${p.CONTINENT}<br>Population: ${fmt(p.POP_EST)}`,
        opacity: 0.6
    },
    {
        name: "Rivers and lake centerlines (lines)",
        url: `${NE}/50m_physical/ne_50m_rivers_lake_centerlines.shp`,
        options: { zIndex: 2 },
        style: {
            // The bigger rivers, the lower scalerank, are wider
            geometry: (p) => ({
                lineColor: "#4fc3ff",
                lineWidth: Math.max(1, 6 - p.scalerank * 0.5)
            })
        },
        info: (p) => `<b>${p.name || "unnamed"}</b> — ${p.featurecla}`
    },
    {
        name: "Populated places (points)",
        url: `${NE}/110m_cultural/ne_110m_populated_places.shp`,
        options: { zIndex: 3, scaleByDistance: [1, 4e7, 1] },
        style: {
            point: (p) => ({
                color: p.ADM0CAP ? "#ff5252" : "#ffd740",
                size: p.POP_MAX > 10e6 ? 16 : p.POP_MAX > 1e6 ? 12 : 9
            })
        },
        info: (p) => `<b>${p.NAME}</b>, ${p.ADM0NAME}${p.ADM0CAP ? " (capital)" : ""}<br>Population: ${fmt(p.POP_MAX)}`
    }
];

setStatus("Loading shapefiles…");

const results = await Promise.all(
    DATASETS.map(async (d) => {
        const layer = createVectorLayer(globe, d.name, { ...d.options, opacity: d.opacity ?? 1 });
        const sw = addLayerSwitch(layer, d.name);
        try {
            const { features, ms } = await loadShapefile(d.url);
            layer.addEntities(featuresToEntities(features, d.style));
            addHover(layer, d.info);
            sw.setCount(features.length);
            return `${d.url.split("/").pop()}: ${features.length} features in ${ms} ms`;
        } catch (err) {
            console.error(err);
            return `${d.url.split("/").pop()}: ${err.message}`;
        }
    })
);

setStatus(results.join("\n"));
