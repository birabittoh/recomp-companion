import { afterEach, describe, expect, test } from "vitest";
import { localizeGame, pt, ptEntry, setPackStrings, tileTitle } from "../src/packstrings";
import type { PackStrings } from "../src/packstrings";
import type { GameData } from "../src/types";

const data = (): GameData => ({
  pack: {
    id: "g",
    title: "Game",
    labels: { areas: { forte: "Forte Village" } },
    home: { tiles: [{ view: "goals", title: "Story", params: { category: "story" } }, { view: "map" }] },
    maps: [
      { id: "w", title: "World", group: "Overworld", image: "w.webp", width: 1, height: 1, markers: [{ x: 1, y: 2, title: "Old Chest", detail: "Holds a key" }] },
    ],
  },
  catalogue: {
    labels: { areas: { forte: "Forte Village" } },
    categories: [{ id: "story", title: "Story" }],
    milestones: [
      { id: "m1", title: "First step", description: "Leave town", category: "story" },
      { id: "m2", title: "Secret", secret: true },
      { id: "m3", title: "Only English" },
    ],
    stats: [{ id: "s1", title: "Play time", unit: "seconds", breakdown: { labels: "areas", groups: { first: "First play" } } }],
    achievements: [{ id: "a1", title: "Prelude", description: "Start" }],
  },
  state: {},
});

const it: PackStrings = {
  catalogue: {
    milestones: { m1: { title: "Primo passo" }, m2: { title: "Rivelato!" } },
    stats: { s1: { title: "Tempo di gioco" } },
    achievements: { a1: { title: "Preludio", description: "Inizio" } },
    categories: { story: "Storia" },
    tiles: { map: "Mappa del mondo", "goals:story": "La storia" },
    maps: { w: "Mondo" },
    groups: { Overworld: "Superficie" },
  },
  text: { "Old Chest": "Vecchio forziere", "Holds a key": "Contiene una chiave", "Forte Village": "Villaggio Forte", "First play": "Prima partita" },
};

describe("localizeGame", () => {
  test("null strings return the data untouched", () => {
    const d = data();
    expect(localizeGame(d, null)).toBe(d);
  });

  test("translates by id and falls back to English per field", () => {
    const c = localizeGame(data(), it).catalogue;
    expect(c.categories[0].title).toBe("Storia");
    expect(c.milestones[0]).toMatchObject({ title: "Primo passo", description: "Leave town" });
    expect(c.milestones[2]).toMatchObject({ title: "Only English" });
    expect(c.stats[0].title).toBe("Tempo di gioco");
    expect(c.achievements[0]).toMatchObject({ title: "Preludio", description: "Inizio" });
  });

  test("a redacted secret keeps its stub", () => {
    expect(localizeGame(data(), it).catalogue.milestones[1].title).toBe("Secret");
  });

  test("maps, groups, markers, tiles, labels and breakdown groups", () => {
    const d = localizeGame(data(), it);
    const m = d.pack!.maps![0];
    expect(m).toMatchObject({ title: "Mondo", group: "Superficie" });
    expect(m.markers![0]).toMatchObject({ title: "Vecchio forziere", detail: "Contiene una chiave" });
    expect(d.pack!.home!.tiles![0].title).toBe("La storia");
    expect(d.pack!.home!.tiles![1].title).toBe("Mappa del mondo");
    expect(d.catalogue.labels!.areas.forte).toBe("Villaggio Forte");
    expect(d.catalogue.stats[0].breakdown!.groups!.first).toBe("Prima partita");
  });

  test("a partial strings file changes nothing it does not name", () => {
    const d = localizeGame(data(), { text: { Nope: "x" } });
    expect(d.catalogue.milestones[0].title).toBe("First step");
    expect(d.pack!.maps![0].title).toBe("World");
    expect(d.pack!.home!.tiles![0].title).toBe("Story");
  });

  test("inherited object keys are not translations", () => {
    const d = data();
    d.catalogue.milestones[0].id = "constructor";
    expect(localizeGame(d, it).catalogue.milestones[0].title).toBe("First step");
  });
});

describe("lookups", () => {
  afterEach(() => setPackStrings(null));

  test("pt looks up the exact English text and falls back to it", () => {
    setPackStrings(it);
    expect(pt("Old Chest")).toBe("Vecchio forziere");
    expect(pt("old chest")).toBe("old chest");
    expect(pt("toString")).toBe("toString");
    expect(pt(undefined)).toBeUndefined();
    setPackStrings(null);
    expect(pt("Old Chest")).toBe("Old Chest");
  });

  test("ptEntry and tileTitle", () => {
    expect(ptEntry("milestones", "m1", "title", "First step", it)).toBe("Primo passo");
    expect(ptEntry("milestones", "m1", "description", "Leave town", it)).toBe("Leave town");
    expect(ptEntry("milestones", "zzz", "title", "Z", it)).toBe("Z");
    expect(tileTitle("goals", "story", it)).toBe("La storia");
    expect(tileTitle("goals", "other", it)).toBeUndefined();
    expect(tileTitle("map", undefined, it)).toBe("Mappa del mondo");
  });
});
