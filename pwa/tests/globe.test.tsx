import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_LAT, camera, clampScene, fromGlobe, moveScene, place, project, sceneFit, toGlobe, unproject } from "../src/globe";
import type { GlobeBox, SceneView, Shape } from "../src/globe";
import { parseOverview } from "../src/overview";
import { MapsTab } from "../src/views/maps";
import { heightAt, matrix, partThere, partsAt, readMesh, split, texturesAt, trackAt } from "../src/worldmodel";

const g: GlobeBox = [-80, -80, 1536, 1152];
const box = { w: 800, h: 560 };

describe("globe geometry", () => {
  it("puts the overview around the globe and back, its two sides on one line", () => {
    for (const [x, y] of [[0, 0], [688, 496], [1400, 950]]) {
      const p = toGlobe(g, x, y);
      const q = fromGlobe(g, p.lon, p.lat);
      expect([q.x, q.y].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([x, y]);
    }
    expect(toGlobe(g, 688, 496)).toEqual({ lon: 0, lat: 0 });
    expect(toGlobe(g, 1456, 0).lon - toGlobe(g, -80, 0).lon).toBeCloseTo(2 * Math.PI);
    expect(toGlobe(g, 0, 0).lat).toBeGreaterThan(0);
  });
  const shapes: Shape[] = ["globe", "plane"];
  const v: SceneView = { x: 900, y: 300, scale: 3, turn: 0, tilt: 0 };
  const see = (w: SceneView, shape: Shape, x: number, y: number, h = 0) => project(camera(w, shape, g, box), shape, box, place(shape, g, x, y, h));
  it.each(shapes)("finds the place under a point of the screen, turned and tilted too (%s)", (shape) => {
    expect(see(v, shape, 900, 300)).toEqual({ x: expect.closeTo(400), y: expect.closeTo(280), seen: true });
    expect(see(v, shape, 920, 300).x).toBeGreaterThan(400);
    expect(see(v, shape, 900, 280).y).toBeLessThan(280);
    // Looking east, north is on the left; tilted, what is high stands up.
    expect(see({ ...v, turn: Math.PI / 2 }, shape, 900, 290).x).toBeLessThan(400);
    expect(see({ ...v, tilt: 0.8 }, shape, 900, 300, 5).y).toBeLessThan(275);
    const w = { ...v, turn: 0.7, tilt: 0.6 };
    const p = unproject(camera(w, shape, g, box), shape, g, box, 470, 200)!;
    expect(see(w, shape, p.x, p.y)).toEqual({ x: expect.closeTo(470), y: expect.closeTo(200), seen: true });
  });
  it("hides the far side, and has nothing beside the globe or above the horizon", () => {
    expect(see(v, "globe", 900 - 768, 692).seen).toBe(false);
    const all = { ...v, x: 688, y: 496, scale: sceneFit("globe", g, box) };
    expect(unproject(camera(all, "globe", g, box), "globe", g, box, 400, 40)).not.toBeNull();
    expect(unproject(camera(all, "globe", g, box), "globe", g, box, 400, 20)).toBeNull();
    expect(unproject(camera({ ...v, tilt: 1.5 }, "plane", g, box), "plane", g, box, 400, 0)).toBeNull();
  });
  it.each(shapes)("follows a drag, and keeps a place near the middle under the cursor in a zoom (%s)", (shape) => {
    for (const w of [v, { ...v, turn: 1, tilt: 0.5 }]) {
      const to = see(moveScene(w, shape, g, box, { x: 5, y: 3, scale: 3 }), shape, w.x, w.y);
      expect(Math.hypot(to.x - 405, to.y - 283)).toBeLessThan(0.3);
    }
    const at = unproject(camera(v, shape, g, box), shape, g, box, 430, 260)!;
    const p = see(moveScene(v, shape, g, box, { x: 430 * -0.5, y: 260 * -0.5, scale: 4.5 }), shape, at.x, at.y);
    expect(Math.hypot(p.x - 430, p.y - 260)).toBeLessThan(2);
  });
  it("goes on around the globe, and stops at the plane's sides", () => {
    const over = { ...v, x: 1500, y: -5000, scale: 99 };
    const round = clampScene(over, "globe", g, 1, 6);
    expect([round.x, toGlobe(g, 0, round.y).lat, round.scale]).toEqual([expect.closeTo(-36), expect.closeTo(MAX_LAT), 6]);
    expect(clampScene(over, "plane", g, 1, 6)).toMatchObject({ x: 1456, y: -80 });
  });
  it.each(shapes)("draws with the matrix what it projects (%s)", (shape) => {
    const c = camera({ ...v, turn: 0.7, tilt: 0.6 }, shape, g, box);
    const p = place(shape, g, 930, 310, 4);
    const m = matrix(c, box.w, box.h);
    const [x, y, z, w] = [0, 1, 2, 3].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]);
    const q = project(c, shape, box, p);
    expect([(x / w + 1) * 400, (1 - y / w) * 280]).toEqual([expect.closeTo(q.x, 2), expect.closeTo(q.y, 2)]);
    expect(Math.abs(z / w)).toBeLessThan(1);
  });
});

