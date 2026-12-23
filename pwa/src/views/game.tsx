import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ApiError, api, isNetworkError } from "../api";
import { cacheGet, cacheSet } from "../cache";
import { loadAggregate } from "../community";
import { IDLE_MS, LIVE_MS, startPolling } from "../live";
import { withBase } from "../base";
import { t, useLang } from "../i18n";
import { fromBase64, holdBlob } from "../blobs";
import { openLive } from "../livesock";
import type { PushedBlobs } from "../livesock";
import { setPreloadGame } from "../preload";
import { cachedPackStrings, loadPackStrings, localizeGame, setPackStrings } from "../packstrings";
import type { PackStrings } from "../packstrings";
import { extension } from "../ext";
import { useLocalBlobs, withLocal } from "../local";
import { guestVariant, isGuest, setGuestVariant } from "../guest";
import { resolveAliases } from "../mapalias";
import { applyTheme } from "../theme";
import type { Aggregate, BlobInfo, GameData, Location, User } from "../types";
import { applyVariant } from "../variant";
import { ErrorBanner, PresencePill, Spinner, StaleBanner, TopBar } from "../ui";
import { LEGACY_ROUTE, routeTitle, viewAvailable } from "../home";
import { pageById } from "../pages";
import { milestoneViews } from "../catalogue";
import { seenWho, syncSeen, useSeen, useSeenOwner } from "../seen";
import { AchievementsTab } from "./achievements";
import { ChecklistView } from "./checklist";
import { ItemsView } from "./items";
import { CommunityView } from "./community";
import { GameHome } from "./gamehome";
import { MapsTab } from "./maps";
import { GoalsView } from "./goals";
import { Overview } from "./overview";
import { RosterDetail, RosterView } from "./roster";
import { pt } from "../packstrings";
import { TimelineView } from "./timeline";
import { AlbumView } from "./album";
import { ShotsTab } from "./shots";
import { shareTagsOf } from "./shotviewer";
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

/** A state's blobs with those pushed since the moment its reply was asked for. */
export function withPushed(blobs: GameData["state"]["blobs"], pushed: Map<string, { at: number; info: BlobInfo | null }>, asked: number): GameData["state"]["blobs"] {
  const out = { ...blobs };
  for (const [name, p] of pushed) {
    if (p.at < asked) continue;
    if (p.info) out[name] = p.info;
    else delete out[name];
  }
  return out;
}

