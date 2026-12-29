import { aroundTexture, ballPass, program, resize, sharpen } from "./globe";
import type { Camera, SceneDrawing, Shape } from "./globe";
import type { ModelFiles, Moving, SceneModel, Track } from "./types";

/** The 3D model of a map or of the world (spec 4, `model`), read. Places are in its own units. */
export interface WorldMesh {
  /** x, y (up), z of each vertex. */
  at: Float32Array;
  /** Of its texture, in repeats. */
  uv: Float32Array;
  /** Texture and opacity (0..255) of each vertex. */
  look: Uint8Array;
  /** Red, green, blue its texture is multiplied by, of each vertex. */
  tint: Uint8Array;
  /** Triangles: the opaque ones first. */
  index: Uint32Array;
  solid: number;
  /** Billboards, if there are any. Of each vertex: what it turns around, and the axis it keeps to (all 0: none, it turns
   * every way), then 1 if it is part of one. `at` is then as seen from the front: x to the right, y along the axis. */
  pivot?: Float32Array;
  axis?: Float32Array;
  /** What goes about by itself, if anything does. Of each vertex: 0 for what stays, else parts[n - 1] goes with it. The values
   * of a part are the first three rows of the matrix from where it is at rest to where it is; of a billboard, how its sides
   * grow and how far what it turns around has gone. */
  part?: Uint8Array;
  parts?: Track[];
}

const STEP = 16;
const XYZ = 100;
const UV = 512;
const BOARD = 14;
const PART_KEY = 52;

export function readMesh(b: ArrayBuffer, [vertices, solid, glass, boards = 0, parts = 0]: [number, number, number, number?, number?]): WorldMesh | null {
  const end = vertices * STEP + (solid + glass) * 2;
  let o = end + boards * BOARD;
  if (parts ? b.byteLength < o : b.byteLength !== o) return null;
  const d = new DataView(b);
  const m: WorldMesh = { at: new Float32Array(vertices * 3), uv: new Float32Array(vertices * 2), look: new Uint8Array(vertices * 2), tint: new Uint8Array(vertices * 3), index: new Uint32Array(solid + glass), solid };
  for (let i = 0; i < vertices; i++) {
    for (let k = 0; k < 3; k++) m.at[i * 3 + k] = d.getInt16(i * STEP + k * 2, true) / XYZ;
    for (let k = 0; k < 2; k++) m.uv[i * 2 + k] = d.getInt16(i * STEP + 6 + k * 2, true) / UV;
    for (let k = 0; k < 2; k++) m.look[i * 2 + k] = d.getUint8(i * STEP + 10 + k);
    for (let k = 0; k < 3; k++) m.tint[i * 3 + k] = d.getUint8(i * STEP + 12 + k);
  }
  for (let i = 0; i < m.index.length; i++) if ((m.index[i] = d.getUint16(vertices * STEP + i * 2, true)) >= vertices) return null;
  if (boards) {
    const pivot = (m.pivot = new Float32Array(vertices * 3));
    const axis = (m.axis = new Float32Array(vertices * 4));
    for (o = end; o < end + boards * BOARD; o += BOARD) {
      const first = d.getUint16(o, true);
      const last = first + d.getUint16(o + 2, true);
      if (last > vertices) return null;
      for (let i = first; i < last; i++) {
        for (let k = 0; k < 3; k++) pivot[i * 3 + k] = d.getInt16(o + 4 + k * 2, true) / XYZ;
        for (let k = 0; k < 3; k++) axis[i * 4 + k] = d.getInt8(o + 10 + k) / 127;
        axis[i * 4 + 3] = 1;
      }
    }
  }
  if (parts) {
    m.parts = [];
    for (let i = 0; i < parts; i++) {
      if (o + 8 > b.byteLength) return null;
      const [every, keys] = [d.getFloat32(o, true), d.getUint32(o + 4, true)];
      o += 8;
      if (!keys || o + keys * PART_KEY > b.byteLength) return null;
      m.parts.push({ every, at: Array.from({ length: keys }, (_, k) => Array.from({ length: 13 }, (_, n) => d.getFloat32(o + k * PART_KEY + n * 4, true))) });
      o += keys * PART_KEY;
    }
    m.part = Uint8Array.from({ length: vertices }, (_, i) => d.getUint8(i * STEP + 15));
    if (o !== b.byteLength || m.part.some((n) => n > parts)) return null;
  }
  return m;
}

