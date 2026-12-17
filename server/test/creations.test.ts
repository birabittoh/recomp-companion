import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { jpeg, mk, shotBody } from "./helpers.js";

type T = ReturnType<typeof mk>;
const G = "/api/v1/games/example";

/** A PNG header (signature and IHDR) with the given size. */
function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8;
  b[25] = 6;
  return b;
}

const image = (buf: Buffer, mime = "image/jpeg") => ({ mime, data: buf.toString("base64") });

/** Every file in the blob store under a prefix. */
function blobs(t: T, prefix = "showcase"): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : out.push(path.join(d, e.name));
  };
  walk(path.join(t.dir, "data", "blobs", prefix));
  return out;
}

const create = (t: T, cookie: string, body: Record<string, unknown> = {}) =>
  t.call("POST", `${G}/creations`, { cookie, body: { kind: "look", data: { v: 1, look: { female: true } }, ...body } });

const publish = (t: T, cookie: string, id: string, tags: string[] = []) => t.call("POST", `${G}/creations/${id}/publish`, { cookie, body: { tags } });

/** A published look by a new user (created and published in one go). */
async function publishedLook(t: T, cookie: string, tags: string[] = [], body: Record<string, unknown> = {}): Promise<string> {
  const c = await create(t, cookie, body);
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const p = await publish(t, cookie, c.json.item.id, tags);
  assert.equal(p.status, 200, JSON.stringify(p.json));
  // The test clock is fixed: move it on so "new" has an order.
  t.clock.t += 1000;
  return c.json.item.id as string;
}

/** Pairs a device for the example game (screenshots need one). */
const pairDevice = async (t: T, cookie: string): Promise<string> => (await t.pair(cookie)).token;

/** Writes a pack without a showcase field into the test's own packs folder and reloads the registry. */
function dropShowcase(t: T): void {
  const f = path.join(t.dir, "packs", "example", "pack.json");
  const pack = JSON.parse(fs.readFileSync(f, "utf8"));
  delete pack.showcase;
  fs.writeFileSync(f, JSON.stringify(pack));
  t.ctx.packs.load();
}

test("routes answer 404 for a pack without showcase; owner routes need a session; public ones do not", async () => {
  const t = mk();
  try {
    const cookie = await t.login();
    const id = await publishedLook(t, cookie, ["a"]);
    assert.equal((await t.call("GET", `${G}/creations`)).status, 401);
    assert.equal((await t.call("POST", `${G}/creations`, { body: { kind: "look", data: {} } })).status, 401);
    assert.equal((await t.call("GET", `${G}/showcase`)).status, 200);
    assert.equal((await t.call("GET", `${G}/showcase/tags`)).status, 200);
    assert.equal((await t.call("GET", `${G}/showcase/${id}`)).status, 200);
    dropShowcase(t);
    assert.equal((await t.call("GET", `${G}/showcase`)).json.error, "not_found");
    assert.equal((await t.call("GET", `${G}/showcase`)).status, 404);
    assert.equal((await t.call("GET", `${G}/creations`, { cookie })).status, 404);
    assert.equal((await t.call("GET", `${G}/showcase/${id}/image`)).status, 404);
    assert.equal((await t.call("GET", "/api/v1/games/nope/showcase")).status, 404);
  } finally {
    await t.close();
  }
});

test("create, list own, patch, delete; patch after publish is refused; other users' ids are 404", async () => {
  const t = mk();
  try {
    const alice = await t.login("alice");
    const bob = await t.login("bob");
    const c = await create(t, alice);
    assert.equal(c.status, 200);
    const id = c.json.item.id as string;
    assert.match(id, /^cr_/);
    assert.equal(c.json.item.published_at, null);
    assert.deepEqual(c.json.item.tags, []);
    assert.equal(c.json.item.mine, true);

    const list = await t.call("GET", `${G}/creations`, { cookie: alice });
    assert.equal(list.json.max, 100);
    assert.deepEqual(list.json.items.map((i: any) => i.id), [id]);

    const patched = await t.call("PATCH", `${G}/creations/${id}`, { cookie: alice, body: { data: { v: 1, look: { female: false } } } });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.item.data.look.female, false);

    assert.equal((await t.call("PATCH", `${G}/creations/${id}`, { cookie: bob, body: { data: { v: 1 } } })).status, 404);
    assert.equal((await t.call("DELETE", `${G}/creations/${id}`, { cookie: bob })).status, 404);
    assert.equal((await t.call("POST", `${G}/creations/${id}/publish`, { cookie: bob, body: { tags: [] } })).status, 404);

    assert.equal((await publish(t, alice, id, ["a"])).status, 200);
    const after = await t.call("PATCH", `${G}/creations/${id}`, { cookie: alice, body: { data: { v: 1 } } });
    assert.equal(after.status, 409);
    assert.equal(after.json.error, "published");

    assert.equal((await t.call("DELETE", `${G}/creations/${id}`, { cookie: alice })).status, 200);
    assert.equal((await t.call("GET", `${G}/creations`, { cookie: alice })).json.items.length, 0);
  } finally {
    await t.close();
  }
});

