import { useEffect } from "preact/hooks";
import { brand } from "../brand";
import { formatDate } from "../format";
import { navigate } from "../router";
import type { GameSummary, User } from "../types";
import { Bar, Spinner, TopBar } from "../ui";
import { packUrl } from "../api";

export function Home({ user, games, multi }: { user: User; games: GameSummary[] | null; multi: boolean }) {
  useEffect(() => {
    if (games && brand.default_game_id && !multi) navigate(`/games/${encodeURIComponent(brand.default_game_id)}`, true);
  }, [games, multi]);

  return (
    <main class="app">
      <TopBar title={brand.name} user={user} />
      {games === null ? (
        <Spinner />
      ) : games.length === 0 ? (
        <div class="card center" style={{ marginTop: "16px" }}>
          <h2>No games yet</h2>
          <p class="muted">
            Start your game, open its companion menu and scan the QR code or enter the pairing code below.
          </p>
          <a class="btn primary" href="/pair">Enter a pairing code</a>
        </div>
      ) : (
        <>
          <div class="stack">
            {games.map((g) => (
              <a class="card" href={`/games/${encodeURIComponent(g.game_id)}`} key={g.game_id}>
                <div class="row" style={{ flexWrap: "nowrap" }}>
                  {g.icon && <img class="game-icon" src={packUrl(g.game_id, g.icon)} alt="" />}
                  <div class="grow">
                    <h2 style={{ fontSize: "1.15rem" }}>{g.title}</h2>
                    <div class="muted small">
                      {g.last_seen ? `Last seen ${formatDate(g.last_seen)}` : "Not synced yet"}
                    </div>
                  </div>
                  <div class="big">{g.percent ?? 0}%</div>
                </div>
                <div style={{ margin: "12px 0 8px" }}><Bar value={g.percent ?? 0} max={100} /></div>
                <div class="muted small">
                  {g.milestones_done ?? 0}/{g.milestones_total ?? 0} milestones
                  {g.achievements_total ? ` · ${g.achievements_done ?? 0}/${g.achievements_total} achievements` : ""}
                </div>
              </a>
            ))}
          </div>
          <div class="row" style={{ marginTop: "16px", justifyContent: "center" }}>
            <a class="btn" href="/pair">Pair another device</a>
          </div>
        </>
      )}
    </main>
  );
}
