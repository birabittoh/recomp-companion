import { render } from "preact";
import { App } from "./app";
import { applyBrandFont } from "./theme";
import "./styles.css";

applyBrandFont();
render(<App />, document.getElementById("app")!);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
