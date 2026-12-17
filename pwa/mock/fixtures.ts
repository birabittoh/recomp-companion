// Fictional game used to develop the UI without the real server.
import type {
  Achievement, Category, GameMap, GameState, Marker, Milestone, Pack, Shot, Stat,
} from "../src/types";

export const GAME_ID = "lumenquest";

const rnd = (() => {
  let s = 7;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
})();

const categories: Category[] = [
  { id: "story", title: "Story", order: 0 },
  { id: "dungeons", title: "Dungeons", order: 1 },
  { id: "collect", title: "Collection", order: 2 },
  { id: "secrets", title: "Secrets", order: 3 },
];

const milestones: Milestone[] = [];
const add = (m: Milestone) => milestones.push(m);
["The Sleeping Lamp", "Crossing the Glass Fields", "Harbour of Echoes", "The Hollow Choir", "Ember Gate", "Final Dawn"].forEach(
  (t, i) =>
    add({
      id: `story_${i + 1}`,
      title: t,
      description: `Chapter ${i + 1} of the main story.`,
      category: "story",
      order: i,
      marker: { map_id: "world", x: 300 + i * 260, y: 300 + (i % 3) * 420 },
    }),
);
["Moss Cellar", "Tidewater Keep", "Clockwork Vault", "The Underlight"].forEach((t, i) =>
  add({
    id: `dungeon_${i + 1}`,
    title: `Clear ${t}`,
    category: "dungeons",
    order: i,
    marker: { map_id: i === 3 ? "cave" : "world", x: 400 + i * 380, y: i === 3 ? 600 : 1500 },
  }),
);
add({ id: "pieces", title: "Collect Lumen Shards", description: "Shards are hidden everywhere.", category: "collect", total: 48, order: 0 });
add({ id: "recipes", title: "Learn every recipe", category: "collect", total: 24, order: 1 });
add({ id: "fish", title: "Catch every fish", category: "collect", total: 16, order: 2 });
add({ id: "hats", title: "Wear all the hats", category: "collect", total: 9, order: 3 });
for (let i = 1; i <= 5; i++) {
  add({
    id: `secret_${i}`,
    title: ["The Moonlit Dance", "Talk to the Old Fisher", "Find the Seventh Door", "Ring every bell", "Befriend the fox"][i - 1],
    description: "You were not supposed to find this.",
    category: "secrets",
    secret: true,
    order: i,
    marker: { map_id: "world", x: 200 + rnd() * 1600, y: 200 + rnd() * 1600 },
  });
}

const stats: Stat[] = [
  { id: "play_time", title: "Play time", unit: "seconds", category: "general", order: 0 },
  { id: "gold", title: "Gold", unit: "currency", category: "general", order: 1 },
  { id: "steps", title: "Distance travelled", unit: "distance", category: "general", order: 2 },
  { id: "battles", title: "Battles won", unit: "count", category: "combat", order: 0, tiers: [10, 50, 100, 250, 500, 1000] },
  { id: "area_time", title: "Time in each area", unit: "seconds", category: "general", order: 3, breakdown: { labels: "areas", groups: { first: "First play", replay: "Replay" } } },
  { id: "accuracy", title: "Hit rate", unit: "percent", category: "combat", order: 1 },
  { id: "luck", title: "Luck factor", unit: "raw", category: "combat", order: 2 },
];

const achievements: Achievement[] = [
  { id: "1", title: "First Light", description: "Light the lamp.", gamerscore: 10 },
  { id: "2", title: "Glass Walker", description: "Cross the Glass Fields.", gamerscore: 15 },
  { id: "3", title: "Collector", description: "Find 24 shards.", gamerscore: 20 },
  { id: "4", title: "Chorus", description: "Finish the Hollow Choir.", gamerscore: 25 },
  { id: "5", title: "Angler", description: "Catch every fish.", gamerscore: 20 },
  { id: "6", title: "Dawn", description: "Finish the game.", gamerscore: 50 },
  { id: "7", title: "Hidden Door", description: "Secret.", gamerscore: 30, secret: true },
  { id: "m1", title: "Hardcore Hat", description: "Wear a hat in the last boss.", gamerscore: 0, source: "runtime" },
];

