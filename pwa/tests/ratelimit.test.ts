import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, call, cooldownMs } from "../src/api";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("429 back off", () => {
  it("waits out Retry-After without touching the network", async () => {
    vi.useFakeTimers();
    let n = 0;
    vi.stubGlobal("fetch", () => {
      n++;
      return Promise.resolve(
        n === 1
          ? new Response(JSON.stringify({ ok: false, error: "rate_limited" }), { status: 429, headers: { "retry-after": "7" } })
          : new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
    });
    await expect(call("GET", "/api/v1/me")).rejects.toMatchObject({ status: 429 });
    expect(cooldownMs()).toBe(7000);
    await expect(call("GET", "/api/v1/me")).rejects.toBeInstanceOf(ApiError);
    expect(n).toBe(1);
    vi.advanceTimersByTime(7000);
    expect(cooldownMs()).toBe(0);
    await expect(call("GET", "/api/v1/me")).resolves.toEqual({ ok: true });
    expect(n).toBe(2);
  });
});
