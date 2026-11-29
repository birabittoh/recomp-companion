import type { CSSProperties } from "preact";
import { api, packUrl } from "../api";
import { resolveTiles } from "../home";
import type { Tile } from "../home";
import { Icon } from "../icons";
import type { GameData } from "../types";
import { KebabMenu, PresencePill } from "../ui";

const TILE_ICON: Record<string, Parameters<typeof Icon>[0]["name"]> = {
  overview: "home",
  timeline: "timeline",
  goals: "list",
  stats: "stats",
  trophies: "trophy",
  photos: "photo",
  map: "map",
  community: "community",
  party: "party",
  settings: "settings",
};

function TileLink({ tile, gameId, frames }: { tile: Tile; gameId: string; frames?: { light?: string; dark?: string } }) {
  const frame = frames?.[tile.style];
  const style: CSSProperties | undefined = frame ? { ["--frame" as string]: `url("${packUrl(gameId, frame)}")` } : undefined;
  return (
    <a class="tile" href={tile.href}>
      <span class={`tile-frame ${tile.style}${frame ? " img" : ""}`} style={style}>
        {tile.icon ? (
          <img src={packUrl(gameId, tile.icon)} alt="" loading="lazy" draggable={false} />
        ) : (
          <Icon name={TILE_ICON[tile.view] ?? "gem"} />
        )}
      </span>
      <span class="tile-label">{tile.title}</span>
    </a>
  );
}

export function GameHome(props: {
  gameId: string;
  data: GameData;
  showBack: boolean;
  onLogout: () => void;
}) {
  const { gameId, data } = props;
  const pack = data.pack;
  const home = pack?.home ?? null;
  const tiles = resolveTiles(gameId, home, data);
  const pres = data.presence;
  const bg = home?.background ? packUrl(gameId, home.background) : null;
  const logout = async () => {
    try {
      await api.logout();
    } finally {
      props.onLogout();
    }
  };

  return (
    <div class="home">
      <div class="home-bg" style={bg ? { backgroundImage: `url("${bg}")` } : undefined} data-has-image={bg ? "1" : "0"} />
      <header class="home-top">
        {props.showBack ? (
          <a class="home-games" href="/" aria-label="All games">
            <Icon name="grid" />
            <span>Games</span>
          </a>
        ) : (
          <span class="grow" />
        )}
        <span class="grow" />
        <KebabMenu
          items={[
            { label: "Settings", href: "/settings" },
            { label: "Devices", href: "/settings#devices" },
            { label: "Log out", onClick: logout },
          ]}
        />
      </header>

      <div class="home-logo">
        {home?.logo ? (
          <img src={packUrl(gameId, home.logo)} alt={pack?.title ?? gameId} draggable={false} />
        ) : (
          <h1>{pack?.title ?? data.summary?.title ?? gameId}</h1>
        )}
        {pres && (
          <PresencePill online={pres.online} playing={pres.playing} last_seen={pres.last_seen} label={data.state.session?.label} />
        )}
      </div>

      <nav class="tiles" aria-label="Sections">
        {tiles.map((t, i) => (
          <TileLink key={`${t.view}${i}`} tile={t} gameId={gameId} frames={home?.tile_frame} />
        ))}
      </nav>
    </div>
  );
}
