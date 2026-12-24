import { useEffect, useState } from "preact/hooks";
import { ApiError, api, savePreviewUrl } from "../api";
import { formatDate } from "../format";
import { t } from "../i18n";
import type { CloudSave, CloudSaves } from "../types";
import { Spinner } from "../ui";

const kind = (k: CloudSave["kind"]): string =>
  k === "forced" ? t("Saved over a newer save") : k === "backup" ? t("Kept as a backup") : k === "restore" ? t("Restored") : t("Saved");

/** The picture a save holds; nothing when it has none. */
function Preview({ g, s }: { g: CloudSaves; s: CloudSave }) {
  const [bad, setBad] = useState(false);
  if (!g.preview || bad) return null;
  return <img class="save-preview" src={savePreviewUrl(g.game_id, s.rev, s.hash)} alt="" loading="lazy" onError={() => setBad(true)} />;
}

/**
 * The cloud saves the account has (spec 4.6): per game, or per slot of a game with several, the save devices start from, and the
 * revisions kept before it, each one downloadable as a save file or made the current one again.
 */
export function CloudSavesSection({ onLoggedOut }: { onLoggedOut: () => void }) {
  const [games, setGames] = useState<CloudSaves[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);

  const load = () =>
    api.saves().then(setGames, (e) => {
      if (e instanceof ApiError && e.unauthorized) onLoggedOut();
      setGames([]);
      setError(t("Could not load your cloud saves."));
    });
  useEffect(() => void load(), []);

  if (games === null) return <Spinner />;
  if (!games.length && !error) return null;

  const restore = async (g: CloudSaves, s: CloudSave) => {
    try {
      await api.restoreSave(g.game_id, s.rev);
      setConfirm(null);
      await load();
    } catch {
      setError(t("Could not restore that save."));
    }
  };

  return (
    <>
      <h2 class="section-title" id="saves">{t("Cloud saves")}</h2>
      {error && <div class="card empty">{error}</div>}
      {games.map((g, i) => {
        const id = `${g.game_id}:${g.slot ?? 0}`;
        const slotted = (g.slots ?? 1) > 1;
        const several = games.some((x) => x.game_id !== g.game_id);
        const first = games[i - 1]?.game_id !== g.game_id;
        const head = g.saves.find((s) => s.rev === g.head);
        const older = g.saves.filter((s) => s.rev !== g.head);
        return (
          <div class="card" key={id}>
            {several && first && <div><b>{g.game_title}</b></div>}
            {slotted && <b>{t("Slot {n}", { n: (g.slot ?? 0) + 1 })}</b>}
            {head ? (
              <div class="row" style={{ flexWrap: "nowrap" }}>
                <Preview key={head.rev} g={g} s={head} />
                <div class="grow">
                  <div>{t("Current save from {device}, {when}", { device: head.device_name || t("this app"), when: formatDate(head.saved_at) })}</div>
                  {!slotted && (
                    <div class="muted small">
                      {g.holder ? t("Playing on {device}", { device: g.holder.device_name }) : t("Every device loads it when the game starts.")}
                    </div>
                  )}
                </div>
                <a class="btn sm" data-native download href={`/api/v1/saves/${encodeURIComponent(g.game_id)}/${head.rev}`}>{t("Download")}</a>
              </div>
            ) : (
              <div class="muted">{t("No save yet.")}</div>
            )}
            {older.length > 0 && (
              <button class="btn sm" style={{ marginTop: "8px" }} onClick={() => setOpen(open === id ? null : id)}>
                {open === id ? t("Hide older saves") : t("Older saves ({n})", { n: older.length })}
              </button>
            )}
            {open === id && (
              <div class="list" style={{ marginTop: "8px" }}>
                {older.map((s) => {
                  const key = `${g.game_id}:${s.rev}`;
                  return (
                    <div class="item" key={key}>
                      <Preview g={g} s={s} />
                      <div class="body">
                        <div class="title">{formatDate(s.saved_at)} · {s.device_name || t("this app")}</div>
                        <div class="muted small">{kind(s.kind)}</div>
                      </div>
                      {confirm === key ? (
                        <div class="row">
                          <button class="btn sm solid" onClick={() => restore(g, s)}>{t("Use this save")}</button>
                          <button class="btn sm" onClick={() => setConfirm(null)}>{t("Cancel")}</button>
                        </div>
                      ) : (
                        <div class="row">
                          <a class="btn sm" data-native download href={`/api/v1/saves/${encodeURIComponent(g.game_id)}/${s.rev}`}>{t("Download")}</a>
                          <button class="btn sm" aria-label={t("Restore")} onClick={() => setConfirm(key)}>{t("Restore")}</button>
                        </div>
                      )}
                    </div>
                  );
                })}
                <div class="muted small">{slotted ? t("A restored save becomes the current one: each device puts it in this slot.") : t("A restored save becomes the current one: each game loads it at the title screen.")}</div>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
