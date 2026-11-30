import { useEffect, useState } from "preact/hooks";
import { ApiError, api, isNetworkError, loginUrl } from "../api";
import { Icon } from "../icons";
import { t } from "../i18n";
import { formatPairCode, isValidPairCode, normalizePairCode } from "../pair";
import { navigate } from "../router";
import type { AppConfig, PairInfo } from "../types";
import { Check, Spinner } from "../ui";

type Step =
  | { s: "checking" }
  | { s: "entry" }
  | { s: "login"; cfg: AppConfig | null }
  | { s: "confirm"; info: PairInfo }
  | { s: "claiming"; info: PairInfo }
  | { s: "done"; info: PairInfo }
  | { s: "error"; msg: string };

const messages = (): Record<string, string> => ({
  not_found: t("That code is not valid any more. Ask the game for a new one."),
  expired: t("That code has expired. Ask the game for a new one."),
  bad_code: t("That does not look like a pairing code."),
  already_claimed: t("That code was already used."),
});

const explain = (e: unknown) =>
  isNetworkError(e) ? t("Could not reach the server. Check your connection.") : messages()[(e as ApiError).code] ?? t("Something went wrong ({code}).", { code: (e as ApiError).code });

export function PairView({ params }: { params: URLSearchParams }) {
  const raw = params.get("code") ?? "";
  const code = normalizePairCode(raw);
  const [step, setStep] = useState<Step>(isValidPairCode(code) ? { s: "checking" } : { s: "entry" });
  const [typed, setTyped] = useState("");

  useEffect(() => {
    if (!isValidPairCode(code)) {
      setStep({ s: "entry" });
      return;
    }
    let live = true;
    setStep({ s: "checking" });
    (async () => {
      try {
        await api.me();
      } catch (e) {
        if (!live) return;
        if (e instanceof ApiError && e.unauthorized) {
          const cfg = await api.config().catch(() => null);
          if (live) setStep({ s: "login", cfg });
        } else setStep({ s: "error", msg: explain(e) });
        return;
      }
      try {
        const info = await api.pairInfo(code);
        if (live) setStep({ s: "confirm", info });
      } catch (e) {
        if (live) setStep({ s: "error", msg: explain(e) });
      }
    })();
    return () => {
      live = false;
    };
  }, [code]);

  const claim = async (info: PairInfo) => {
    setStep({ s: "claiming", info });
    try {
      await api.claim(code);
      setStep({ s: "done", info });
    } catch (e) {
      setStep({ s: "error", msg: explain(e) });
    }
  };

  const next = `/pair?code=${code}`;
  return (
    <div class="center" style={{ minHeight: "80vh", alignContent: "center" }}>
      {step.s === "checking" && <Spinner />}

      {step.s === "entry" && (
        <>
          <h1>{t("Pair your game")}</h1>
          <p class="muted">{t("Enter the 8 character code shown in the game.")}</p>
          <form
            style={{ width: "100%", maxWidth: "320px", display: "grid", gap: "12px" }}
            onSubmit={(e) => {
              e.preventDefault();
              const c = normalizePairCode(typed);
              if (isValidPairCode(c)) navigate(`/pair?code=${c}`);
            }}
          >
            <input
              class="text"
              aria-label={t("Pairing code")}
              placeholder="XXXX-XXXX"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck={false}
              value={typed}
              onInput={(e) => setTyped((e.target as HTMLInputElement).value)}
            />
            {typed && !isValidPairCode(normalizePairCode(typed)) && normalizePairCode(typed).length >= 8 && (
              <span class="small" style={{ color: "var(--danger)" }}>{t("That does not look like a pairing code.")}</span>
            )}
            <button class="btn primary block" type="submit" disabled={!isValidPairCode(normalizePairCode(typed))}>{t("Continue")}</button>
          </form>
          <a class="muted" href="/">{t("Back")}</a>
        </>
      )}

      {step.s === "login" && (
        <>
          <h1>{t("Log in to pair")}</h1>
          <div class="code">{formatPairCode(code)}</div>
          <p class="muted">{t("Log in first, then you can confirm the pairing.")}</p>
          {(!step.cfg || step.cfg.discord_enabled) && (
            <a class="btn primary" data-native href={loginUrl(next)}>{t("Log in with Discord")}</a>
          )}
          {step.cfg?.dev_login && <a class="btn" data-native href={loginUrl(next, true)}>{t("Dev login")}</a>}
        </>
      )}

      {(step.s === "confirm" || step.s === "claiming") && (
        <>
          <h1>{t("Pair {device} for {game}?", { device: step.info.device_name, game: step.info.game_title })}</h1>
          <div class="code">{formatPairCode(code)}</div>
          <p class="muted">
            {step.info.platform ? `${step.info.platform}. ` : ""}{t("This links the game to your account so it can report your progress.")}
          </p>
          <div class="row">
            <button class="btn primary" disabled={step.s === "claiming"} onClick={() => claim(step.info)}>
              {step.s === "claiming" ? t("Pairing…") : t("Pair")}
            </button>
            <a class="btn" href="/">{t("Cancel")}</a>
          </div>
        </>
      )}

      {step.s === "done" && (
        <>
          <div class="success"><Check /></div>
          <h1>{t("Paired")}</h1>
          <p>{t("Look at your game: {device} should now say it is connected.", { device: step.info.device_name })}</p>
          <a class="btn primary" href={step.info.game_id ? `/games/${encodeURIComponent(step.info.game_id)}` : "/"}>
            {t("Open companion")}
          </a>
        </>
      )}

      {step.s === "error" && (
        <>
          <h1>{t("Could not pair")}</h1>
          <p class="muted" role="alert">{step.msg}</p>
          <div class="row">
            <a class="btn" href="/pair">{t("Enter another code")}</a>
            <a class="btn" href="/"><Icon name="home" style={{ width: "18px" }} /> {t("Home")}</a>
          </div>
        </>
      )}
    </div>
  );
}
