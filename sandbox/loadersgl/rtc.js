import { Scene, ShaderProgram, bv } from "../../lib/og.es.js";

// A small renderer for the geometry of the point cloud and 3D Tiles examples, added to the globe as an ordinary
// openglobus render node (Scene). Nothing in openglobus is changed: it uses the Scene, ShaderProgram and buffer
// helpers of openglobus and draws in its "forwardpass" event, like the Axes node of openglobus does.
//
// The vertices of each item are relative to the item's own center ("relative to center", RTC) and its model matrix
// is computed relative to the camera eye in double precision on the CPU. So the positions in float32 stay precise
// even when the camera is a few meters away from the points: no jitter with the Earth-sized ECEF coordinates.

// Column-major 4x4 matrices, as in WebGL
export function mat4Multiply(a, b, out = new Float64Array(16)) {
    for (let c = 0; c < 4; c++) {
        const b0 = b[c * 4],
            b1 = b[c * 4 + 1],
            b2 = b[c * 4 + 2],
            b3 = b[c * 4 + 3];
        out[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
        out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
        out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
        out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
}

export function mat4Identity() {
    return Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
}

export function mat4Translation(x, y, z) {
    return Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1);
}

export function transformPoint(m, x, y, z) {
    return [
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14]
    ];
}

const POINTS_SHADER = () =>
    new ShaderProgram("loadersglRtcPoints", {
        uniforms: {
            mvp: "mat4",
            pointSize: "float",
            opacity: "float"
        },
        attributes: {
            aPosition: "vec3",
            aColor: "vec3"
        },
        vertexShader: `attribute vec3 aPosition;
            attribute vec3 aColor;
            uniform mat4 mvp;
            uniform float pointSize;
            varying vec3 vColor;
            void main(void) {
                gl_Position = mvp * vec4(aPosition, 1.0);
                gl_PointSize = pointSize;
                vColor = aColor;
            }`,
        fragmentShader: `precision highp float;
            uniform float opacity;
            varying vec3 vColor;
            void main(void) {
                // round points
                vec2 c = gl_PointCoord - 0.5;
                if (dot(c, c) > 0.25) discard;
                gl_FragColor = vec4(vColor * opacity, opacity);
            }`
    });

// Two directional lights: the "sun" from above and a head light from the camera. abs() because the normals of
// some old tilesets point inwards.
const MESH_SHADER = () =>
    new ShaderProgram("loadersglRtcMesh", {
        uniforms: {
            mvp: "mat4",
            normalMatrix: "mat3",
            sunDir: "vec3",
            camDir: "vec3",
            color: "vec4"
        },
        attributes: {
            aPosition: "vec3",
            aNormal: "vec3"
        },
        vertexShader: `attribute vec3 aPosition;
            attribute vec3 aNormal;
            uniform mat4 mvp;
            uniform mat3 normalMatrix;
            varying vec3 vNormal;
            void main(void) {
                gl_Position = mvp * vec4(aPosition, 1.0);
                vNormal = normalMatrix * aNormal;
            }`,
        fragmentShader: `precision highp float;
            uniform vec3 sunDir;
            uniform vec3 camDir;
            uniform vec4 color;
            varying vec3 vNormal;
            void main(void) {
                vec3 n = normalize(vNormal);
                float shade = 0.3 + 0.45 * abs(dot(n, sunDir)) + 0.35 * abs(dot(n, camDir));
                gl_FragColor = vec4(color.rgb * min(shade, 1.1) * color.a, color.a);
            }`
    });

export class RtcLayer extends Scene {
    constructor(name = "RtcLayer") {
        super(name);
        this.disableDepthCamera = true;
        this.pointSize = 2;
        this.opacity = 1;
        this.visibility = true;
        this._items = new Set();
        this._pending = [];
        this._mvp = new Float64Array(16);
        this._rel = new Float64Array(16);
        this._mvp32 = new Float32Array(16);
    }

