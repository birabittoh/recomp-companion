import { describe, expect, it } from "vitest";
import { formatPairCode, isValidPairCode, normalizePairCode } from "../src/pair";

describe("pair codes", () => {
  it("normalises dash, case and whitespace", () => {
    expect(normalizePairCode("abcd-2345")).toBe("ABCD2345");
    expect(normalizePairCode(" ABCD 2345 ")).toBe("ABCD2345");
    expect(normalizePairCode("ABCD2345")).toBe("ABCD2345");
  });
  it("maps Crockford look-alikes", () => {
    expect(normalizePairCode("oilo-1234")).toBe("01101234");
  });
  it("validates length and alphabet", () => {
    expect(isValidPairCode("ABCD2345")).toBe(true);
    expect(isValidPairCode("ABCD234")).toBe(false);
    expect(isValidPairCode("ABCU2345")).toBe(false);
  });
  it("formats with a dash", () => {
    expect(formatPairCode("ABCD2345")).toBe("ABCD-2345");
    expect(formatPairCode("AB")).toBe("AB");
  });
});