const maps: GameMap[] = [
  { id: "world", title: "World", image: "maps/world.svg", width: 2000, height: 2000, markers: [{ id: "inn", title: "Hearth Inn", x: 1000, y: 1000, map_id: "world" }, { id: "port", title: "Harbour", x: 1700, y: 400, map_id: "world" }] },
  { id: "cave", title: "The Underlight", image: "maps/cave.svg", width: 1200, height: 800, markers: [] },
  // Region maps: lazy marker files, world coordinate location through a transform, one of each kind.
  { id: "harbor", title: "Harbor Town", group: "Harbor Town", image: "maps/harbor.svg", width: 1600, height: 1200, markers_src: "maps/harbor.json", transform: { sx: 2, ox: 800, sz: -2, oz: 600 }, alt: { group: "harbor", label: "Day", icon: "sun", order: 1 } },
  // Same place at night: its own picture, same transform and markers.
  { id: "harbor_night", title: "Harbor Town", group: "Harbor Town", image: "maps/harbor_night.svg", width: 1600, height: 1200, markers_src: "maps/harbor.json", transform: { sx: 2, ox: 800, sz: -2, oz: 600 }, alt: { group: "harbor", label: "Night", icon: "moon", order: 2 } },
  { id: "harbor_inn", title: "Harbor Inn", group: "Harbor Town", image: "maps/harbor_inn.svg", width: 1000, height: 700, markers_src: "maps/harbor_inn.json" },
  { id: "tide_keep", title: "Tidewater Keep", group: "Tidewater", image: "maps/tide_keep.svg", width: 1400, height: 1000, markers_src: "maps/tide_keep.json" },
  { id: "tide_vault", title: "Tidewater Vault", group: "Tidewater", image: "maps/tide_vault.svg", width: 900, height: 900, markers_src: "maps/tide_vault.json" },
  { id: "ember_gate", title: "Ember Gate", image: "maps/ember_gate.svg", width: 1200, height: 800, markers_src: "maps/ember_gate.json" },
];

// Served by the mock as maps/<id>.json, the same shape a pack ships.
export const mapMarkers: Record<string, Marker[]> = {
  harbor: [
    { id: "c1", kind: "chest", flag: 515, title: "Old chest", detail: "Contains: Healing Herb x3", x: 300, y: 300 },
    { id: "c2", kind: "chest", flag: 516, title: "Hidden chest", detail: "Contains: Silver Ring", x: 1350, y: 250 },
    { id: "n1", kind: "npc", object_id: 91, title: "Baker", detail: "Sells bread at dawn.", x: 700, y: 700 },
    { id: "n2", kind: "npc", title: "Old sailor", x: 900, y: 880 },
    { id: "s1", kind: "save", title: "Village save point", x: 800, y: 600 },
    { id: "sh1", kind: "shop", title: "General store", detail: "Potions, herbs, rope.", x: 1100, y: 520 },
    { id: "i1", kind: "interact", title: "Well", detail: "Something glints at the bottom.", x: 500, y: 950 },
    { id: "p1", kind: "passage", title: "Inn door", dest: "harbor_inn", x: 1200, y: 800 },
    { id: "p2", kind: "passage", title: "To the world", dest: "world", x: 100, y: 1100 },
    { id: "x1", kind: "lore", title: "Strange statue", x: 1450, y: 1050 },
    { id: "e1", kind: "enemy", object_id: 41, title: "Slime", x: 1000, y: 300 },
    { id: "e2", kind: "enemy", object_id: 42, title: "Slime", x: 1200, y: 400 },
  ],
  harbor_inn: [
    { id: "c1", kind: "chest", flag: 517, title: "Bedside chest", detail: "Contains: Room key", x: 200, y: 200 },
    { id: "n1", kind: "npc", title: "Innkeeper", x: 500, y: 350 },
    { id: "s1", kind: "save", title: "Hearth", x: 800, y: 300 },
    { id: "p1", kind: "passage", title: "Front door", dest: "harbor", x: 500, y: 650 },
  ],
  tide_keep: [
    { id: "p1", kind: "passage", title: "Cellar stairs", dest: "tide_vault", x: 700, y: 500 },
    { id: "sh1", kind: "shop", title: "Quartermaster", x: 300, y: 700 },
    { id: "e1", kind: "enemy", object_id: 7, title: "Gull", x: 900, y: 300 },
  ],
  tide_vault: [
    { id: "c1", kind: "chest", flag: 518, title: "Vault chest", detail: "Contains: Tide Pearl", x: 450, y: 450 },
    { id: "p1", kind: "passage", title: "Stairs up", dest: "tide_keep", x: 120, y: 780 },
  ],
  ember_gate: [{ id: "i1", kind: "interact", title: "Ember lever", x: 600, y: 400 }],
};

export const AREAS: Record<string, string> = {
  hearth: "Hearth Inn", glass: "Glass Fields", harbour: "Harbour of Echoes", moss: "Moss Cellar", tide: "Tidewater Keep",
  clock: "Clockwork Vault", under: "The Underlight", ember: "Ember Gate",
};

