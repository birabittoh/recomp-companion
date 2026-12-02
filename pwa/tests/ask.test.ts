import { afterEach, describe, expect, it, vi } from "vitest";
import { AskError, ask } from "../src/ask";

const res = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));
afterEach(() => vi.unstubAllGlobals());

const script = (...steps: Array<[number, unknown]>) => {
  const calls: string[] = [];
  let i = 0;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    const [s, b] = steps[Math.min(i++, steps.length - 1)];
    return res(s, b);
  });
  return calls;
};

describe("ask", () => {
  it("queues, polls and resolves with the data", async () => {
    const calls = script(
      [200, { ok: true, id: "r_1", expires_in: 60 }],
      [200, { ok: true, status: "sent" }],
      [200, { ok: true, status: "done", data: { label: "Harbor" } }],
    );
    const data = await ask("g", "location", { a: 1 }, { intervalMs: 1 });
    expect(data).toEqual({ label: "Harbor" });
    expect(calls).toEqual([
      "POST /api/v1/games/g/requests",
      "GET /api/v1/games/g/requests/r_1",
      "GET /api/v1/games/g/requests/r_1",
    ]);
  });

  it("maps 409 to offline", async () => {
    script([409, { ok: false, error: "offline" }]);
    await expect(ask("g", "party")).rejects.toMatchObject({ reason: "offline" });
  });

  it("reports expired requests", async () => {
    script([200, { ok: true, id: "r" }], [200, { ok: true, status: "expired" }]);
    await expect(ask("g", "party", {}, { intervalMs: 1 })).rejects.toMatchObject({ reason: "expired" });
  });

  it("reports a game side failure and a timeout", async () => {
    script([200, { ok: true, id: "r" }], [200, { status: "done", ok: false, data: null }]);
    await expect(ask("g", "x", {}, { intervalMs: 1 })).rejects.toBeInstanceOf(AskError);
    script([200, { ok: true, id: "r" }], [200, { ok: true, status: "pending" }]);
    await expect(ask("g", "x", {}, { intervalMs: 5, timeoutMs: 20 })).rejects.toMatchObject({ reason: "timeout" });
  });
});
