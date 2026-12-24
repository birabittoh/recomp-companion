import { Icon } from "../icons";
import { t } from "../i18n";
import { dismissInstall, promptInstall, useInstall } from "../install";
import type { InstallWay } from "../install";

function describe(way: InstallWay): string {
  switch (way) {
    case "prompt": return t("Open it like any other app, in its own window.");
    case "ios": return t("Open the Share menu, then choose “Add to Home Screen”.");
    case "mac": return t("In the menu bar choose File, then “Add to Dock”.");
    case "firefox": return t("Open the browser menu and choose “Add to Home screen”.");
    case "menu": return t("If it is not installed yet, look for the install option in the browser menu.");
  }
}

const InstallButton = () => <button class="btn sm primary" onClick={() => void promptInstall()}>{t("Install")}</button>;

/** On the home of a player with a paired game, until installed or closed. */
export function InstallCard() {
  const { way, dismissed } = useInstall();
  // "menu" is also what an installed app looks like from a browser tab: only the settings mention it.
  if (!way || way === "menu" || dismissed) return null;
  return (
    <section class="card install-card" aria-label={t("Install the app")}>
      <div class="grow">
        <b>{t("Install the app")}</b>
        <div class="muted small">{describe(way)}</div>
      </div>
      {way === "prompt" && <InstallButton />}
      <button class="icon-btn" aria-label={t("Close")} onClick={dismissInstall}><Icon name="close" /></button>
    </section>
  );
}

export function InstallRow() {
  const { way } = useInstall();
  if (!way) return null;
  return (
    <div class="card pref">
      <span class="grow"><b>{t("Install the app")}</b><span class="muted small desc">{describe(way)}</span></span>
      {way === "prompt" && <InstallButton />}
    </div>
  );
}
