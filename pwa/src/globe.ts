import type { Size } from "./viewport";

/** The rectangle of an overview that goes once around the globe, in its units. */
export type GlobeBox = [x: number, y: number, w: number, h: number];
/** The overview around a ball, or lying flat. Both are measured in the ball's radii. */
export type Shape = "globe" | "plane";
/** What the camera looks at (overview units). `scale` is screen pixels per unit there (on a globe, at the equator);
 * `turn` is the way it looks, clockwise from north, `tilt` how far from straight down, in radians. */
export interface SceneView { x: number; y: number; scale: number; turn: number; tilt: number }

const TURN = 2 * Math.PI;
/** The camera stops short of the poles, where north has no direction. */
export const MAX_LAT = (80 * Math.PI) / 180;
export const MAX_TILT = (68 * Math.PI) / 180;
/** Focal length over the box's smaller side, and how far above the ground (in radii) the whole globe fits. */
const FOCAL = 1.4;
const FAR = 2.33;

const wrap = (lon: number) => lon - TURN * Math.round(lon / TURN);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

// Mercator: the map keeps its shapes whatever its proportions; only plain sea is left for the poles.
export const toGlobe = ([x, y, w, h]: GlobeBox, px: number, py: number) => ({
  lon: ((px - x) / w - 0.5) * TURN,
  lat: Math.atan(Math.sinh(((y + h / 2 - py) / w) * TURN)),
});
export const fromGlobe = ([x, y, w, h]: GlobeBox, lon: number, lat: number) => ({
  x: x + (wrap(lon) / TURN + 0.5) * w,
  y: y + h / 2 - (Math.asinh(Math.tan(lat)) / TURN) * w,
});

/** The scale at which all of it is in the box. */
export const sceneFit = (shape: Shape, g: GlobeBox, box: Size) =>
  shape === "globe" ? (FOCAL * Math.min(box.w, box.h) * TURN) / g[2] / FAR : 0.9 * Math.min(box.w / g[2], (1.2 * box.h) / g[3]);

export function clampScene(v: SceneView, shape: Shape, g: GlobeBox, min: number, max: number): SceneView {
  const out = { ...v, scale: clamp(v.scale, min, Math.max(min, max)), turn: wrap(v.turn), tilt: clamp(v.tilt, 0, MAX_TILT) };
  if (shape === "plane") return { ...out, x: clamp(v.x, g[0], g[0] + g[2]), y: clamp(v.y, g[1], g[1] + g[3]) };
  const p = toGlobe(g, v.x, v.y);
  return { ...out, ...fromGlobe(g, p.lon, clamp(p.lat, -MAX_LAT, MAX_LAT)) };
}

/** Where the camera goes for a flat pan or zoom gesture: what `to` (from a view at 0, 0) puts at the box's centre. */
export function moveScene(v: SceneView, shape: Shape, g: GlobeBox, box: Size, to: { x: number; y: number; scale: number }): SceneView {
  const by = v.scale / to.scale;
  const right = (box.w / 2 - to.x) * by - box.w / 2;
  const ahead = (box.h / 2 - (box.h / 2 - to.y) * by) / Math.cos(v.tilt);
  const [s, c] = [Math.sin(v.turn), Math.cos(v.turn)];
  const east = (right * c + ahead * s) / v.scale;
  const north = (ahead * c - right * s) / v.scale;
  const out = { ...v, scale: to.scale };
  if (shape === "plane") return { ...out, x: v.x + east, y: v.y - north };
  const p = toGlobe(g, v.x, v.y);
  const rad = TURN / g[2];
  return { ...out, ...fromGlobe(g, p.lon + (east * rad) / Math.cos(p.lat), clamp(p.lat + north * rad, -MAX_LAT, MAX_LAT)) };
}

export type V3 = [number, number, number];
export interface Camera { eye: V3; right: V3; up: V3; /** Away from what it looks at. */ back: V3; focal: number; /** To what it looks at. */ dist: number }

