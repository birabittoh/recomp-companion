import { packUrl } from "./api";
import type { Sign } from "./types";

/** A pack's unit sign (types.ts Sign), in the colour of the text around it. */
export function UnitSign(props: { gameId: string; unit: Sign }) {
  const mask = `url("${packUrl(props.gameId, props.unit.image)}")`;
  return <span class="unit-sign" role="img" aria-label={props.unit.text} style={{ maskImage: mask, WebkitMaskImage: mask }} />;
}

/** A title with its unit as plain text. */
export const withUnit = (title: string, unit?: Sign) => (unit ? `${title} ${unit.text}` : title);
