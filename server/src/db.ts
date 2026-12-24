import { DatabaseSync } from "node:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

/**
 * The database: SQLite in the data folder (the default), or Postgres when a URL is given.
 * Queries are written once, in the SQL both understand, with `?` placeholders.
 */
export type Param = null | number | bigint | string | Uint8Array;
export interface RunResult {
  changes: number;
}
export interface Stmt {
  get(...p: Param[]): Promise<unknown>;
  all(...p: Param[]): Promise<unknown[]>;
  run(...p: Param[]): Promise<RunResult>;
}
export interface Db {
  readonly dialect: "sqlite" | "postgres";
  prepare(sql: string): Stmt;
  exec(sql: string): Promise<void>;
  /** Runs fn alone: no other transaction or (on SQLite) statement runs until it ends. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
  /** Resolves once the schema is in place; queries wait for it by themselves. */
  readonly ready: Promise<void>;
  close(): Promise<void>;
}

export const tx = <T>(db: Db, fn: () => Promise<T>): Promise<T> => db.tx(fn);

export const SCHEMA = `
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
  slot INTEGER NOT NULL DEFAULT 0,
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
CREATE TABLE IF NOT EXISTS save_slots (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  slot INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (user_id, game_id, slot)
);
CREATE TABLE IF NOT EXISTS seen (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, game_id)
);
CREATE TABLE IF NOT EXISTS creations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  image_key TEXT NOT NULL DEFAULT '',
  image_mime TEXT NOT NULL DEFAULT '',
  image_w INTEGER NOT NULL DEFAULT 0,
  image_h INTEGER NOT NULL DEFAULT 0,
  image_bytes INTEGER NOT NULL DEFAULT 0,
  ui_key TEXT NOT NULL DEFAULT '',
  ui_bytes INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER
);
CREATE TABLE IF NOT EXISTS creation_tags (
  creation_id TEXT NOT NULL REFERENCES creations(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (creation_id, tag)
);
CREATE TABLE IF NOT EXISTS creation_votes (
  creation_id TEXT NOT NULL REFERENCES creations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  value INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (creation_id, user_id)
);
CREATE INDEX IF NOT EXISTS creations_pub ON creations(game_id, published_at);
CREATE INDEX IF NOT EXISTS creations_user ON creations(user_id, game_id);
CREATE INDEX IF NOT EXISTS creation_tags_tag ON creation_tags(tag);
CREATE INDEX IF NOT EXISTS requests_user ON requests(user_id, game_id, status);
CREATE INDEX IF NOT EXISTS shots_user ON screenshots(user_id, game_id, kind, seq);
`;

/** Columns added after a table was first shipped: [table, column, definition]. */
const ADDED: [string, string, string][] = [
  ["screenshots", "variant", "TEXT NOT NULL DEFAULT ''"],
  // The optional UI layer: a transparent PNG stacked over the base image.
  ["screenshots", "ui_key", "TEXT NOT NULL DEFAULT ''"],
  ["screenshots", "ui_bytes", "INTEGER NOT NULL DEFAULT 0"],
  ["devices", "tz_offset_min", "INTEGER NOT NULL DEFAULT 0"],
  ["users", "settings", "TEXT NOT NULL DEFAULT '{}'"],
  ["saves", "slot", "INTEGER NOT NULL DEFAULT 0"],
];

/** The tables in creation order (parents before children). */
export const TABLES = [...SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]!);

const pgTypes = (sql: string): string => sql.replace(/\bINTEGER\b/g, "BIGINT").replace(/\bBLOB\b/g, "BYTEA");

export interface DbOptions {
  dataDir: string;
  /** postgres://... ; empty for SQLite in dataDir. */
  url?: string;
  /** Postgres schema to work in (created if missing); default the server's search path. */
  schema?: string;
}

export function openDb(o: DbOptions | string): Db {
  const opts = typeof o === "string" ? { dataDir: o } : o;
  return opts.url ? new PgDb(opts.url, opts.schema) : new SqliteDb(opts.dataDir);
}

