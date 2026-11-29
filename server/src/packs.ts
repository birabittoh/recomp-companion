import fs from "node:fs";
import path from "node:path";
import { GAME_RE, ID_RE } from "./util.js";

export interface Entry {
  id: string;
  title: string;
  description?: string;
  category?: string;
  order?: number;
  secret?: boolean;
  total?: number;
  marker?: { map_id: string; x: number; y: number };
  unit?: string;
  gamerscore?: number;
  icon?: string;
  source?: "pack" | "runtime";
}

export interface Pack {
  schema: number;
  id: string;
  title: string;
  short_title?: string;
  icon?: string;
  theme?: Record<string, string>;
  categories: Entry[];
  milestones: Entry[];
  stats: Entry[];
  achievements: Entry[];
  maps: { id: string; title?: string; image: string; width?: number; height?: number; markers?: unknown[] }[];
  /** Capture variants the game can produce on request, e.g. ["full", "no_ui"]. */
  screenshot_variants?: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function validateList(pack: Record<string, unknown>, key: string, errs: string[]): void {
  const v = pack[key];
  if (v === undefined) {
    pack[key] = [];
    return;
  }
  if (!Array.isArray(v)) {
    errs.push(`${key} must be an array`);
    return;
  }
  const seen = new Set<string>();
  v.forEach((e, i) => {
    if (!isObj(e) || typeof e.id !== "string" || !ID_RE.test(e.id)) return void errs.push(`${key}[${i}]: bad id`);
    if (typeof e.title !== "string" || !e.title) errs.push(`${key}[${i}]: title required`);
    if (seen.has(e.id)) errs.push(`${key}[${i}]: duplicate id ${e.id}`);
    seen.add(e.id);
    if (e.marker !== undefined) {
      const m = e.marker;
      if (!isObj(m) || typeof m.map_id !== "string" || typeof m.x !== "number" || typeof m.y !== "number")
        errs.push(`${key}[${i}]: bad marker`);
    }
  });
}

/** Returns the validated pack or a list of errors. */
export function validatePack(raw: unknown, folder: string): { pack?: Pack; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { errors: ["pack.json must be an object"] };
  if (raw.schema !== 1) errors.push("schema must be 1");
  if (typeof raw.id !== "string" || !GAME_RE.test(raw.id)) errors.push("bad id");
  else if (raw.id !== folder) errors.push(`id "${raw.id}" does not match folder "${folder}"`);
  if (typeof raw.title !== "string" || !raw.title) errors.push("title required");
  for (const k of ["categories", "milestones", "stats", "achievements"]) validateList(raw, k, errors);
  if (raw.maps === undefined) raw.maps = [];
  else if (!Array.isArray(raw.maps)) errors.push("maps must be an array");
  else
    raw.maps.forEach((m, i) => {
      if (!isObj(m) || typeof m.id !== "string" || typeof m.image !== "string") errors.push(`maps[${i}]: id and image required`);
    });
  if (raw.theme !== undefined && !isObj(raw.theme)) errors.push("theme must be an object");
  return errors.length ? { errors } : { pack: raw as unknown as Pack, errors };
}

export class PackRegistry {
  private packs = new Map<string, Pack>();
  constructor(
    private dir: string,
    private log: (level: "info" | "warn" | "error", msg: string) => void = () => {},
  ) {
    this.load();
  }
  get dirPath(): string {
    return this.dir;
  }
  load(): void {
    const next = new Map<string, Pack>();
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      this.log("warn", `packs dir not readable: ${this.dir}`);
    }
    for (const name of names) {
      const f = path.join(this.dir, name, "pack.json");
      if (!fs.existsSync(f)) continue;
      try {
        const { pack, errors } = validatePack(JSON.parse(fs.readFileSync(f, "utf8")), name);
        if (!pack) {
          this.log("error", `pack ${name} rejected: ${errors.join("; ")}`);
          continue;
        }
        for (const asset of [pack.icon, ...pack.maps.map((m) => m.image)]) {
          if (asset && !fs.existsSync(path.join(this.dir, name, asset))) this.log("warn", `pack ${name}: missing file ${asset}`);
        }
        next.set(name, pack);
      } catch (e) {
        this.log("error", `pack ${name} unreadable: ${(e as Error).message}`);
      }
    }
    this.packs = next;
    this.log("info", `loaded ${next.size} pack(s)`);
  }
  get(id: string): Pack | undefined {
    return this.packs.get(id);
  }
  ids(): string[] {
    return [...this.packs.keys()];
  }
}