test("data and pictures are checked; a replaced picture leaves no blob behind", async () => {
  const t = mk();
  try {
    const cookie = await t.login();
    const bad = async (body: Record<string, unknown>, status: number, code: string) => {
      const r = await create(t, cookie, body);
      assert.equal(r.status, status, JSON.stringify(r.json));
      assert.equal(r.json.error, code);
    };
    await bad({ data: [1, 2] }, 400, "bad_data");
    await bad({ data: null }, 400, "bad_data");
    await bad({ data: { big: "x".repeat(33 * 1024) } }, 413, "too_large");
    await bad({ image: { mime: "image/png", data: jpeg(64, 48).toString("base64") } }, 400, "bad_image");
    await bad({ image: image(Buffer.from("hello")) }, 400, "bad_image");
    await bad({ image: image(jpeg(513, 10)) }, 400, "bad_image");
    await bad({ image: image(jpeg(64, 48, 70 * 1024)) }, 413, "too_large");
    await bad({ kind: "nope" }, 400, "bad_kind");

    const first = await create(t, cookie, { image: image(png(64, 48), "image/png") });
    assert.equal(first.status, 200);
    assert.equal(first.json.item.image.width, 64);
    const id = first.json.item.id as string;
    const served = await t.call("GET", `${G}/showcase/${id}/image?v=${first.json.item.image.url.split("v=")[1]}`, { cookie });
    assert.equal(served.status, 200);
    assert.equal(served.res.headers.get("content-type"), "image/png");
    const before = blobs(t);
    assert.equal(before.length, 1);

    const replaced = await t.call("PATCH", `${G}/creations/${id}`, { cookie, body: { image: image(jpeg(32, 32)) } });
    assert.equal(replaced.status, 200);
    const after = blobs(t);
    assert.equal(after.length, 1);
    assert.notEqual(after[0], before[0]);

    const removed = await t.call("PATCH", `${G}/creations/${id}`, { cookie, body: { image: null } });
    assert.equal(removed.json.item.image, null);
    assert.equal(blobs(t).length, 0);
  } finally {
    await t.close();
  }
});

test("publishing validates tags; private entries are hidden from everyone else", async () => {
  const t = mk();
  try {
    const alice = await t.login("alice");
    const bob = await t.login("bob");
    const c = await create(t, alice, { image: image(jpeg(64, 48)) });
    const id = c.json.item.id as string;
    for (const tags of [["a", "b", "c", "d"], ["a", "a"], ["z"]]) {
      const r = await publish(t, alice, id, tags);
      assert.equal(r.status, 400);
      assert.equal(r.json.error, "bad_tags");
    }
    assert.equal((await publish(t, alice, id, ["b", "a"])).json.item.tags.join(","), "a,b");
    assert.equal((await publish(t, alice, id, [])).status, 409);

    const priv = await create(t, alice);
    const privId = priv.json.item.id as string;
    const list = await t.call("GET", `${G}/showcase`);
    assert.deepEqual(list.json.items.map((i: any) => i.id), [id]);
    assert.equal((await t.call("GET", `${G}/showcase/${privId}`, { cookie: bob })).status, 404);
    assert.equal((await t.call("GET", `${G}/showcase/${privId}/image`, { cookie: bob })).status, 404);
    assert.equal((await t.call("GET", `${G}/showcase/${privId}`, { cookie: alice })).status, 200);
    // A published picture is public, with an immutable cache header once its version matches.
    const url = c.json.item.image.url as string;
    const pub = await t.call("GET", `${G}/showcase/${id}/image?v=${url.split("v=")[1]}`);
    assert.equal(pub.status, 200);
    assert.match(pub.res.headers.get("cache-control") ?? "", /immutable/);
    assert.equal((await t.call("GET", `${G}/showcase/${privId}/image`, { cookie: alice })).status, 404);
    assert.equal((await t.call("GET", `${G}/showcase/${id}/image`, { cookie: bob })).status, 200);
  } finally {
    await t.close();
  }
});

