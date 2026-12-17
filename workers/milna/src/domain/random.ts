export function nextRandom(state: number): number {
  if (!Number.isInteger(state) || state <= 0 || state > 0xffff_ffff) {
    throw new RangeError("xorshift32 requires a nonzero unsigned 32-bit seed");
  }
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return state >>> 0;
}
