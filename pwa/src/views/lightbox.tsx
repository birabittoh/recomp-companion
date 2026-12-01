import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../icons";
import { t } from "../i18n";
import { compositeLayers, saveBlob, saveImage } from "../save";
import { colourFilter, useSnap, veilOpacity } from "../album";
import type { AlbumEntry } from "../types";

export function SaveButton({ url, uiUrl, filename, class: cls = "icon-btn" }: { url: string; uiUrl?: string; filename: string; class?: string }) {
  const [note, setNote] = useState("");
  return (
    <button
      class={cls}
      aria-label={t("Save image")}
      title={note || t("Save image")}
      onClick={async (e) => {
        e.stopPropagation();
        let r = null;
        // With the UI shown, what is on screen is saved; the plain image is the fallback.
        if (uiUrl) r = await compositeLayers(url, uiUrl).then((b) => saveBlob(b, filename)).catch(() => null);
        r ??= await saveImage(url, filename);
        setNote(r === "cancelled" ? "" : r === "shared" ? t("Shared") : t("Downloading"));
        setTimeout(() => setNote(""), 2500);
      }}
    >
      <Icon name="download" />
      {note && <span class="sr-note" role="status">{note}</span>}
    </button>
  );
}

export function Lightbox(props: {
  url: string;
  uiUrl?: string;
  caption?: string | null;
  meta?: string;
  filename: string;
  tag?: ComponentChildren;
  /** Dialog name; screenshots by default. */
  label?: string;
  /** An album photograph: drawn under its development veil. */
  veil?: AlbumEntry;
  /** False hides the save button. */
  canSave?: boolean;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const { onClose } = props;
  const [sure, setSure] = useState(false);
  const [showUi, setShowUi] = useState(true);
  const ui = props.uiUrl && showUi ? props.uiUrl : undefined;
  const snap = useSnap(props.veil ? veilOpacity(props.veil) : 0);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div class="lightbox" role="dialog" aria-modal="true" aria-label={props.label ?? t("Screenshot")}>
      <div class="stage" onClick={onClose}>
        {props.veil ? (
          <span class={`dev lb${snap ? " snap" : ""}`} onClick={(e) => e.stopPropagation()}>
            {props.url ? <img src={props.url} alt={props.caption ?? ""} style={{ filter: colourFilter(props.veil) }} /> : <span class="blank" />}
            <span class="veil" style={{ opacity: veilOpacity(props.veil) }} />
            {!props.url && <span class="developing">{t("Developing")}</span>}
          </span>
        ) : (
          <>
            <img src={props.url} alt={props.caption ?? ""} onClick={(e) => e.stopPropagation()} />
            {ui && <img class="ui-layer" src={ui} alt="" onClick={(e) => e.stopPropagation()} />}
          </>
        )}
      </div>
      <div class="bar2">
        <div class="grow">
          <div>{props.caption} {props.tag}</div>
          {props.meta && <div class="small" style={{ opacity: 0.7 }}>{props.meta}</div>}
        </div>
        {props.uiUrl && (
          <button class="btn sm" style={{ color: "#fff" }} aria-pressed={showUi} onClick={() => setShowUi(!showUi)}>
            {showUi ? t("Hide UI") : t("Show UI")}
          </button>
        )}
        {props.canSave !== false && <SaveButton url={props.url} uiUrl={ui} filename={props.filename} />}
        {props.onDelete &&
          (sure ? (
            <>
              <button class="btn sm danger solid" onClick={props.onDelete}>{t("Delete")}</button>
              <button class="btn sm" style={{ color: "#fff" }} onClick={() => setSure(false)}>{t("Keep")}</button>
            </>
          ) : (
            <button class="icon-btn" aria-label={t("Delete screenshot")} onClick={() => setSure(true)}><Icon name="trash" /></button>
          ))}
        <button class="icon-btn" aria-label={t("Close")} onClick={onClose}><Icon name="close" /></button>
      </div>
    </div>
  );
}
