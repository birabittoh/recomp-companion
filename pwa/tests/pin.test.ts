import { describe, expect, it } from "vitest";
import { nextTrack, pinAngle, unwrapAngle } from "../src/pin";

describe("pinAngle", () => {
  it("uses (sin h, cos h) as the pixel direction without a transform", () => {
    expect(pinAngle(0)).toBeCloseTo(180); // +y is down on screen
    expect(pinAngle(Math.PI / 2)).toBeCloseTo(90);
    expect(pinAngle(Math.PI)).toBeCloseTo(0);
  });
  it("follows the transform, including a flipped axis", () => {
    const t = { sx: 2, ox: 0, sz: 2, oz: 0 };
    expect(pinAngle(0, t)).toBeCloseTo(180);
    expect(pinAngle(Math.PI / 2, t)).toBeCloseTo(90);
    expect(pinAngle(0, { sx: 2, ox: 0, sz: -2, oz: 0 })).toBeCloseTo(0);
  });
});

describe("unwrapAngle", () => {
  it("takes the short way round", () => {
    expect(unwrapAngle(170, -170)).toBeCloseTo(190);
    expect(unwrapAngle(-170, 170)).toBeCloseTo(-190);
    expect(unwrapAngle(10, 30)).toBeCloseTo(30);
  });
});

describe("nextTrack", () => {
  it("does not animate the first value", () => {
    expect(nextTrack(null, 1, 2, 90, 1000)).toMatchObject({ x: 1, y: 2, a: 90, ms: 0 });
  });
  it("glides over the time since the last update, clamped", () => {
    const a = nextTrack(null, 0, 0, null, 0);
    expect(nextTrack(a, 5, 5, null, 3000).ms).toBe(3000);
    expect(nextTrack(a, 5, 5, null, 10).ms).toBeLessThan(1000);
    expect(nextTrack(a, 5, 5, null, 99999).ms).toBeLessThanOrEqual(6000);
  });
  it("keeps the same object when nothing changed", () => {
    const a = nextTrack(null, 1, 1, 10, 0);
    expect(nextTrack(a, 1, 1, 10, 500)).toBe(a);
    expect(nextTrack(a, 1, 1, 370, 500)).toBe(a);
  });
  it("rotates the short way across the wrap", () => {
    const a = nextTrack(null, 0, 0, 170, 0);
    expect(nextTrack(a, 0, 0, -170, 1000).a).toBeCloseTo(190);
  });
});
