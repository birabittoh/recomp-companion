// Seeds a running server with a paired fake device and synced state.
// usage: node tools/seed.mjs <base_url> <game_id> <state.json> [user]
// state.json is the "state" object of a /device/sync body (optional "definitions" next to it).
import { readFileSync } from "node:fs";

const [base = "http://localhost:8787", game = "example", file, user = "tester"] = process.argv.slice(2);
const body = file ? JSON.parse(readFileSync(file, "utf8")) : {};
const post = async (path, data, headers = {}) => {
  const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, ...headers }, body: JSON.stringify(data) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path}: ${r.status} ${JSON.stringify(j)}`);
  return j;
};

const login = await fetch(`${base}/auth/dev/login?name=${encodeURIComponent(user)}`, { redirect: "manual" });
const cookie = (login.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
const start = await post("/api/v1/device/pair/start", { game_id: game, game_version: "1.0.0", platform: "win-amd64", device_name: "SEED-PC", client_version: "1.0.0" });
await post("/api/v1/pair/claim", { pair_code: start.pair_code }, { cookie });
const poll = await post("/api/v1/device/pair/poll", { pair_code: start.pair_code, pair_secret: start.pair_secret });
const sync = await post("/api/v1/device/sync", { device_token: poll.device_token, game_id: game, game_version: "1.0.0", full: true, definitions: body.definitions, state: body.state ?? body });
console.log("seeded", game, "as", user, JSON.stringify(sync).slice(0, 120));
