import { test } from "node:test";
import assert from "node:assert/strict";
import { validatePack } from "../src/packs.js";

test("a map's model may have billboards, parts, and parts for a stretch of the timeline", () => {
  const errs = (model: object, marker: object = {}) =>
    validatePack({
      schema: 1, id: "p", title: "P",
      maps: [{ id: "a", title: "A", image: "a.png", transform: { sx: 1, ox: 0, sz: 1, oz: 0 }, markers: [{ x: 1, y: 1, ...marker }],
        model: { src: "a.bin", tiles: "a.webp", tile: 8, layers: 1, box: [0, 0, 1, 1], count: [3, 3, 0], ...model } }],
    }, "p").errors;
  for (const count of [[3, 3, 0], [3, 3, 0, 1], [3, 3, 0, 0, 2]]) assert.deepEqual(errs({ count }), []);
  assert.equal(errs({ count: [3, 3] }).length, 1);
  assert.deepEqual(errs({ count: [3, 3, 0, 0, 2], during: { "2": [[0, 4], [7, 9]] } }, { part: 2 }), []);
  for (const during of [{ "3": [[0, 4]] }, { "1": [[4, 0]] }, { "1": [] }]) assert.equal(errs({ count: [3, 3, 0, 0, 2], during }).length, 1);
  assert.equal(errs({}, { part: 0 }).length, 1);
});
