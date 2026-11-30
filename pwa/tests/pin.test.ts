import { describe, expect, it } from "vitest";
import { ActorAnimator, PinAnimator, pinAngle, unwrapAngle } from "../src/pin";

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

describe("PinAnimator", () => {
  it("shows the first sample immediately", () => {
    const a = new PinAnimator(1000);
    a.push(1, 2, 90, 0);
    expect(a.at(0)).toEqual({ x: 1, y: 2, a: 90 });
  });
  it("renders a fixed delay behind and interpolates a 10 Hz stream", () => {
    const a = new PinAnimator(1000, 150);
    for (let i = 0; i <= 10; i++) a.push(i, 0, null, i * 100);
    // At t=650 the pin is where the stream was at t=500.
    expect(a.at(650).x).toBeCloseTo(5);
    expect(a.at(675).x).toBeCloseTo(5.25);
  });
  it("glides over the gap between sparse samples and rests on the newest", () => {
    const a = new PinAnimator(1000, 150);
    a.push(0, 0, null, 0);
    a.push(30, 0, null, 3000);
    expect(a.at(1650).x).toBeCloseTo(15);
    expect(a.settled(3100)).toBe(false);
    expect(a.at(3200).x).toBe(30);
    expect(a.settled(3200)).toBe(true);
  });
  it("snaps on a jump larger than the threshold", () => {
    const a = new PinAnimator(100, 150);
    a.push(0, 0, null, 0);
    a.push(500, 0, null, 100);
    expect(a.at(100).x).toBe(500);
  });
  it("ignores repeats and rotates the short way across the wrap", () => {
    const a = new PinAnimator(1000, 0);
    a.push(0, 0, 170, 0);
    a.push(0, 0, 170, 50);
    a.push(0, 0, -170, 100);
    expect(a.at(0).a).toBeCloseTo(170);
    expect(a.at(50).a).toBeCloseTo(180);
    expect(a.at(100).a).toBeCloseTo(190);
  });
  it("keeps heading when a sample has none", () => {
    const a = new PinAnimator(1000, 0);
    a.push(0, 0, null, 0);
    a.push(1, 0, 40, 100);
    expect(a.at(100).a).toBeCloseTo(40);
  });
});

describe("ActorAnimator", () => {
  it("interpolates each id on its own and starts new ids in place", () => {
    const a = new ActorAnimator(1000, 100);
    a.push([{ id: "1", x: 0, y: 0, a: null }], 0);
    a.push([{ id: "1", x: 10, y: 0, a: null }, { id: "2", x: 50, y: 50, a: 90 }], 1000);
    const p = a.at(600);
    expect(p.get("1")!.x).toBeCloseTo(5);
    expect(p.get("2")).toEqual({ x: 50, y: 50, a: 90 });
  });
  it("drops an id that is no longer reported and clears on an empty list", () => {
    const a = new ActorAnimator(1000, 0);
    a.push([{ id: "1", x: 0, y: 0, a: null }, { id: "2", x: 1, y: 1, a: null }], 0);
    a.push([{ id: "2", x: 1, y: 1, a: null }], 100);
    expect([...a.at(100).keys()]).toEqual(["2"]);
    a.push([], 200);
    expect(a.at(200).size).toBe(0);
    expect(a.settled(200)).toBe(true);
  });
  it("snaps an actor that jumps farther than the threshold", () => {
    const a = new ActorAnimator(100, 100);
    a.push([{ id: "1", x: 0, y: 0, a: null }], 0);
    a.push([{ id: "1", x: 500, y: 0, a: null }], 50);
    expect(a.at(60).get("1")!.x).toBe(500);
  });
});