export const pack: Pack = {
  schema: 1,
  id: GAME_ID,
  title: "Lumen Quest",
  short_title: "Lumen",
  icon: "icon.svg",
  theme: { primary: "#2f8f83", accent: "#ffcf5c", background: "#0b1f24", surface: "#12303a", text: "#e8fbf6", font: "Georgia" },
  showcase: { kinds: ["look"], photos: true, tags: ["room", "building", "garden", "night", "cozy"] },
  maps,
  pages: [
    {
      id: "crew",
      type: "roster",
      title: "Crew",
      request: "crew",
      items: "gear",
      ability_kinds: [{ id: "sun", title: "Sun", icon: "sun", shape: "circle", color: "#e0a82e" }, { id: "shade", title: "Shade", icon: "moon", shape: "diamond", color: "#8c6bd6" }],
      ability_fields: [{ id: "cost", label: "Cost" }],
      levels: Array.from({ length: 50 }, (_, i) => Math.round(150 * i * i + 50 * i)),
      gauges: [{ value: "hp", max: "hp_max", label: "Health", colors: ["#d04030", "#e8c820", "#5fb52a"] }],
      characters: [
        { id: "aria", name: "Aria", portrait: "assets/portraits/aria.svg", abilities: [
          { id: 1, name: "Spark", kind: "sun", level: 3, fields: { cost: 1 } },
          { id: 2, name: "Dawn Veil", kind: "sun", level: 12, fields: { cost: 3 } },
          { id: 3, name: "Dusk Bite", kind: "shade", level: 20, fields: { cost: 4 } },
          { id: 4, name: "Prism", kind: "sun", level: 45, fields: { cost: 6 }, variants: ["ps3"] },
        ] },
        { id: "bram", name: "Bram", portrait: "assets/portraits/bram.svg", abilities: [{ id: 10, name: "Stone Hymn", kind: "shade", level: 8, fields: { cost: 2 } }] },
        { id: "fen", name: "Fen", portrait: "assets/portraits/fen.svg", abilities: [] },
        { id: "wren", name: "Wren", portrait: "assets/portraits/wren.svg", variants: ["ps3"], abilities: [] },
      ],
    },
    {
      id: "gear",
      type: "items",
      title: "Gear",
      kinds: { shop: "Shop", chest: "Chest" },
      events: { label: "New gear" },
      collection: { title: "Gear found" },
      groups: [{ id: "weapon", title: "Weapons" }, { id: "armor", title: "Armor" }],
      entries: [
        { id: "1", title: "Glass Knife", group: "weapon", owners: ["Aria"], order: 1, sources: [{ kind: "shop", title: "Harbour shop" }] },
        { id: "2", title: "Oak Staff", group: "weapon", owners: ["Bram", "Aria"], order: 2, sources: [{ kind: "chest", title: "Moss Cellar" }] },
        { id: "3", title: "Lamp Coat", group: "armor", owners: ["Aria"], order: 3 },
      ],
    },
    {
      id: "album",
      type: "album",
      title: "Photo album",
      // `haze` is how hidden a print still is: 1 white, 0 done.
      fields: [
        { id: "score", format: "percent", show_when: { field: "haze", max: 0 } },
        { id: "grade", format: "label", labels: { "0": { name: "Excellent" }, "1": { name: "Good" }, "2": { name: "Fair" } }, show_when: { field: "haze", max: 0 } },
      ],
      image: { effects: [{ field: "haze", kind: "veil", color: "#ffffff" }], transition_s: 15, save_when: { field: "haze", max: 0 }, pending_label: "Developing" },
    },
  ],
  labels: { areas: AREAS },
  screenshot_variants: ["full", { id: "no_ui", label: "No UI" }],
  strings: { it: `/api/v1/packs/${GAME_ID}/strings/it` },
  // Same shape the server sends: absolute pack URLs. The dark frame is left out on purpose
  // so the CSS drawn fallback gets exercised next to the image frame.
  home: {
    background: `/packs/${GAME_ID}/assets/home_bg.svg`,
    logo: `/packs/${GAME_ID}/assets/logo.svg`,
    tile_frame: { light: `/packs/${GAME_ID}/assets/frame_light.svg` },
    tiles: [
      { view: "goals", title: "Story", icon: `/packs/${GAME_ID}/assets/icons/goals.svg`, style: "light", params: { category: "story" } },
      { view: "goals", title: "Collection", style: "light", params: { category: "collect" } },
      { view: "stats", title: "Stats", style: "dark" },
      { view: "trophies", title: "Achievements and rewards", style: "light" },
      { view: "map", title: "World map", icon: `/packs/${GAME_ID}/assets/icons/map.svg`, style: "dark" },
      { view: "photos", title: "Photos", style: "light" },
      { view: "community", title: "Community", style: "dark" },
      { view: "crew", title: "Crew", style: "light" },
      { view: "album", style: "dark" },
      { view: "overview", title: "Progress", style: "light" },
      { view: "timeline", title: "Daily progress", style: "dark" },
      { view: "settings", title: "Settings", style: "dark" },
    ],
  },
};

