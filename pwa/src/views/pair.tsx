import { useEffect, useState } from "preact/hooks";
import { ApiError, api, isNetworkError, loginUrl } from "../api";
import { Icon } from "../icons";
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

const MESSAGES: Record<string, string> = {
  not_found: "That code is not valid any more. Ask the game for a new one.",
  expired: "That code has expired. Ask the game for a new one.",
  bad_code: "That does not look like a pairing code.",
  already_claimed: "That code was already used.",
};

const explain = (e: unknown) =>
  isNetworkError(e) ? "Could not reach the server. Check your connection." : MESSAGES[(e as ApiError).code] ?? `Something went wrong (${(e as ApiError).code}).`;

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
          <h1>Pair your game</h1>
          <p class="muted">Enter the 8 character code shown in the game.</p>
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
              aria-label="Pairing code"
              placeholder="XXXX-XXXX"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck={false}
              value={typed}
              onInput={(e) => setTyped((e.target as HTMLInputElement).value)}
            />
            {typed && !isValidPairCode(normalizePairCode(typed)) && normalizePairCode(typed).length >= 8 && (
              <span class="small" style={{ color: "var(--danger)" }}>That does not look like a pairing code.</span>
            )}
            <button class="btn primary block" type="submit" disabled={!isValidPairCode(normalizePairCode(typed))}>Continue</button>
          </form>
          <a class="muted" href="/">Back</a>
        </>
      )}

      {step.s === "login" && (
        <>
          <h1>Log in to pair</h1>
          <div class="code">{formatPairCode(code)}</div>
          <p class="muted">Log in first, then you can confirm the pairing.</p>
          {(!step.cfg || step.cfg.discord_enabled) && (
            <a class="btn primary" data-native href={loginUrl(next)}>Log in with Discord</a>
          )}
          {step.cfg?.dev_login && <a class="btn" data-native href={loginUrl(next, true)}>Dev login</a>}
        </>
      )}

      {(step.s === "confirm" || step.s === "claiming") && (
        <>
          <h1>Pair {step.info.device_name} for {step.info.game_title}?</h1>
          <div class="code">{formatPairCode(code)}</div>
          <p class="muted">
            {step.info.platform ? `${step.info.platform}. ` : ""}This links the game to your account so it can report your progress.
          </p>
          <div class="row">
            <button class="btn primary" disabled={step.s === "claiming"} onClick={() => claim(step.info)}>
              {step.s === "claiming" ? "Pairing…" : "Pair"}
            </button>
            <a class="btn" href="/">Cancel</a>
          </div>
        </>
      )}

      {step.s === "done" && (
        <>
          <div class="success"><Check /></div>
          <h1>Paired</h1>
          <p>Look at your game: {step.info.device_name} should now say it is connected.</p>
          <a class="btn primary" href={step.info.game_id ? `/games/${encodeURIComponent(step.info.game_id)}` : "/"}>
            Open companion
          </a>
        </>
      )}

      {step.s === "error" && (
        <>
          <h1>Could not pair</h1>
          <p class="muted" role="alert">{step.msg}</p>
          <div class="row">
            <a class="btn" href="/pair">Enter another code</a>
            <a class="btn" href="/"><Icon name="home" style={{ width: "18px" }} /> Home</a>
          </div>
        </>
      )}
    </div>
  );
}