/** The same surface (but for billboards, which stay as they are seen from the front) with no edge longer than `longest` on the ground, so that it can bend. Triangles that share an
 * edge cut it at the same point: no gaps. */
export function split(m: WorldMesh, longest: number): WorldMesh {
  const at = [...m.at];
  const uv = [...m.uv];
  const look = [...m.look];
  const tint = [...m.tint];
  const halves = new Map<number, number>();
  const length = (a: number, b: number) => Math.hypot(at[a * 3] - at[b * 3], at[a * 3 + 2] - at[b * 3 + 2]);
  const half = (a: number, b: number) => {
    const key = Math.min(a, b) * 2 ** 26 + Math.max(a, b);
    let h = halves.get(key);
    if (h === undefined) {
      h = at.length / 3;
      halves.set(key, h);
      for (let k = 0; k < 3; k++) at.push((at[a * 3 + k] + at[b * 3 + k]) / 2);
      for (let k = 0; k < 2; k++) uv.push((uv[a * 2 + k] + uv[b * 2 + k]) / 2);
      look.push(look[a * 2], look[a * 2 + 1]);
      for (let k = 0; k < 3; k++) tint.push((tint[a * 3 + k] + tint[b * 3 + k]) >> 1);
    }
    return h;
  };
  const cut = (from: number, to: number) => {
    const out: number[] = [];
    for (let i = from; i < to; i += 3) {
      const todo = [[m.index[i], m.index[i + 1], m.index[i + 2]]];
      while (todo.length) {
        const [a, b, c] = todo.pop()!;
        const [ab, bc, ca] = [length(a, b), length(b, c), length(c, a)];
        const most = Math.max(ab, bc, ca);
        if (most <= longest) out.push(a, b, c);
        else if (most === ab) todo.push([a, half(a, b), c], [half(a, b), b, c]);
        else if (most === bc) todo.push([b, half(b, c), a], [half(b, c), c, a]);
        else todo.push([c, half(c, a), b], [half(c, a), a, b]);
      }
    }
    return out;
  };
  const solid = cut(0, m.solid);
  const glass = cut(m.solid, m.index.length);
  return { at: Float32Array.from(at), uv: Float32Array.from(uv), look: Uint8Array.from(look), tint: Uint8Array.from(tint), index: Uint32Array.from(solid.concat(glass)), solid: solid.length };
}

/** How much higher than something the ground it stands on may be: what it is placed by is not exact. */
const SUNK = 0.6;

/** How high the ground is at a place of the model: the highest there, 0 at sea. With `near`, the ground nearest to that
 * height; `below`: the highest that is not above it. Where there is none, `near` itself. `front`: only what faces up counts. */
export function heightAt(m: WorldMesh, x: number, z: number, to: { near?: number; below?: boolean; front?: boolean } = {}): number {
  const { near, below, front } = to;
  let top = near === undefined ? 0 : Infinity;
  for (let i = 0; i < m.solid; i += 3) {
    const [a, b, c] = [m.index[i] * 3, m.index[i + 1] * 3, m.index[i + 2] * 3];
    const { at } = m;
    const [ax, az, bx, bz, cx, cz] = [at[a] - x, at[a + 2] - z, at[b] - x, at[b + 2] - z, at[c] - x, at[c + 2] - z];
    const [u, v, w] = [bx * cz - bz * cx, cx * az - cz * ax, ax * bz - az * bx];
    if ((u < 0 || v < 0 || w < 0) && (u > 0 || v > 0 || w > 0)) continue;
    const n = u + v + w;
    if (!n || (front && n > 0)) continue;
    const h = (u * at[a + 1] + v * at[b + 1] + w * at[c + 1]) / n;
    if (near === undefined) top = Math.max(top, h);
    else if (!(below && h > near + SUNK) && Math.abs(h - near) < Math.abs(top - near)) top = h;
  }
  return top === Infinity ? near! : top;
}

