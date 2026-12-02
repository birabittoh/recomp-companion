import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ApiError, api, isNetworkError } from "../api";
import { cacheGet, cacheSet } from "../cache";
import { loadAggregate } from "../community";
import { IDLE_MS, LIVE_MS, startPolling } from "../live";
import { t, useLang } from "../i18n";
import { openLive } from "../livesock";
import { cachedPackStrings, loadPackStrings, localizeGame, setPackStrings } from "../packstrings";
import type { PackStrings } from "../packstrings";
import { applyTheme } from "../theme";
import type { Aggregate, GameData, Location, User } from "../types";
import { applyVariant } from "../variant";
import { ErrorBanner, PresencePill, Spinner, StaleBanner, TopBar } from "../ui";
import { LEGACY_ROUTE, ROUTES, routeTitle } from "../home";
import { AchievementsTab } from "./achievements";
import { ChallengesView } from "./challenges";
import { EquipmentView } from "./equipment";
import { CommunityView } from "./community";
import { GameHome } from "./gamehome";
import { MapsTab } from "./maps";
import { MilestonesTab } from "./milestones";
import { Overview } from "./overview";
import { PartyDetail, PartyView } from "./party";
import { pt } from "../packstrings";
import { TimelineView } from "./timeline";
import { AlbumView } from "./album";
import { albumTitle, hasAlbum } from "../album";
import { ShotsTab } from "./shots";
import { StatsTab } from "./stats";

interface Props {
  gameId: string;
  tab?: string;
  sub?: string;
  params: URLSearchParams;
  user: User;
  onSpoilers: (v: boolean) => void;
  showBack: boolean;
  onUnauthorized: () => void;
}

