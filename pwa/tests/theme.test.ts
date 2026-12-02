import { afterEach, describe, expect, it } from "vitest";
import { applyTheme } from "../src/theme";

const prop = (n: string) => document.documentElement.style.getPropertyValue(n);

afterEach(() => applyTheme(null));

describe("pack theme", () => {
  it("sets the corner radius and the player colour, and restores them on leave", () => {
    applyTheme({ radius: 0, player: "#00ff00" });
    expect(prop("--radius")).toBe("0px");
    expect(prop("--player")).toBe("#00ff00");
    applyTheme(null);
    expect(prop("--radius")).toBe("");
    expect(prop("--player")).toBe("");
  });
  it("ignores a radius out of range", () => {
    applyTheme({ radius: 400 });
    expect(prop("--radius")).toBe("");
  });
});
