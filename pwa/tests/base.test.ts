import { describe, expect, it } from "vitest";
import { inBase, withBase } from "../src/base";
import { parseRoute } from "../src/router";

const base = "/games/mygame";

describe("a scoped app", () => {
  it("mounts its own addresses once", () => {
    expect(withBase("/", base)).toBe(base);
    expect(withBase("/settings", base)).toBe(`${base}/settings`);
    expect(withBase(`${base}/map?x=1`, base)).toBe(`${base}/map?x=1`);
    expect(withBase("/api/v1/me", base)).toBe(`${base}/api/v1/me`);
    expect(withBase("https://example.com/a", base)).toBe("https://example.com/a");
    expect(withBase("/settings", "")).toBe("/settings");
    expect(inBase("/games/mygamex", base)).toBe(false);
  });

  it("reads its own pages under the base and its views as before", () => {
    expect(parseRoute(base, "", base)).toMatchObject({ name: "game", gameId: "mygame" });
    expect(parseRoute(`${base}/map`, "", base)).toMatchObject({ name: "game", tab: "map" });
    expect(parseRoute(`${base}/settings`, "", base).name).toBe("settings");
    expect(parseRoute(`${base}/pair`, "?code=A", base).name).toBe("pair");
  });
});
