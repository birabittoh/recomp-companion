import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { t } from "./i18n";
import type { User } from "./types";
import { formatDate, presenceLabel } from "./format";
import { Icon } from "./icons";
import { canGoBack } from "./router";

export const Spinner = () => <div class="spinner" role="status" aria-label={t("Loading")} />;

export function Bar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div class="bar" role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

/** HP bar as in the game: one red to green gradient over the whole track, the fill only reveals its left part. */
export function HpBar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div class="bar hp" role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <i style={{ width: `${pct}%`, backgroundSize: `${pct > 0 ? 10000 / pct : 100}% 100%` }} />
    </div>
  );
}

export function Ring({ percent, label }: { percent: number; label: string }) {
  const r = 62;
  const c = 2 * Math.PI * r;
  return (
    <div class="ring" role="img" aria-label={`${percent}% ${label}`}>
      <svg viewBox="0 0 148 148">
        <defs>
          <linearGradient id="ring-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="var(--primary)" />
            <stop offset="1" stop-color="var(--accent)" />
          </linearGradient>
        </defs>
        <circle class="track" cx="74" cy="74" r={r} fill="none" stroke-width="12" />
        <circle class="value" cx="74" cy="74" r={r} fill="none" stroke-width="12" stroke-dasharray={c} stroke-dashoffset={c * (1 - percent / 100)} />
      </svg>
      <div class="label">
        <b>{percent}%</b>
        <span>{label}</span>
      </div>
    </div>
  );
}

export function Avatar({ user }: { user: User }) {
  return user.avatar_url ? (
    <img class="avatar" src={user.avatar_url} alt="" referrerpolicy="no-referrer" />
  ) : (
    <span class="avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>
  );
}

export function StaleBanner({ at, onRetry }: { at: number; onRetry: () => void }) {
  return (
    <div class="banner" role="status">
      <span>{t("Offline. Showing data last synced {when}.", { when: formatDate(Math.floor(at / 1000)) })}</span>
      <button class="btn sm" onClick={onRetry}>{t("Retry")}</button>
    </div>
  );
}

export const ErrorBanner = ({ children }: { children: ComponentChildren }) => (
  <div class="banner error" role="alert"><span>{children}</span></div>
);

export const Check = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

export function TopBar(props: {
  title: string;
  back?: string;
  icon?: string | null;
  user?: User;
  onSpoilers?: (v: boolean) => void;
  sub?: ComponentChildren;
}) {
  const on = !!props.user?.settings?.spoilers;
  const [hint, setHint] = useState("");
  useEffect(() => {
    if (!hint) return;
    const h = setTimeout(() => setHint(""), 2000);
    return () => clearTimeout(h);
  }, [hint]);
  return (
    <header class="top">
      {props.back && (
        <a
          class="icon-btn"
          href={props.back}
          aria-label={t("Back")}
          onClick={(e) => {
            if (!canGoBack() || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
            e.preventDefault();
            e.stopPropagation();
            history.back();
          }}
        >
          <Icon name="back" />
        </a>
      )}
      {props.icon && <img class="game-icon" src={props.icon} alt="" />}
      <div class="grow">
        <h1>{props.title}</h1>
        {props.sub}
      </div>
      {props.user && props.onSpoilers && (
        <span class="eye-wrap">
          <button class="icon-btn" aria-pressed={on} aria-label={on ? t("Hide spoilers") : t("Show spoilers")} title={on ? t("Hide spoilers") : t("Show spoilers")} onClick={() => { props.onSpoilers!(!on); setHint(on ? t("Spoilers hidden") : t("Spoilers shown")); }}>
            <Icon name={on ? "eye" : "eyeOff"} />
          </button>
          {hint && <span class="eye-hint" role="status">{hint}</span>}
        </span>
      )}
      {props.user && (
        <a href="/settings" aria-label={t("Account and devices")}><Avatar user={props.user} /></a>
      )}
    </header>
  );
}

/** Scrolls the element tagged data-focus=<id> into view and flags it for a moment; returns the flagged id. */
export function useFlash(id: string | null | undefined): string | null {
  const [on, setOn] = useState<string | null>(id ?? null);
  useEffect(() => {
    if (!id) return;
    setOn(id);
    const el = Array.from(document.querySelectorAll("[data-focus]")).find((e) => e.getAttribute("data-focus") === id);
    el?.scrollIntoView?.({ block: "center" });
    const h = setTimeout(() => setOn(null), 2500);
    return () => clearTimeout(h);
  }, [id]);
  return id && on === id ? id : null;
}

export function PresencePill({ online, playing, last_seen, label }: { online?: boolean; playing?: boolean; last_seen?: number | null; label?: string | null }) {
  const text = presenceLabel({ online, playing, last_seen });
  return (
    <span class={`pill${online ? " live" : ""}`}>
      {text}
      {online && playing && label ? `: ${label}` : ""}
    </span>
  );
}

export const CommunityNote = () => (
  <p class="muted small" style={{ margin: "4px 4px 8px" }}>{t("Not enough players yet for community numbers.")}</p>
);

export interface MenuItem {
  label: string;
  href?: string;
  onClick?: () => void;
}

export function KebabMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    // next tick so the opening click does not close it again
    const t = setTimeout(() => document.addEventListener("click", close), 0);
    document.addEventListener("keydown", key);
    return () => {
      clearTimeout(t);
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div class="kebab">
      <button class="icon-btn" aria-label={t("Menu")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="more" />
      </button>
      {open && (
        <div class="menu" role="menu">
          {items.map((it) =>
            it.href ? (
              <a role="menuitem" href={it.href} key={it.label}>{it.label}</a>
            ) : (
              <button role="menuitem" key={it.label} onClick={it.onClick}>{it.label}</button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
