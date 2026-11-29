import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { ApiError, api, isNetworkError } from "../api";
import { cacheGet, cacheSet } from "../cache";
import { loadAggregate } from "../community";
import { IDLE_MS, LIVE_MS, startPolling } from "../live";
import { applyTheme } from "../theme";
import type { Aggregate, GameData, Location, User } from "../types";
import { ErrorBanner, PresencePill, Spinner, StaleBanner, TopBar } from "../ui";
import { ROUTE_TITLE } from "../home";
import { AchievementsTab } from "./achievements";
import { CommunityView } from "./community";
import { GameHome } from "./gamehome";
import { MapsTab } from "./maps";
import { MilestonesTab } from "./milestones";
import { Overview, PartyPanel } from "./overview";
import { ShotsTab } from "./shots";
import { StatsTab } from "./stats";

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

  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  const onlineRef = useRef(false);
  const [agg, setAgg] = useState<Aggregate | null>(null);
  const wantsAgg = ["milestones", "achievements", "stats", "community"].includes(tab ?? "");
  // Community numbers are fetched once per game view, when a tab first needs them.
  useEffect(() => {
    setAgg(null);
  }, [gameId, spoilers]);
  useEffect(() => {
    if (wantsAgg && !agg) {
      let live = true;
      loadAggregate(gameId).then((a) => live && a && setAgg(a));
      return () => void (live = false);
    }
  }, [wantsAgg, gameId, spoilers, agg]);

  const load = useCallback(async () => {
    try {
      const d = await api.game(gameId);
      setData(d);
      setAt(cacheSet(key, d));
      setStale(false);
      setMissing(false);
      setError("");
    } catch (e) {
      if (e instanceof ApiError && e.unauthorized) unauthorized.current();
      else if (e instanceof ApiError && e.status === 404) setMissing(true);
      else if (isNetworkError(e)) setStale(true);
      else setError("The server had a problem. Try again in a moment.");
    }
  }, [gameId, key]);

  useEffect(() => {
    setData(cacheGet<GameData>(key)?.data ?? null);
    setMissing(false);
    onlineRef.current = false;
    // 5 s while the game is online, 60 s otherwise; paused while the page is hidden.
    return startPolling(load, () => (onlineRef.current ? LIVE_MS : IDLE_MS));
  }, [load, key]);

  onlineRef.current = !!data?.presence?.online && !stale;

  const applyLocation = (loc: Location) =>
    setData((d) => (d ? { ...d, state: { ...d.state, location: loc } } : d));

  const pack = data?.pack ?? null;
  useEffect(() => {
    applyTheme(pack?.theme, `/packs/${encodeURIComponent(gameId)}/`);
    return () => applyTheme(null);
  }, [pack, gameId]);

  const view = tab && tab in ROUTE_TITLE && !(tab === "maps" && data && !(pack?.maps?.length)) ? tab : undefined;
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

  const pres = data?.presence;
  const variants = (pack?.screenshot_variants ?? []).map((v) => (typeof v === "string" ? { id: v, label: v } : { id: v.id, label: v.label ?? v.id }));
  const banners = (
    <>
      {stale && at > 0 && <StaleBanner at={at} onRetry={load} />}
      {error && <ErrorBanner>{error}</ErrorBanner>}
    </>
  );

  if (!view) {
    return (
      <main class="app home-page">
        {data ? (
          <>
            <div style={{ padding: "0 16px" }}>{banners}</div>
            <GameHome gameId={gameId} data={data} showBack={showBack} onLogout={onUnauthorized} />
          </>
        ) : stale ? (
          <div class="empty">Offline and nothing saved for this game yet.</div>
        ) : (
          <Spinner />
        )}
      </main>
    );
  }

  return (
    <main class="app">
      <TopBar
        title={ROUTE_TITLE[view]}
        back={base}
        user={user}
        sub={
          pres ? (
            <PresencePill online={pres.online} playing={pres.playing} last_seen={pres.last_seen} label={data?.state.session?.label} />
          ) : undefined
        }
      />
      {banners}
      {!data ? (
        stale ? <div class="empty">Offline and nothing saved for this game yet.</div> : <Spinner />
      ) : (
        <>
          {view === "overview" && <Overview data={data} gameId={gameId} onLocation={applyLocation} />}
          {view === "milestones" && (
            <MilestonesTab data={data} gameId={gameId} spoilers={spoilers} onSpoilers={onSpoilers} agg={agg} category={params.get("category")} />
          )}
          {view === "stats" && <StatsTab data={data} agg={agg} />}
          {view === "achievements" && <AchievementsTab data={data} gameId={gameId} spoilers={spoilers} onSpoilers={onSpoilers} agg={agg} />}
          {view === "maps" && <MapsTab data={data} gameId={gameId} params={params} />}
          {view === "shots" && <ShotsTab gameId={gameId} online={pres ? pres.online : true} variants={variants} />}
          {view === "community" && <CommunityView data={data} agg={agg} />}
          {view === "party" && <PartyPanel gameId={gameId} page />}
        </>
      )}
    </main>
  );
}
