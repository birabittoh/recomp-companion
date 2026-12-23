import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { api } from "../api";
import { extension } from "../ext";
import { formatBytes } from "../format";
import { locale, t } from "../i18n";
import { shotFilename } from "../save";
import type { GameData, Shot } from "../types";
import { Lightbox } from "./lightbox";

/** The showcase tags when screenshots of this game can be shared, else undefined. */
export const shareTagsOf = (data: GameData): string[] | undefined =>
  data.pack?.showcase?.photos ? data.pack.showcase.tags : undefined;

/** One of the player's screenshots, full screen: interface, share, save and delete. Every page that opens one uses this. */
export function ShotViewer({ gameId, shot, caption, tag, shareTags, onClose, onDeleted, onError }: {
  gameId: string;
  shot: Shot;
  /** Said in place of the shot's own caption (the goal it shows). */
  caption?: string;
  tag?: ComponentChildren;
  /** Given (the pack's showcase tags): the player may share it, with the game's dialog (ext.ts photoShare). */
  shareTags?: string[];
  onClose: () => void;
  onDeleted: (shot: Shot) => void;
  onError: (message: string) => void;
}) {
  // The game's dialog takes the viewer's place, over the page.
  const [sharing, setSharing] = useState(false);
  const Share = shareTags && extension.photoShare;
  if (sharing && Share) return <Share gameId={gameId} shot={shot} tags={shareTags} onClose={onClose} />;
  const remove = async () => {
    try {
      await api.deleteScreenshot(shot.id);
      onDeleted(shot);
    } catch {
      onError(t("Could not delete that screenshot."));
    }
  };
  // A timeline kept from an older server has no size in bytes.
  const meta = [new Date(shot.taken_at * 1000).toLocaleString(locale()), `${shot.width}×${shot.height}`, ...(shot.bytes ? [formatBytes(shot.bytes)] : [])];
  return (
    <Lightbox
      url={shot.url}
      uiUrl={shot.ui_url}
      caption={caption ?? shot.caption}
      meta={meta.join(" · ")}
      filename={shotFilename(gameId, shot.taken_at, shot.kind, shot.variant)}
      tag={tag}
      onClose={onClose}
      onDelete={remove}
      onShare={Share ? () => setSharing(true) : undefined}
    />
  );
}