/** The value of a track at a time: `even`, on its way to the next one. */
export function trackAt({ every, at }: Track, seconds: number, even: boolean): number[] {
  const t = seconds % every;
  let i = at.length - 1;
  while (i > 0 && at[i][0] > t) i--;
  const [from, to] = [at[i], at[i + 1]];
  if (!even || !to) return from.slice(1);
  const part = Math.max(0, t - from[0]) / (to[0] - from[0]);
  return from.slice(1).map((v, k) => v + (to[k + 1] - v) * part);
}

/** What each texture number stands for at a time, 8 numbers each: its texture, opacity, 1 or 0 for each way it does not
 * repeat; then, in the second half, what its place is multiplied by and what is added. */
export function texturesAt(layers: number, moves: Moving[], seconds: number): Float32Array {
  const n = layers + moves.length;
  const out = new Float32Array(n * 8);
  for (let i = 0; i < n; i++) {
    const m = moves[i - layers];
    const [u, v, w = 1, h = 1] = m?.uv ? trackAt(m.uv, seconds, true) : [0, 0];
    out.set([m ? (m.picture ? trackAt(m.picture, seconds, false)[0] : m.texture) : i, m?.alpha ? trackAt(m.alpha, seconds, true)[0] : 1, ...(m?.hold ?? [0, 0])], i * 4);
    // Whole repeats are nothing to see, but cost precision.
    const near = (x: number, by: number, hold?: number) => (by === 1 && !hold ? x % 1 : x);
    out.set([w, h, near(u, w, m?.hold?.[0]), near(v, h, m?.hold?.[1])], (n + i) * 4);
  }
  return out;
}

/** Whether a part of a model is there at a value of the pack's timeline; without one, all of them are. */
export const partThere = (model: ModelFiles, n: number, value?: number): boolean =>
  value === undefined || !model.during?.[n] || model.during[n].some(([a, b]) => value >= a && value <= b);

/** Where the parts of a model are at a time: a row for each, the first for what stays, of three times four numbers. What
 * is not `there` is all in one point, where nothing shows. */
export function partsAt(parts: Track[], seconds: number, there: (n: number) => boolean = () => true): Float32Array {
  const out = new Float32Array((parts.length + 1) * 12);
  out[0] = out[5] = out[10] = 1;
  parts.forEach((p, i) => there(i + 1) && out.set(trackAt(p, seconds, true), (i + 1) * 12));
  return out;
}

/** Whether the viewer asked for less motion. */
export const still = (): boolean => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// A place of the model, on the plane or bent around the globe as globe.ts `place` does.
const PLACE = `
uniform mat4 view;
uniform vec4 rect;      // what goes once around, in the overview's units
uniform vec3 fit;       // the model in those units
uniform bool globe;
uniform highp sampler2D textures;    // what texturesAt gives
out vec3 tile;
out float alpha;
flat out vec2 held;
out vec2 around;
out vec3 world;
out vec3 up;
void paint(vec2 uv, float number, float opacity) {
  vec4 is = texelFetch(textures, ivec2(int(number + 0.5), 0), 0), moved = texelFetch(textures, ivec2(int(number + 0.5), 1), 0);
  tile = vec3(uv * moved.xy + moved.zw, is.x);
  alpha = opacity * is.y;
  held = is.zw;
}
void put(vec3 at) {
  vec2 o = at.xz * fit.x + fit.yz;
  around = (o - rect.xy) / rect.zw;
  float rad = 6.283185307 / rect.z;
  vec2 a = (o - rect.xy - rect.zw * 0.5) * rad;
  float high = at.y * fit.x * rad;
  up = vec3(0.0, 1.0, 0.0);
  world = vec3(a.x, high, a.y);
  if (globe) {
    float c = 1.0 / cosh(a.y);
    up = vec3(c * sin(a.x), -tanh(a.y), c * cos(a.x));
    world = up * (1.0 + high * c);
  }
  gl_Position = view * vec4(world, 1.0);
}`;

