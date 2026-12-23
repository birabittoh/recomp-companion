import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { useEffect } from "preact/hooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { extension } from "../src/ext";
import type { MapInfoProps } from "../src/ext";
import { MapsTab } from "../src/views/maps";

const map = (id: string, dest: string) => ({ id, title: id, image: `${id}.png`, width: 400, height: 400, markers: [{ x: 9, y: 9, kind: "passage", title: `to ${dest}`, dest }] });

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
});
afterEach(() => {
  cleanup();
  delete extension.mapInfo;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("colours the areas an extension gives for the open map only", async () => {
  const seen: [string, string | null][] = [];
  extension.mapInfo = ({ map: m, focus, shade }: MapInfoProps) => {
    useEffect(() => {
      seen.push([m.id, focus]);
      if (m.id === "a") shade([{ path: "M0 0h9v9z", color: "#123456" }, { path: "M4 5h0", color: "#abcdef", line: 8 }]);
    }, [shade]);
    return null;
  };
  const data = { pack: { id: "g", title: "G", maps: [map("a", "b"), map("b", "a")] }, catalogue: { categories: [], milestones: [], stats: [], achievements: [] }, state: {} };
  const { container } = render(<MapsTab data={data} gameId="g" params={new URLSearchParams("map=a&focus=7")} spoilers online />);
  await waitFor(() => expect(container.querySelector(".map-areas path")?.getAttribute("fill")).toBe("#123456"));
  const dot = container.querySelector<SVGPathElement>(".map-areas path.line")!;
  expect([dot.getAttribute("stroke"), dot.getAttribute("fill"), dot.style.getPropertyValue("--px")]).toEqual(["#abcdef", null, "8px"]);
  fireEvent.click(screen.getByRole("button", { name: "to b" }));
  fireEvent.click(screen.getByRole("button", { name: "Go to b" }));
  await waitFor(() => expect(seen).toEqual([["a", "7"], ["b", null]]));
  expect(container.querySelector(".map-areas")).toBeNull();
});

it("colours the world overview for the map that stands for it", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    width: 100, height: 80, links: [], maps: [{ id: "a", thumb: "t.png", x: 0, y: 0, w: 50, h: 50, k: 0.1, ox: 0, oy: 0 }],
  }))));
  const seen: [string, string | null][] = [];
  extension.mapInfo = ({ map: m, focus, shade }: MapInfoProps) => {
    useEffect(() => {
      seen.push([m.id, focus]);
      if (m.id === "sea") shade([{ path: "M0 0h9v9z", color: "#123456" }]);
    }, [shade]);
    return null;
  };
  const sea = { ...map("sea", "a"), world: { k: 0.5, ox: 3, oy: 4 } };
  const data = { pack: { id: "g", title: "G", overview: ["world.json"], maps: [sea, map("a", "b")] }, catalogue: { categories: [], milestones: [], stats: [], achievements: [] }, state: {} };
  const { container } = render(<MapsTab data={data} gameId="g" params={new URLSearchParams("map=sea&focus=7")} spoilers online />);
  await waitFor(() => expect(container.querySelector(".overview .map-areas path")?.getAttribute("fill")).toBe("#123456"));
  expect(container.querySelector(".map-areas")!.getAttribute("viewBox")).toBe("0 0 100 80");
  expect(seen.at(-1)).toEqual(["sea", "7"]);
  fireEvent.click(screen.getByRole("button", { name: "a" }));
  await waitFor(() => expect(seen.at(-1)).toEqual(["a", null]));
  expect(container.querySelector(".map-areas")).toBeNull();
});
