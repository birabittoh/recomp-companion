import type { FlagRead, Read } from "./derive";

export type Unit = "count" | "seconds" | "currency" | "percent" | "distance" | "raw";

export interface User {
  id: string;
  name: string;
  avatar_url?: string | null;
  settings?: { spoilers: boolean; share_stats?: boolean };
}

export interface Theme {
  primary?: string;
  accent?: string;
  background?: string;
  surface?: string;
  text?: string;
  font?: string;
  /** Optional pack-relative font file (woff2) loaded under `font`. */
  font_url?: string;
  /** Corner radius in px (0 for square corners). */
  radius?: number;
  /** Colour of the player's pin on maps. */
  player?: string;
}

export interface Category {
  id: string;
  title: string;
  order?: number;
}

export interface Marker {
  map_id?: string;
  x: number;
  y: number;
  id?: string;
  title?: string;
  milestone?: string;
  /** chest, npc, save, shop, interact or passage; anything else renders generic. */
  kind?: string;
  detail?: string;
  /** Passages: id of the destination map. */
  dest?: string;
  /** Game flag number; set in the state's flags means opened or collected. */
  flag?: number;
  /** Several flags: done once every one is set (an NPC with several rewards). */
  flags?: number[];
  /** Done once this value of a blob reaches `total` (1 without one), or the flags say so. */
  read?: Read;
  total?: number;
  /** How high it stands in the map's 3D model, in the model's units: tells the floors of a place apart. */
  height?: number;
  /** Where it stands in 3D, in map pixels, when that is past the picture and x, y are on its edge. */
  beyond?: [number, number];
  /** Id of the page entry this marker stands for, so ?focus= can frame it. */
  focus?: string;
  /** A letter or two shown on the marker in place of its kind's icon. */
  glyph?: string;
  /** Pack relative image of what the marker holds (a chest's item), shown in its card. */
  icon?: string;
  /** A sign after the title (a chest's gold). */
  unit?: Sign;
  /** Page entries the card links to (what lives here, what a chest holds); without page and id a chip that links
   * nowhere. `amount` (a price) and `unit` follow the title, then `note` (a chance), small. `current`: the one of them
   * that is so now, which stands out. */
  links?: ((PageLink | { page?: undefined; id?: undefined }) & { title: string; icon?: string; amount?: number; unit?: Sign; note?: string; current?: boolean })[];
  /** Enemy markers: the game's object id, matches a live actor id. */
  object_id?: number;
  /** Shown only for these game variants. */
  variants?: string[];
  /** On the map only while the pack's timeline value is in one of these [from, to] ranges (to included). */
  during?: [number, number][];
  /** In 3D it goes about with that part of the map's model. */
  part?: number;
  /** When it is there, as text ("Only at night"): in its card, spoilers or not. */
  when?: string;
  /** Shown only while the viewer scrubs the timeline: another place it stands for part of the game. */
  timeline_only?: boolean;
  /** On the map only while each of these gives at least 1: something the save moves around (a ship). */
  shown?: Read[];
}

/** The game's progress as a value the map's timeline slider steps through (spec 4). */
export interface MapTimeline {
  /** Where the save holds the value; markers whose `read` is this one are done from `total` on. */
  read: Read;
  /** The values the slider stops at, ascending, each with its pack string label. */
  stops: { value: number; label: string; detail?: string }[];
}

export interface Milestone {
  id: string;
  title?: string | null;
  description?: string | null;
  category?: string | null;
  total?: number;
  secret?: boolean;
  order?: number;
  marker?: Marker | null;
  /** Pack relative picture shown below the entry. */
  image?: string;
  /** The page entry this goal is about (the enemy to defeat, the place to reach): a link beside it. */
  link?: PageLink;
  /** More pages that show this goal's progress: their home tiles get a dot when it moves on. */
  pages?: string[];
  /** More places, each shown only for its variants (a piece that lives elsewhere per release). */
  markers?: Marker[];
  variants?: string[];
  /** Where a blob holds its value (spec 4.4). */
  read?: Read;
  /** One goal reached step by step: ascending counts, the last is the total. */
  steps?: number[];
  /** Reported on each day played; its progress is the number of days. Not part of the totals. */
  per_day?: boolean;
  /** The progress everybody begins with (a level 1): up to it nothing is new. */
  start?: number;
}