test("the showcase filters by kind and tags (AND), sorts by top or new, pages and counts tags", async () => {
  const t = mk();
  try {
    const alice = await t.login("alice");
    const bob = await t.login("bob");
    const carol = await t.login("carol");
    const x = await publishedLook(t, alice, ["a"]);
    const y = await publishedLook(t, bob, ["a", "b"]);
    const z = await publishedLook(t, carol, ["b"]);
    // Bob's entry gets an upvote (score 2); x and z have 1, and the newer one, z, comes first.
    assert.equal((await t.call("POST", `${G}/showcase/${y}/vote`, { cookie: alice, body: { value: 1 } })).status, 200);

    const ids = async (q: string) => (await t.call("GET", `${G}/showcase${q}`)).json.items.map((i: any) => i.id);
    assert.deepEqual(await ids("?sort=top"), [y, z, x]);
    assert.deepEqual(await ids("?sort=new"), [z, y, x]);
    assert.deepEqual(await ids("?kind=look&tags=a"), [y, x]);
    assert.deepEqual(await ids("?tags=a,b"), [y]);
    assert.deepEqual(await ids("?kind=photo"), []);
    assert.equal((await t.call("GET", `${G}/showcase?tags=a,zz`)).status, 400);
    assert.equal((await t.call("GET", `${G}/showcase?tags=a,b,c,d`)).status, 400);
    assert.equal((await t.call("GET", `${G}/showcase?kind=nope`)).status, 400);
    assert.equal((await t.call("GET", `${G}/showcase?limit=49`)).status, 400);
    assert.equal((await t.call("GET", `${G}/showcase?sort=hot`)).status, 400);

    const page1 = await t.call("GET", `${G}/showcase?sort=new&limit=2`);
    assert.equal(page1.json.items.length, 2);
    assert.equal(page1.json.more, true);
    const page2 = await t.call("GET", `${G}/showcase?sort=new&limit=2&offset=2`);
    assert.deepEqual(page2.json.items.map((i: any) => i.id), [x]);
    assert.equal(page2.json.more, false);

    const counts = await t.call("GET", `${G}/showcase/tags`);
    assert.deepEqual(counts.json.counts, { a: 2, b: 2 });
    assert.deepEqual((await t.call("GET", `${G}/showcase/tags?kind=photo`)).json.counts, {});
  } finally {
    await t.close();
  }
});

test("votes: own entry refused; up, down, back to zero; the score is 1 + up - down", async () => {
  const t = mk();
  try {
    const alice = await t.login("alice");
    const bob = await t.login("bob");
    const id = await publishedLook(t, alice, ["a"]);
    const vote = (cookie: string, value: number) => t.call("POST", `${G}/showcase/${id}/vote`, { cookie, body: { value } });
    assert.equal(
      (await t.call("POST", `${G}/showcase/${id}/vote`, { cookie: alice, body: { value: 1 } })).json.error,
      "own",
    );
    assert.equal((await vote(bob, 2)).json.error, "bad_vote");
    assert.equal((await t.call("GET", `${G}/showcase/${id}`, { cookie: alice })).json.item.score, 1);
    let r = await vote(bob, 1);
    assert.equal(r.json.item.score, 2);
    assert.equal(r.json.item.my_vote, 1);
    r = await vote(bob, -1);
    assert.equal(r.json.item.score, 0);
    assert.equal(r.json.item.my_vote, -1);
    r = await vote(bob, 0);
    assert.equal(r.json.item.score, 1);
    assert.equal(r.json.item.my_vote, 0);
    assert.equal((await t.call("POST", `${G}/showcase/nope/vote`, { cookie: bob, body: { value: 1 } })).status, 404);
  } finally {
    await t.close();
  }
});

test("two downvotes from two other users delete the entry and its pictures when the floor is -1", async () => {
  const t = mk({ RCOMP_SHOWCASE_DELETE_SCORE: "-1" });
  try {
    const alice = await t.login("alice");
    const bob = await t.login("bob");
    const carol = await t.login("carol");
    const c = await create(t, alice, { image: image(jpeg(64, 48)) });
    const id = c.json.item.id as string;
    await publish(t, alice, id, ["a"]);
    assert.equal(blobs(t).length, 1);
    const down = (cookie: string) => t.call("POST", `${G}/showcase/${id}/vote`, { cookie, body: { value: -1 } });
    assert.equal((await down(bob)).json.item.score, 0);
    const gone = await down(carol);
    assert.deepEqual(gone.json, { ok: true, deleted: true });
    assert.equal((await t.call("GET", `${G}/showcase/${id}`)).status, 404);
    assert.equal(blobs(t).length, 0);
  } finally {
    await t.close();
  }
});

