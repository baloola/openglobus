import bundledProj4 from "proj4";

function current(): any {
    const pageProj4 = (globalThis as any).proj4;
    return typeof pageProj4 === "function" ? pageProj4 : bundledProj4;
}

export const proj4: any = new Proxy(bundledProj4, {
    apply: (_target, _thisArg, args: any[]) => current()(...args),
    get: (_target, prop) => {
        const instance = current();
        const value = instance[prop];
        // Keep a method bound to the instance it was taken from
        return typeof value === "function" ? value.bind(instance) : value;
    }
});

// Polar stereographic CRSs of the polar caps, see proj/PolarStereographic, so they resolve offline
const POLAR_DEFS: [string, string][] = [
    [
        "EPSG:3413",
        "+proj=stere +lat_0=90 +lat_ts=70 +lon_0=-45 +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs +type=crs"
    ],
    [
        "EPSG:3031",
        "+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=0 +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs +type=crs"
    ]
];

for (const [code, def] of POLAR_DEFS) {
    if (!bundledProj4.defs(code)) {
        bundledProj4.defs(code, def);
    }
}
