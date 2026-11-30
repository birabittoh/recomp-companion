import { ApiError, call } from "./api";
import { t } from "./i18n";

export type AskFailure = "offline" | "expired" | "failed" | "timeout" | "error";

export class AskError extends Error {
  constructor(public reason: AskFailure) {
    super(reason);
  }
}

export interface AskOptions {
  intervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Queues a request for the running game and polls until it answers. Resolves with the game's `data`. */
export async function ask<T = unknown>(
  gameId: string,
  type: string,
  params: Record<string, unknown> = {},
  { intervalMs = 1000, timeoutMs = 60_000, signal }: AskOptions = {},
): Promise<T> {
  const base = `/api/v1/games/${encodeURIComponent(gameId)}/requests`;
  let id: string;
  try {
    id = (await call<{ id: string }>("POST", base, { type, params })).id;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) throw new AskError("offline");
    throw e;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(intervalMs);
    if (signal?.aborted) throw new AskError("error");
    let r: { status: string; ok?: boolean; data?: T };
    try {
      r = await call("GET", `${base}/${encodeURIComponent(id)}`);
    } catch (e) {
      // The game's own answer can carry ok:false on an HTTP 200.
      if (e instanceof ApiError && e.status < 400) throw new AskError("failed");
      throw e;
    }
    if (r.status === "done") {
      if (r.ok === false) throw new AskError("failed");
      return r.data as T;
    }
    if (r.status === "expired") throw new AskError("expired");
  }
  throw new AskError("timeout");
}

export const askMessage = (e: unknown): string =>
  e instanceof AskError
    ? {
        offline: t("The game is not online right now."),
        expired: t("The game did not answer in time."),
        timeout: t("The game did not answer in time."),
        failed: t("The game could not do that."),
        error: t("Cancelled."),
      }[e.reason]
    : t("Could not reach the server.");
