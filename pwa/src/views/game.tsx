import { useCallback, useEffect, useState } from "preact/hooks";
import { ApiError, api, isNetworkError, packUrl } from "../api";
import { cacheGet, cacheSet } from "../cache";
import { Icon } from "../icons";
import { applyTheme } from "../theme";
import type { GameData, User } from "../types";
import { ErrorBanner, Spinner, StaleBanner, TopBar } from "../ui";
import { AchievementsTab } from "./achievements";
import { MapsTab } from "./maps";
import { MilestonesTab } from "./milestones";
import { Overview } from "./overview";
import { ShotsTab } from "./shots";
import { StatsTab } from "./stats";

export const TABS = [
  { id: "overview", label: "Overview", icon: "home" },
  { id: "milestones", label: "Goals", icon: "list" },
  { id: "stats", label: "Stats", icon: "stats" },
  { id: "achievements", label: "Trophies", icon: "trophy" },
  { id: "maps", label: "Maps", icon: "map" },
  { id: "shots", label: "Photos", icon: "photo" },
] as const;

const REFRESH_MS = 30_000;

interface Props {
  gameId: string;
  tab?: string;
  params: URLSearchParams;
  user: User;
  onSpoilers: (v: boolean) => void;
  showBack: boolean;
  onUnauthorized: () => void;
}

export function GameView({ gameId, tab, params, user, showBack, onUnauthorized, onSpoilers }: Props) {
  const spoilers = !!user.settings?.spoilers;
  const key = `game:${gameId}:${spoilers ? "s" : "n"}`;
  const [data, setData] = useState<GameData | null>(() => cacheGet<GameData>(key)?.data ?? null);
  const [at, setAt] = useState<number>(() => cacheGet<GameData>(key)?.at ?? 0);
  const [stale, setStale] = useState(false);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const d = await api.game(gameId);
      setData(d);
      setAt(cacheSet(key, d));
      setStale(false);
      setMissing(false);
      setError("");
    } catch (e) {
      if (e instanceof ApiError && e.unauthorized) onUnauthorized();
      else if (e instanceof ApiError && e.status === 404) setMissing(true);
      else if (isNetworkError(e)) setStale(true);
      else setError("The server had a problem. Try again in a moment.");
    }
  }, [gameId, key, onUnauthorized]);

  useEffect(() => {
    setData(cacheGet<GameData>(key)?.data ?? null);
    setMissing(false);
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), REFRESH_MS);
    const vis = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", vis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [load, key]);

  const pack = data?.pack ?? null;
  useEffect(() => {
    applyTheme(pack?.theme, `/packs/${encodeURIComponent(gameId)}/`);
    return () => applyTheme(null);
  }, [pack, gameId]);

  const tabs = TABS.filter((t) => t.id !== "maps" || !data || (pack?.maps?.length ?? 0) > 0);
  const active = tabs.find((t) => t.id === tab)?.id ?? "overview";
  const base = `/games/${encodeURIComponent(gameId)}`;
  const title = pack?.title ?? data?.summary?.title ?? gameId;

  if (missing && !data) {
    return (
      <main class="app">
        <TopBar title={title} back={showBack ? "/" : undefined} user={user} />
        <div class="card center" style={{ marginTop: "16px" }}>
          <h2>No data yet</h2>
          <p class="muted">Pair the game and let it sync once, then your progress shows up here.</p>
          <a class="btn primary" href="/pair">Enter a pairing code</a>
        </div>
      </main>
    );
  }

  const playing = data?.state.session?.playing;
  return (
    <main class="app has-tabs">
      <TopBar
        title={title}
        back={showBack ? "/" : undefined}
        user={user}
        icon={pack?.icon ? packUrl(gameId, pack.icon) : null}
        sub={
          playing ? (
            <span class="pill live">Playing{data?.state.session?.label ? `: ${data.state.session.label}` : ""}</span>
          ) : undefined
        }
      />
      {stale && at > 0 && <StaleBanner at={at} onRetry={load} />}
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {!data ? (
        stale ? <div class="empty">Offline and nothing saved for this game yet.</div> : <Spinner />
      ) : (
        <>
          {active === "overview" && <Overview data={data} gameId={gameId} />}
          {active === "milestones" && <MilestonesTab data={data} gameId={gameId} spoilers={spoilers} onSpoilers={onSpoilers} />}
          {active === "stats" && <StatsTab data={data} />}
          {active === "achievements" && <AchievementsTab data={data} gameId={gameId} spoilers={spoilers} onSpoilers={onSpoilers} />}
          {active === "maps" && <MapsTab data={data} gameId={gameId} params={params} />}
          {active === "shots" && <ShotsTab gameId={gameId} />}
        </>
      )}
      <div class="tabbar">
        <nav aria-label="Sections">
          {tabs.map((t) => (
            <a
              class="tab"
              key={t.id}
              href={t.id === "overview" ? base : `${base}/${t.id}`}
              aria-current={t.id === active ? "page" : undefined}
            >
              <Icon name={t.icon} />
              {t.label}
            </a>
          ))}
        </nav>
      </div>
    </main>
  );
}