export const LAND = `#version 300 es
layout(location = 0) in vec3 at;
layout(location = 1) in vec2 uv;
layout(location = 2) in vec2 look;
layout(location = 3) in vec3 tint;
layout(location = 4) in vec3 pivot;
layout(location = 5) in vec4 axis;     // w: part of a billboard
layout(location = 6) in float part;    // 0: it stays
uniform highp sampler2D parts;         // what partsAt gives
uniform mat3 facing;    // the camera's right, up and back
out vec3 shade;
${PLACE}
void main() {
  paint(uv, look.x, look.y / 255.0);
  shade = tint;
  vec3 p = at;
  mat4x3 go = mat4x3(1.0);
  if (part > 0.5) {
    int n = int(part + 0.5);
    go = transpose(mat3x4(texelFetch(parts, ivec2(0, n), 0), texelFetch(parts, ivec2(1, n), 0), texelFetch(parts, ivec2(2, n), 0)));
  }
  if (axis.w > 0.0) {
    mat3 turn = facing;
    if (axis.xyz != vec3(0.0)) {
      // Upright: it only turns about its axis, as far as it can to the camera.
      vec3 up = normalize(axis.xyz), across = cross(up, facing[2]);
      across = normalize(dot(across, across) > 1e-4 ? across : facing[0]);
      turn = mat3(across, up, cross(across, up));
    }
    p = pivot + go[3] + turn * (mat3(go) * (at - pivot));
  } else if (part > 0.5) p = go * vec4(at, 1.0);
  put(p);
}`;

/** Quads of the sea across and down. It reaches the poles, and on the plane well past the world's sides. */
const SEA_GRID = [128, 128];
export const WATER = `#version 300 es
uniform vec4 water;     // texture, height, size of a repeat, opacity
out vec3 shade;
${PLACE}
void main() {
  int cell = gl_VertexID / 6, corner = gl_VertexID % 6;
  vec2 q = vec2(cell % ${SEA_GRID[0]}, cell / ${SEA_GRID[0]}) + vec2(corner == 1 || corner == 2 || corner == 4, corner == 2 || corner == 4 || corner == 5);
  vec2 far = globe ? vec2(rect.z * 0.5, rect.z) : rect.zw;
  vec2 o = rect.xy + rect.zw * 0.5 + (q / vec2(${SEA_GRID.join(", ")}) * 2.0 - 1.0) * far;
  vec2 xz = (o - fit.yz) / fit.x;
  paint(xz / water.z, water.x, water.w);
  shade = vec3(1.0);
  put(vec3(xz.x, water.y, xz.y));
}`;

