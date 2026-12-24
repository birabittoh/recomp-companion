import { useEffect } from "preact/hooks";
import { brand } from "../brand";
import { t } from "../i18n";
import { navigate } from "../router";
import type { GameSummary, User } from "../types";
import { Bar, PresencePill, Spinner, TopBar } from "../ui";
import { packUrl } from "../api";
import { isGuest } from "../guest";
import { InstallCard } from "./install";

export function Home({ user, games, multi, onSpoilers }: { user: User; games: GameSummary[] | null; multi: boolean; onSpoilers: (v: boolean) => void }) {
  useEffect(() => {
    if (games && brand.default_game_id && !multi) navigate(`/games/${encodeURIComponent(brand.default_game_id)}`, true);
  }, [games, multi]);

  if (isGuest(user)) return <GuestHome user={user} games={games} onSpoilers={onSpoilers} />;
  return (
    <main class="app">
      <TopBar title={brand.name} user={user} onSpoilers={onSpoilers} />
      {games === null ? (
        <Spinner />
      ) : games.length === 0 ? (
        <div class="card center" style={{ marginTop: "16px" }}>
          <h2>{t("No games yet")}</h2>
          <p class="muted">
            {t("Start your game, open its companion menu and scan the QR code or enter the pairing code below.")}
          </p>
          <a class="btn primary" href="/pair">{t("Enter a pairing code")}</a>
        </div>
      ) : (
        <>
          <InstallCard />
          <div class="stack">
            {games.map((g) => (
              <a class="card" href={`/games/${encodeURIComponent(g.game_id)}`} key={g.game_id}>
                <div class="row" style={{ flexWrap: "nowrap" }}>
                  {g.icon && <img class="game-icon" src={packUrl(g.game_id, g.icon)} alt="" />}
                  <div class="grow">
                    <h2 style={{ fontSize: "1.15rem" }}>{g.title}</h2>
                    <PresencePill online={g.online} playing={g.playing} last_seen={g.last_seen} />
                  </div>
                  <div class="big">{g.percent ?? 0}%</div>
                </div>
                <div style={{ margin: "12px 0 8px" }}><Bar value={g.percent ?? 0} max={100} /></div>
                <div class="muted small">
                  {t("{done}/{total} milestones", { done: g.milestones_done ?? 0, total: g.milestones_total ?? 0 })}
                  {g.achievements_total ? ` · ${t("{done}/{total} achievements", { done: g.achievements_done ?? 0, total: g.achievements_total })}` : ""}
                </div>
              </a>
            ))}
          </div>
          <div class="row" style={{ marginTop: "16px", justifyContent: "center" }}>
            <a class="btn" href="/pair">{t("Pair another device")}</a>
          </div>
        </>
      )}
    </main>
  );
}

function GuestHome({ user, games, onSpoilers }: { user: User; games: GameSummary[] | null; onSpoilers: (v: boolean) => void }) {
  return (
    <main class="app">
      <TopBar title={brand.name} user={user} onSpoilers={onSpoilers} />
      {games === null ? (
        <Spinner />
      ) : games.length === 0 ? (
        <div class="card empty" style={{ marginTop: "16px" }}>{t("Nothing to browse yet.")}</div>
      ) : (
        <div class="stack">
          {games.map((g) => (
            <a class="card row" style={{ flexWrap: "nowrap" }} href={`/games/${encodeURIComponent(g.game_id)}`} key={g.game_id}>
              {g.icon && <img class="game-icon" src={packUrl(g.game_id, g.icon)} alt="" />}
              <h2 class="grow" style={{ fontSize: "1.15rem" }}>{g.title}</h2>
            </a>
          ))}
        </div>
      )}
    </main>
  );
}
