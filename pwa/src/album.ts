import { useEffect, useRef } from "preact/hooks";
import { t } from "./i18n";
import { tileTitle } from "./packstrings";
import type { AlbumEntry, AlbumGrade, GameData } from "./types";

/** The tile and view exist when the pack describes an album or the game reported photographs. */
export const hasAlbum = (data: GameData): boolean => !!data.pack?.album || (data.state.album?.length ?? 0) > 0;

/** Pack title, else a plain "Album". */
export const albumTitle = (data: GameData): string => tileTitle("album") ?? data.pack?.album?.title ?? t("Album");

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** Opacity of the white veil over a photograph: 1 hides it, 0 shows it as it is. */
export const veilOpacity = (e: Pick<AlbumEntry, "develop">): number => clamp01(e.develop);

/** Colour fades in with the development: grey while white, full colour once developed. */
export const colourFilter = (e: Pick<AlbumEntry, "develop">): string => `saturate(${+(1 - veilOpacity(e)).toFixed(3)})`;

export const isDeveloped = (e: Pick<AlbumEntry, "develop">): boolean => veilOpacity(e) === 0;

/** Score 0..1 as a whole percent. */
export const scorePercent = (score: number): number => Math.round(clamp01(score) * 100);

/** The pack's grade tier for an id, if it names one. */
export const gradeOf = (grades: AlbumGrade[] | undefined, id: number): AlbumGrade | undefined => grades?.find((g) => g.id === id);

/**
 * One to three stars for a grade when the pack names no tier. Grade 0 is the best; the tiers are
 * the pack's grade ids, else every grade up to the highest one in the album, at least three.
 */
export function starCount(grade: number, grades: AlbumGrade[] | undefined, album: AlbumEntry[]): number {
  const ids = grades?.length ? grades.map((g) => g.id).sort((a, b) => a - b) : [];
  const rank = ids.length ? Math.max(0, ids.indexOf(grade) < 0 ? ids.filter((i) => i < grade).length : ids.indexOf(grade)) : grade;
  const tiers = ids.length || Math.max(3, ...album.map((e) => e.grade + 1));
  return Math.max(1, Math.min(3, 3 - Math.floor((Math.max(0, rank) * 3) / tiers)));
}

/**
 * True when `develop` should be drawn at once rather than eased: on the first draw and on any
 * jump bigger than live development makes between polls (a cached value replaced, another save).
 */
export function useSnap(develop: number): boolean {
  const prev = useRef<number | null>(null);
  const snap = prev.current === null || Math.abs(develop - prev.current) > 0.1;
  useEffect(() => {
    prev.current = develop;
  });
  return snap;
}
