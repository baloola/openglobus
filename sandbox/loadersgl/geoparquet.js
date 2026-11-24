import { load } from "https://cdn.jsdelivr.net/npm/@loaders.gl/core@4.5.4/+esm";
import { ParquetArrowLoader } from "https://cdn.jsdelivr.net/npm/@loaders.gl/parquet@4.5.4/+esm";
import { WKBLoader } from "https://cdn.jsdelivr.net/npm/@loaders.gl/wkt@4.5.4/+esm";
import { LonLat } from "../../lib/og.es.js";
import {
    createGlobe,
    createVectorLayer,
    featuresToEntities,
    addHover,
    addLayerSwitch,
    setStatus,
    fmt,
    CONTINENT_COLORS
} from "./common.js";

// GeoParquet files loaded with loaders.gl.
//
// The ParquetArrowLoader reads the Parquet file with parquet-wasm (its .wasm is fetched from unpkg) into an Apache
// Arrow table. GeoParquet keeps the geometries in a binary column as WKB, the "geo" key of the file metadata names
// that column and its encoding. Each WKB value is parsed with the WKBLoader of @loaders.gl/wkt into a GeoJSON geometry,
// the other columns are the properties of the features.
//
// Note: @loaders.gl/parquet also has a GeoParquetLoader that gives GeoJSON directly, it is based on the pure JS
// parquetjs reader that fails on many files of the current writers in loaders.gl 4.5.x, the wasm reader is used here.
const GEOARROW_DATA = "https://raw.githubusercontent.com/geoarrow/geoarrow-data/main/natural-earth/files";
const LOADERS_GL_DATA =
    "https://raw.githubusercontent.com/visgl/loaders.gl/master/modules/tables/test/parquet/data/geoparquet";

const globe = createGlobe(new LonLat(-40, 35, 18000000));

/**
 * Loads a GeoParquet file into GeoJSON features.
 */
async function loadGeoParquet(url) {
    const t0 = performance.now();
    const { data: table } = await load(url, ParquetArrowLoader, { worker: false });

    // The GeoParquet metadata: {version, primary_column, columns: {<name>: {encoding: "WKB", geometry_type, crs}}}
    const geo = JSON.parse(table.schema.metadata.get("geo") || "{}");
    const fields = table.schema.fields;
    // Without the metadata, the first binary column is taken as the WKB geometries
    const geometryColumn =
        geo.primary_column || fields.find((f) => String(f.type).includes("Binary"))?.name || "geometry";
    const encoding = geo.columns?.[geometryColumn]?.encoding || "WKB";
    if (encoding.toUpperCase() !== "WKB") {
        throw new Error(`${encoding} geometry encoding is not handled by this example`);
    }

    const geometries = table.getChild(geometryColumn);
    const columns = fields
        .filter((f) => f.name !== geometryColumn && !f.name.startsWith("__"))
        .map((f) => [f.name, table.getChild(f.name)]);

    const features = new Array(table.numRows);
    for (let i = 0; i < table.numRows; i++) {
        const wkb = geometries.get(i);
        const properties = {};
        for (const [name, vector] of columns) {
            properties[name] = vector.get(i);
        }
        features[i] = {
            type: "Feature",
            properties,
            geometry: wkb
                ? WKBLoader.parseSync(wkb.buffer.slice(wkb.byteOffset, wkb.byteOffset + wkb.byteLength), {
                      wkb: { shape: "geojson-geometry" }
                  })
                : null
        };
    }

    return { features, geo, geometryColumn, ms: Math.round(performance.now() - t0) };
}

const DATASETS = [
    {
        name: "Countries (polygons)",
        url: `${GEOARROW_DATA}/natural-earth_countries_geo.parquet`,
        options: { zIndex: 1, opacity: 0.6 },
        style: {
            geometry: (p) => ({
                fillColor: CONTINENT_COLORS[p.continent] || "#999999",
                lineColor: "rgba(20,20,20,0.8)",
                lineWidth: 1
            })
        },
        info: (p) => `<b>${p.name}</b> — ${p.continent}`
    },
    {
        name: "Airports (points)",
        url: `${LOADERS_GL_DATA}/airports.parquet`,
        options: { zIndex: 2 },
        style: { point: () => ({ color: "#4fc3ff", size: 8 }) },
        info: (p) => `<b>${p.name}</b><br>cartodb_id: ${fmt(p.cartodb_id)}`
    },
    {
        name: "Cities (points)",
        url: `${GEOARROW_DATA}/natural-earth_cities_geo.parquet`,
        options: { zIndex: 3 },
        style: { point: () => ({ color: "#ffd740", size: 12 }) },
        info: (p) => `<b>${p.name}</b>`
    }
];

setStatus("Loading GeoParquet files…");

const results = await Promise.all(
    DATASETS.map(async (d) => {
        const layer = createVectorLayer(globe, d.name, d.options);
        const sw = addLayerSwitch(layer, d.name);
        const file = d.url.split("/").pop();
        try {
            const { features, geo, geometryColumn, ms } = await loadGeoParquet(d.url);
            console.log(file, { geo, geometryColumn, features });
            layer.addEntities(featuresToEntities(features, d.style));
            addHover(layer, d.info);
            sw.setCount(features.length);
            const version = geo.version ? `GeoParquet ${geo.version}` : "no geo metadata";
            return `${file}: ${features.length} features, ${version}, "${geometryColumn}" column, ${ms} ms`;
        } catch (err) {
            console.error(err);
            return `${file}: ${err.message}`;
        }
    })
);

setStatus(results.join("\n"));
