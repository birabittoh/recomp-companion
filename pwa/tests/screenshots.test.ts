import { expect, test } from "vitest";
import { screenshots } from "../tooling/brand";

test("the brand's install pictures, by their names", () => {
  expect(screenshots(["wide-1920x1200.webp", "narrow-map-1030x2175.jpg", "notes.txt", "narrow.png"], "/games/g")).toEqual([
    { src: "/games/g/screenshots/narrow-map-1030x2175.jpg", sizes: "1030x2175", type: "image/jpeg", form_factor: "narrow" },
    { src: "/games/g/screenshots/wide-1920x1200.webp", sizes: "1920x1200", type: "image/webp", form_factor: "wide" },
  ]);
});
