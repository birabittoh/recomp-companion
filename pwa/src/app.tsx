import { useCallback, useEffect, useState } from "preact/hooks";
import { ApiError, api, isNetworkError, loginUrl } from "./api";
import { brand } from "./brand";
import { useLang } from "./i18n";
import { t } from "./i18n";
import { cacheClear, cacheGet, cacheSet } from "./cache";
import { preloadRoute, setPreloadUser } from "./preload";
import { LoadingBar } from "./progress";
import { interceptLinks, navigate, setPreload, useRoute } from "./router";
import { guestOn, guestUser, isGuest, setGuestOn, setGuestSpoilers } from "./guest";
import { onLocalBlobs } from "./local";
import { resetSeen } from "./seen";
import { applyTheme } from "./theme";
import type { AppConfig, GameSummary, User } from "./types";
import { Spinner } from "./ui";
import { GameView } from "./views/game";
import { Home } from "./views/home";
import { PairView } from "./views/pair";
import { TitlesLink } from "./views/gamehome";
import { GuestSettingsView, SettingsView } from "./views/settings";

type Auth = { status: "loading" } | { status: "anon"; offline?: boolean } | { status: "user"; user: User };

export function Landing({ offline, onBrowse }: { offline?: boolean; onBrowse?: () => void }) {
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  useEffect(() => {
    api.config().then(setCfg, () => {});
  }, []);
  const next = location.pathname + location.search;
  const l = brand.landing;
  return (
    <div class="landing">
      {brand.titles_url && <div class="landing-titles"><TitlesLink url={brand.titles_url} /></div>}
      <img src="/icon-192.png" alt="" />
      <h1>{l.title || brand.name}</h1>
      {l.tagline && <p class="big muted" style={{ fontSize: "1.1rem" }}>{l.tagline}</p>}
      {l.body && <p class="muted">{l.body}</p>}
      {offline && <p class="muted">{t("You are offline and not logged in.")}</p>}
      {(!cfg || cfg.discord_enabled) && (
        <a class="btn primary" data-native href={loginUrl(next)}>{l.login_label || t("Log in with Discord")}</a>
      )}
      {onBrowse && !offline && <button class="btn" onClick={onBrowse}>{t("Browse without an account")}</button>}
      {cfg?.dev_login && <a class="btn" data-native href={loginUrl(next, true)}>{t("Dev login")}</a>}
    </div>
  );
}

/** Remounts the tree when the language changes, so state built from translated text starts clean. */
export function App() {
  const lang = useLang();
  return (
    <>
      <LoadingBar />
      <Shell key={lang} />
    </>
  );
}

function Shell() {
  const route = useRoute();
  const [auth, setAuth] = useState<Auth>({ status: "loading" });
  const [games, setGames] = useState<GameSummary[] | null>(null);

  useEffect(() => interceptLinks(document.body), []);
  useEffect(() => {
    setPreload(preloadRoute);
    return () => setPreload(null);
  }, []);
  useEffect(() => setPreloadUser(auth.status === "user" ? auth.user : null), [auth]);

  useEffect(() => {
    api.me().then(
      (user) => {
        setGuestOn(false);
        cacheSet("me", user);
        setAuth({ status: "user", user });
      },
      (e) => {
        if (isNetworkError(e)) {
          const c = cacheGet<User>("me");
          setAuth(c ? { status: "user", user: c.data } : { status: "anon", offline: true });
        } else setAuth(guestOn() ? { status: "user", user: guestUser() } : { status: "anon" });
      },
    );
  }, []);
  const guest = auth.status === "user" && isGuest(auth.user);
  useEffect(() => (guest ? onLocalBlobs(() => setAuth({ status: "user", user: guestUser() })) : undefined), [guest]);
  const browse = () => {
    setGuestOn(true);
    setAuth({ status: "user", user: guestUser() });
  };

  const loadGames = useCallback(async () => {
    try {
      if (guest) return setGames(await api.browse());
      const g = await api.games();
      cacheSet("games", g);
      setGames(g);
    } catch (e) {
      if (e instanceof ApiError && e.unauthorized) setAuth({ status: "anon" });
      else setGames(guest ? [] : (cacheGet<GameSummary[]>("games")?.data ?? []));
    }
  }, [guest]);
  const authed = auth.status === "user";
  useEffect(() => {
    if (authed) loadGames();
  }, [authed, loadGames]);

  useEffect(() => {
    if (route.name !== "game") applyTheme(null);
  }, [route.name]);

  const setSetting = async (patch: { spoilers?: boolean; share_stats?: boolean }) => {
    if (auth.status !== "user") return;
    const prev = auth.user;
    if (isGuest(prev)) {
      if (patch.spoilers !== undefined) setGuestSpoilers(patch.spoilers);
      return setAuth({ status: "user", user: guestUser() });
    }
    setAuth({ status: "user", user: { ...prev, settings: { spoilers: false, ...prev.settings, ...patch } } });
    try {
      await api.setSettings(patch);
    } catch {
      setAuth({ status: "user", user: prev });
    }
  };
  const setSpoilers = (on: boolean) => setSetting({ spoilers: on });

  const onProgressErased = useCallback(() => {
    cacheClear();
    resetSeen();
    void loadGames();
  }, [loadGames]);

  const onLoggedOut = () => {
    setGuestOn(false);
    cacheClear();
    setGames(null);
    setAuth({ status: "anon" });
    navigate("/", true);
  };

  if (route.name === "pair") {
    return <main class="app"><PairView params={route.params} /></main>;
  }
  if (auth.status === "loading") return <main class="app"><Spinner /></main>;
  if (auth.status === "anon") return <main class="app"><Landing offline={auth.offline} onBrowse={browse} /></main>;

  const others = (games ?? []).filter((g) => g.game_id !== brand.default_game_id).length > 0;
  const multi = !brand.default_game_id || others;

  let view;
  switch (route.name) {
    case "game":
      view = <GameView gameId={route.gameId!} tab={route.tab} sub={route.sub} params={route.params} user={auth.user} showBack={multi} onUnauthorized={onLoggedOut} onSpoilers={setSpoilers} />;
      break;
    case "settings":
      view = guest ? (
        <GuestSettingsView user={auth.user} games={games} onLeave={onLoggedOut} onSetting={setSetting} />
      ) : (
        <SettingsView user={auth.user} games={games} onLoggedOut={onLoggedOut} onSetting={setSetting} onProgressErased={onProgressErased} />
      );
      break;
    case "home":
      view = <Home user={auth.user} games={games} multi={multi} onSpoilers={setSpoilers} />;
      break;
    default:
      view = <div class="empty">{t("Page not found.")} <a href="/"><u>{t("Go home")}</u></a></div>;
  }
  return view;
}
