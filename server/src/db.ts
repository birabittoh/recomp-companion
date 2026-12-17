import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar_url TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pairs (
  code TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  game_id TEXT NOT NULL,
  game_version TEXT NOT NULL,
  platform TEXT NOT NULL,
  device_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  device_id TEXT
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  game_version TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  token_hash TEXT UNIQUE,
  pair_code TEXT,
  state TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL DEFAULT 0,
  last_sync INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id, game_id);
CREATE TABLE IF NOT EXISTS game_state (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT '{}',
  defs TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (user_id, game_id)
);
CREATE TABLE IF NOT EXISTS screenshots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  device_id TEXT,
  kind TEXT NOT NULL,
  trig TEXT NOT NULL DEFAULT '',
  variant TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  taken_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  mime TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  blob_key TEXT NOT NULL UNIQUE,
  seq INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS album_images (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  key TEXT NOT NULL,
  mime TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  blob_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  UNIQUE (user_id, game_id, key)
);
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  device_id TEXT,
  type TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  result TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS aggregates (
  game_id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  computed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  at INTEGER NOT NULL,
  day TEXT NOT NULL,
  shot_id TEXT REFERENCES screenshots(id) ON DELETE SET NULL,
  PRIMARY KEY (user_id, game_id, kind, id)
);
CREATE INDEX IF NOT EXISTS events_day ON events(user_id, game_id, day);
CREATE TABLE IF NOT EXISTS days (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  date TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, game_id, date)
);
CREATE TABLE IF NOT EXISTS saves (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  hash TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  saved_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  device_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  parent INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, game_id, rev)
);
CREATE TABLE IF NOT EXISTS save_heads (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  holder TEXT NOT NULL DEFAULT '',
  holder_name TEXT NOT NULL DEFAULT '',
  held_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, game_id)
);
CREATE TABLE IF NOT EXISTS seen (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, game_id)
);
CREATE INDEX IF NOT EXISTS requests_user ON requests(user_id, game_id, status);
CREATE INDEX IF NOT EXISTS shots_user ON screenshots(user_id, game_id, kind, seq);
`;

export function openDb(dataDir: string): DatabaseSync {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "companion.db"));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  const cols = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  const sc = db.prepare("PRAGMA table_info(screenshots)").all() as { name: string }[];
  if (!sc.some((c) => c.name === "variant")) db.exec("ALTER TABLE screenshots ADD COLUMN variant TEXT NOT NULL DEFAULT ''");
  // The optional UI layer: a transparent PNG stacked over the base image.
  if (!sc.some((c) => c.name === "ui_key")) db.exec("ALTER TABLE screenshots ADD COLUMN ui_key TEXT NOT NULL DEFAULT ''");
  if (!sc.some((c) => c.name === "ui_bytes")) db.exec("ALTER TABLE screenshots ADD COLUMN ui_bytes INTEGER NOT NULL DEFAULT 0");
  const dc = db.prepare("PRAGMA table_info(devices)").all() as { name: string }[];
  if (!dc.some((c) => c.name === "tz_offset_min")) db.exec("ALTER TABLE devices ADD COLUMN tz_offset_min INTEGER NOT NULL DEFAULT 0");
  if (!cols.some((c) => c.name === "settings")) db.exec("ALTER TABLE users ADD COLUMN settings TEXT NOT NULL DEFAULT '{}'");
  return db;
}

export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
