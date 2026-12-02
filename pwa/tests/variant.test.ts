import { describe, expect, it } from "vitest";
import { applyVariant, effectiveVariant } from "../src/variant";
import type { GameData, ItemsPage } from "../src/types";

const data = (variant: string | null, def: string | null = null): GameData => ({
  variant,
  pack: {
    id: "g", title: "G", default_variant: def,
    maps: [
      { id: "m", image: "a", width: 1, height: 1, variants: ["360"], markers: [{ x: 1, y: 1 }, { x: 2, y: 2, variants: ["ps3"] }] },
      { id: "m", image: "b", width: 1, height: 1, variants: ["ps3"] },
    ],
  },
  catalogue: {
    categories: [],
    milestones: [{ id: "a" }, { id: "b", variants: ["ps3"] }, { id: "c", variants: ["360"] }],
    stats: [{ id: "s", title: "S", variants: ["ps3"] }],
    achievements: [],
  },
  state: {},
});

describe("applyVariant", () => {
  it("keeps entries without variants and matching ones", () => {
    const d = applyVariant(data("ps3"));
    expect(d.catalogue.milestones.map((m) => m.id)).toEqual(["a", "b"]);
    expect(d.catalogue.stats).toHaveLength(1);
    expect(d.pack!.maps!.map((m) => m.image)).toEqual(["b"]);
  });
  it("takes the owners of the variant", () => {
    const d = data("ps3");
    d.pack!.pages = [{ id: "gear", type: "items", groups: [], entries: [{ id: "1", title: "R", group: "g", owners: ["A"], variant_owners: { ps3: ["A", "B"] } }] }];
    const owners = (x: typeof d) => (applyVariant(x).pack!.pages![0] as ItemsPage).entries[0].owners;
    expect(owners(d)).toEqual(["A", "B"]);
    d.variant = "360";
    expect(owners(d)).toEqual(["A"]);
  });
  it("filters inline markers", () => {
    expect(applyVariant(data("360")).pack!.maps![0].markers).toHaveLength(1);
  });
  it("unknown variant hides restricted entries unless the pack has a default", () => {
    expect(applyVariant(data(null)).catalogue.milestones.map((m) => m.id)).toEqual(["a"]);
    expect(applyVariant(data(null)).pack!.maps).toEqual([]);
    expect(effectiveVariant(data(null, "360"))).toBe("360");
    expect(applyVariant(data(null, "360")).pack!.maps!.map((m) => m.image)).toEqual(["a"]);
  });
  it("is idempotent", () => {
    const once = applyVariant(data("ps3"));
    expect(applyVariant(once)).toEqual(once);
  });
});
