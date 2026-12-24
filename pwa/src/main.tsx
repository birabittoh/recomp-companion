import { render } from "preact";
import { App } from "./app";
import { BASE, withBase } from "./base";
import { initI18n } from "./i18n";
import "./install";
import { applyBrandFont } from "./theme";
import "./styles.css";

applyBrandFont();
void initI18n().then(() => render(<App />, document.getElementById("app")!));

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register(withBase("/sw.js"), { scope: BASE || "/" }).catch(() => {}));
}
