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
      if (m.id === "a") shade([{ path: "M0 0h9v9z", color: "#123456" }]);
    }, [shade]);
    return null;
  };
  const data = { pack: { id: "g", title: "G", maps: [map("a", "b"), map("b", "a")] }, catalogue: { categories: [], milestones: [], stats: [], achievements: [] }, state: {} };
  const { container } = render(<MapsTab data={data} gameId="g" params={new URLSearchParams("map=a&focus=7")} spoilers online />);
  await waitFor(() => expect(container.querySelector(".map-areas path")?.getAttribute("fill")).toBe("#123456"));
  fireEvent.click(screen.getByRole("button", { name: "to b" }));
  fireEvent.click(screen.getByRole("button", { name: "Go to b" }));
  await waitFor(() => expect(seen).toEqual([["a", "7"], ["b", null]]));
  expect(container.querySelector(".map-areas")).toBeNull();
});