const mix = (...parts: [number, V3][]): V3 => [0, 1, 2].map((i) => parts.reduce((s, [k, v]) => s + k * v[i], 0)) as V3;
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A place of the overview, `height` units above the ground, in the scene. */
export function place(shape: Shape, g: GlobeBox, x: number, y: number, height = 0): V3 {
  const rad = TURN / g[2];
  if (shape === "plane") return [(x - g[0] - g[2] / 2) * rad, height * rad, (y - g[1] - g[3] / 2) * rad];
  const { lon, lat } = toGlobe(g, x, y);
  const r = 1 + height * rad * Math.cos(lat);
  return [r * Math.cos(lat) * Math.sin(lon), r * Math.sin(lat), r * Math.cos(lat) * Math.cos(lon)];
}

export function camera(v: SceneView, shape: Shape, g: GlobeBox, box: Size): Camera {
  let [east, north, up]: V3[] = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
  if (shape === "globe") {
    const { lon, lat } = toGlobe(g, v.x, v.y);
    const [so, co, sa, ca] = [Math.sin(lon), Math.cos(lon), Math.sin(lat), Math.cos(lat)];
    [east, north, up] = [[co, 0, -so], [-sa * so, ca, -sa * co], [ca * so, sa, ca * co]];
  }
  const focal = FOCAL * Math.min(box.w, box.h);
  const dist = (focal * TURN) / g[2] / v.scale;
  const [s, c, st, ct] = [Math.sin(v.turn), Math.cos(v.turn), Math.sin(v.tilt), Math.cos(v.tilt)];
  const back = mix([ct, up], [-st * c, north], [-st * s, east]);
  const right = mix([c, east], [-s, north]);
  return { eye: mix([1, place(shape, g, v.x, v.y)], [dist, back]), right, up: cross(back, right), back, focal, dist };
}

/** Where a place is on screen, and whether it is on the side that shows. */
export function project(c: Camera, shape: Shape, box: Size, p: V3): { x: number; y: number; seen: boolean } {
  const v = mix([1, p], [-1, c.eye]);
  const depth = -dot(v, c.back);
  const k = c.focal / Math.max(depth, 1e-6);
  const ahead = shape === "plane" || dot(p, c.eye) > Math.hypot(...p);
  return { x: box.w / 2 + k * dot(v, c.right), y: box.h / 2 - k * dot(v, c.up), seen: depth > 0 && ahead };
}

/** The place under a point of the screen; null beside the globe or above the horizon. */
export function unproject(c: Camera, shape: Shape, g: GlobeBox, box: Size, px: number, py: number): { x: number; y: number } | null {
  const ray = mix([(px - box.w / 2) / c.focal, c.right], [(box.h / 2 - py) / c.focal, c.up], [-1, c.back]);
  const at = (t: number) => mix([1, c.eye], [t, ray]);
  if (shape === "plane") {
    if (ray[1] >= -1e-6) return null;
    const p = at(-c.eye[1] / ray[1]);
    return { x: g[0] + g[2] / 2 + (p[0] * g[2]) / TURN, y: g[1] + g[3] / 2 + (p[2] * g[2]) / TURN };
  }
  const [a, b] = [dot(ray, ray), dot(ray, c.eye)];
  const disc = b * b - a * (dot(c.eye, c.eye) - 1);
  if (disc < 0) return null;
  const p = at((-b - Math.sqrt(disc)) / a);
  return fromGlobe(g, Math.atan2(p[0], p[2]), Math.asin(clamp(p[1], -1, 1)));
}

export interface SceneDrawing {
  /** The largest side a picture may have. */
  limit: number;
  /** The overview as one flat picture around the globe; over a model, what is drawn on it. */
  picture: (c: HTMLCanvasElement) => void;
  draw: (c: Camera, shape: Shape, box: Size, g: GlobeBox) => void;
  /** Something in it moves: it is to be drawn again and again. */
  moves?: boolean;
  /** Says how far the story is, for what is there only for a part of it; undefined: all of it is there. */
  stage?: (value?: number) => void;
  /** Where a part of the model was last drawn, as in partsAt; null while it is not there. */
  part?: (n: number) => ArrayLike<number> | null;
  free: () => void;
}