    init() {
        const h = this.renderer.handler;
        h.addProgram(POINTS_SHADER());
        h.addProgram(MESH_SHADER());
        this.renderer.events.on("forwardpass", this._draw);
        // items added before the node was attached to the renderer
        this._pending.forEach((item) => this._createBuffers(item));
        this._pending = [];
    }

    onremove() {
        this.renderer?.events.off("forwardpass", this._draw);
    }

    get camera() {
        return this.renderer.activeCamera;
    }

    /**
     * Points relative to a center.
     * @param {Float64Array} matrix - Model matrix, ECEF of the local coordinates.
     * @param {Float32Array} positions - xyz relative to the model matrix.
     * @param {Float32Array} colors - rgb 0..1.
     */
    addPoints(matrix, positions, colors) {
        return this._add({ type: "points", matrix, positions, colors, count: positions.length / 3, visible: true });
    }

    /**
     * Triangles.
     * @param {Float64Array} matrix - Model matrix to ECEF.
     * @param {Float32Array} positions
     * @param {Float32Array} normals
     * @param {Uint16Array|Uint32Array} [indices]
     * @param {number[]} color - rgba 0..1.
     */
    addMesh(matrix, positions, normals, indices, color) {
        return this._add({
            type: "mesh",
            matrix,
            positions,
            normals,
            indices,
            color,
            count: indices ? indices.length : positions.length / 3,
            visible: true
        });
    }

    _add(item) {
        this._items.add(item);
        if (this.renderer) {
            this._createBuffers(item);
        } else {
            this._pending.push(item);
        }
        return item;
    }

    setColors(item, colors) {
        item.colors = colors;
        if (item.colorBuffer) {
            this.renderer.handler.gl.deleteBuffer(item.colorBuffer);
            item.colorBuffer = this.renderer.handler.createArrayBuffer(colors, 3);
        }
    }

    remove(item) {
        if (!this._items.delete(item)) return;
        const gl = this.renderer?.handler.gl;
        if (gl) {
            for (const b of [item.positionBuffer, item.colorBuffer, item.normalBuffer, item.indexBuffer]) {
                if (b) gl.deleteBuffer(b);
            }
        }
        item.positionBuffer = item.colorBuffer = item.normalBuffer = item.indexBuffer = null;
    }

    _createBuffers(item) {
        const h = this.renderer.handler;
        item.positionBuffer = h.createArrayBuffer(item.positions, 3);
        if (item.type === "points") {
            item.colorBuffer = h.createArrayBuffer(item.colors, 3);
        } else {
            item.normalBuffer = h.createArrayBuffer(item.normals, 3);
            if (item.indices) {
                item.indexBuffer = h.createElementArrayBuffer(item.indices, 1);
            }
            this._initLights(item);
        }
        // the item's CPU arrays are kept only for the points, whose colors can be changed
        if (item.type !== "points") {
            item.positions = item.normals = item.indices = null;
        }
    }

    // The sun from the up direction at the item, slightly from the south-east, so that the walls are not flat
    _initLights(item) {
        const m = item.matrix;
        const p = [m[12], m[13], m[14]];
        const len = Math.hypot(p[0], p[1], p[2]) || 1;
        const up = p.map((v) => v / len);
        const east = [-up[1], up[0], 0];
        const el = Math.hypot(east[0], east[1]) || 1;
        const s = [up[0] + (0.5 * east[0]) / el, up[1] + (0.5 * east[1]) / el, up[2] + 0.3];
        const sl = Math.hypot(s[0], s[1], s[2]);
        item.sunDir = new Float32Array(s.map((v) => v / sl));

        // normal matrix: inverse transpose of the upper 3x3, the matrices here are rotation and uniform scale
        // so the normalized 3x3 is enough
        item.normalMatrix = new Float32Array([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]);
    }