export interface Stat {
  id: string;
  title: string;
  unit?: Unit | string;
  category?: string | null;
  order?: number;
  /** Pack relative image shown beside the title. */
  icon?: string;
  /** Shown in the Collection section instead of its category; `total` adds "/ total". */
  collection?: boolean;
  total?: number;
  /** The value is an object of keys (optionally "group/key") instead of a number. */
  breakdown?: { labels?: string; groups?: Record<string, string> };
  /** Ascending thresholds ("to the next medal"). */
  tiers?: number[];
  /** Roster character id the stat is about; hidden with that character. */
  character?: string;
  /** False leaves it out of the daily data. */
  daily?: boolean;
  /** Shows the running total under the day's change. */
  daily_total?: boolean;
  variants?: string[];
  read?: Read;
}

export type StatValue = number | Record<string, number>;

export interface Achievement {
  id: string;
  title?: string | null;
  description?: string | null;
  gamerscore?: number;
  secret?: boolean;
  icon?: string | null;
  source?: string;
  variants?: string[];
}

export interface GameMap {
  id: string;
  title?: string;
  image: string;
  width: number;
  height: number;
  markers?: Marker[];
  /** Shown only for these game variants; the same id may repeat with disjoint variants. */
  variants?: string[];
  /** Picker section. */
  group?: string;
  /** Pack relative JSON file holding Marker[], fetched when the map opens. */
  markers_src?: string;
  /** World (x, z) to pixels: px = sx*x + ox, py = sz*y + oz. Applies to state.location. */
  transform?: MapTransform;
  /** Marks this map as one version of a place that other maps share (day and night). */
  alt?: MapAlt;
  /** Low resolution art: enlarged with hard pixel edges. */
  pixelated?: boolean;
  /** Other ids the game reports for this same map. */
  aliases?: string[];
  /** The map this one is inside of: zooming out goes there instead of to the world. */
  parent?: string;
  /** This map is the whole world: the first overview opens instead. Its pixel (px, py) is at overview (ox + k*px, oy + k*py). */
  world?: { k: number; ox: number; oy: number };
  /** The map in 3D; needs `transform`, with one scale for both axes. */
  model?: MapModel;
}

/** A kind of map marker the pack defines (spec 4). */
export interface MarkerKind {
  id: string;
  label: string;
  /** Singular, for a marker's card; `label` otherwise. */
  one?: string;
  /** Pack relative single colour image, drawn in the marker's colour. */
  icon?: string;
  color?: string;
  /** Off until the viewer turns it on. */
  hidden?: boolean;
  /** With spoilers off: plain shows all, name hides the detail, kind (default) the title too, hide the marker unless it is done. */
  spoiler?: "plain" | "name" | "kind" | "hide";
}

/** Alternate of a place: maps with the same `group` are one place, switched by `label`. */
export interface MapAlt {
  group: string;
  label: string;
  /** Built-in `sun`, `moon`, `sunset`, or a pack relative image. */
  icon?: string;
  order?: number;
}

/** One map in the world overview file: thumbnail rectangle and where its pixel space sits. */
export interface OverviewMap {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Pack relative thumbnail, stretched into the rectangle. */
  thumb: string;
  /** Map pixel (px, py) is at overview (ox + k*px, oy + k*py). */
  k: number;
  ox: number;
  oy: number;
}

/** A point of interest drawn on the overview (a chest, stairs), in overview units. */
export interface OverviewMarker {
  x: number;
  y: number;
  kind: string;
  title?: string;
  /** The map it belongs to; dropped with that map. */
  map?: string;
  /** Game flag: set means opened, as on the map. */
  flag?: number;
  dest?: string;
  /** As a map marker's. */
  shown?: Read[];
}

