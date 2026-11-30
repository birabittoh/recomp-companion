import { describe, expect, it } from "vitest";
import { flagReader } from "../src/flags";

const b64 = (...b: number[]) => btoa(String.fromCharCode(...b));

describe("flagReader", () => {
  it("reads bit i, LSB first, as flag first+i", () => {
    const f = flagReader({ first: 512, bits: b64(0b00101001, 0x80) });
    expect([512, 513, 515, 517].map(f)).toEqual([true, false, true, true]);
    expect(f(514)).toBe(false);
    expect(f(527)).toBe(true);
    expect(f(526)).toBe(false);
  });
  it("is undefined outside the range or without flags", () => {
    const f = flagReader({ first: 512, bits: b64(1) });
    expect(f(511)).toBeUndefined();
    expect(f(520)).toBeUndefined();
    expect(flagReader(undefined)(512)).toBeUndefined();
    expect(flagReader({ first: 0, bits: "!!" })(0)).toBeUndefined();
  });
});