export function GameView({ gameId, tab, sub, params, user, showBack, onUnauthorized, onSpoilers }: Props) {
  const spoilers = !!user.settings?.spoilers;
  const guest = isGuest(user);
  const [pick, setPick] = useState(() => (guest ? guestVariant(gameId) : undefined));
  const onVariant = (v: string) => {
    setGuestVariant(gameId, v);
    setPick(v);
  };
  const blobs = useLocalBlobs(gameId);
  const key = guest ? `browse:${gameId}:${pick ?? ""}:${spoilers || !!blobs ? "s" : "n"}` : `game:${gameId}:${spoilers ? "s" : "n"}`;
  const lang = useLang();
  const [raw, setData] = useState<GameData | null>(() => cacheGet<GameData>(key)?.data ?? null);
  // The pack alone (a guest, or a signed-in player with no game paired): a save opened in this
  // browser is then the player's own progress, merged in as for a paired game.
  const local = guest || raw?.guest ? blobs : null;
  // Secrets are redacted here once the opened blobs say which are done.
  const askSpoilers = spoilers || !!local;
  const [strings, setStrings] = useState<PackStrings | null>(() => cachedPackStrings(gameId, lang, raw?.pack ?? null));
  const stringsUrl = raw?.pack?.strings?.[lang];
  useEffect(() => {
    let live = true;
    loadPackStrings(gameId, raw?.pack ?? null, lang).then((s) => live && setStrings(s));
    return () => void (live = false);
  }, [gameId, lang, stringsUrl, !!raw?.pack]);
  setPackStrings(strings);
  useEffect(() => () => setPackStrings(null), []);
  const data = useMemo(() => (raw ? localizeGame(resolveAliases(local ? withLocal(raw, local, spoilers) : raw), strings) : null), [raw, strings, local, spoilers]);
  const [at, setAt] = useState<number>(() => cacheGet<GameData>(key)?.at ?? 0);
  const [stale, setStale] = useState(false);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");

  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  const onlineRef = useRef(false);
  const sockLoc = useRef<{ gameId: string; loc: Location } | null>(null);
  // Blobs the socket brought, and when: a reply asked for before that is older than they are.
  const sockBlobs = useRef<Map<string, { at: number; info: BlobInfo | null }>>(new Map());
  const route = LEGACY_ROUTE[tab ?? ""] ?? tab ?? "";
  const [agg, setAgg] = useState<Aggregate | null>(null);
  // A pack can turn community numbers off for its game, and a player with no game paired has none.
  const wantsAgg = !!raw && !guest && !raw.guest && raw.pack?.community !== false && ["goals", "trophies", "stats", "community"].includes(route);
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
    const asked = performance.now();
    try {
      const d = applyVariant(guest ? await api.browseGame(gameId, pick, askSpoilers) : await api.game(gameId, askSpoilers));
      // A socket sample at least as new as the polled one stays.
      const sock = sockLoc.current;
      if (sock && sock.gameId === gameId && (sock.loc.updated_at ?? 0) >= (d.state.location?.updated_at ?? 0)) d.state.location = sock.loc;
      d.state.blobs = withPushed(d.state.blobs, sockBlobs.current, asked);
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
  }, [gameId, key, askSpoilers]);

  useEffect(() => {
    setData(cacheGet<GameData>(key)?.data ?? null);
    setMissing(false);
    onlineRef.current = false;
    // A guest reads the pack alone, which only changes on a deploy.
    if (guest) return void load();
    // 5 s while the game is online, 60 s otherwise; paused while the page is hidden.
    return startPolling(load, () => (onlineRef.current ? LIVE_MS : IDLE_MS));
  }, [load, key]);

  // The socket carries the location the moment the game sends it; the poll above stays as fallback.
  // The pack alone (no game paired) has no presence stream; the socket opens once the game is paired.
  const paired = !guest && !!data && !data.guest;
  useEffect(() => {
    sockLoc.current = null;
    sockBlobs.current.clear();
    if (!paired) return;
    return openLive(gameId, (loc) => {
      sockLoc.current = { gameId, loc };
      setData((d) => (d ? { ...d, state: { ...d.state, location: loc } } : d));
    }, {
      onBlobs: (b: PushedBlobs) => {
        const at = performance.now();
        for (const [name, x] of Object.entries(b)) {
          if (x) holdBlob(gameId, name, x.hash, fromBase64(x.data));
          sockBlobs.current.set(name, { at, info: x && { hash: x.hash, size: x.size, updated_at: x.updated_at } });
        }
        setData((d) => (d ? { ...d, state: { ...d.state, blobs: withPushed(d.state.blobs, sockBlobs.current, 0) } } : d));
      },
    });
  }, [gameId, paired]);

  onlineRef.current = !!data?.presence?.online && !stale;
  useEffect(() => {
    setPreloadGame(data && { gameId, data, spoilers });
  }, [gameId, data, spoilers]);
  useEffect(() => () => setPreloadGame(null), []);

  const pack = data?.pack ?? null;
  useEffect(() => {
    applyTheme(pack?.theme, withBase(`/packs/${encodeURIComponent(gameId)}/`));
    return () => applyTheme(null);
  }, [pack, gameId]);

  // Until the game loads, any route waits under its own header; then it must be a view or page with data.
  const view = route && route !== "settings" && (!data || viewAvailable(route, data)) ? route : undefined;
  const page = pageById(data, view);
  // New progress: kept per player, a save opened in the browser being its own.
  const seenVersion = useSeenOwner(gameId, seenWho(data, user.id));
  const goals = useMemo(() => (data ? milestoneViews(data.catalogue, data.state) : []), [data]);
  useEffect(() => {
    if (data) syncSeen(goals, Object.keys(data.state.milestones ?? {}).length > 0);
  }, [goals, seenVersion]);
  // A page counts as seen for the goals it shows.
  const seenHere = useSeen(page ? page.id : null, goals);
  const isNew = (id: string) => goals.some((m) => m.id === id && seenHere.fresh(m));
  const base = `/games/${encodeURIComponent(gameId)}`;
  const character = page?.type === "roster" && sub ? page.characters.find((c) => c.id === sub) : undefined;
  const custom = page?.type === "custom" ? page : undefined;
  const Custom = custom && extension.pages?.[custom.component];
  const subTitle = character ? pt(character.name) : custom && sub && data ? extension.subTitle?.({ data, gameId, page: custom, sub, spoilers }) : undefined;
  const title = pack?.title ?? data?.summary?.title ?? gameId;

  if (missing && !data && guest) {
    return <main class="app"><div class="empty">{t("Page not found.")} <a href="/"><u>{t("Go home")}</u></a></div></main>;
  }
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
  const variants = (pack?.screenshot_variants ?? []).map((v) => (typeof v === "string" ? { id: v, label: pt(v) } : { id: v.id, label: pt(v.label ?? v.id) }));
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
            <GameHome gameId={gameId} data={data} showBack={showBack} spoilers={spoilers} onVariant={guest ? onVariant : undefined} unpaired={!guest && !!data.guest} />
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
    <main class={`app${guest && !local ? " guest" : ""}`}>
      <TopBar
        title={subTitle ?? routeTitle(view, data) ?? ""}
        back={page && (page.type === "roster" || custom) && sub ? `${base}/${encodeURIComponent(page.id)}` : base}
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
          {view === "goals" && <GoalsView data={data} gameId={gameId} params={params} spoilers={spoilers} agg={agg} online={pres ? pres.online : true} />}
          {view === "stats" && <StatsTab data={data} gameId={gameId} spoilers={spoilers} agg={agg} />}
          {view === "trophies" && <AchievementsTab data={data} gameId={gameId} agg={agg} />}
          {view === "map" && <MapsTab data={data} gameId={gameId} params={params} spoilers={spoilers} online={onlineRef.current} />}
          {view === "photos" && <ShotsTab gameId={gameId} online={pres ? pres.online : true} variants={variants} shareTags={guest ? undefined : shareTagsOf(data)} />}
          {view === "timeline" && <TimelineView gameId={gameId} data={data} params={params} online={pres ? pres.online : true} />}
          {view === "community" && <CommunityView data={data} agg={agg} />}
          {page?.type === "roster" &&
            (sub ? <RosterDetail data={data} gameId={gameId} page={page} id={sub} spoilers={spoilers} /> : <RosterView data={data} gameId={gameId} page={page} spoilers={spoilers} />)}
          {page?.type === "checklist" && <ChecklistView data={data} gameId={gameId} page={page} spoilers={spoilers} focus={params.get("focus")} />}
          {custom && Custom && <Custom key={`${custom.id}/${sub ?? ""}`} data={data} gameId={gameId} page={custom} sub={sub} params={params} spoilers={spoilers} online={onlineRef.current} user={user} isNew={isNew} />}
          {page?.type === "album" && <AlbumView data={data} gameId={gameId} page={page} />}
          {page?.type === "items" && <ItemsView data={data} gameId={gameId} page={page} spoilers={spoilers} focus={params.get("focus")} ownerParam={params.get("owner")} />}
        </>
      )}
    </main>
  );
}
