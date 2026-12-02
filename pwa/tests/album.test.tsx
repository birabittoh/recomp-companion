import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { effectAmount, imageLook, meets, shownFields } from "../src/album";
import { resolveTiles } from "../src/home";
import { localizeGame } from "../src/packstrings";
import type { AlbumEntry, AlbumPage, GameData } from "../src/types";
import { AlbumView } from "../src/views/album";

const photo = (key: string, fields: Record<string, number> = {}, o: Partial<AlbumEntry> = {}): AlbumEntry => ({
  key, taken_at: 1_700_000_000, fields: { quality: 0.5, rank: 1, fade: 0, ...fields }, ...o,
});
// A game whose pictures fade in: `fade` 1 is hidden under white, 0 shown as is.
const PAGE: AlbumPage = {
  id: "pics",
  type: "album",
  title: "Pictures",
  fields: [
    { id: "quality", format: "percent", show_when: { field: "fade", max: 0 } },
    { id: "rank", format: "label", labels: { "0": { name: "Best", icon: "e.png" }, "1": { name: "Good" } }, show_when: { field: "fade", max: 0 } },
  ],
  image: { effects: [{ field: "fade", kind: "veil", color: "#ffffff" }], transition_s: 15, save_when: { field: "fade", max: 0 }, pending_label: "Fading in" },
};
const data = (album?: AlbumEntry[], pages: AlbumPage[] = [PAGE]): GameData => ({
  pack: { id: "g", title: "Game", pages },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: album ? { album } : {},
});

afterEach(cleanup);

describe("album logic", () => {
  it("checks conditions on fields", () => {
    expect(meets(photo("a"), undefined)).toBe(true);
    expect(meets(photo("a", { fade: 0 }), { field: "fade", max: 0 })).toBe(true);
    expect(meets(photo("a", { fade: 0.2 }), { field: "fade", max: 0 })).toBe(false);
    expect(meets(photo("a"), { field: "missing", min: 0 })).toBe(false);
  });
  it("shows the page's fields the entry has, when their condition holds", () => {
    expect(shownFields(PAGE, photo("a")).map((f) => f.id)).toEqual(["quality", "rank"]);
    expect(shownFields(PAGE, photo("a", { fade: 0.5 }))).toEqual([]);
    expect(shownFields({ ...PAGE, fields: [{ id: "other" }] }, photo("a"))).toEqual([]);
  });
  it("turns fields into effects, clamped and optionally inverted", () => {
    const fx = { field: "fade", kind: "veil" as const };
    expect(effectAmount(fx, photo("a", { fade: 1.4 }))).toBe(1);
    expect(effectAmount(fx, photo("a", { fade: -2 }))).toBe(0);
    expect(effectAmount({ ...fx, invert: true }, photo("a", { fade: 0.25 }))).toBe(0.75);
    const look = imageLook({ ...PAGE, image: { effects: [fx, { field: "fade", kind: "desaturate" }, { field: "fade", kind: "blur" }] } }, photo("a", { fade: 0.5 }));
    expect(look.veil).toEqual({ color: "#ffffff", opacity: 0.5 });
    expect(look.filter).toBe("saturate(0.500) blur(4.00px)");
    expect(imageLook({ ...PAGE, image: undefined }, photo("a"))).toEqual({});
  });
  it("is a tile whenever the pack registers the page", () => {
    expect(resolveTiles("g", null, data()).find((t) => t.view === "pics")).toMatchObject({ title: "Pictures", href: "/games/g/pics" });
    expect(resolveTiles("g", null, data(undefined, [])).map((t) => t.view)).not.toContain("pics");
  });
  it("translates the page's text with the pack text", () => {
    const out = localizeGame(data([photo("a")]), { text: { Pictures: "Foto", Good: "Buono", "Fading in": "In arrivo" } });
    const p = out.pack!.pages![0] as AlbumPage;
    expect(p.title).toBe("Foto");
    expect(p.fields![1].labels!["1"].name).toBe("Buono");
    expect(p.image!.pending_label).toBe("In arrivo");
  });
});

describe("AlbumView", () => {
  const veilOf = (c: Element, i: number) => (c.querySelectorAll(".veil")[i] as HTMLElement).style.opacity;

  it("says so when the album is empty", () => {
    render(<AlbumView data={data([])} gameId="g" page={PAGE} />);
    expect(screen.getByText("No photos yet")).toBeTruthy();
  });

  it("draws each picture with the page's effect, in album order, and its fields once they may show", () => {
    const d = data([photo("a", { fade: 1 }, { image: "/a.jpg" }), photo("b", { fade: 0.4, quality: 0.876 }, { image: "/b.jpg" }), photo("c", {}, { image: "/c.jpg" })]);
    const { container } = render(<AlbumView data={d} gameId="g" page={PAGE} />);
    expect([0, 1, 2].map((i) => veilOf(container, i))).toEqual(["1", "0.4", "0"]);
    expect([...container.querySelectorAll(".print img")].map((i) => (i as HTMLImageElement).getAttribute("src"))).toEqual(["/a.jpg", "/b.jpg", "/c.jpg"]);
    expect([...container.querySelectorAll(".print")].map((e) => e.querySelector(".pct")?.textContent ?? null)).toEqual([null, null, "50%"]);
    expect(container.textContent).not.toContain("88%");
  });

  it("draws no effect the page does not declare", () => {
    const { container } = render(<AlbumView data={data([photo("a", { fade: 1 }, { image: "/a.jpg" })])} gameId="g" page={{ ...PAGE, image: undefined }} />);
    expect(container.querySelector(".veil")).toBeNull();
  });

  it("keeps the same elements when a field changes, so the CSS transition can run", () => {
    const first = render(<AlbumView data={data([photo("a", { fade: 0.8 }, { image: "/a.jpg" })])} gameId="g" page={PAGE} />);
    const veil = first.container.querySelector(".veil") as HTMLElement;
    first.rerender(<AlbumView data={data([photo("a", { fade: 0.5 }, { image: "/a.jpg" })])} gameId="g" page={PAGE} />);
    expect(first.container.querySelector(".veil")).toBe(veil);
    expect(veil.style.opacity).toBe("0.5");
  });

  it("shows a blank card with the page's caption until the picture arrives", () => {
    const { container } = render(<AlbumView data={data([photo("a", { fade: 1 })])} gameId="g" page={PAGE} />);
    expect(screen.getByText("Fading in")).toBeTruthy();
    expect(container.querySelector(".print img")).toBeNull();
    expect(container.querySelector(".blank")).toBeTruthy();
  });

  it("names label fields from the page, with their icon", () => {
    const d = data([photo("a", { rank: 0 }), photo("b", { rank: 7 })]);
    const { container } = render(<AlbumView data={d} gameId="g" page={PAGE} />);
    expect(screen.getByText("Best")).toBeTruthy();
    expect(container.querySelector(".grade img")?.getAttribute("src")).toBe("/packs/g/e.png");
    expect(container.textContent).toContain("7");
  });

  it("opens a lightbox with the effect, and offers saving only once the page allows it", () => {
    const d = data([photo("a", { fade: 0.5 }, { image: "/a.jpg" }), photo("b", {}, { image: "/b.jpg" })]);
    const { container } = render(<AlbumView data={d} gameId="g" page={PAGE} />);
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