describe("world model", () => {
  // A slope from 0 at x = 0 to 2 at x = 8, then a see-through piece of it.
  const file = () => {
    const d = new DataView(new ArrayBuffer(4 * 16 + 9 * 2));
    [[0, 0, 0], [8, 2, 0], [8, 2, 8], [0, 0, 8]].forEach(([x, y, z], i) => {
      [x * 100, y * 100, z * 100, x * 512, z * 512].forEach((n, k) => d.setInt16(i * 16 + k * 2, n, true));
      [3, 255, 10, 20, 30].forEach((n, k) => d.setUint8(i * 16 + 10 + k, n));
    });
    [0, 1, 2, 0, 2, 3, 0, 1, 2].forEach((n, i) => d.setUint16(64 + i * 2, n, true));
    return d.buffer;
  };
  it("reads the file, and refuses one of another size", () => {
    const m = readMesh(file(), [4, 6, 3])!;
    expect([...m.at.slice(3, 6), ...m.uv.slice(2, 4), ...m.look.slice(2, 4), ...m.tint.slice(3, 6), m.solid, m.index.length]).toEqual([8, 2, 0, 8, 0, 3, 255, 10, 20, 30, 6, 9]);
    expect(readMesh(file(), [4, 6, 0])).toBeNull();
  });
  it("cuts long edges at the same points on both sides, the surface unchanged", () => {
    const m = split(readMesh(file(), [4, 6, 3])!, 3);
    const edges = new Map<string, number>();
    let area = 0;
    for (let i = 0; i < m.solid; i += 3) {
      const t = [0, 1, 2].map((k) => m.index[i + k]);
      const [a, b, c] = t.map((k) => [m.at[k * 3], m.at[k * 3 + 2]]);
      area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
      t.forEach((k, n) => {
        const o = t[(n + 1) % 3];
        expect(Math.hypot(m.at[k * 3] - m.at[o * 3], m.at[k * 3 + 2] - m.at[o * 3 + 2])).toBeLessThanOrEqual(3);
        const e = [k, o].sort((x, y) => x - y).join();
        edges.set(e, (edges.get(e) ?? 0) + 1);
      });
    }
    expect(area).toBeCloseTo(64);
    // An edge with one triangle is on the outside.
    for (const [e, n] of edges) if (n === 1) {
      const [k, o] = e.split(",").map(Number);
      expect([0, 2].some((x) => [0, 8].some((s) => m.at[k * 3 + x] === s && m.at[o * 3 + x] === s))).toBe(true);
    }
    expect([heightAt(m, 4, 3), heightAt(m, 6, 7.5), heightAt(m, 20, 0)]).toEqual([1, 1.5, 0]);
  });
});

