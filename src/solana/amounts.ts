/**
 * Convert a decimal amount into a token's whole on-chain units.
 *
 * `Math.floor(amount * 10 ** decimals)` loses a unit whenever the product lands just below the
 * whole number it stands for (`0.29 * 100` is 28.999999999999996). Values within
 * floating-point error of a whole number are taken as that number; anything else rounds
 * down, so an order never exceeds the amount asked for.
 */
export function toRawAmount(amount: number, decimals: number): number {
  if (!Number.isInteger(decimals) || decimals < 0) throw new Error(`Invalid token decimals: ${decimals}`);
  const scaled = amount * 10 ** decimals;
  const nearest = Math.round(scaled);
  const raw = Math.abs(scaled - nearest) <= Math.abs(scaled) * Number.EPSILON * 2 ? nearest : Math.floor(scaled);
  if (!Number.isSafeInteger(raw) || raw <= 0) {
    throw new Error(`Amount ${amount} is not a usable quantity at ${decimals} decimals`);
  }
  return raw;
}
