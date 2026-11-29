import { useEffect, useState } from "preact/hooks";
import { ApiError, api } from "../api";
import { formatDate } from "../format";
import { brand } from "../brand";
import type { Device, User } from "../types";
import { Avatar, ErrorBanner, Spinner, TopBar } from "../ui";

export function SettingsView({ user, onLoggedOut, onSetting }: { user: User; onLoggedOut: () => void; onSetting: (p: { spoilers?: boolean; share_stats?: boolean }) => void }) {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [wipe, setWipe] = useState<"idle" | "ask">("idle");
  const [typed, setTyped] = useState("");

  useEffect(() => {
    api.devices().then(setDevices, () => {
      setDevices([]);
      setError("Could not load your devices.");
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
    if (await guard(() => api.unpair(id), "Could not unpair that device.")) {
      setDevices((d) => d && d.filter((x) => x.id !== id));
      setConfirmId(null);
    }
  };

  return (
    <main class="app">
      <TopBar title="Account" back="/" />
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <div class="card row" style={{ marginTop: "12px", flexWrap: "nowrap" }}>
        <Avatar user={user} />
        <div class="grow"><b>{user.name}</b><div class="muted small">Logged in with Discord</div></div>
        <button class="btn sm" onClick={() => guard(api.logout, "Could not log out.").then((ok) => ok && onLoggedOut())}>Log out</button>
      </div>

      <h2 class="section-title">Preferences</h2>
      <label class="card row" style={{ flexWrap: "nowrap", cursor: "pointer" }}>
        <span class="grow"><b>Show spoilers</b><span class="muted small" style={{ display: "block" }}>Reveal secret milestones and achievements before you earn them.</span></span>
        <input type="checkbox" style={{ width: "22px", height: "22px" }} checked={!!user.settings?.spoilers} onChange={(e) => onSetting({ spoilers: (e.target as HTMLInputElement).checked })} />
      </label>
      <label class="card row" style={{ flexWrap: "nowrap", cursor: "pointer", marginTop: "8px" }}>
        <span class="grow"><b>Share my stats anonymously</b><span class="muted small" style={{ display: "block" }}>Include your progress in community numbers. Nobody sees who you are.</span></span>
        <input type="checkbox" style={{ width: "22px", height: "22px" }} checked={user.settings?.share_stats !== false} onChange={(e) => onSetting({ share_stats: (e.target as HTMLInputElement).checked })} />
      </label>

      <h2 class="section-title" id="devices">Paired devices</h2>
      {devices === null ? (
        <Spinner />
      ) : devices.length === 0 ? (
        <div class="card empty">No devices paired. <a href="/pair"><u>Enter a pairing code</u></a></div>
      ) : (
        <div class="list">
          {devices.map((d) => (
            <div class="item" key={d.id}>
              <div class="body">
                <div class="title">{d.name}</div>
                <div class="muted small">
                  {[d.game_title ?? d.game_id, d.platform, d.last_seen ? `seen ${formatDate(d.last_seen)}` : ""].filter(Boolean).join(" · ")}
                </div>
              </div>
              {confirmId === d.id ? (
                <div class="row">
                  <button class="btn sm danger solid" onClick={() => unpair(d.id)}>Unpair</button>
                  <button class="btn sm" onClick={() => setConfirmId(null)}>Keep</button>
                </div>
              ) : (
                <button class="btn sm danger" aria-label={`Unpair ${d.name}`} onClick={() => setConfirmId(d.id)}>Unpair</button>
              )}
            </div>
          ))}
        </div>
      )}
      <div class="row" style={{ marginTop: "12px" }}><a class="btn" href="/pair">Pair another device</a></div>

      <h2 class="section-title">Danger zone</h2>
      <div class="card">
        <p class="muted" style={{ marginTop: 0 }}>
          Deleting your account removes your progress, stats and screenshots from {brand.name}. This cannot be undone.
        </p>
        {wipe === "idle" ? (
          <button class="btn danger" onClick={() => setWipe("ask")}>Delete account</button>
        ) : (
          <div class="stack" style={{ marginTop: 0 }}>
            <label class="small muted" for="del">Type DELETE to confirm</label>
            <input id="del" class="text plain" value={typed} autocomplete="off" onInput={(e) => setTyped((e.target as HTMLInputElement).value)} />
            <div class="row">
              <button
                class="btn danger solid"
                disabled={typed !== "DELETE"}
                onClick={() => guard(api.deleteAccount, "Could not delete the account.").then((ok) => ok && onLoggedOut())}
              >
                Delete everything
              </button>
              <button class="btn" onClick={() => { setWipe("idle"); setTyped(""); }}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
