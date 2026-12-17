/**
 * Copies a SQLite companion.db into the Postgres database of RCOMP_DATABASE_URL (and
 * RCOMP_DATABASE_SCHEMA): `node dist/src/migrate.js /data/companion.db`. Stop the server first.
 * The target must be empty; everything is copied in one transaction, then the row counts compared.
 */
import { DatabaseSync } from "node:sqlite";
import { openDb, TABLES, type Param } from "./db.js";

const file = process.argv[2];
const url = process.env.RCOMP_DATABASE_URL ?? "";
if (!file || !url) {
  console.error("usage: RCOMP_DATABASE_URL=postgres://... node dist/src/migrate.js <companion.db>");
  process.exit(2);
}

const src = new DatabaseSync(file, { readOnly: true });
const dst = openDb({ dataDir: "", url, schema: process.env.RCOMP_DATABASE_SCHEMA || undefined });
const count = async (t: string): Promise<number> => ((await dst.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()) as { n: number }).n;

try {
  await dst.ready;
  for (const t of TABLES) if (await count(t)) throw new Error(`table ${t} is not empty: refusing to copy over it`);
  const have = (t: string): boolean => !!src.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const copied: Record<string, number> = {};
  await dst.tx(async () => {
    for (const t of TABLES) {
      if (!have(t)) continue;
      const rows = src.prepare(`SELECT * FROM ${t}`).all() as Record<string, Param>[];
      for (const r of rows) {
        const cols = Object.keys(r);
        await dst.prepare(`INSERT INTO ${t} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => r[c]!));
      }
      copied[t] = rows.length;
    }
  });
  let bad = false;
  for (const [t, n] of Object.entries(copied)) {
    const m = await count(t);
    console.log(`${t}: ${n} -> ${m}`);
    if (m !== n) bad = true;
  }
  if (bad) throw new Error("row counts differ");
  console.log("done");
} catch (e) {
  console.error(`[error] ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  src.close();
  await dst.close();
}
