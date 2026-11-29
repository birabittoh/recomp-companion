const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/** Accepts "abcd-efgh", "ABCDEFGH", spaces; maps Crockford look-alikes (I L to 1, O to 0). */
export function normalizePairCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
}

export const isValidPairCode = (code: string) => CROCKFORD.test(code);

export const formatPairCode = (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);
