import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { albumTitle, colourFilter, hasAlbum, scorePercent, starCount, veilOpacity } from "../src/album";
import { resolveTiles } from "../src/home";
import { localizeGame } from "../src/packstrings";
import type { AlbumEntry, GameData } from "../src/types";
import { AlbumView } from "../src/views/album";

const photo = (key: string, o: Partial<AlbumEntry> = {}): AlbumEntry => ({ key, score: 0.5, grade: 1, develop: 0, taken_at: 1_700_000_000, ...o });
const data = (album?: AlbumEntry[], pack: Partial<NonNullable<GameData["pack"]>> = {}): GameData => ({
  pack: { id: "g", title: "Game", ...pack },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: album ? { album } : {},
});

afterEach(cleanup);

describe("album logic", () => {
  it("clamps the veil and ties colour to development", () => {
    expect(veilOpacity({ develop: 1.4 })).toBe(1);
    expect(veilOpacity({ develop: -2 })).toBe(0);
    expect(veilOpacity({ develop: NaN })).toBe(0);
    expect(colourFilter({ develop: 1 })).toBe("saturate(0)");
    expect(colourFilter({ develop: 0 })).toBe("saturate(1)");
    expect(scorePercent(0.876)).toBe(88);
  });
  it("shows the stars of a grade, best first", () => {
    const a = [photo("a", { grade: 0 }), photo("b", { grade: 1 }), photo("c", { grade: 2 })];
    expect(a.map((e) => starCount(e.grade, undefined, a))).toEqual([3, 2, 1]);
    const grades = [0, 1, 2, 3].map((id) => ({ id, name: String(id) }));
    expect([0, 1, 2, 3].map((g) => starCount(g, grades, []))).toEqual([3, 3, 2, 1]);
    expect(starCount(9, undefined, [photo("z", { grade: 9 })])).toBe(1);
  });
  it("is available when the pack has an album or the state has photos", () => {
    expect(hasAlbum(data())).toBe(false);
    expect(hasAlbum(data([]))).toBe(false);
    expect(hasAlbum(data([photo("a")]))).toBe(true);
    expect(hasAlbum(data(undefined, { album: {} }))).toBe(true);
  });
  it("titles the view from the pack, else a generic name", () => {
    expect(albumTitle(data())).toBe("Album");
    expect(albumTitle(data(undefined, { album: { title: "Photo album" } }))).toBe("Photo album");
  });
  it("adds the tile by default and drops an explicit one without data", () => {
    const withTile = (d: GameData) => ({ ...d, pack: { ...d.pack!, home: { tiles: [{ view: "stats" }, { view: "album" }] } } });
    expect(resolveTiles("g", null, data([photo("a")])).map((t) => t.view)).toContain("album");
    expect(resolveTiles("g", null, data()).map((t) => t.view)).not.toContain("album");
    expect(resolveTiles("g", withTile(data()).pack!.home, data()).map((t) => t.view)).toEqual(["stats"]);
    const t = resolveTiles("g", withTile(data(undefined, { album: { title: "Photo album" } })).pack!.home, data(undefined, { album: { title: "Photo album" } }));
    expect(t.find((x) => x.view === "album")).toMatchObject({ title: "Photo album", href: "/games/g/album" });
  });
  it("translates the title and grade names with the pack text", () => {
    const d = data([photo("a")], { album: { title: "Photo album", grades: [{ id: 1, name: "Good" }] } });
    const out = localizeGame(d, { text: { "Photo album": "Album foto", Good: "Buono" } });
    expect(out.pack!.album).toEqual({ title: "Album foto", grades: [{ id: 1, name: "Buono" }] });
  });
});

describe("AlbumView", () => {
  const veilOf = (c: Element, i: number) => (c.querySelectorAll(".veil")[i] as HTMLElement).style.opacity;

  it("says so when the album is empty", () => {
    render(<AlbumView data={data([])} gameId="g" />);
    expect(screen.getByText("No photos yet")).toBeTruthy();
  });

  it("puts a veil of the development opacity over each photograph, in album order", () => {
    const d = data([photo("a", { develop: 1, image: "/a.jpg" }), photo("b", { develop: 0.4, image: "/b.jpg", score: 0.876 }), photo("c", { develop: 0, image: "/c.jpg" })]);
    const { container } = render(<AlbumView data={d} gameId="g" />);
    expect([0, 1, 2].map((i) => veilOf(container, i))).toEqual(["1", "0.4", "0"]);
    expect([...container.querySelectorAll(".print img")].map((i) => (i as HTMLImageElement).getAttribute("src"))).toEqual(["/a.jpg", "/b.jpg", "/c.jpg"]);
    expect((container.querySelectorAll(".print img")[1] as HTMLElement).style.filter).toBe("saturate(0.6)");
    expect(container.textContent).toContain("88%");
  });

  it("keeps the same elements when develop changes, so the CSS transition can run", () => {
    const first = render(<AlbumView data={data([photo("a", { develop: 0.8, image: "/a.jpg" })])} gameId="g" />);
    const veil = first.container.querySelector(".veil") as HTMLElement;
    first.rerender(<AlbumView data={data([photo("a", { develop: 0.5, image: "/a.jpg" })])} gameId="g" />);
    expect(first.container.querySelector(".veil")).toBe(veil);
    expect(veil.style.opacity).toBe("0.5");
  });

  it("shows white paper and a caption until the picture arrives", () => {
    const { container } = render(<AlbumView data={data([photo("a", { develop: 1 })])} gameId="g" />);
    expect(screen.getByText("Developing")).toBeTruthy();
    expect(container.querySelector(".print img")).toBeNull();
    expect(container.querySelector(".blank")).toBeTruthy();
  });

  it("names the grade from the pack, with its icon, else shows stars", () => {
    const d = data([photo("a", { grade: 0 }), photo("b", { grade: 2 })], { album: { grades: [{ id: 0, name: "Excellent", icon: "/packs/g/e.png" }] } });
    const { container } = render(<AlbumView data={d} gameId="g" />);
    expect(screen.getByText("Excellent")).toBeTruthy();
    expect(container.querySelector(".grade img")?.getAttribute("src")).toBe("/packs/g/e.png");
    expect(container.querySelector(".stars")?.getAttribute("aria-label")).toBe("1 of 3 stars");
  });

  it("opens a lightbox with the veil, and offers saving only once developed", () => {
    const d = data([photo("a", { develop: 0.5, image: "/a.jpg" }), photo("b", { develop: 0, image: "/b.jpg" })]);
    const { container } = render(<AlbumView data={d} gameId="g" />);
    const prints = container.querySelectorAll(".print");
    fireEvent.click(prints[0]);
    let box = screen.getByRole("dialog");
    expect((box.querySelector(".veil") as HTMLElement).style.opacity).toBe("0.5");
    expect(screen.queryByLabelText("Save image")).toBeNull();
    fireEvent.click(screen.getByLabelText("Close"));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(prints[1]);
    box = screen.getByRole("dialog");
    expect((box.querySelector(".veil") as HTMLElement).style.opacity).toBe("0");
    expect(screen.getByLabelText("Save image")).toBeTruthy();
  });
});
