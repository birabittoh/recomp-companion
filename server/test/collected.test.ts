import { test } from "node:test";
import assert from "node:assert/strict";
import { collected } from "../src/collected.js";
import { summarize, emptyState } from "../src/state.js";
import type { Page } from "../src/pages.js";

const pages = [
  { id: "equipment", type: "items", title: "Equipment", groups: [], collection: { title: "Found" }, entries: [{ id: "1", title: "A", group: "g" }, { id: "2", title: "B", group: "g" }, { id: "3", title: "C", group: "g" }] },
  {
    id: "sessions", type: "checklist", title: "Sessions", collection: { title: "Rewards" },
    entries: [{ id: "s1", title: "S", rewards: [
      { flag: 10, tier: 1, items: [] },
      { flag: 11, tier: 2, items: [], milestone: "score_piece_01" },
      { flag: 12, tier: 3, items: [], link: { page: "equipment", id: "2" } },
    ] }],
  },
] as unknown as Page[];

test("collected counts items and unlinked rewards once", () => {
  const s = emptyState();
  s.inventory = { items: { "1": 2 }, worn: { a: ["3", "0"] }, t: 1 };
  s.inventory_seen = { "2": 1 };
  // Flag 10 set: first bit of the byte at flag 10.
  s.flags = { first: 8, bits: Buffer.from([0b100]).toString("base64"), t: 1 };
  assert.deepEqual(collected(pages, s), { done: 4, total: 4 });
  const sum = summarize({ categories: [], milestones: [], stats: [], achievements: [] } as never, s, collected(pages, s));
  assert.equal(sum.percent, 100);
  assert.equal(sum.collected_total, 4);
});

test("nothing reported counts as not done", () => {
  assert.deepEqual(collected(pages, emptyState()), { done: 0, total: 4 });
});