describe("floors of a model", () => {
  // Level squares of 8 x 8 at these heights; a negative number: at that height without its sign, facing down.
  const floors = (...heights: number[]) => ({
    at: Float32Array.from(heights.flatMap((h) => [0, Math.abs(h), 0, 0, Math.abs(h), 8, 8, Math.abs(h), 8, 8, Math.abs(h), 0])),
    index: Uint32Array.from(heights.flatMap((h, i) => (h < 0 ? [2, 1, 0, 3, 2, 0] : [0, 1, 2, 0, 2, 3]).map((k) => k + i * 4))),
    uv: new Float32Array(), look: new Uint8Array(), tint: new Uint8Array(), solid: heights.length * 6,
  });
  it("reads the billboards after the triangles", () => {
    const d = new DataView(new ArrayBuffer(4 * 16 + 6 + 14));
    [0, 1, 2].forEach((n, i) => d.setUint16(64 + i * 2, n + 1, true));
    [1, 3, 250, -100, 40].forEach((n, i) => d.setInt16(70 + i * 2, n, true));
    d.setInt8(81, 127);
    const m = readMesh(d.buffer, [4, 3, 0, 1])!;
    expect([...m.pivot!].map((v) => Math.round(v * 100))).toEqual([0, 0, 0, 250, -100, 40, 250, -100, 40, 250, -100, 40]);
    expect([...m.axis!]).toEqual([0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]);
    expect(readMesh(d.buffer, [4, 3, 0])).toBeNull();
    d.setUint16(72, 9, true);
    expect(readMesh(d.buffer, [4, 3, 0, 1])).toBeNull();
  });
  it("puts what has a height on the ground under it, not on the roof", () => {
    const m = floors(1, 4, 9);
    expect(heightAt(m, 3, 5)).toBe(9);
    expect([1, 3.9, 6, 20].map((near) => heightAt(m, 3, 5, { near, below: true }))).toEqual([1, 4, 4, 9]);
    // No ground under it, or none at all: where it says.
    expect([heightAt(m, 3, 5, { near: -3, below: true }), heightAt(m, 30, 5, { near: 2, below: true }), heightAt(m, 30, 5)]).toEqual([-3, 2, 0]);
  });
  it("keeps who walks on the nearest floor, and stands nobody on a ceiling", () => {
    const m = floors(1, -3, 4);
    expect([0, 2.2, 3.4].map((near) => heightAt(m, 3, 5, { near }))).toEqual([1, 3, 3]);
    expect([0, 2.2, 3.4].map((near) => heightAt(m, 3, 5, { near, front: true }))).toEqual([1, 1, 4]);
  });
});

