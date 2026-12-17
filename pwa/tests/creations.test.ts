import { describe, expect, it } from "vitest";
import { MAX_TAGS, TAG_RE, dataUrlToImage } from "../src/creations";

describe("dataUrlToImage", () => {
  it("splits a webp data URL into mime and base64", () => {
    expect(dataUrlToImage("data:image/webp;base64,UklGRg==")).toEqual({ mime: "image/webp", data: "UklGRg==" });
  });

  it("accepts jpeg and png too", () => {
    expect(dataUrlToImage("data:image/jpeg;base64,/9j/4A==")).toEqual({ mime: "image/jpeg", data: "/9j/4A==" });
    expect(dataUrlToImage("data:image/png;base64,iVBORw0KGgo+/")).toEqual({ mime: "image/png", data: "iVBORw0KGgo+/" });
  });

  it("refuses what the server would refuse: other mimes, other encodings, junk", () => {
    expect(dataUrlToImage("data:image/gif;base64,R0lGOD==")).toBeNull();
    expect(dataUrlToImage("data:text/plain;base64,aGk=")).toBeNull();
    expect(dataUrlToImage("data:image/png,raw")).toBeNull();
    expect(dataUrlToImage("data:image/png;base64,")).toBeNull();
    expect(dataUrlToImage("data:image/png;base64,ab cd")).toBeNull();
    expect(dataUrlToImage("https://example.org/a.png")).toBeNull();
  });

  it("takes an empty or missing snapshot as no picture", () => {
    expect(dataUrlToImage("")).toBeNull();
    expect(dataUrlToImage(null)).toBeNull();
    expect(dataUrlToImage(undefined)).toBeNull();
  });
});

describe("tag rules", () => {
  it("allows at most three tags", () => {
    expect(MAX_TAGS).toBe(3);
  });

  it("matches the server's tag id shape", () => {
    for (const ok of ["room", "dq10", "home_sweet_home", "a", "x-y_z", "a".repeat(32)]) expect(TAG_RE.test(ok)).toBe(true);
    for (const bad of ["", "Room", "_room", "-room", "a b", "a".repeat(33), "été"]) expect(TAG_RE.test(bad)).toBe(false);
  });
});