export const SURFACE = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray tiles;
uniform sampler2D over;
uniform vec3 eye;
uniform bool globe;
uniform float cut;      // the least opacity that is drawn, as opaque; 0: all is blended
uniform bool lone;      // nothing goes on past the rectangle's sides
in vec3 tile;
in vec3 shade;
in float alpha;
flat in vec2 held;
in vec2 around;
in vec3 world;
in vec3 up;
out vec4 color;
void main() {
  vec4 t = texture(tiles, vec3(mix(tile.xy, clamp(tile.xy, 0.01, 0.99), held), tile.z));
  bool whole = cut > 0.0;
  if (whole ? t.a * alpha < cut : t.a < 0.01) discard;
  vec3 c = t.rgb / t.a * shade;
  float a = whole ? 1.0 : t.a * alpha;
  vec2 past = max(abs(around - 0.5) - 0.5, 0.0);
  if (cut > 0.9 && past != vec2(0.0)) discard;     // drawn once more: it would fade out less than the rest
  vec4 o = lone && past != vec2(0.0) ? vec4(0.0) : texture(over, around);
  c = c * (1.0 - o.a) + o.rgb;
  if (globe) {
    float facing = clamp(dot(normalize(up), normalize(eye - world)), 0.0, 1.0);
    c *= mix(0.7, 1.0, smoothstep(0.0, 0.5, facing));
    c = mix(c, vec3(0.62, 0.8, 1.0), 0.45 * pow(1.0 - facing, 3.0));
  } else {
    // The sea, or the country around a town, fades into the sky.
    a *= 1.0 - smoothstep(0.0, 0.4, length(past));
  }
  color = vec4(c * a, a);
}`;

/** The clip space matrix of a camera, by columns; `deep`: how far it sees past what it looks at. */
export function matrix(c: Camera, w: number, h: number, deep = 14): Float32Array {
  const [near, far] = [c.dist * 0.05, c.dist + deep];
  const [fx, fy] = [(2 * c.focal) / w, (2 * c.focal) / h];
  const z = (far + near) / (near - far);
  const off = (v: number[]) => -(v[0] * c.eye[0] + v[1] * c.eye[1] + v[2] * c.eye[2]);
  const { right: r, up: u, back: b } = c;
  const out: number[] = [];
  for (let i = 0; i < 3; i++) out.push(fx * r[i], fy * u[i], z * b[i], -b[i]);
  out.push(fx * off(r), fy * off(u), z * off(b) + (2 * far * near) / (near - far), -off(b));
  return Float32Array.from(out);
}

/** Longest edge on the globe, in overview units: a chord this long is well within the ground's own height. */
const BEND = 18;

/** Draws a model, flat or around the globe; null where WebGL 2 is not to be had. */
export function modelDrawing(canvas: HTMLCanvasElement, model: SceneModel, mesh: WorldMesh, sheet: HTMLImageElement, shape: Shape): SceneDrawing | null {
  const gl = canvas.getContext("webgl2", { antialias: true, depth: true });
  if (!gl) return null;
  const air = ballPass(gl, false);
  const programs = [program(gl, LAND, SURFACE), program(gl, WATER, SURFACE)];
  if (!air || !programs[0] || !programs[1]) return null;
  const [land, water] = programs.map((p) => ({ p, u: (name: string) => gl.getUniformLocation(p!, name) }));

  const fine = shape === "globe" ? split(mesh, BEND / model.at[0]) : mesh;
  const ground = gl.createVertexArray();
  gl.bindVertexArray(ground);
  const buffer = (i: number, data: BufferSource, size: number, type: number, unit = false) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, size, type, unit, 0, 0);
  };
  buffer(0, fine.at as BufferSource, 3, gl.FLOAT);
  buffer(1, fine.uv as BufferSource, 2, gl.FLOAT);
  buffer(2, fine.look as BufferSource, 2, gl.UNSIGNED_BYTE);
  buffer(3, fine.tint as BufferSource, 3, gl.UNSIGNED_BYTE, true);
  if (fine.pivot && fine.axis) {
    buffer(4, fine.pivot as BufferSource, 3, gl.FLOAT);
    buffer(5, fine.axis as BufferSource, 4, gl.FLOAT);
  } else gl.vertexAttrib4f(5, 0, 0, 0, 0);
  const parts = (fine.part && fine.parts) || [];
  if (parts.length) buffer(6, fine.part as BufferSource, 1, gl.UNSIGNED_BYTE);
  else gl.vertexAttrib1f(6, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, fine.index as BufferSource, gl.STATIC_DRAW);
  gl.bindVertexArray(null);

  // Colours times opacity, so that the edges of what is cut out keep their own colour from afar.
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const n = model.tile;
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, gl.createTexture());
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(n)) + 1, gl.RGBA8, n, n, model.layers);
  const one = document.createElement("canvas");
  one.width = one.height = n;
  const ink = one.getContext("2d")!;
  const across = Math.floor(sheet.naturalWidth / n);
  for (let i = 0; i < model.layers; i++) {
    ink.clearRect(0, 0, n, n);
    ink.drawImage(sheet, (i % across) * n, Math.floor(i / across) * n, n, n, 0, 0, n, n);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, n, n, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
  }
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  sharpen(gl, gl.TEXTURE_2D_ARRAY);
  const moves = model.moves ?? [];
  // What moves is in two small textures of numbers, for the vertices.
  let [stage, where]: [number | undefined, Float32Array] = [undefined, new Float32Array()];
  const states = (seconds: number) => {
    where = partsAt(parts, seconds, (n) => partThere(model, n, stage));
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.activeTexture(gl.TEXTURE2);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, model.layers + moves.length, 2, gl.RGBA, gl.FLOAT, texturesAt(model.layers, moves, seconds));
    gl.activeTexture(gl.TEXTURE3);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 3, parts.length + 1, gl.RGBA, gl.FLOAT, where);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.activeTexture(gl.TEXTURE0);
  };
  for (const [unit, w, h] of [[gl.TEXTURE2, model.layers + moves.length, 2], [gl.TEXTURE3, 3, parts.length + 1]]) {
    gl.activeTexture(unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }
  states(0);
  const moving = moves.length > 0 || parts.some((p) => p.at.length > 1);
  const now = () => (still() ? 0 : performance.now() / 1000);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  aroundTexture(gl);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthFunc(gl.LEQUAL);
  gl.clearColor(0, 0, 0, 0);
  return {
    limit: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    moves: moving,
    stage(value) {
      stage = value;
      states(now());
    },
    part: (n) => (n <= parts.length && partThere(model, n, stage) ? where.subarray(n * 12, n * 12 + 12) : null),
    picture(c) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      gl.generateMipmap(gl.TEXTURE_2D);
    },
    draw(c, _, box, g) {
      resize(gl, box);
      if (moving && !still()) states(now());
      gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.disable(gl.DEPTH_TEST);
      if (shape === "globe") air(c, shape, box, g);
      gl.enable(gl.DEPTH_TEST);
      const view = matrix(c, box.w, box.h, 14 * Math.max(1, g[3] / g[2]));
      for (const { p, u } of [land, water]) {
        gl.useProgram(p);
        gl.uniformMatrix4fv(u("view"), false, view);
        gl.uniform4fv(u("rect"), g);
        gl.uniform3fv(u("fit"), model.at);
        gl.uniform3fv(u("eye"), c.eye);
        gl.uniformMatrix3fv(u("facing"), false, [...c.right, ...c.up, ...c.back]);
        gl.uniform1i(u("globe"), shape === "globe" ? 1 : 0);
        gl.uniform1i(u("lone"), model.sea.length ? 0 : 1);
        gl.uniform1i(u("tiles"), 1);
        gl.uniform1i(u("textures"), 2);
        gl.uniform1i(u("parts"), 3);
        gl.uniform1i(u("over"), 0);
      }
      // What is opaque, then what shows it through: the sea's surface, and the soft edges of the ground. A cloth with
      // soft edges is a solid thing all the same: its opaque texels come in between, and hide what is behind them.
      for (const cut of [0.5, 0.98, 0]) {
        const [seen, soft] = [cut === 0, cut !== 0.5];
        gl.depthMask(!seen);
        gl.useProgram(water.p);
        gl.uniform1f(water.u("cut"), cut);
        for (const s of cut === 0.98 ? [] : model.sea) {
          if ((s.alpha ?? 1) < 1 !== seen) continue;
          gl.uniform4f(water.u("water"), s.tile, s.y, s.size, s.alpha ?? 1);
          gl.drawArrays(gl.TRIANGLES, 0, SEA_GRID[0] * SEA_GRID[1] * 6);
        }
        gl.useProgram(land.p);
        gl.uniform1f(land.u("cut"), cut);
        gl.bindVertexArray(ground);
        if (model.front) gl.enable(gl.CULL_FACE);
        // What lies flat on the ground is over it, and what is blended over both.
        if (soft) gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(seen ? -2 : -1, seen ? -2 : -1);
        const [from, to] = soft ? [fine.solid, fine.index.length] : [0, fine.solid];
        gl.drawElements(gl.TRIANGLES, to - from, gl.UNSIGNED_INT, from * 4);
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.disable(gl.CULL_FACE);
        gl.bindVertexArray(null);
      }
    },
    free: () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
  };
}
