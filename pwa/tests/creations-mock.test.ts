import { describe, expect, it } from "vitest";
import { creationsMock } from "../mock/creations";
import { pack, initialShots } from "../mock/fixtures";

// The dev mock answers the spec 3.6 rules; these check the ones the Showcase page leans on.
function setup(opts: { loggedIn?: boolean } = {}) {
  let loggedIn = opts.loggedIn ?? true;
  const m = creationsMock({ gameId: pack.id, pack, shots: initialShots, loggedIn: () => loggedIn, name: () => "Mock Player" });
  const call = (method: string, path: string, body?: unknown, query = "") =>
    m.route(method, `/api/v1/games/${pack.id}/${path}`, new URLSearchParams(query), async () => body ?? {});
  return { call, login: (v: boolean) => (loggedIn = v) };
}

describe("creations mock", () => {
  it("answers 401 to owner routes without a session and lets guests read the Showcase", async () => {
    const { call } = setup({ loggedIn: false });
    expect((await call("GET", "creations"))?.status).toBe(401);
    expect((await call("POST", "showcase/c3/vote", { value: 1 }))?.status).toBe(401);
    const list = await call("GET", "showcase");
    expect(list?.status).toBe(200);
    expect((list?.body as any).items.every((i: any) => i.mine === undefined)).toBe(true);
  });

  it("refuses unknown tags and more than three, and filters by all of the tags", async () => {
    const { call } = setup();
    expect(((await call("GET", "showcase", undefined, "tags=room,nope"))?.body as any).error).toBe("bad_tags");
    expect(((await call("GET", "showcase", undefined, "tags=room,garden,night,cozy"))?.body as any).error).toBe("bad_tags");
    const both = (await call("GET", "showcase", undefined, "tags=room,night"))?.body as any;
    expect(both.items.map((i: any) => i.id)).toEqual(["c2"]);
  });

  it("publishes with tags, then the entry is locked", async () => {
    const { call } = setup();
    const made = (await call("POST", "creations", { kind: "look", data: { v: 1, look: {} } }))?.body as any;
    const bad = (await call("POST", `creations/${made.item.id}/publish`, { tags: ["room", "room"] }))?.body as any;
    expect(bad.error).toBe("bad_tags");
    const pub = (await call("POST", `creations/${made.item.id}/publish`, { tags: ["cozy", "room"] }))?.body as any;
    expect(pub.item.tags).toEqual(["room", "cozy"]);
    expect(((await call("PATCH", `creations/${made.item.id}`, { data: {} }))?.body as any).error).toBe("published");
  });

  it("refuses a vote on the own entry and moves the score with votes taken back", async () => {
    const { call } = setup();
    expect(((await call("POST", "showcase/c2/vote", { value: 1 }))?.body as any).error).toBe("own");
    // c4 has one downvote (score 0): the player's own down makes it -1, still shown.
    const down = (await call("POST", "showcase/c4/vote", { value: -1 }))?.body as any;
    expect(down.item.score).toBe(-1);
    expect(down.item.my_vote).toBe(-1);
    const again = (await call("POST", "showcase/c4/vote", { value: 0 }))?.body as any;
    expect(again.item.score).toBe(0);
  });

  it("copies a published look into the caller's pool and refuses photos", async () => {
    const { call } = setup();
    const copied = (await call("POST", "creations/c3/copy"))?.body as any;
    expect(copied.item.published_at).toBeNull();
    expect(copied.item.mine).toBe(true);
    expect(((await call("POST", "creations/c5/copy"))?.body as any).error).toBe("not_copyable");
  });

  it("shares a screenshot once", async () => {
    const { call } = setup();
    const shot = initialShots()[0].id;
    const first = (await call("POST", "creations/photo", { shot_id: shot, ui: false, tags: ["night"] }))?.body as any;
    expect(first.item.kind).toBe("photo");
    expect(first.item.published_at).not.toBeNull();
    expect(first.item.source).toBe(shot);
    expect(((await call("POST", "creations/photo", { shot_id: shot, ui: false, tags: [] }))?.body as any).error).toBe("already_shared");
  });
});
