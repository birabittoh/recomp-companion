import { useEffect, useState } from "preact/hooks";
import { ApiError, api, loginUrl } from "../api";
import { formatDate } from "../format";
import { brand } from "../brand";
import { extension } from "../ext";
import { LANGS, LANG_NAMES, currentLang, isLang, setLang, t } from "../i18n";
import type { AppConfig, Device, GameSummary, User } from "../types";
import { guestVariant, setGuestVariant } from "../guest";
import { Avatar, ErrorBanner, Spinner, TopBar } from "../ui";
import { CloudSavesSection } from "./cloudsaves";
import { InstallRow } from "./install";

/** What the game offers instead of pairing. */
const Unpaired = () => (extension.unpaired && brand.default_game_id ? <extension.unpaired gameId={brand.default_game_id} /> : null);

/** The commits the deployed app was built from. */
function BuildInfo() {
  const [build, setBuild] = useState<AppConfig["build"]>();
  useEffect(() => {
    api.config().then((c) => setBuild(c.build), () => {});
  }, []);
  if (!build?.app && !build?.module) return null;
  return (
    <p class="muted small" style={{ textAlign: "center", margin: "24px 0 8px" }}>
      {[build.app && t("Companion {commit}", { commit: build.app }), build.module && t("Shared module {commit}", { commit: build.module })].filter(Boolean).join(" · ")}
    </p>
  );
}

