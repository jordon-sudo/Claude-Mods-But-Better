/**
 * One meter, as a single character.
 *
 * The five Unicode circles run empty to full, a quarter apart, so a fill is
 * shown by the nearest quarter: the glyph a person reads at a glance, with the
 * exact figure beside it for when the glyph is not enough.
 */

/** Empty, a quarter, a half, three quarters, full. */
export const GLYPHS = ['○', '◔', '◑', '◕', '●'] as const

/**
 * The glyph for a fill of 0 to 1, rounded to the nearest quarter:
 * `○` under 12.5%, `◔` under 37.5%, `◑` under 62.5%,
 * `◕` under 87.5%, `●` at or above it.
 */
export const glyphFor = (fraction: number): string => {
  const filled = Math.min(1, Math.max(0, fraction))

  return GLYPHS[Math.round(filled * 4)] ?? GLYPHS[0]
}