export function GameView({ gameId, tab, sub, params, user, showBack, onUnauthorized, onSpoilers }: Props) {
  const spoilers = !!user.settings?.spoilers;
  const key = `game:${gameId}:${spoilers ? "s" : "n"}`;
  const lang = useLang();
  const [raw, setData] = useState<GameData | null>(() => cacheGet<GameData>(key)?.data ?? null);
  const [strings, setStrings] = useState<PackStrings | null>(() => cachedPackStrings(gameId, lang, raw?.pack ?? null));
  const stringsUrl = raw?.pack?.strings?.[lang];
  useEffect(() => {
    let live = true;
    loadPackStrings(gameId, raw?.pack ?? null, lang).then((s) => live && setStrings(s));
    return () => void (live = false);
  }, [gameId, lang, stringsUrl, !!raw?.pack]);
  setPackStrings(strings);
  useEffect(() => () => setPackStrings(null), []);
  const data = useMemo(() => (raw ? localizeGame(raw, strings) : null), [raw, strings]);
  const [at, setAt] = useState<number>(() => cacheGet<GameData>(key)?.at ?? 0);
  const [stale, setStale] = useState(false);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");

  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  const onlineRef = useRef(false);
  const sockLoc = useRef<{ gameId: string; loc: Location } | null>(null);
  const route = LEGACY_ROUTE[tab ?? ""] ?? tab ?? "";
  const [agg, setAgg] = useState<Aggregate | null>(null);
  // A pack can turn community numbers off for its game.
  const wantsAgg = !!raw && raw.pack?.community !== false && ["goals", "trophies", "stats", "community"].includes(route);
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
      const d = applyVariant(await api.game(gameId));
      // A socket sample at least as new as the polled one stays.
      const sock = sockLoc.current;
      if (sock && sock.gameId === gameId && (sock.loc.updated_at ?? 0) >= (d.state.location?.updated_at ?? 0)) d.state.location = sock.loc;
      setData(d);
      setAt(cacheSet(key, d));
      setStale(false);
      setMissing(false);
      setError("");
    } catch (e) {
      if (e instanceof ApiError && e.unauthorized) unauthorized.current();
      else if (e instanceof ApiError && e.status === 404) setMissing(true);
      else if (isNetworkError(e)) setStale(true);
      else setError(t("The server had a problem. Try again in a moment."));
    }
  }, [gameId, key]);

  useEffect(() => {
    setData(cacheGet<GameData>(key)?.data ?? null);
    setMissing(false);
    onlineRef.current = false;
    // 5 s while the game is online, 60 s otherwise; paused while the page is hidden.
    return startPolling(load, () => (onlineRef.current ? LIVE_MS : IDLE_MS));
  }, [load, key]);

  // The socket carries the location the moment the game sends it; the poll above stays as fallback.
  useEffect(() => {
    sockLoc.current = null;
    return openLive(gameId, (loc) => {
      sockLoc.current = { gameId, loc };
      setData((d) => (d ? { ...d, state: { ...d.state, location: loc } } : d));
    });
  }, [gameId]);

  onlineRef.current = !!data?.presence?.online && !stale;

  const pack = data?.pack ?? null;
  useEffect(() => {
    applyTheme(pack?.theme, `/packs/${encodeURIComponent(gameId)}/`);
    return () => applyTheme(null);
  }, [pack, gameId]);

  const view =
    ROUTES.has(route) && !(route === "map" && data && !pack?.maps?.length) && !(route === "challenges" && data && !pack?.challenges?.entries.length) &&
    !(route === "equipment" && data && !pack?.equipment?.entries.length) && !(route === "album" && data && !hasAlbum(data)) &&
    !(route === "community" && data && pack?.community === false)
      ? route
      : undefined;
  const base = `/games/${encodeURIComponent(gameId)}`;
  const character = view === "party" && sub ? pack?.party?.characters.find((c) => c.id === sub) : undefined;
  const title = pack?.title ?? data?.summary?.title ?? gameId;

  if (missing && !data) {
    return (
      <main class="app">
        <TopBar title={title} back={showBack ? "/" : undefined} user={user} onSpoilers={onSpoilers} />
        <div class="card center" style={{ marginTop: "16px" }}>
          <h2>{t("No data yet")}</h2>
          <p class="muted">{t("Pair the game and let it sync once, then your progress shows up here.")}</p>
          <a class="btn primary" href="/pair">{t("Enter a pairing code")}</a>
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
            <GameHome gameId={gameId} data={data} showBack={showBack} />
          </>
        ) : stale ? (
          <div class="empty">{t("Offline and nothing saved for this game yet.")}</div>
        ) : (
          <Spinner />
        )}
      </main>
    );
  }

  return (
    <main class="app">
      <TopBar
        title={character ? pt(character.name) : view === "album" && data ? albumTitle(data) : (routeTitle(view) ?? "")}
        back={view === "party" && sub ? `${base}/party` : base}
        user={user}
        onSpoilers={onSpoilers}
        sub={
          pres ? (
            <PresencePill online={pres.online} playing={pres.playing} last_seen={pres.last_seen} label={data?.state.session?.label} />
          ) : undefined
        }
      />
      {banners}
      {!data ? (
        stale ? <div class="empty">{t("Offline and nothing saved for this game yet.")}</div> : <Spinner />
      ) : (
        <>
          {view === "overview" && <Overview data={data} gameId={gameId} />}
          {view === "goals" && (
            <MilestonesTab data={data} gameId={gameId} spoilers={spoilers} agg={agg} category={params.get("category")} focus={params.get("focus")} />
          )}
          {view === "stats" && <StatsTab data={data} gameId={gameId} spoilers={spoilers} agg={agg} />}
          {view === "trophies" && <AchievementsTab data={data} gameId={gameId} agg={agg} />}
          {view === "map" && <MapsTab data={data} gameId={gameId} params={params} spoilers={spoilers} online={onlineRef.current} />}
          {view === "photos" && <ShotsTab data={data} gameId={gameId} online={pres ? pres.online : true} variants={variants} />}
          {view === "timeline" && <TimelineView gameId={gameId} data={data} params={params} online={pres ? pres.online : true} />}
          {view === "party" && (sub ? <PartyDetail data={data} gameId={gameId} id={sub} spoilers={spoilers} /> : <PartyView data={data} gameId={gameId} spoilers={spoilers} />)}
          {view === "challenges" && <ChallengesView data={data} gameId={gameId} spoilers={spoilers} />}
          {view === "community" && <CommunityView data={data} agg={agg} />}
          {view === "album" && <AlbumView data={data} gameId={gameId} />}
          {view === "equipment" && <EquipmentView data={data} gameId={gameId} spoilers={spoilers} focus={params.get("focus")} ownerParam={params.get("owner")} />}
        </>
      )}
    </main>
  );
}
