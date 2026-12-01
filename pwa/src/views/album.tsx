import { useState } from "preact/hooks";
import { albumTitle, gradeOf, isDeveloped, scorePercent, starCount, useSnap, veilOpacity } from "../album";
import { formatDate } from "../format";
import { locale, t } from "../i18n";
import { albumFilename } from "../save";
import type { AlbumEntry, GameData } from "../types";
import { Lightbox } from "./lightbox";

const percent = (score: number): string => new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 0 }).format(scorePercent(score) / 100);

function Grade({ e, data }: { e: AlbumEntry; data: GameData }) {
  const grades = data.pack?.album?.grades;
  const g = gradeOf(grades, e.grade);
  if (g)
    return (
      <span class="grade">
        {g.icon && <img src={g.icon} alt="" width={18} height={18} draggable={false} />}
        <span>{g.name}</span>
      </span>
    );
  const n = starCount(e.grade, grades, data.state.album ?? []);
  return (
    <span class="grade stars" role="img" aria-label={t("{n} of 3 stars", { n })}>
      {[1, 2, 3].map((i) => (
        <span key={i} class={i <= n ? "on" : ""} aria-hidden="true">★</span>
      ))}
    </span>
  );
}

/** The picture under a white veil whose opacity is `develop`; the long linear transition makes a live update look like development. */
export function DevelopedImage({ e, alt = "", class: cls }: { e: AlbumEntry; alt?: string; class?: string }) {
  const snap = useSnap(veilOpacity(e));
  return (
    <span class={`dev${snap ? " snap" : ""}${cls ? ` ${cls}` : ""}`}>
      {e.image ? (
        <img src={e.image} alt={alt} draggable={false} referrerpolicy="no-referrer" />
      ) : (
        <span class="blank" />
      )}
      <span class="veil" style={{ opacity: veilOpacity(e) }} />
      {!e.image && <span class="developing">{t("Developing")}</span>}
    </span>
  );
}

export function AlbumView({ data, gameId }: { data: GameData; gameId: string }) {
  const album = data.state.album ?? [];
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = album.find((e) => e.key === openKey);
  if (album.length === 0) return <div class="empty">{t("No photos yet")}</div>;
  return (
    <div>
      <div class="album">
        {album.map((e, i) => (
          <button
            class="print"
            key={e.key}
            style={{ ["--tilt" as string]: `${[-0.7, 0.5, -0.3, 0.8][i % 4]}deg` }}
            aria-label={isDeveloped(e) ? `${albumTitle(data)} ${i + 1}, ${percent(e.score)}` : `${albumTitle(data)} ${i + 1}`}
            onClick={() => setOpenKey(e.key)}
          >
            <DevelopedImage e={e} />
            <span class="caption">
              {isDeveloped(e) && (
                <>
                  <span class="pct">{percent(e.score)}</span>
                  <Grade e={e} data={data} />
                </>
              )}
            </span>
          </button>
        ))}
      </div>
      {open && (
        <Lightbox
          url={open.image ?? ""}
          label={t("Photo")}
          caption={isDeveloped(open) ? percent(open.score) : undefined}
          tag={isDeveloped(open) ? <Grade e={open} data={data} /> : undefined}
          meta={open.taken_at ? formatDate(open.taken_at) : undefined}
          filename={albumFilename(gameId, open.key)}
          veil={open}
          // Saving writes the finished picture, so it waits until the photograph is developed.
          canSave={!!open.image && isDeveloped(open)}
          onClose={() => setOpenKey(null)}
        />
      )}
    </div>
  );
}
