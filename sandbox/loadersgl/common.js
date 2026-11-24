import { Globe, XYZ, Vector, Entity, LonLat } from "../../lib/og.es.js";

// Shared code of the loaders.gl examples: the globe, GeoJSON features to openglobus entities, hover info and the
// layer switcher. loaders.gl parses the files into GeoJSON features, openglobus draws them in Vector layers.

// The loaders.gl modules are loaded from a CDN as ES modules, all of the same version so that they share
// @loaders.gl/core and @loaders.gl/loader-utils.
export const LOADERS_GL_VERSION = "4.5.4";

export function esriDarkGray() {
    return new XYZ("Esri dark gray", {
        isBaseLayer: true,
        url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
        attribution: "Esri, HERE, Garmin, © OpenStreetMap contributors",
        maxNativeZoom: 16
    });
}

export function esriImagery() {
    return new XYZ("Esri imagery", {
        isBaseLayer: true,
        url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        attribution: "Esri, Maxar, Earthstar Geographics, and the GIS User Community",
        maxNativeZoom: 19
    });
}

// options are passed to the Globe, e.g. {terrain, layers}
export function createGlobe(lonLat = new LonLat(10, 30, 18000000), options = {}) {
    const globe = new Globe({
        target: "globus",
        name: "Earth",
        layers: [esriDarkGray()],
        // Black space around the globe: the page background is seen behind the canvas
        transparentBackground: true,
        atmosphereEnabled: false,
        lightEnabled: false,
        nightTextureSrc: null,
        specularTextureSrc: null,
        fontsSrc: "../../res/fonts",
        resourcesSrc: "../../res",
        ...options
    });
    globe.planet.camera.setLonLat(lonLat);
    window.globe = globe;
    return globe;
}

// The height of the geoid above the ellipsoid at lon/lat, from the geoid model of the terrain. openglobus draws the
// terrain at ellipsoidal heights (the heights above the sea level of the terrain tiles + the geoid), so data with
// heights above the sea level are moved up by the geoid height to sit on the terrain.
export async function geoidHeight(planet, lon, lat, timeout = 15000) {
    const t0 = performance.now();
    while (!planet.terrain?.geoid?.model && performance.now() - t0 < timeout) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return planet.terrain?.geoid?.getHeight(lon, lat) || 0;
}

// A Vector layer that is drawn without lighting, so that the colors are the given ones
export function createVectorLayer(globe, name, options = {}) {
    const layer = new Vector(name, {
        isBaseLayer: false,
        diffuse: [0, 0, 0],
        ambient: [1, 1, 1],
        pickingEnabled: true,
        ...options
    });
    layer.addTo(globe.planet);
    return layer;
}

// Strings of DBF files are padded with zeros, and Parquet/Arrow give the 64 bit integers as BigInt
export function cleanProperties(properties = {}) {
    const result = {};
    for (const [key, value] of Object.entries(properties)) {
        if (typeof value === "string") {
            result[key] = value.replace(/\0+/g, "").trim();
        } else if (typeof value === "bigint") {
            result[key] = Number(value);
        } else {
            result[key] = value;
        }
    }
    return result;
}

// A round marker of the given color as an image for the billboards of the points
const dots = new Map();
export function dot(color, size = 16) {
    const key = `${color}/${size}`;
    if (!dots.has(key)) {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext("2d");
        ctx.beginPath();
        ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "rgba(0,0,0,0.8)";
        ctx.stroke();
        dots.set(key, canvas.toDataURL());
    }
    return dots.get(key);
}

/**
 * GeoJSON features to openglobus entities. Lines and polygons become entity geometries, points become billboards.
 * @param {Array} features - GeoJSON features, as loaders.gl gives them with the "geojson-table" shape.
 * @param {Object} style
 * @param {Function} [style.geometry] - (properties, type) => geometry style of the lines and the polygons.
 * @param {Function} [style.point] - (properties) => {color, size} of the points.
 */