describe("globe view", () => {
  const file = (globe?: unknown, model?: unknown) => ({ width: 100, height: 80, links: [], globe, model, maps: [{ id: "a", thumb: "t.png", x: 0, y: 0, w: 50, h: 50, k: 0.1, ox: 0, oy: 0 }] });
  const show = (globe?: unknown, model?: unknown) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(file(globe, model)))));
    const data = { pack: { id: "g", title: "G", overview: [`w${JSON.stringify([globe, model])}.json`], maps: [{ id: "a", title: "a", image: "a.png", width: 400, height: 400 }] }, catalogue: { categories: [], milestones: [], stats: [], achievements: [] }, state: {} };
    return render(<MapsTab data={data} gameId="g" params={new URLSearchParams("world=1")} spoilers online />);
  };
  const model = { src: "m.bin", tiles: "m.webp", tile: 64, layers: 2, count: [4, 6, 3], at: [6, 1, 2], sea: [{ tile: 0, y: -0.7, size: 8 }] };
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
    vi.stubGlobal("WebGL2RenderingContext", class {});
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps a well formed rectangle only", () => {
    expect(parseOverview(file([-1, -2, 30, 20]))?.globe).toEqual([-1, -2, 30, 20]);
    expect(parseOverview(file([0, 0, 0, 20]))?.globe).toBeUndefined();
    expect(parseOverview(file("x"))?.globe).toBeUndefined();
    expect(parseOverview(file(undefined, model))?.model).toEqual(model);
    expect(parseOverview(file(undefined, { ...model, at: [0, 1, 2] }))?.model).toBeUndefined();
  });
  it("is offered only where the file says how it goes around", async () => {
    show();
    await screen.findByRole("region", { name: "World overview" });
    expect(screen.queryByRole("button", { name: "Globe" })).toBeNull();
  });
  it("switches to the globe, opens the map under a tap, and falls back to the flat map without WebGL", async () => {
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => new Proxy({}, { get: (_, k) => (k === "getProgramParameter" ? () => true : k === "getParameter" ? () => 4096 : k === "getExtension" ? () => null : () => ({})) })) as never);
    show([0, 0, 100, 80]);
    fireEvent.click(await screen.findByRole("button", { name: "Globe" }));
    const globe = await screen.findByRole("region", { name: "Globe" });
    expect(localStorage.getItem("rcomp.map.globe:g")).toBe("1");
    fireEvent.click(globe, { clientX: 200, clientY: 200 });
    await screen.findByRole("img", { name: "a" });
    fireEvent.click(screen.getByRole("button", { name: "World" }));
    await screen.findByRole("region", { name: "Globe" });
    cleanup();
    context.mockImplementation((() => null) as never);
    show([0, 0, 100, 80]);
    await waitFor(() => expect(screen.getByRole("region", { name: "World overview" })).toBeTruthy());
  });
  it("has the 3D map as a mode of its own next to the globe, flat again when it cannot be read", async () => {
    show([0, 0, 100, 80], model);
    fireEvent.click(await screen.findByRole("button", { name: "Globe" }));
    localStorage.setItem("rcomp.map.3d:g", "1");
    cleanup();
    show([0, 0, 100, 80], model);
    const scene = await screen.findByRole("region", { name: "3D map" });
    expect(scene.className).toContain("globe");
    expect(screen.getByRole("button", { name: "3D map" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Globe" }));
    expect((await screen.findByRole("region", { name: "3D map" })).className).toContain("plane");
  });

  // Every call answers something; what is asked of a program or a texture is fine.
  const card = () => new Proxy({}, { get: (_, k) => (k === "getProgramParameter" ? () => true : k === "getParameter" ? () => 4096 : k === "getExtension" ? () => null : k === "canvas" ? { width: 0, height: 0 } : () => ({})) });
  const mesh = () => {
    const d = new DataView(new ArrayBuffer(4 * 16 + 6 * 2));
    [[-50, -50], [50, -50], [50, 50], [-50, 50]].forEach(([x, z], i) => {
      d.setInt16(i * 16, x * 100, true);
      d.setInt16(i * 16 + 4, z * 100, true);
    });
    [0, 1, 2, 0, 2, 3].forEach((n, i) => d.setUint16(64 + i * 2, n, true));
    return d.buffer;
  };
  const region = (model: boolean, more = {}, high?: number, mark = {}) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(mesh())));
    vi.stubGlobal("Image", class { onload?: () => void; naturalWidth = 64; set src(_: string) { queueMicrotask(() => this.onload?.()); } });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(card as never);
    const map = { id: "a", title: "Alpha", image: "a.png", width: 400, height: 400, transform: { sx: 4, ox: 200, sz: 4, oz: 200 }, markers: [{ id: "m", x: 200, y: 200, title: "Chest", kind: "chest", height: high, ...mark }] };
    const data = { pack: { id: "g", title: "G", maps: [model ? { ...map, model: { src: "a.bin", tiles: "a.webp", v: "7f", tile: 64, layers: 1, count: [4, 6, 0], box: [0, 0, 400, 400], ...more } } : map] }, catalogue: { categories: [], milestones: [], stats: [], achievements: [] }, state: {} };
    return render(<MapsTab data={data as never} gameId="g" params={new URLSearchParams("map=a")} spoilers online />);
  };
  it("shows a map with a model in 3D, its markers standing where the camera sees them", async () => {
    const { container } = region(true);
    fireEvent.click(await screen.findByRole("button", { name: "3D map" }));
    await waitFor(() => expect(container.querySelector(".scene canvas")).toBeTruthy());
    expect(container.querySelector(".map-layer")).toBeNull();
    const marker = () => screen.getByRole("button", { name: "Chest" });
    await waitFor(() => expect(marker().style.visibility).toBe("visible"));
    const [x, y] = marker().style.translate.split(" ").map(parseFloat);
    expect([x, y]).toEqual([expect.closeTo(200), expect.closeTo(200)]);
    expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).endsWith("/a.bin?v=7f"))).toBe(true);
    fireEvent.click(marker());
    expect(container.querySelector(".map-card")!.textContent).toContain("Chest");
    fireEvent.click(screen.getByRole("button", { name: "3D map" }));
    expect(container.querySelector(".map-layer img")).toBeTruthy();
    expect(localStorage.getItem("rcomp.map.3d:g")).toBe("0");
  });
  it("offers the compass only while the view is turned or tilted, and it puts it straight", async () => {
    localStorage.setItem("rcomp.map.3d:g", "1");
    const { container } = region(true);
    await waitFor(() => expect(screen.getByRole("button", { name: "Chest" }).style.visibility).toBe("visible"));
    expect(screen.queryByRole("button", { name: "North up" })).toBeNull();
    const box = container.querySelector(".scene")! as HTMLElement;
    box.setPointerCapture = () => {};
    fireEvent.pointerDown(box, { pointerId: 1, clientX: 100, clientY: 100, buttons: 2 });
    fireEvent.pointerMove(box, { pointerId: 1, clientX: 180, clientY: 100, buttons: 2 });
    fireEvent.pointerUp(box, { pointerId: 1 });
    fireEvent.click(await screen.findByRole("button", { name: "North up" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "North up" })).toBeNull());
  });
  it("stands a marker at its own height, and looks straight on a side view", async () => {
    localStorage.setItem("rcomp.map.3d:g", "1");
    const y = async (more: object, high?: number) => {
      region(true, more, high);
      const marker = () => screen.getByRole("button", { name: "Chest" });
      await waitFor(() => expect(marker().style.visibility).toBe("visible"));
      const at = parseFloat(marker().style.translate.split(" ")[1]);
      cleanup();
      return at;
    };
    // The ground is at 0: under what is placed high up; nothing under what is below it.
    expect(await y({}, 7)).toBeCloseTo(200);
    expect(await y({}, -7)).toBeGreaterThan(205);
    expect(await y({ tilt: 0 }, -7)).toBeCloseTo(200);
  });
  it("stands a marker past the picture at its own place in 3D, on the edge of the flat map", async () => {
    localStorage.setItem("rcomp.map.3d:g", "1");
    region(true, { box: [0, -400, 400, 800], tilt: 0 }, undefined, { y: 0, beyond: [200, -300] });
    const marker = () => screen.getByRole("button", { name: "Chest" });
    await waitFor(() => expect(marker().style.visibility).toBe("visible"));
    // The box's middle is y = 0; the marker is 300 of its 800 pixels above it.
    expect(parseFloat(marker().style.translate.split(" ")[1])).toBeLessThan(100);
    fireEvent.click(screen.getByRole("button", { name: "3D map" }));
    expect([marker().style.left, marker().style.top]).toEqual(["200px", "0px"]);
  });
  it("has no 3D button on a map without a model", async () => {
    region(false);
    await screen.findByRole("img", { name: "Alpha" });
    expect(screen.queryByRole("button", { name: "3D map" })).toBeNull();
  });
});

