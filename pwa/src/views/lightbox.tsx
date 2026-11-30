import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../icons";
import { t } from "../i18n";
import { saveImage } from "../save";

export function SaveButton({ url, filename, class: cls = "icon-btn" }: { url: string; filename: string; class?: string }) {
  const [note, setNote] = useState("");
  return (
    <button
      class={cls}
      aria-label={t("Save image")}
      title={note || t("Save image")}
      onClick={async (e) => {
        e.stopPropagation();
        const r = await saveImage(url, filename);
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
  caption?: string | null;
  meta?: string;
  filename: string;
  tag?: ComponentChildren;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const { onClose } = props;
  const [sure, setSure] = useState(false);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div class="lightbox" role="dialog" aria-modal="true" aria-label={t("Screenshot")}>
      <div class="stage" onClick={onClose}>
        <img src={props.url} alt={props.caption ?? ""} onClick={(e) => e.stopPropagation()} />
      </div>
      <div class="bar2">
        <div class="grow">
          <div>{props.caption} {props.tag}</div>
          {props.meta && <div class="small" style={{ opacity: 0.7 }}>{props.meta}</div>}
        </div>
        <SaveButton url={props.url} filename={props.filename} />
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