test("copying a published look gives the caller a private copy with its own picture; photos cannot be copied", async () => {
  const t = mk();
  try {
    const alice = await t.login("alice");
    const bob = await t.login("bob");
    const c = await create(t, alice, { image: image(jpeg(64, 48)) });
    const id = c.json.item.id as string;
    await publish(t, alice, id, ["a"]);
    const copy = await t.call("POST", `${G}/creations/${id}/copy`, { cookie: bob });
    assert.equal(copy.status, 200);
    assert.equal(copy.json.item.published_at, null);
    assert.equal(copy.json.item.mine, true);
    assert.deepEqual(copy.json.item.data, { v: 1, look: { female: true } });
    assert.equal(blobs(t).length, 2);
    assert.equal((await t.call("GET", `${G}/creations`, { cookie: bob })).json.items.length, 1);
  } finally {
    await t.close();
  }
});

test("a photo is shared from the caller's screenshot, once, with its interface layer when asked", async () => {
  const t = mk();
  try {
    const alice = await t.login("alice");
    const bob = await t.login("bob");
    const token = await pairDevice(t, alice);
    const shot = await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, { ui_mime: "image/png", ui_data: png(64, 36).toString("base64") }) });
    assert.equal(shot.status, 200, JSON.stringify(shot.json));
    const shotId = shot.json.id as string;

    const share = (cookie: string, body: Record<string, unknown>) => t.call("POST", `${G}/creations/photo`, { cookie, body: { shot_id: shotId, ui: false, tags: ["a"], ...body } });
    assert.equal((await share(bob, {})).status, 404);
    const ok = await share(alice, { ui: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.item.kind, "photo");
    assert.equal(ok.json.item.published_at !== null, true);
    assert.deepEqual(ok.json.item.tags, ["a"]);
    assert.match(ok.json.item.ui_url, /layer=ui/);
    assert.equal(ok.json.item.source, shotId);
    assert.equal((await t.call("GET", `${G}/creations`, { cookie: alice })).json.items[0].source, shotId);
    assert.equal((await t.call("GET", `${G}/showcase/${ok.json.item.id}`, { cookie: bob })).json.item.source, undefined);
    assert.equal((await t.call("GET", `${G}/showcase/${ok.json.item.id}`)).json.item.source, undefined);
    const layer = await t.call("GET", ok.json.item.ui_url, { cookie: alice });
    assert.equal(layer.res.headers.get("content-type"), "image/png");
    const again = await share(alice, {});
    assert.equal(again.status, 409);
    assert.equal(again.json.error, "already_shared");
    assert.equal(blobs(t).length, 2);
    assert.equal((await t.call("POST", `${G}/creations/${ok.json.item.id}/copy`, { cookie: bob })).json.error, "not_copyable");
  } finally {
    await t.close();
  }
});

test("a photo over RCOMP_SHOWCASE_PHOTO_MAX_BYTES is refused", async () => {
  const t = mk({ RCOMP_SHOWCASE_PHOTO_MAX_BYTES: "10" });
  try {
    const alice = await t.login("alice");
    const token = await pairDevice(t, alice);
    const shot = await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token) });
    const r = await t.call("POST", `${G}/creations/photo`, { cookie: alice, body: { shot_id: shot.json.id, ui: false, tags: [] } });
    assert.equal(r.status, 413);
    assert.equal(r.json.error, "too_large");
  } finally {
    await t.close();
  }
});

test("the per user cap refuses the third creation", async () => {
  const t = mk({ RCOMP_SHOWCASE_MAX_PER_USER: "2" });
  try {
    const alice = await t.login("alice");
    assert.equal((await create(t, alice)).status, 200);
    assert.equal((await create(t, alice)).status, 200);
    const third = await create(t, alice);
    assert.equal(third.status, 409);
    assert.equal(third.json.error, "too_many");
  } finally {
    await t.close();
  }
});

test("deleting the account removes the user's creations, pictures and votes", async () => {
  const t = mk();
  try {
    const alice = await t.login("alice");
    const bob = await t.login("bob");
    const c = await create(t, alice, { image: image(jpeg(64, 48)) });
    const id = c.json.item.id as string;
    await publish(t, alice, id, ["a"]);
    await t.call("POST", `${G}/showcase/${id}/vote`, { cookie: bob, body: { value: 1 } });
    assert.equal(blobs(t).length, 1);
    const r = await t.call("DELETE", "/api/v1/me", { cookie: alice });
    assert.equal(r.status, 200);
    assert.equal(blobs(t).length, 0);
    assert.equal((await t.call("GET", `${G}/showcase`)).json.items.length, 0);
    const votes = (await t.ctx.db.prepare("SELECT COUNT(*) AS n FROM creation_votes").get()) as { n: number };
    assert.equal(votes.n, 0);
  } finally {
    await t.close();
  }
});