    // model matrix relative to the eye, then projection-view without the camera translation
    _computeMvp(item, eye, pvRte) {
        const rel = this._rel;
        rel.set(item.matrix);
        rel[12] -= eye.x;
        rel[13] -= eye.y;
        rel[14] -= eye.z;
        mat4Multiply(pvRte, rel, this._mvp);
        this._mvp32.set(this._mvp);
        return this._mvp32;
    }

    _draw = () => {
        if (!this.visibility || !this._items.size) return;
        const r = this.renderer;
        const h = r.handler;
        const gl = h.gl;
        const cam = this.camera;
        const eye = cam.eye;
        const pvRte = cam.getProjectionViewRTEMatrix();

        gl.enable(gl.DEPTH_TEST);

        // points
        let sh = h.programs.loadersglRtcPoints;
        let p = null;
        let started = false;
        for (const item of this._items) {
            if (item.type !== "points" || !item.visible || !item.positionBuffer) continue;
            if (!started) {
                sh.activate();
                p = sh._p;
                gl.uniform1f(p.pointSize, this.pointSize * (window.devicePixelRatio || 1));
                gl.uniform1f(p.opacity, this.opacity);
                started = true;
            }
            gl.uniformMatrix4fv(p.mvp, false, this._computeMvp(item, eye, pvRte));
            gl.bindBuffer(gl.ARRAY_BUFFER, item.positionBuffer);
            gl.vertexAttribPointer(p.aPosition, 3, gl.FLOAT, false, 0, 0);
            gl.bindBuffer(gl.ARRAY_BUFFER, item.colorBuffer);
            gl.vertexAttribPointer(p.aColor, 3, gl.FLOAT, false, 0, 0);
            gl.drawArrays(gl.POINTS, 0, item.count);
        }

        // meshes
        sh = h.programs.loadersglRtcMesh;
        started = false;
        const camDir = cam.getForward();
        for (const item of this._items) {
            if (item.type !== "mesh" || !item.visible || !item.positionBuffer) continue;
            if (!started) {
                sh.activate();
                p = sh._p;
                gl.uniform3f(p.camDir, camDir.x, camDir.y, camDir.z);
                started = true;
            }
            gl.uniformMatrix4fv(p.mvp, false, this._computeMvp(item, eye, pvRte));
            gl.uniformMatrix3fv(p.normalMatrix, false, item.normalMatrix);
            gl.uniform3fv(p.sunDir, item.sunDir);
            gl.uniform4f(p.color, item.color[0], item.color[1], item.color[2], item.color[3] * this.opacity);
            gl.bindBuffer(gl.ARRAY_BUFFER, item.positionBuffer);
            gl.vertexAttribPointer(p.aPosition, 3, gl.FLOAT, false, 0, 0);
            gl.bindBuffer(gl.ARRAY_BUFFER, item.normalBuffer);
            gl.vertexAttribPointer(p.aNormal, 3, gl.FLOAT, false, 0, 0);
            if (item.indexBuffer) {
                gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, item.indexBuffer);
                gl.drawElements(gl.TRIANGLES, item.count, item.indexBuffer.type, 0);
            } else {
                gl.drawArrays(gl.TRIANGLES, 0, item.count);
            }
        }
    };
}

// Bounding sphere test against the camera frustums, and the screen space error of a geometric error at a distance
const _sphere = new bv.Sphere();
export function isSphereVisible(camera, center, radius) {
    _sphere.center.set(center[0], center[1], center[2]);
    _sphere.radius = radius;
    return camera.containsSphere(_sphere);
}

export function screenSpaceError(camera, geometricError, center, radius) {
    const e = camera.eye;
    const d = Math.max(Math.hypot(center[0] - e.x, center[1] - e.y, center[2] - e.z) - radius, 1e-3);
    // projection[5] = 1 / tan(fovy / 2)
    const p5 = camera.frustums[0].projectionMatrix._m[5];
    const height = camera.height || camera.renderer?.handler.canvas.clientHeight || 800;
    return (geometricError * p5 * height * 0.5) / d;
}
