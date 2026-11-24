import { load, loadInBatches } from "https://cdn.jsdelivr.net/npm/@loaders.gl/core@4.5.4/+esm";
import { FlatGeobufLoader } from "https://cdn.jsdelivr.net/npm/@loaders.gl/flatgeobuf@4.5.4/+esm";
import { LonLat } from "../../lib/og.es.js";
import {
    createGlobe,
    createVectorLayer,
    featuresToEntities,
    addHover,
    addLayerSwitch,
    setStatus,
    MAPCOLOR7
} from "./common.js";

// FlatGeobuf files loaded with the FlatGeobufLoader of loaders.gl.
//
// FlatGeobuf is a streamable format: the features follow each other in the file, so they can be drawn while the rest
// is still downloading. The countries are loaded at once with load(), the 3221 US counties (14 MB) are streamed with
// loadInBatches() and added to the globe as they come.
const FGB_DATA = "https://flatgeobuf.org/test/data";

const LOADER_OPTIONS = {
    worker: false,
    flatgeobuf: { shape: "geojson-table" }
};

const globe = createGlobe(new LonLat(-95, 38, 9000000));

// The 10 colors of the counties by the state FIPS code
const STATE_COLORS = [
    "#8dd3c7", "#ffffb3", "#bebada", "#fb8072", "#80b1d3",
    "#fdb462", "#b3de69", "#fccde5", "#d9d9d9", "#bc80bd"
];

// Countries: load() gives the whole table at once, {shape: "geojson-table", features}
async function loadCountries() {
    const layer = createVectorLayer(globe, "Countries", { zIndex: 1, opacity: 0.5 });
    const sw = addLayerSwitch(layer, "Countries (load)");
    const t0 = performance.now();
    const table = await load(`${FGB_DATA}/countries.fgb`, FlatGeobufLoader, LOADER_OPTIONS);
    const ms = Math.round(performance.now() - t0);
    let i = 0;
    layer.addEntities(
        featuresToEntities(table.features, {
            geometry: () => ({
                fillColor: MAPCOLOR7[i++ % MAPCOLOR7.length],
                lineColor: "rgba(20,20,20,0.8)",
                lineWidth: 1
            })
        })
    );
    addHover(layer, (p) => `<b>${p.name}</b> (${p.id})`);
    sw.setCount(table.features.length);
    return `countries.fgb: ${table.features.length} features in ${ms} ms`;
}

// The batches of the "geojson-table" shape are single features, they are collected and added to the layer in chunks
function batchToFeatures(batch) {
    if (Array.isArray(batch)) return batch;
    if (batch?.type === "Feature") return [batch];
    return batch?.features || batch?.data || [];
}

async function streamCounties() {
    const layer = createVectorLayer(globe, "US counties", { zIndex: 2, opacity: 0.7 });
    const sw = addLayerSwitch(layer, "US counties (loadInBatches)");
    addHover(layer, (p) => `<b>${p.NAME}</b>, state FIPS ${p.STATE_FIPS}, county FIPS ${p.FIPS}<br>Land area: ${p.LSAD_TRANS || "–"}`);

    const style = {
        geometry: (p) => ({
            fillColor: STATE_COLORS[parseInt(p.STATE_FIPS, 10) % STATE_COLORS.length] || "#999999",
            lineColor: "rgba(40,40,40,0.9)",
            lineWidth: 1
        })
    };

    const t0 = performance.now();
    const batches = await loadInBatches(`${FGB_DATA}/UScounties.fgb`, FlatGeobufLoader, LOADER_OPTIONS);

    let pending = [];
    let count = 0;
    const flush = () => {
        layer.addEntities(featuresToEntities(pending, style));
        count += pending.length;
        pending = [];
        sw.setCount(count);
        setStatus(`${countriesStatus}\nUScounties.fgb: ${count} features streamed…`);
    };

    for await (const batch of batches) {
        pending.push(...batchToFeatures(batch));
        if (pending.length >= 100) flush();
    }
    flush();

    const ms = Math.round(performance.now() - t0);
    return `UScounties.fgb: ${count} features streamed in ${ms} ms`;
}

setStatus("Loading countries.fgb…");
let countriesStatus = "";
try {
    countriesStatus = await loadCountries();
} catch (err) {
    console.error(err);
    countriesStatus = `countries.fgb: ${err.message}`;
}

setStatus(`${countriesStatus}\nStreaming UScounties.fgb…`);
let countiesStatus;
try {
    countiesStatus = await streamCounties();
} catch (err) {
    console.error(err);
    countiesStatus = `UScounties.fgb: ${err.message}`;
}
setStatus(`${countriesStatus}\n${countiesStatus}`);