export function program(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram | null {
  const p = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (gl.getProgramParameter(p, gl.LINK_STATUS)) return p;
  console.error(gl.getProgramInfoLog(p));
  return null;
}

/** Sizes the canvas to its box, in the screen's own pixels; how many of them a CSS pixel is. */
export function resize(gl: WebGL2RenderingContext, box: Size): number {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const [w, h] = [Math.round(box.w * dpr), Math.round(box.h * dpr)];
  if (gl.canvas.width !== w || gl.canvas.height !== h) [gl.canvas.width, gl.canvas.height] = [w, h];
  gl.viewport(0, 0, w, h);
  return dpr;
}

/** The bound texture repeats sideways, as the world does, and stays sharp at a slant. */
export function aroundTexture(gl: WebGL2RenderingContext): void {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  sharpen(gl, gl.TEXTURE_2D);
}

export function sharpen(gl: WebGL2RenderingContext, target: number): void {
  const sharp = gl.getExtension("EXT_texture_filter_anisotropic");
  if (sharp) gl.texParameterf(target, sharp.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(sharp.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
}

export const SCREEN = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }`;

// One ray a pixel, so the globe is round at any zoom. Without `ground`, only the air around it.
const BALL = `#version 300 es
precision highp float;
uniform sampler2D map;
uniform vec3 eye, right, up, back;
uniform vec2 size;
uniform float focal, ratio;
uniform bool ground;
out vec4 color;
const float TURN = 6.283185307;
void main() {
  vec2 at = (gl_FragCoord.xy - size * 0.5) / focal;
  vec3 ray = normalize(at.x * right + at.y * up - back);
  float toward = -dot(ray, eye);
  float miss = sqrt(max(dot(eye, eye) - toward * toward, 0.0));
  vec3 p = normalize(eye + ray * (toward - sqrt(max(1.0 - miss * miss, 0.0))));
  float s = clamp(p.y, -0.99999, 0.99999);
  vec2 uv = vec2(atan(p.x, p.z) / TURN + 0.5, 0.5 - 0.5 * log((1.0 + s) / (1.0 - s)) / TURN * ratio);
  // The date line is a jump in u only, not in the picture.
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  dx.x -= round(dx.x);
  dy.x -= round(dy.x);
  float facing = clamp(-dot(p, ray), 0.0, 1.0);
  vec3 land = textureGrad(map, uv, dx, dy).rgb * mix(0.55, 1.0, smoothstep(0.0, 0.55, facing));
  land = mix(land, vec3(0.62, 0.8, 1.0), 0.45 * pow(1.0 - facing, 3.0));
  float edge = max(fwidth(miss), 1e-5);
  float inside = ground ? 1.0 - smoothstep(1.0 - edge, 1.0, miss) : 0.0;
  float glow = toward > 0.0 ? 0.55 * exp(-max(miss - 1.0, 0.0) * 22.0) * (1.0 - inside) : 0.0;
  color = vec4(land * inside + vec3(0.5, 0.72, 1.0) * glow, inside + glow);
}`;

/** The globe's own pass, or just the air around it: it has no depth. */
export function ballPass(gl: WebGL2RenderingContext, ground: boolean): SceneDrawing["draw"] | null {
  const p = program(gl, SCREEN, BALL);
  if (!p) return null;
  const u = (name: string) => gl.getUniformLocation(p, name);
  const at = { eye: u("eye"), right: u("right"), up: u("up"), back: u("back"), size: u("size"), focal: u("focal"), ratio: u("ratio"), ground: u("ground") };
  return (c, _, box, g) => {
    gl.useProgram(p);
    gl.uniform3fv(at.eye, c.eye);
    gl.uniform3fv(at.right, c.right);
    gl.uniform3fv(at.up, c.up);
    gl.uniform3fv(at.back, c.back);
    gl.uniform2f(at.size, gl.canvas.width, gl.canvas.height);
    gl.uniform1f(at.focal, (c.focal * gl.canvas.width) / box.w);
    gl.uniform1f(at.ratio, g[2] / g[3]);
    gl.uniform1i(at.ground, ground ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

/** Draws the overview's picture on a globe; null where WebGL 2 is not to be had. */
export function globeDrawing(canvas: HTMLCanvasElement): SceneDrawing | null {
  const gl = canvas.getContext("webgl2", { antialias: false, depth: false });
  const ball = gl && ballPass(gl, true);
  if (!gl || !ball) return null;
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  aroundTexture(gl);
  return {
    limit: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    picture(c) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      gl.generateMipmap(gl.TEXTURE_2D);
    },
    draw(c, shape, box, g) {
      resize(gl, box);
      ball(c, shape, box, g);
    },
    free: () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
  };
}