export function SettingsView({
  user, games, onLoggedOut, onSetting, onProgressErased,
}: {
  user: User;
  games: GameSummary[] | null;
  onLoggedOut: () => void;
  onSetting: (p: { spoilers?: boolean; share_stats?: boolean }) => void;
  onProgressErased: () => void;
}) {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [renamed, setRenamed] = useState(0);
  const [confirmErase, setConfirmErase] = useState(false);
  const [erased, setErased] = useState(false);
  const [wipe, setWipe] = useState<"idle" | "ask">("idle");
  const [typed, setTyped] = useState("");

  useEffect(() => {
    api.devices().then(setDevices, () => {
      setDevices([]);
      setError(t("Could not load your devices."));
    });
  }, []);

  useEffect(() => {
    if (devices && location.hash === "#devices") document.getElementById("devices")?.scrollIntoView();
  }, [devices]);

  const guard = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.unauthorized) onLoggedOut();
      else setError(msg);
      return false;
    }
  };

  const unpair = async (id: string) => {
    const gone = () => api.unpair(id).catch((e) => { if (!(e instanceof ApiError && e.status === 404)) throw e; });
    if (await guard(gone, t("Could not unpair that device."))) {
      setDevices((d) => d && d.filter((x) => x.id !== id));
      setConfirmId(null);
    }
  };

  const rename = async (e: Event) => {
    e.preventDefault();
    if (!editing) return;
    const { id, name } = editing;
    if (!name.trim()) return;
    let saved = name;
    if (await guard(async () => void (saved = (await api.renameDevice(id, name)).name), t("Could not rename that device."))) {
      setDevices((d) => d && d.map((x) => (x.id === id ? { ...x, name: saved } : x)));
      setEditing(null);
      // The cloud saves below name the devices too.
      setRenamed((n) => n + 1);
    }
  };

  const erase = async () => {
    if (await guard(api.eraseProgress, t("Could not erase your progress."))) {
      setConfirmErase(false);
      setErased(true);
      onProgressErased();
    }
  };

  return (
    <main class="app">
      <TopBar title={t("Account")} back="/" />
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <div class="card row" style={{ marginTop: "12px", flexWrap: "nowrap" }}>
        <Avatar user={user} />
        <div class="grow"><b>{user.name}</b><div class="muted small">{t("Logged in with Discord")}</div></div>
        <button class="btn sm" onClick={() => guard(api.logout, t("Could not log out.")).then((ok) => ok && onLoggedOut())}>{t("Log out")}</button>
      </div>

      <h2 class="section-title">{t("Preferences")}</h2>
      <label class="card pref">
        <span class="grow"><b>{t("Language")}</b></span>
        <select aria-label={t("Language")} value={currentLang()} onChange={(e) => { const v = (e.target as HTMLSelectElement).value; if (isLang(v)) void setLang(v); }}>
          {LANGS.map((l) => <option value={l} key={l}>{LANG_NAMES[l]}</option>)}
        </select>
      </label>
      <label class="card pref" style={{ cursor: "pointer" }}>
        <span class="grow"><b>{t("Show spoilers")}</b><span class="muted small desc">{t("Reveal secret milestones and achievements before you earn them.")}</span></span>
        <span class="switch"><input type="checkbox" role="switch" checked={!!user.settings?.spoilers} onChange={(e) => onSetting({ spoilers: (e.target as HTMLInputElement).checked })} /></span>
      </label>
      {brand.community !== false && (
        <label class="card pref" style={{ cursor: "pointer" }}>
          <span class="grow"><b>{t("Share my stats anonymously")}</b><span class="muted small desc">{t("Include your progress in community numbers. Nobody sees who you are.")}</span></span>
          <span class="switch"><input type="checkbox" role="switch" checked={user.settings?.share_stats !== false} onChange={(e) => onSetting({ share_stats: (e.target as HTMLInputElement).checked })} /></span>
        </label>
      )}
      <InstallRow />

      <h2 class="section-title" id="devices">{t("Paired devices")}</h2>
      {devices === null ? (
        <Spinner />
      ) : devices.length === 0 ? (
        <>
          <div class="card empty">{t("No devices paired.")} <a href="/pair"><u>{t("Enter a pairing code")}</u></a></div>
          {/* With progress on the server the game's pages show that, not a save opened here. */}
          {games && !games.some((g) => g.game_id === brand.default_game_id) && <Unpaired />}
        </>
      ) : (
        <div class="list">
          {devices.map((d) => (
            <div class="item" key={d.id}>
              <div class="body">
                {editing?.id === d.id ? (
                  <form class="row" onSubmit={rename}>
                    <input class="text plain grow" aria-label={t("Device name")} value={editing.name} maxLength={64} autoFocus autocomplete="off" onInput={(e) => setEditing({ id: d.id, name: (e.target as HTMLInputElement).value })} />
                    <button type="submit" class="btn sm primary" disabled={!editing.name.trim()}>{t("Save")}</button>
                    <button type="button" class="btn sm" onClick={() => setEditing(null)}>{t("Cancel")}</button>
                  </form>
                ) : (
                  <div class="title">{d.name}</div>
                )}
                <div class="muted small">
                  {[d.game_title ?? d.game_id, d.game_version ? t("Game version {version}", { version: d.game_version }) : "", d.platform, d.last_seen ? t("seen {when}", { when: formatDate(d.last_seen) }) : ""].filter(Boolean).join(" · ")}
                </div>
              </div>
              {confirmId === d.id ? (
                <div class="row">
                  <button class="btn sm danger solid" onClick={() => unpair(d.id)}>{t("Unpair")}</button>
                  <button class="btn sm" onClick={() => setConfirmId(null)}>{t("Keep")}</button>
                </div>
              ) : editing?.id === d.id ? null : (
                <div class="row">
                  <button class="btn sm" aria-label={t("Edit {name}", { name: d.name })} onClick={() => setEditing({ id: d.id, name: d.name })}>{t("Edit")}</button>
                  <button class="btn sm danger" aria-label={t("Unpair {name}", { name: d.name })} onClick={() => setConfirmId(d.id)}>{t("Unpair")}</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <div class="row" style={{ marginTop: "12px" }}><a class="btn" href="/pair">{t("Pair another device")}</a></div>

      <CloudSavesSection key={renamed} onLoggedOut={onLoggedOut} />

      <h2 class="section-title">{t("Danger zone")}</h2>
      <div class="card">
        <p class="muted small">
          {t("Erase the progress the companion keeps for your account. Paired devices, cloud saves, screenshots, creations and votes are kept, and your progress comes back from your save the next time you open the game.")}
        </p>
        {confirmErase ? (
          <div class="row">
            <button class="btn danger solid" onClick={erase}>{t("Erase")}</button>
            <button class="btn" onClick={() => setConfirmErase(false)}>{t("Keep")}</button>
          </div>
        ) : (
          <button class="btn danger" onClick={() => { setConfirmErase(true); setErased(false); }}>{t("Erase progress")}</button>
        )}
      </div>
      {erased && <div class="card empty" style={{ marginTop: "16px" }} role="status">{t("Progress erased. It will be synced again the next time you open the game.")}</div>}
      <div class="card" style={{ marginTop: "16px" }}>
        <p class="muted" style={{ marginTop: 0 }}>
          {t("Deleting your account removes your progress, stats and screenshots from {name}. This cannot be undone.", { name: brand.name })}
        </p>
        {wipe === "idle" ? (
          <button class="btn danger" onClick={() => setWipe("ask")}>{t("Delete account")}</button>
        ) : (
          <div class="stack" style={{ marginTop: 0 }}>
            <label class="small muted" for="del">{t("Type DELETE to confirm")}</label>
            <input id="del" class="text plain" value={typed} autocomplete="off" onInput={(e) => setTyped((e.target as HTMLInputElement).value)} />
            <div class="row">
              <button
                class="btn danger solid"
                disabled={typed !== "DELETE"}
                onClick={() => guard(api.deleteAccount, t("Could not delete the account.")).then((ok) => ok && onLoggedOut())}
              >
                {t("Delete everything")}
              </button>
              <button class="btn" onClick={() => { setWipe("idle"); setTyped(""); }}>{t("Cancel")}</button>
            </div>
          </div>
        )}
      </div>
      <BuildInfo />
    </main>
  );
}

/** Browsing without an account: language and spoilers stay in this browser. */
export function GuestSettingsView({ user, games, onLeave, onSetting }: { user: User; games: GameSummary[] | null; onLeave: () => void; onSetting: (p: { spoilers?: boolean }) => void }) {
  const [, redraw] = useState(0);
  const multi = (games ?? []).filter((g) => (g.variants?.length ?? 0) > 1);
  return (
    <main class="app">
      <TopBar title={t("Settings")} back="/" />
      <div class="card" style={{ marginTop: "12px" }}>
        <p class="muted" style={{ marginTop: 0 }}>{t("You are browsing without an account. Log in to pair your game and follow your progress.")}</p>
        <div class="row">
          <a class="btn primary" data-native href={loginUrl("/")}>{t("Log in with Discord")}</a>
          <button class="btn" onClick={onLeave}>{t("Stop browsing")}</button>
        </div>
      </div>
      <Unpaired />

      <h2 class="section-title">{t("Preferences")}</h2>
      <label class="card pref">
        <span class="grow"><b>{t("Language")}</b></span>
        <select aria-label={t("Language")} value={currentLang()} onChange={(e) => { const v = (e.target as HTMLSelectElement).value; if (isLang(v)) void setLang(v); }}>
          {LANGS.map((l) => <option value={l} key={l}>{LANG_NAMES[l]}</option>)}
        </select>
      </label>
      <label class="card pref" style={{ cursor: "pointer" }}>
        <span class="grow"><b>{t("Show spoilers")}</b><span class="muted small desc">{t("Reveal secrets and where to find things.")}</span></span>
        <span class="switch"><input type="checkbox" role="switch" checked={!!user.settings?.spoilers} onChange={(e) => onSetting({ spoilers: (e.target as HTMLInputElement).checked })} /></span>
      </label>
      {multi.map((g) => {
        const cur = guestVariant(g.game_id) ?? g.default_variant ?? g.variants![0].id;
        return (
          <div class="card pref" key={g.game_id}>
            <span class="grow"><b>{t("Game version")}</b>{games!.length > 1 && <span class="muted small desc">{g.title}</span>}</span>
            <div class="chips" role="group" aria-label={t("Game version")} style={{ margin: 0 }}>
              {g.variants!.map((v) => (
                <button class="chip" key={v.id} aria-pressed={cur === v.id} onClick={() => { setGuestVariant(g.game_id, v.id); redraw((n) => n + 1); }}>{v.label}</button>
              ))}
            </div>
          </div>
        );
      })}
      <InstallRow />
      <BuildInfo />
    </main>
  );
}
