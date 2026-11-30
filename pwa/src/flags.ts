import type { GameFlags } from "./types";

/**
 * Reads the game's flag bitset: bit i (LSB first in each byte) is flag first+i.
 * The returned test is undefined for flags outside the range the game sent, so
 * "unknown" is not mistaken for "not set".
 */
export function flagReader(f: GameFlags | null | undefined): (n: number) => boolean | undefined {
  if (!f || typeof f.bits !== "string") return () => undefined;
  let bytes: Uint8Array;
  try {
    const bin = atob(f.bits);
    bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return () => undefined;
  }
  return (n) => {
    const i = n - f.first;
    if (!Number.isInteger(i) || i < 0 || i >> 3 >= bytes.length) return undefined;
    return ((bytes[i >> 3] >> (i & 7)) & 1) === 1;
  };
}
