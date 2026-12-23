import type { CSSProperties } from "preact";
import { packUrl } from "../api";
import { brand } from "../brand";
import { resolveTiles } from "../home";
import type { Tile } from "../home";
import { Icon } from "../icons";
import { currentLang, t } from "../i18n";
import { pageById } from "../pages";
import { pt } from "../packstrings";
import type { GameData, Page } from "../types";
import { extension } from "../ext";
import { KebabMenu, PresencePill } from "../ui";
import { milestoneViews } from "../catalogue";
import type { MilestoneView } from "../catalogue";
import { GOALS, hasNew } from "../seen";

const TILE_ICON: Record<string, Parameters<typeof Icon>[0]["name"]> = {
  overview: "home",
  timeline: "timeline",
  goals: "list",
  stats: "stats",
  trophies: "trophy",
  photos: "photo",
  map: "map",
  community: "community",
  settings: "settings",
};
/** A page tile without a pack icon shows one for its type. */
const PAGE_ICON: Record<Page["type"], Parameters<typeof Icon>[0]["name"]> = { roster: "star", album: "album", checklist: "list", items: "gem", custom: "grid" };

/** Whether a tile's place shows progress the player has not seen: the goal list (one category of it) or a page. */
function tileNew(tile: Tile, goals: MilestoneView[]): boolean {
  if (tile.view === GOALS) return hasNew(GOALS, tile.category ? goals.filter((m) => m.category === tile.category) : goals);
  return hasNew(tile.view, goals);
}

function TileLink({ tile, gameId, frames, type, fresh }: { tile: Tile; gameId: string; frames?: { light?: string; dark?: string }; type?: Page["type"]; fresh?: boolean }) {
  const frame = frames?.[tile.style];
  const style: CSSProperties | undefined = frame ? { ["--frame" as string]: `url("${packUrl(gameId, frame)}")` } : undefined;
  return (
    <a class="tile" href={tile.href}>
      <span class={`tile-frame ${tile.style}${frame ? " img" : ""}`} style={style}>
        {tile.icon ? (
          <img src={packUrl(gameId, tile.icon)} alt="" loading="lazy" draggable={false} />
        ) : (
          <Icon name={TILE_ICON[tile.view] ?? (type && PAGE_ICON[type]) ?? "gem"} />
        )}
        {fresh && <span class="new-dot" role="img" aria-label={t("New progress")} />}
      </span>
      <span class="tile-label">{tile.title}</span>
    </a>
  );
}

/** A whole address, so it is not mounted under this app's base and the browser loads it. */
export function TitlesLink({ url }: { url: string }) {
  return (
    <a class="home-games" href={new URL(url, location.origin).href}>
      <Icon name="titles" />
      <span>{t("Title list")}</span>
    </a>
  );
}

export function GameHome(props: {
  gameId: string;
  data: GameData;
  showBack: boolean;
  spoilers?: boolean;
  /** Set for a guest, who picks the release to browse. */
  onVariant?: (v: string) => void;
  /** Signed in with no game paired yet: the pack alone, no progress of their own. */
  unpaired?: boolean;
}) {
  const { gameId, data } = props;
  const pack = data.pack;
  const home = pack?.home ?? null;
  const logo = home?.logos?.[currentLang()] ?? home?.logo;
  const tiles = resolveTiles(gameId, home, data);
  const goals = milestoneViews(data.catalogue, data.state);
  // The extension is built in: the hook is there on every render or on none.
  const own = extension.useNewViews?.({ data, gameId }) ?? [];
  const pres = data.presence;
  const bg = home?.background ? packUrl(gameId, home.background) : null;

  return (
    <div class="home">
      <div class="home-bg" style={bg ? { backgroundImage: `url("${bg}")` } : undefined} data-has-image={bg ? "1" : "0"} />
      <header class="home-top">
        {brand.titles_url ? (
          <TitlesLink url={brand.titles_url} />
        ) : props.showBack ? (
          <a class="home-games" href="/" aria-label={t("All games")}>
            <Icon name="grid" />
            <span>{t("Games")}</span>
          </a>
        ) : (
          <span class="grow" />
        )}
        <span class="grow" />
        <KebabMenu
          items={[
            { label: t("Settings"), href: "/settings" },
          ]}
        />
      </header>

      <div class="home-logo">
        {logo ? (
          <img src={packUrl(gameId, logo)} alt={pack?.title ?? gameId} draggable={false} />
        ) : (
          <h1>{pack?.title ?? data.summary?.title ?? gameId}</h1>
        )}
        {pres && (
          <PresencePill online={pres.online} playing={pres.playing} last_seen={pres.last_seen} label={data.state.session?.label} />
        )}
        {props.onVariant && (pack?.variants?.length ?? 0) > 1 && (
          <div class="home-variant" role="group" aria-label={t("Game version")}>
            {pack!.variants!.map((v) => (
              <button key={v.id} aria-pressed={data.variant === v.id} onClick={() => data.variant !== v.id && props.onVariant!(v.id)}>{pt(v.label)}</button>
            ))}
          </div>
        )}
        {props.unpaired && data.guest && (
          <p class="home-unpaired">
            {t("No game paired yet.")} <a href="/pair">{t("Enter a pairing code")}</a>
          </p>
        )}
      </div>

      <nav class="tiles" aria-label={t("Sections")}>
        {tiles.map((t, i) => (
          <TileLink key={`${t.view}${i}`} tile={t} gameId={gameId} frames={home?.tile_frame} type={pageById(data, t.view)?.type} fresh={tileNew(t, goals) || own.includes(t.view)} />
        ))}
      </nav>
      {extension.home && <extension.home data={data} gameId={gameId} spoilers={!!props.spoilers} />}
    </div>
  );
}