export function featuresToEntities(features, style = {}) {
    const entities = [];
    for (const feature of features) {
        if (feature.geometry) {
            geometryToEntities(feature.geometry, cleanProperties(feature.properties), style, entities);
        }
    }
    return entities;
}

function geometryToEntities(geometry, properties, style, out) {
    const { type, coordinates } = geometry;
    switch (type) {
        case "Point":
            out.push(pointEntity(coordinates, properties, style));
            break;
        case "MultiPoint":
            coordinates.forEach((c) => out.push(pointEntity(c, properties, style)));
            break;
        case "LineString":
        case "MultiLineString":
        case "Polygon":
        case "MultiPolygon":
            out.push(
                new Entity({
                    properties,
                    geometry: { type, coordinates, style: style.geometry ? style.geometry(properties, type) : {} }
                })
            );
            break;
        case "GeometryCollection":
            geometry.geometries.forEach((g) => geometryToEntities(g, properties, style, out));
            break;
    }
}

function pointEntity(coordinates, properties, style) {
    const { color = "#ffcc00", size = 12 } = style.point ? style.point(properties) : {};
    return new Entity({
        lonlat: [coordinates[0], coordinates[1]],
        properties,
        billboard: { src: dot(color, 32), size: [size, size] }
    });
}

// Shows the text of the feature under the mouse, highlights it and flies to it on click
export function addHover(layer, getText) {
    const info = document.getElementById("info");
    layer.events.on("mouseenter", (e) => {
        const entity = e.pickingObject;
        info.innerHTML = getText(entity.properties);
        if (entity.geometry) {
            entity.geometry.bringToFront();
            entity._lineColorBefore = entity.geometry.getLineColor4v();
            entity.geometry.setLineColor(1, 1, 1, 1);
        }
        e.renderer.handler.canvas.style.cursor = "pointer";
    });
    layer.events.on("mouseleave", (e) => {
        const entity = e.pickingObject;
        if (entity.geometry && entity._lineColorBefore) {
            entity.geometry.setLineColor4v(entity._lineColorBefore);
        }
        info.innerHTML = "";
        e.renderer.handler.canvas.style.cursor = "default";
    });
    layer.events.on("lclick", (e) => {
        const entity = e.pickingObject;
        const planet = layer._planet;
        if (entity.geometry) {
            planet.flyExtent(entity.geometry.getExtent());
        } else {
            const ll = entity.getLonLat();
            planet.flyLonLat(new LonLat(ll.lon, ll.lat, 1500000));
        }
    });
}

// A checkbox of the layer in the panel, with the number of its features
export function addLayerSwitch(layer, label) {
    const row = document.createElement("label");
    row.className = "layer";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = layer.getVisibility();
    input.onchange = () => layer.setVisibility(input.checked);
    const name = document.createElement("span");
    name.textContent = label;
    const count = document.createElement("span");
    count.className = "count";
    row.append(input, name, count);
    document.getElementById("layers").appendChild(row);
    return {
        setCount: (n) => (count.textContent = n.toLocaleString())
    };
}

export function setStatus(text) {
    document.getElementById("status").textContent = text;
}

const fmt = (n) => (n == null || Number.isNaN(+n) ? "–" : Number(n).toLocaleString());
export { fmt };

// Colors of Natural Earth MAPCOLOR7, so that no neighbours share a color
export const MAPCOLOR7 = ["#8dd3c7", "#ffffb3", "#bebada", "#fb8072", "#80b1d3", "#fdb462", "#b3de69"];

export const CONTINENT_COLORS = {
    Africa: "#fdb462",
    Antarctica: "#d9d9d9",
    Asia: "#fb8072",
    Europe: "#ccebc5",
    "North America": "#b3de69",
    Oceania: "#bc80bd",
    "Seven seas (open ocean)": "#8dd3c7",
    "South America": "#ffed6f"
};