export interface OverviewLink {
  a: string;
  b: string;
  /** "edge": the maps touch; anything else draws as a door. */
  kind?: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Values over time: [second, ...value], again from the first after `every` seconds. */
export interface Track { every: number; at: number[][] }
/** A texture that changes; what a track does not say stays as it is. */
export interface Moving {
  texture: number;
  /** Added to its place, in repeats: u, v; then what the place is multiplied by first, if anything. Goes evenly from one to the next. */
  uv?: Track;
  /** Its opacity, 0 to 1. Goes evenly from one to the next. */
  alpha?: Track;
  /** Another texture in its stead, from that second on. */
  picture?: Track;
  /** Across, down: 1 where it does not repeat, its edge goes on. */
  hold?: [number, number];
}

/** A 3D model of a map or of the world, as its file holds it (spec 4). */
export interface ModelFiles {
  /** Pack relative: the triangles, and the sheet of their textures, `tile` pixels each, `layers` of them. */
  src: string;
  tiles: string;
  /** Changes with the files: a browser that kept older ones then fetches them anew. */
  v?: string;
  tile: number;
  layers: number;
  /** Vertices, corners of opaque triangles, corners of see-through ones, billboards, parts that go about by themselves. */
  count: [number, number, number, number?, number?];
  /** The parts that are there only while the pack's timeline value is in one of these ranges, by number. */
  during?: Record<string, [number, number][]>;
  /** What moves on it: a vertex whose texture number is `layers` + i has the texture of moves[i]. */
  moves?: Moving[];
  /** Triangles show from their front only: a room is seen into through its near walls. */
  front?: boolean;
}

/** A map's own 3D model: its places are the map's world units. */
export interface MapModel extends ModelFiles {
  /** What is framed, in map pixels: x, y, width, height. The model fades out past it. */
  box: [number, number, number, number];
  /** How far off straight on it is first seen, in radians, for a map that is a side view: it then tilts both ways. */
  tilt?: number;
}

/** The world's 3D model, or a map's once placed. */
export interface SceneModel extends ModelFiles {
  /** The model's place (x, z) is at (k*x + ox, k*z + oy): [k, ox, oy]. */
  at: [number, number, number];
  /** Sheets of sea, lowest first: texture, height, the size of a repeat (the model's units), opacity. */
  sea: { tile: number; y: number; size: number; alpha?: number }[];
}

/** The file `pack.overview` points at. */
export interface Overview {
  /** Shown on the switcher when a variant has several overviews. */
  title?: string;
  /** Switcher icon: "globe", else a map. */
  icon?: string;
  /** Fills what no map covers (the sea). */
  color?: string;
  /** The world in 3D, where the pack has it. */
  model?: SceneModel;
  /** The rectangle [x, y, w, h] that goes once around a globe: the overview can be shown as one. */
  globe?: [number, number, number, number];
  width: number;
  height: number;
  maps: OverviewMap[];
  links: OverviewLink[];
  markers?: OverviewMarker[];
}

export interface MapTransform {
  sx: number;
  ox: number;
  sz: number;
  oz: number;
}

export interface HomeTile {
  view: string;
  title?: string;
  icon?: string;
  style?: "light" | "dark";
  params?: { category?: string };
  /** Shown only for these game variants. */
  variants?: string[];
}

export interface Home {
  background?: string;
  logo?: string;
  /** The logo in other languages, by language code; `logo` is used for the rest. */
  logos?: Record<string, string>;
  tile_frame?: { light?: string; dark?: string };
  tiles?: HomeTile[];
}

/** A unit's sign drawn after a title in the text's colour, as a game prints its currency: `image` is a pack relative
 * picture used as a mask, `text` stands for it where no picture fits (labels, tooltips). */
export interface Sign {
  image: string;
  text: string;
}

/** Another page's entry. */
export interface PageLink {
  page: string;
  id: string;
  /** Query parameters for a custom page (which of the entry's versions, say). */
  params?: Record<string, string>;
}

interface PageBase {
  id: string;
  title?: string;
  variants?: string[];
  /** The page records timeline events of this kind, shown with `label`. */
  events?: { kind?: string; label: string; merge_s?: number };
  /** Adds a "done / total" row to the stats page Collection section. */
  collection?: { title: string; icon?: string };
}

export interface ChecklistReward {
  title?: string;
  /** Named by this milestone's title instead of `title`. */
  milestone?: string;
  /** What is given instead when the reward cannot be. */
  instead?: string;
  /** Pack relative image shown before the name. */
  icon?: string;
  /** Game flag set once collected. */
  flag?: number;
  /** Rank of the result that earns it, 1 the best. */
  tier: number;
  /** Milestone ids of what earns it. */
  items: string[];
  /** The page entry this reward is, linked from its name. */
  link?: PageLink;
  variants?: string[];
}

export interface ChecklistEntry {
  id: string;
  title: string;
  subtitle?: string;
  variants?: string[];
  markers?: Marker[];
  rewards: ChecklistReward[];
}

/** Things to do somewhere whose rewards depend on what the player holds (spec 4.3). */
export interface ChecklistPage extends PageBase {
  type: "checklist";
  description?: string;
  /** Heading over the milestones that earn a reward. */
  items_title?: string;
  /** Short display text per milestone id. */
  labels?: Record<string, string>;
  /** Milestone id to the flag that says the loaded save holds it. */
  held?: Record<string, number>;
  entries: ChecklistEntry[];
}

export interface ItemSource {
  /** Shown through the page's `kinds` text; the raw kind otherwise. */
  kind: string;
  title: string;
  /** Game flag set once this source was looted. */
  flag?: number;
  link?: PageLink;
  markers?: Marker[];
  variants?: string[];
}

export interface ItemEntry {
  /** Matched against the game's inventory. */
  id: string;
  title: string;
  group: string;
  icon?: string;
  /** Names of the roster characters that can use it. */
  owners?: string[];
  /** Owners for a release whose list differs from `owners`, keyed by variant. */
  variant_owners?: Record<string, string[]>;
  order?: number;
  sources?: ItemSource[];
  variants?: string[];
}

/** Every item of a kind with where to find it, ticked from the inventory (spec 4.3). */
export interface ItemsPage extends PageBase {
  type: "items";
  groups: { id: string; title: string }[];
  kinds?: Record<string, string>;
  entries: ItemEntry[];
}

export interface Ability {
  id: number;
  name: string;
  kind?: string;
  /** Level at which it is learned. */
  level: number;
  icon?: string;
  fields?: Record<string, number | string>;
  variants?: string[];
}

export interface RosterCharacter {
  /** Matches the id the game's answer uses. */
  id: string;
  /** English name; display through pt(). */
  name: string;
  portrait: string;
  portrait_big?: string;
  /** Milestone done once the character has joined; makes them known without an answer. */
  joined?: string;
  variants?: string[];
  abilities: Ability[];
  /** Milestone ids listed on the character page. */
  milestones?: string[];
}

export interface AbilityKind {
  id: string;
  title: string;
  icon?: string;
  shape?: "circle" | "diamond" | "square" | "triangle";
  color?: string;
}

export interface Gauge {
  value: string;
  max: string;
  label: string;
  colors?: string[];
}

/** Characters with what they learn, and the running game's answer about them (spec 4.3). */
export interface RosterPage extends PageBase {
  type: "roster";
  request?: string;
  items?: string;
  characters: RosterCharacter[];
  ability_kinds?: AbilityKind[];
  ability_fields?: { id: string; label: string }[];
  abilities_title?: string;
  milestones_title?: string;
  levels?: number[];
  gauges?: Gauge[];
}

export interface Cond {
  field: string;
  min?: number;
  max?: number;
}

export interface AlbumField {
  id: string;
  label?: string;
  format?: "number" | "percent" | "label";
  labels?: Record<string, { name: string; icon?: string }>;
  show_when?: Cond;
}

export interface AlbumEffect {
  field: string;
  kind: "veil" | "desaturate" | "blur";
  color?: string;
  invert?: boolean;
}

/** Pictures the game keeps, with the fields it reports for each (spec 4.3). */
export interface AlbumPage extends PageBase {
  type: "album";
  fields?: AlbumField[];
  image?: { effects?: AlbumEffect[]; transition_s?: number; save_when?: Cond; pending_label?: string };
}

/** Drawn by a component of the extension (ext.ts); `data` is the extension's own. */
export interface CustomPage extends PageBase {
  type: "custom";
  component: string;
  data?: Record<string, unknown>;
}

export type Page = ChecklistPage | ItemsPage | RosterPage | AlbumPage | CustomPage;

/** One picture of the game's album: numeric fields the pack's album page labels. */
export interface AlbumEntry {
  key: string;
  taken_at: number;
  fields: Record<string, number>;
  /** Absent until the game has uploaded the picture. */
  image?: string;
}

export interface Pack {
  /** Pages the pack registers, already narrowed to the effective variant. */
  pages?: Page[];
  home?: Home | null;
  schema?: number;
  id: string;
  title: string;
  short_title?: string;
  icon?: string;
  theme?: Theme;
  maps?: GameMap[];
  /** Pack relative overview files for the effective variant (a string from an older server). */
  overview?: string[] | string | null;
  /** Variant assumed when the device reported none. */
  default_variant?: string | null;
  /** Label tables referenced by stat breakdowns: { areas: { key: "Title" } }. */
  labels?: Record<string, Record<string, string>>;
  /** Capture variants the game can produce, e.g. ["full", {"id": "no_ui", "label": "No UI"}]. */
  screenshot_variants?: (string | { id: string; label?: string })[];
  /** Id of the stat holding play time in seconds. */
  play_time_stat?: string;
  /** Language to the versioned URL of the pack's translations (spec 4.2). */
  strings?: Record<string, string>;
  marker_kinds?: MarkerKind[];
  flags_read?: FlagRead;
  /** The map's progress slider. */
  timeline?: MapTimeline;
  /** False: the game shows no community numbers. */
  community?: boolean;
  /** True: the Goals page opens on a Recent tab, the daily progress timeline. */
  goals_recent?: boolean;
  /** Releases a guest can pick from, default first (guest replies only). */
  variants?: { id: string; label: string }[];
  /** The game's showcase: what players may make and share (absent: no Showcase for this game). */
  showcase?: ShowcaseInfo;
}

/** The pack's `showcase` field (spec 4). Tags are the only ones the server accepts; labels live in the strings. */
export interface ShowcaseInfo {
  /** Kinds of creations made in the browser (never `photo`). */
  kinds: string[];
  /** True: screenshots can be shared as kind `photo`. */
  photos?: boolean;
  tags: string[];
}

/** One creation of the caller or a published entry of the Showcase (spec 3.6, "Creations and showcase"). */
export interface Creation {
  id: string;
  /** A pack kind, or `photo`. */
  kind: string;
  /** The kind's own JSON; `{}` for photos. */
  data: Record<string, unknown>;
  /** In the pack's tag order; [] while private. */
  tags: string[];
  created_at: number;
  updated_at: number;
  published_at: number | null;
  image: { url: string; width: number; height: number } | null;
  /** Photos with a UI layer. */
  ui_url?: string;
  /** Published only. score = 1 + up - down. */
  up?: number;
  down?: number;
  score?: number;
  author?: { name: string; avatar_url: string };
  /** Sent when the request has a session. */
  mine?: boolean;
  my_vote?: -1 | 0 | 1;
  /** Own photos only: the screenshot id it was shared from. */
  source?: string;
}

export interface CreationList {
  items: Creation[];
  more: boolean;
}

export interface Catalogue {
  /** Label tables for stat breakdowns, as {table: {key: text}}. */
  labels?: Record<string, Record<string, string>>;
  categories: Category[];
  milestones: Milestone[];
  stats: Stat[];
  achievements: Achievement[];
}

/** Another moving thing on the map, in the location's x/y space. */
export interface Actor {
  id: string;
  x: number;
  y: number;
  heading?: number;
  kind?: string;
  label?: string;
}

/** Base64 bitset: bit i (LSB first in each byte) is flag first+i. */
export interface GameFlags {
  first: number;
  bits: string;
}

export interface Location {
  map_id: string;
  x: number;
  y: number;
  /** Radians; direction (sin h, cos h) in the x/y space above. */
  heading?: number;
  label?: string;
  /** Absent: the game does not report them; an empty list: none on this map. */
  actors?: Actor[];
  /** Server time (s) of the sample; lets a newer socket location win over an older poll. */
  updated_at?: number;
}

/** A document the game reported; the bytes are fetched apart (blobs.ts) unless they are local. */
export interface BlobInfo {
  hash: string;
  size: number;
  updated_at: number;
  bytes?: Uint8Array;
}

export interface GameState {
  /** `now`: what the newest blob says, where it differs from the kept progress. */
  milestones?: Record<string, { done?: boolean; progress?: number; at?: number; now?: { done: boolean; progress: number } }>;
  stats?: Record<string, StatValue>;
  achievements?: Record<string, { unlocked?: boolean; at?: number }>;
  location?: Location | null;
  session?: { playing?: boolean; label?: string; variant?: string } | null;
  flags?: GameFlags;
  /** Absent: the game does not report it (older build, or no save loaded). */
  inventory?: Inventory;
  /** Every item id ever held or worn, with the first time seen (unix s). */
  inventory_seen?: Record<string, number>;
  /** The in-game photo album in display order; absent when the game reports none. */
  album?: AlbumEntry[];
  blobs?: Record<string, BlobInfo>;
  /** Documents the running game passes on and the server does not store (relay.ts); null: it has none. */
  relay?: Record<string, BlobInfo | null>;
}

/** What the loaded save holds: loose item counts and what each holder wears. */
export interface Inventory {
  items: Record<string, number>;
  worn: Record<string, string[]>;
}

export interface GameSummary {
  game_id: string;
  title: string;
  icon?: string | null;
  last_seen?: number | null;
  percent?: number;
  milestones_done?: number;
  milestones_total?: number;
  achievements_done?: number;
  achievements_total?: number;
  collected_done?: number;
  collected_total?: number;
  online?: boolean;
  playing?: boolean;
  /** Releases a guest can pick from, default first (guest list only). */
  variants?: { id: string; label: string }[];
  default_variant?: string | null;
}

export interface Presence {
  online: boolean;
  playing: boolean;
  last_seen: number;
}

export interface GameData {
  pack: Pack | null;
  presence?: Presence;
  catalogue: Catalogue;
  state: GameState;
  summary?: Partial<GameSummary>;
  /** The release the device reported ("pc", "console"), null when unknown. */
  variant?: string | null;
  /** Browsed without an account: the pack alone, no progress. */
  guest?: boolean;
  /** A guest with blobs opened in this browser: progress without an account. */
  local?: boolean;
}

export interface Device {
  id: string;
  name: string;
  game_id?: string;
  game_title?: string;
  platform?: string;
  game_version?: string;
  created_at?: number;
  last_seen?: number | null;
}

/** One kept revision of a cloud save. kind: save (moved the head on), forced (a newer save of the
 *  device's own put over it), backup (kept apart, never the head), restore (an older one made head). */
export interface CloudSave {
  rev: number;
  hash: string;
  size: number;
  saved_at: number;
  created_at: number;
  device_name: string;
  kind: "save" | "forced" | "backup" | "restore";
  parent: number;
}
/** The saves of a game, or of one of its slots when it has several (`slots` over 1). */
export interface CloudSaves {
  game_id: string;
  game_title: string;
  slot?: number;
  slots?: number;
  /** Each save holds a picture (`api.savePreviewUrl`). */
  preview?: boolean;
  head: number;
  holder: { device_name: string; held_at: number } | null;
  saves: CloudSave[];
}

export interface Shot {
  id: string;
  kind: "auto" | "manual";
  variant?: string;
  caption?: string | null;
  trigger?: string | null;
  taken_at: number;
  width: number;
  height: number;
  bytes: number;
  url: string;
  /** The UI drawn over the game, a transparent PNG the size of `url`. */
  has_ui?: boolean;
  ui_url?: string;
}

export interface Quota {
  /** Server shape: caps and usage per kind. */
  max_auto?: number;
  max_manual?: number;
  auto_used?: number;
  manual_used?: number;
  user_bytes?: number;
  user_bytes_max?: number;
  /** Older shape: remaining slots. */
  auto_left?: number;
  manual_left?: number;
  auto_max?: number;
  manual_max?: number;
}

export interface PairInfo {
  device_name: string;
  game_title: string;
  game_id?: string;
  platform?: string;
}

export interface AppConfig {
  discord_enabled: boolean;
  dev_login: boolean;
  public_url?: string;
  /** Commits the server's image was built from, empty when unknown. */
  build?: { app: string; module: string };
}

export interface StatDist {
  p25: number;
  median: number;
  p75: number;
  mean: number;
  sum: number;
  n: number;
}

export interface Aggregate {
  available: boolean;
  players?: number;
  computed_at?: number;
  min_players?: number;
  milestones?: Record<string, number>;
  achievements?: Record<string, number>;
  stats?: Record<string, StatDist>;
}

export interface Day {
  date: string;
  events: number;
  play_seconds?: number;
}

export interface BreakdownRow {
  key: string;
  group?: string | null;
  label?: string;
  delta?: number;
  value: number;
}

export interface Tier {
  /** null before the first threshold is reached. */
  prev: number | null;
  next: number | null;
  value: number;
}

export interface TimelineEvent {
  at: number;
  /** "milestone", "achievement", or the kind of a page's events (`label` says what it is). */
  kind: string;
  label?: string;
  id: string;
  title: string;
  description?: string;
  /** The gallery's own entry; a server or a stored copy older than that has only the picture and its size. */
  shot?: Pick<Shot, "id" | "url" | "width" | "height"> & Partial<Shot>;
}

export interface TimelineStat {
  id: string;
  daily_total?: boolean;
  title: string;
  unit?: string;
  value: number;
  delta: number;
  breakdown?: BreakdownRow[];
  tier?: Tier;
}

export interface Timeline {
  date: string;
  updated_at?: number;
  events: TimelineEvent[];
  stats: TimelineStat[];
}
