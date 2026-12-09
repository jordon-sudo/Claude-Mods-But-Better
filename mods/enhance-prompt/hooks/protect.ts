/**
 * Guarding what the person typed verbatim.
 *
 * A rewrite must not paraphrase a URL, drop an `@`-mention or invent an image.
 * So before the draft goes to the model each of those is swapped for a marker,
 * and the markers are swapped back afterwards. A marker the rewrite lost is
 * added back at the end, and the caller says so.
 */

/** What `protect` took out of a draft, and the draft with markers in its place. */
export type Guarded = {
  /** The draft with every protected run replaced by its marker. */
  text: string
  /** The runs taken out, in the order the markers number them. */
  tokens: string[]
}

/** What `restore` put back. */
export type Restored = {
  /** The rewrite with the markers swapped back for what was typed. */
  text: string
  /** How many runs the rewrite dropped and had to be appended. */
  readded: number
}

/** The marker standing in for the nth protected run. */
export const marker = (index: number): string => `⟦T${index + 1}⟧`

/** Any marker, including one the model made up. */
const ANY_MARKER = /⟦T\d+⟧/g

/**
 * What is kept verbatim, in the order it is tried:
 * the engine's own placeholders for images and pasted text, bracketed links,
 * bare links, and `@`-mentions of a file, a folder or an MCP resource.
 */
const PROTECTED = new RegExp(
  [
    '\\[(?:Image|Images|Pasted text|Pasted content|Screenshot|Attachment|File)[^\\]\\n]*\\]',
    '<https?://[^\\s>]+>',
    'https?://[^\\s<>()\\[\\]]+',
    '(?<![\\w@/])@[^\\s@]+',
  ].join('|'),
  'g',
)

/** Takes the protected runs out of a draft and leaves a marker for each. */
export const protect = (text: string): Guarded => {
  const tokens: string[] = []
  const guarded = text.replace(PROTECTED, run => {
    tokens.push(run)

    return marker(tokens.length - 1)
  })

  return { text: guarded, tokens }
}

/**
 * Puts the protected runs back. A marker the rewrite kept is swapped wherever
 * it stands; a run whose marker is gone is appended, so nothing typed is lost.
 * Markers the model invented are struck out.
 */
export const restore = (text: string, tokens: string[]): Restored => {
  let out = text
  const missing: string[] = []

  tokens.forEach((run, index) => {
    const mark = marker(index)
    if (out.includes(mark)) {
      out = out.split(mark).join(run)

      return
    }
    missing.push(run)
  })

  out = out.replace(ANY_MARKER, '').replace(/[ \t]+$/gm, '')
  if (missing.length > 0) {
    out = `${out.trimEnd()}\n\n${missing.join(' ')}`
  }

  return { text: out, readded: missing.length }
}