export const catalogue = { categories, milestones, stats, achievements };

export const initialState = (): GameState => {
  const done = new Set(["story_1", "story_2", "story_3", "dungeon_1", "dungeon_2", "secret_2"]);
  const ms: NonNullable<GameState["milestones"]> = {};
  for (const m of milestones) {
    if (done.has(m.id)) ms[m.id] = { done: true, at: 1764000000 + Math.floor(rnd() * 400000) };
  }
  ms.pieces = { done: false, progress: 29 };
  ms.recipes = { done: false, progress: 24 };
  ms.recipes = { done: true, progress: 24, at: 1764300000 };
  ms.fish = { done: false, progress: 7 };
  return {
    milestones: ms,
    stats: { play_time: 41 * 3600 + 12 * 60 + 9, gold: 128450, steps: 482130, area_time: { "first/hearth": 9000, "first/glass": 22000, "first/harbour": 15000, "first/moss": 6000, "first/tide": 4000, "first/clock": 2500, "replay/hearth": 3600, "replay/glass": 1800 }, battles: 312, accuracy: 87.35, luck: 1.618 },
    achievements: { "1": { unlocked: true, at: 1764000100 }, "2": { unlocked: true, at: 1764100100 }, "3": { unlocked: true, at: 1764200100 }, "m1": { unlocked: true, at: 1764250000 } },
    location: { map_id: "harbor", x: 150, y: 0, heading: 0, label: "Harbor Town" },
    session: { playing: true, label: "Chapter 4" },
    // Flags 512..: 515 and 517 set (the Harbor chest and the inn chest are open).
    flags: { first: 512, bits: "KA==" },
    album: initialAlbum(),
  };
};

/** Prints at every stage of fading in; the last one has no picture uploaded yet. */
export const initialAlbum = (): NonNullable<GameState["album"]> => {
  const now = Math.floor(Date.now() / 1000);
  const photo = (n: number, score: number, grade: number, haze: number, image = true) => ({
    key: `photo_${n}`, taken_at: now - n * 3600, fields: { score, grade, haze },
    ...(image ? { image: `/api/v1/games/${GAME_ID}/album/photo_${n}/raw?v=a_${n}` } : {}),
  });
  return [photo(1, 0.94, 0, 0), photo(2, 0.78, 1, 0.25), photo(3, 0.55, 1, 0.6), photo(4, 0.31, 2, 0.9), photo(5, 0.67, 2, 1, false)];
};

export const initialShots = (): Shot[] => {
  const now = Math.floor(Date.now() / 1000);
  return Array.from({ length: 10 }, (_, i) => ({
    id: `s${i + 1}`,
    kind: i % 3 === 0 ? "manual" : "auto",
    variant: i % 3 === 0 && i % 2 === 0 ? "no_ui" : "full",
    caption: i % 3 === 0 ? `Screenshot ${i + 1}` : `Unlocked: ${achievements[i % 6].title}`,
    trigger: i % 3 === 0 ? null : `achievement:${(i % 6) + 1}`,
    taken_at: now - i * 5400,
    width: 960,
    height: 540,
    bytes: 60000 + Math.floor(rnd() * 50000),
    url: `/api/v1/screenshots/s${i + 1}/raw`,
  }));
};

export const SHOT_MAX = 12;

const hue = (n: number) => (n * 47) % 360;

export const shotSvg = (id: string, w = 960, h = 540) => {
  const n = parseInt(id.replace(/\D/g, ""), 10) || 1;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue(n)} 60% 45%)"/><stop offset="1" stop-color="hsl(${hue(n + 4)} 55% 18%)"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/>
