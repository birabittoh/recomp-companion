import { expect, it } from "vitest";
import { takeTime } from "../src/clock";

it("keeps the quickest reply's time until one cannot agree with it", () => {
  expect(takeTime(null, 5_000, 0, 3_000)).toBe(null);
  const first = takeTime(null, 61_200, 1_000, 1_400);
  expect(first).toEqual({ ms: 60_000, rtt: 400 });
  const quicker = takeTime(first, 62_000, 2_000, 2_100);
  expect(quicker).toEqual({ ms: 59_950, rtt: 100 });
  expect(takeTime(quicker, 63_500, 3_000, 3_900)).toBe(quicker);
  // The clock here was set right.
  expect(takeTime(quicker, 64_100, 64_000, 64_200)).toEqual({ ms: 0, rtt: 200 });
});
