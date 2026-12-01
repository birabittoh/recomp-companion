import { describe, expect, it } from "vitest";
import { centerOn, clampView, fitScale, fitView, zoomAt } from "../src/viewport";

const content = { w: 1000, h: 500 };
const box = { w: 400, h: 400 };

describe("viewport", () => {
  it("fits the map and centres it", () => {
    expect(fitScale(content, box)).toBeCloseTo(0.4);
    expect(fitView(content, box)).toEqual({ scale: 0.4, x: 0, y: 100 });
  });
  it("lets a small map sit anywhere inside the box", () => {
    const v = clampView({ x: 99, y: 150, scale: 0.1 }, content, box);
    expect(v.scale).toBeCloseTo(0.4);
    expect(v.x).toBeCloseTo(0);
    expect(v.y).toBeCloseTo(150);
    expect(clampView({ x: 0, y: 900, scale: 0.4 }, content, box).y).toBeCloseTo(200);
  });
  it("keeps the zoom anchor fixed", () => {
    const v = zoomAt({ x: 0, y: 0, scale: 1 }, 2, 100, 50);
    expect(v).toEqual({ scale: 2, x: -100, y: -50 });
  });
  it("does not allow dragging past the edges", () => {
    const v = clampView({ x: 500, y: -9999, scale: 2 }, content, box);
    expect(v.x).toBe(0);
    expect(v.y).toBe(400 - 1000);
  });
  it("loose: only keeps the box centre over the content", () => {
    const v = clampView({ x: 350, y: -900, scale: 1 }, content, box, 8, 0, true);
    expect(v.x).toBe(200);
    expect(v.y).toBe(200 - 500);
    expect(clampView({ x: 150, y: 120, scale: 1 }, content, box, 8, 0, true)).toEqual({ scale: 1, x: 150, y: 120 });
  });
  it("centres on a point", () => {
    expect(centerOn(500, 250, 1, box)).toEqual({ scale: 1, x: -300, y: -50 });
  });
});
