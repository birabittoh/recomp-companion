import { beforeEach, expect, test } from "vitest";
import { localBlobs, setLocalBlobs, withLocal } from "../src/local";
import { flagReader } from "../src/flags";
import type { GameData } from "../src/types";

const data: GameData = {
  guest: true,
  pack: { id: "g", title: "G", flags_read: { blob: "save", at: 2, bytes: 1, first: 8 } },
  catalogue: {
    categories: [],
    achievements: [],
    milestones: [
      { id: "a", title: "A", secret: true, read: { blob: "save", at: 0, bits: 1 } },
      { id: "b", title: "B", secret: true, total: 9, read: { blob: "save", at: 1 } },
    ],
    stats: [{ id: "s", title: "S", read: { blob: "save", at: 1, scale: 2 } }],
  },
  state: {},
};

beforeEach(() => localStorage.clear());

test("a save opened in the browser gives progress, stats and flags", () => {
  const d = withLocal(data, { save: new Uint8Array([1, 4, 0b10]) }, false);
  expect(d.local).toBe(true);
  expect(d.state.milestones).toEqual({ a: { done: true, progress: 0 }, b: { done: false, progress: 4 } });
  expect(d.state.stats).toEqual({ s: 8 });
  expect([8, 9].map(flagReader(d.state.flags))).toEqual([false, true]);
  expect(d.catalogue.milestones.map((m) => m.title)).toEqual(["A", "Secret"]);
  expect(withLocal(data, { save: new Uint8Array(3) }, true).catalogue.milestones[1].title).toBe("B");
  expect(d.summary?.percent).toBe(50);
});

test("opened blobs are kept per game until closed", () => {
  setLocalBlobs("g", { save: new Uint8Array([1, 2, 255]) });
  expect([...localBlobs("g")!.save]).toEqual([1, 2, 255]);
  expect(JSON.parse(localStorage.getItem("rcomp:local:g")!)).toEqual({ save: "AQL/" });
  expect(localBlobs("other")).toBeNull();
  setLocalBlobs("g", null);
  expect(localStorage.getItem("rcomp:local:g")).toBeNull();
});
