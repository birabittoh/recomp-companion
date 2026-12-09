export interface PublicBrand {
  name: string;
  short_name: string;
  description: string;
  default_game_id?: string;
  landing: { title?: string; tagline?: string; body?: string; login_label?: string };
  font_family?: string;
  font_body_family?: string;
  community?: boolean;
  /** Visitors start browsing without an account, with everything shown until they open a save. */
  browse?: boolean;
}

declare const __BRAND__: PublicBrand | undefined;

export const brand: PublicBrand =
  typeof __BRAND__ !== "undefined"
    ? __BRAND__
    : { name: "Recomp Companion", short_name: "Companion", description: "", landing: {} };