describe("what moves on a model", () => {
  it("goes evenly from value to value, or by steps, and begins again", () => {
    const track = { every: 4, at: [[0, 0], [2, 1]] };
    expect([0, 1, 2, 3, 5].map((t) => trackAt(track, t, true)[0])).toEqual([0, 0.5, 1, 1, 0.5]);
    expect([0, 1, 2, 3, 5].map((t) => trackAt(track, t, false)[0])).toEqual([0, 0, 1, 1, 0]);
  });
  it("leaves the textures that do not move alone", () => {
    const moves = [
      { texture: 1, uv: { every: 10, at: [[0, 0, 0], [10, 0, -4]] } },
      { texture: 0, alpha: { every: 1, at: [[0, 0.5]] }, picture: { every: 2, at: [[0, 0], [1, 1]] }, hold: [1, 0] as [number, number] },
    ];
    const out = [...texturesAt(2, moves, 1.25)];
    expect(out.slice(0, 16)).toEqual([0, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 0.5, 1, 0]);
    expect(out.slice(16, 24)).toEqual([1, 1, 0, 0, 1, 1, 0, 0]);
    expect(out[27]).toBeCloseTo(-0.5);
  });
  it("reads the parts that go about, and where they are", () => {
    // Three vertices, a triangle, one part that goes 4 up in 2 seconds and stays there for 2.
    const b = new ArrayBuffer(3 * 16 + 6 + 8 + 2 * 52);
    const d = new DataView(b);
    [0, 1, 2].forEach((i) => d.setUint16(48 + 2 * i, i, true));
    d.setUint8(2 * 16 + 15, 1);
    d.setFloat32(54, 4, true);
    d.setUint32(58, 2, true);
    const still = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    [[0, ...still], [2, ...still.map((v, k) => (k === 7 ? 4 : v))]].forEach((key, k) => key.forEach((v, n) => d.setFloat32(62 + 52 * k + 4 * n, v, true)));
    const m = readMesh(b, [3, 3, 0, 0, 1])!;
    expect([...m.part!]).toEqual([0, 0, 1]);
    expect([...partsAt(m.parts!, 1)]).toEqual([...still, ...still.map((v, k) => (k === 7 ? 2 : v))]);
    expect(partsAt(m.parts!, 3)[12 + 7]).toBe(4);
    expect(readMesh(b, [3, 3, 0])).toBeNull();
    expect(readMesh(b.slice(0, -4), [3, 3, 0, 0, 1])).toBeNull();
    d.setUint8(15, 2);
    expect(readMesh(b, [3, 3, 0, 0, 1])).toBeNull();
  });
  it("keeps parts out of sight outside their part of the story", () => {
    const model = { src: "m", tiles: "t", tile: 1, layers: 1, count: [3, 3, 0, 0, 2] as [number, number, number, number, number], during: { "1": [[0, 4], [7, 9]] as [number, number][] } };
    expect([0, 4, 5, 7, 10].map((v) => partThere(model, 1, v))).toEqual([true, true, false, true, false]);
    expect([partThere(model, 2, 5), partThere(model, 1)]).toEqual([true, true]);
    const one = { every: 1, at: [[0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]] };
    const at = partsAt([one, one], 0, (n) => partThere(model, n, 5));
    expect([...at.slice(12, 24)].every((v) => v === 0)).toBe(true);
    expect(at[24]).toBe(1);
  });
});