class SqliteDb implements Db {
  readonly dialect = "sqlite";
  readonly ready = Promise.resolve();
  private readonly db: DatabaseSync;
  /** Set while a transaction runs; statements from outside it wait. */
  private held: Promise<void> | null = null;
  private readonly inTx = new AsyncLocalStorage<true>();

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    const db = (this.db = new DatabaseSync(path.join(dataDir, "companion.db")));
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    db.exec(SCHEMA);
    for (const [t, col, def] of ADDED) {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${def}`);
    }
  }

  private async turn(): Promise<void> {
    if (this.inTx.getStore()) return;
    while (this.held) await this.held;
  }

  prepare(sql: string): Stmt {
    const s = this.db.prepare(sql);
    return {
      get: async (...p) => (await this.turn(), s.get(...p)),
      all: async (...p) => (await this.turn(), s.all(...p)),
      run: async (...p) => (await this.turn(), { changes: Number(s.run(...p).changes) }),
    };
  }

  async exec(sql: string): Promise<void> {
    await this.turn();
    this.db.exec(sql);
  }

  async tx<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inTx.getStore()) return fn();
    while (this.held) await this.held;
    let release!: () => void;
    this.held = new Promise((r) => (release = r));
    try {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const r = await this.inTx.run(true, fn);
        this.db.exec("COMMIT");
        return r;
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    } finally {
      this.held = null;
      release();
    }
  }

  async close(): Promise<void> {
    while (this.held) await this.held;
    this.db.close();
  }

  /** The raw handle, for tools that read a SQLite file. */
  get raw(): DatabaseSync {
    return this.db;
  }
}

/** `?` placeholders to `$1, $2, ...`, leaving quoted text alone. */
export function pgPlaceholders(sql: string): string {
  let n = 0;
  return sql.replace(/'(?:[^']|'')*'|\?/g, (m) => (m === "?" ? `$${++n}` : m));
}

/** Any fixed key: every transaction takes it, so they run one at a time as on SQLite. */
const TX_LOCK = 0x72636f6d;

// Counts, sums and BIGINT columns come back as numbers, as from SQLite.
const toNumber = (v: string): number => Number(v);
const pgTypeParsers = {
  getTypeParser: ((oid: number, format?: "text" | "binary") =>
    oid === pg.types.builtins.INT8 || oid === pg.types.builtins.NUMERIC ? toNumber : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
};

class PgDb implements Db {
  readonly dialect = "postgres";
  readonly ready: Promise<void>;
  readonly pool: pg.Pool;
  private readonly client = new AsyncLocalStorage<pg.PoolClient>();

  constructor(url: string, schema?: string) {
    if (schema && !/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`bad schema name ${schema}`);
    this.pool = new pg.Pool({
      connectionString: url,
      max: 10,
      types: pgTypeParsers,
      ...(schema ? { options: `-c search_path=${schema}` } : {}),
    });
    // An idle connection that drops (server restart) must not take the process down.
    this.pool.on("error", (e) => console.error(`[error] postgres: ${e.message}`));
    this.ready = this.init(schema);
    this.ready.catch(() => {});
  }

  private async init(schema?: string): Promise<void> {
    const c = await this.pool.connect();
    try {
      // Two servers starting on one empty database must not race on CREATE TABLE.
      await c.query("SELECT pg_advisory_lock($1)", [TX_LOCK + 1]);
      try {
        if (schema) await c.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
        await c.query(pgTypes(SCHEMA));
        for (const [t, col, def] of ADDED) await c.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${col} ${pgTypes(def)}`);
      } finally {
        await c.query("SELECT pg_advisory_unlock($1)", [TX_LOCK + 1]);
      }
    } finally {
      c.release();
    }
  }

  private async q(sql: string, p: Param[]): Promise<pg.QueryResult> {
    const c = this.client.getStore();
    if (c) return c.query(sql, p);
    await this.ready;
    return this.pool.query(sql, p);
  }

  prepare(sql: string): Stmt {
    const text = pgPlaceholders(sql);
    return {
      get: async (...p) => (await this.q(text, p)).rows[0],
      all: async (...p) => (await this.q(text, p)).rows,
      run: async (...p) => ({ changes: (await this.q(text, p)).rowCount ?? 0 }),
    };
  }

  async exec(sql: string): Promise<void> {
    await this.q(sql, []);
  }

  async tx<T>(fn: () => Promise<T>): Promise<T> {
    if (this.client.getStore()) return fn();
    await this.ready;
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      try {
        await c.query("SELECT pg_advisory_xact_lock($1)", [TX_LOCK]);
        const r = await this.client.run(c, fn);
        await c.query("COMMIT");
        return r;
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      }
    } finally {
      c.release();
    }
  }

  async close(): Promise<void> {
    await this.ready.catch(() => {});
    await this.pool.end();
  }
}
