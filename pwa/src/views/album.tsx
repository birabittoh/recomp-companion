import type { CSSProperties } from "preact";
import { useState } from "preact/hooks";
import { packUrl } from "../api";
import { imageLook, lookKey, meets, shownFields, useSnap } from "../album";
import { formatDate } from "../format";
import { locale, t } from "../i18n";
import { pageTitle } from "../pages";
import { pt } from "../packstrings";
import { albumFilename } from "../save";
import type { AlbumEntry, AlbumField, AlbumPage, GameData } from "../types";
import { Lightbox } from "./lightbox";

/** One field as the page formats it: a percent, a named label with its icon, or a number. */
function FieldValue({ f, v, gameId }: { f: AlbumField; v: number; gameId: string }) {
  if (f.format === "label") {
    const l = f.labels?.[String(v)];
    if (l)
      return (
        <span class="grade">
          {l.icon && <img src={packUrl(gameId, l.icon)} alt="" width={18} height={18} draggable={false} />}
          <span>{pt(l.name)}</span>
        </span>
      );
  }
  const text =
    f.format === "percent"
      ? new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 0 }).format(v)
      : new Intl.NumberFormat(locale(), { maximumFractionDigits: 2 }).format(v);
  return <span class="pct">{f.label && f.format !== "percent" ? `${pt(f.label)} ${text}` : text}</span>;
}

function Fields({ page, e, gameId }: { page: AlbumPage; e: AlbumEntry; gameId: string }) {
  return (
    <>
      {shownFields(page, e).map((f) => (
        <FieldValue key={f.id} f={f} v={e.fields[f.id]} gameId={gameId} />
      ))}
    </>
  );
}

/** Spoken summary of the shown fields. */
const fieldsText = (page: AlbumPage, e: AlbumEntry): string =>
  shownFields(page, e)
    .map((f) => {
      const v = e.fields[f.id];
      const name = f.format === "label" ? pt(f.labels?.[String(v)]?.name) : undefined;
      const val = name ?? (f.format === "percent" ? new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 0 }).format(v) : String(v));
      return f.label ? `${pt(f.label)} ${val}` : val;
    })
    .join(", ");

/** The picture drawn with the page's effects; a long transition makes a live change look gradual. */
export function AlbumImage({ page, e, alt = "", class: cls, onClick }: { page: AlbumPage; e: AlbumEntry; alt?: string; class?: string; onClick?: (ev: MouseEvent) => void }) {
  const look = imageLook(page, e);
  const snap = useSnap(lookKey(page, e));
  const style: CSSProperties = { ["--fx-s" as string]: `${page.image?.transition_s ?? 0}s` };
  return (
    <span class={`dev${snap ? " snap" : ""}${cls ? ` ${cls}` : ""}`} style={style} onClick={onClick}>
      {e.image ? (
        <img src={e.image} alt={alt} draggable={false} referrerpolicy="no-referrer" style={look.filter ? { filter: look.filter } : undefined} />
      ) : (
        <span class="blank" />
      )}
      {look.veil && <span class="veil" style={{ background: look.veil.color, opacity: look.veil.opacity }} />}
      {!e.image && <span class="developing">{pt(page.image?.pending_label) ?? t("No picture yet")}</span>}
    </span>
  );
}

export function AlbumView({ data, gameId, page }: { data: GameData; gameId: string; page: AlbumPage }) {
  const album = data.state.album ?? [];
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = album.find((e) => e.key === openKey);
  if (album.length === 0) return <div class="empty">{t("No photos yet")}</div>;
  const title = pageTitle(page);
  return (
    <div>
      <div class="album">
        {album.map((e, i) => {
          const said = fieldsText(page, e);
          return (
            <button
              class="print"
              key={e.key}
              style={{ ["--tilt" as string]: `${[-0.7, 0.5, -0.3, 0.8][i % 4]}deg` }}
              aria-label={said ? `${title} ${i + 1}, ${said}` : `${title} ${i + 1}`}
              onClick={() => setOpenKey(e.key)}
            >
              <AlbumImage page={page} e={e} />
              <span class="caption">
                <Fields page={page} e={e} gameId={gameId} />
              </span>
            </button>
          );
        })}
      </div>
      {open && (
        <Lightbox
          url={open.image ?? ""}
          label={t("Photo")}
          caption={fieldsText(page, open) || undefined}
          meta={open.taken_at ? formatDate(open.taken_at) : undefined}
          filename={albumFilename(gameId, open.key)}
          stage={<AlbumImage page={page} e={open} class="lb" alt={fieldsText(page, open)} onClick={(ev) => ev.stopPropagation()} />}
          // Saving writes the picture as stored, so a page can hold it back until the effects are done.
          canSave={!!open.image && meets(open, page.image?.save_when)}
          onClose={() => setOpenKey(null)}
        />
      )}
    </div>
  );
}
