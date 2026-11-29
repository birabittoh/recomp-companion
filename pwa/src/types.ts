export type Unit = "count" | "seconds" | "currency" | "percent" | "distance" | "raw";

export interface User {
  id: string;
  name: string;
  avatar_url?: string | null;
  settings?: { spoilers: boolean };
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
}

export interface Stat {
  id: string;
  title: string;
  unit?: Unit | string;
  category?: string | null;
  order?: number;
}

export interface Achievement {
  id: string;
  title?: string | null;
  description?: string | null;
  gamerscore?: number;
  secret?: boolean;
  icon?: string | null;
  source?: string;
}

export interface GameMap {
  id: string;
  title?: string;
  image: string;
  width: number;
  height: number;
  markers?: Marker[];
}

export interface Pack {
  schema?: number;
  id: string;
  title: string;
  short_title?: string;
  icon?: string;
  theme?: Theme;
  maps?: GameMap[];
}

export interface Catalogue {
  categories: Category[];
  milestones: Milestone[];
  stats: Stat[];
  achievements: Achievement[];
}

export interface Location {
  map_id: string;
  x: number;
  y: number;
  label?: string;
}

export interface GameState {
  milestones?: Record<string, { done?: boolean; progress?: number; at?: number }>;
  stats?: Record<string, number>;
  achievements?: Record<string, { unlocked?: boolean; at?: number }>;
  location?: Location | null;
  session?: { playing?: boolean; label?: string } | null;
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
}

export interface GameData {
  pack: Pack | null;
  catalogue: Catalogue;
  state: GameState;
  summary?: Partial<GameSummary>;
}

export interface Device {
  id: string;
  name: string;
  game_id?: string;
  game_title?: string;
  platform?: string;
  created_at?: number;
  last_seen?: number | null;
}

export interface Shot {
  id: string;
  kind: "auto" | "manual";
  caption?: string | null;
  trigger?: string | null;
  taken_at: number;
  width: number;
  height: number;
  bytes: number;
  url: string;
}

export interface Quota {
  auto_left: number;
  manual_left: number;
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
}