<circle cx="${200 + n * 60}" cy="180" r="70" fill="#ffe9a8" opacity=".85"/>
<path d="M0 420 Q240 330 480 410 T960 380 V540 H0Z" fill="#06151a" opacity=".6"/>
<text x="40" y="500" fill="#fff" font-family="sans-serif" font-size="28" opacity=".8">Lumen Quest ${id}</text></svg>`;
};

export const mapSvg = (id: string) => {
  const m = maps.find((x) => x.id === id) ?? maps[0];
  let grid = "";
  for (let x = 0; x <= m.width; x += 100) grid += `<path d="M${x} 0V${m.height}" stroke="#ffffff" stroke-opacity=".07"/>`;
  for (let y = 0; y <= m.height; y += 100) grid += `<path d="M0 ${y}H${m.width}" stroke="#ffffff" stroke-opacity=".07"/>`;
  const blobs = Array.from({ length: 14 }, (_, i) => {
    const r = 80 + ((i * 53) % 160);
    return `<circle cx="${(i * 397) % m.width}" cy="${(i * 211) % m.height}" r="${r}" fill="hsl(${id === "cave" ? 260 : id.endsWith("_night") ? 225 : 165} 35% ${18 + (i % 4) * 4}%)"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${m.width}" height="${m.height}" viewBox="0 0 ${m.width} ${m.height}"><rect width="100%" height="100%" fill="${m.group || m.id === "ember_gate" ? "#e6d5a8" : "#0f2a2e"}"/>${blobs}${grid}<text x="30" y="60" font-size="40" fill="#fff" opacity=".4" font-family="sans-serif">${m.title}</text></svg>`;
};

export const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#12303a"/><path d="M32 10l6 16 16 6-16 6-6 16-6-16-16-6 16-6z" fill="#ffcf5c"/></svg>`;

// Placeholder art, generated here so no real game assets are needed.
export const homeBgSvg = () => {
  const stars = Array.from({ length: 40 }, (_, i) => `<circle cx="${(i * 97) % 800}" cy="${(i * 211) % 1400}" r="${1 + (i % 3)}" fill="#fff" opacity="${0.2 + (i % 5) / 10}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1400" viewBox="0 0 800 1400"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b5e63"/><stop offset=".6" stop-color="#0f2f3a"/><stop offset="1" stop-color="#081217"/></linearGradient></defs><rect width="800" height="1400" fill="url(#g)"/>${stars}<path d="M0 1000 Q200 860 400 960 T800 900 V1400 H0Z" fill="#07161b"/><path d="M0 1120 Q260 1010 520 1100 T800 1060 V1400 H0Z" fill="#050d11"/></svg>`;
};
export const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="260" viewBox="0 0 640 260"><path d="M320 14l22 52 56 8-41 38 11 56-48-28-48 28 11-56-41-38 56-8z" fill="#ffcf5c"/><text x="320" y="196" text-anchor="middle" font-family="Georgia,serif" font-size="82" font-weight="700" fill="#ffe9a8" stroke="#6b4a10" stroke-width="3">LUMEN</text><text x="320" y="244" text-anchor="middle" font-family="Georgia,serif" font-size="40" letter-spacing="14" fill="#ffe9a8">QUEST</text></svg>`;
export const frameLightSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><defs><radialGradient id="p" cx=".5" cy=".4" r=".7"><stop offset="0" stop-color="#f6edd2"/><stop offset="1" stop-color="#d9bf80"/></radialGradient></defs><rect x="4" y="4" width="248" height="248" rx="22" fill="url(#p)" stroke="#b8893a" stroke-width="8"/><rect x="18" y="18" width="220" height="220" rx="14" fill="none" stroke="#b8893a" stroke-opacity=".5" stroke-width="3"/></svg>`;
export const iconSvg2 = (view: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><${view === "map" ? 'path d="M64 12l30 90-30-20-30 20z" fill="#c0392b" stroke="#fff" stroke-width="6"' : 'rect x="26" y="20" width="76" height="88" rx="10" fill="#8a5a2b" stroke="#f6edd2" stroke-width="6"'}/>${view === "goals" ? '<path d="M44 48h40M44 66h40M44 84h24" stroke="#f6edd2" stroke-width="7" stroke-linecap="round"/>' : ""}</svg>`;

// Served at pack.strings.it to try the language switch in mock mode.
export const stringsIt = {
  catalogue: { categories: { story: "Storia", dungeons: "Sotterranei", collect: "Collezione", secrets: "Segreti" }, stats: { play_time: { title: "Tempo di gioco" }, gold: { title: "Oro" } }, achievements: { "1": { title: "Prima luce", description: "Accendi la lampada." } }, tiles: { map: "Mappa del mondo" } },
  text: { "Hearth Inn": "Locanda del Focolare", "Glass Fields": "Campi di Vetro", "First play": "Prima partita" },
};
