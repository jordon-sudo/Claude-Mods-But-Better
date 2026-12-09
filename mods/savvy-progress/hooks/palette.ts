/**
 * The colour coding for OmniRoute activity, and the pieces a request's line is
 * made of. Pure: no `$`, so savvy-progress carries an identical copy of this
 * file and both mods colour the same request the same way.
 *
 * | Piece | Colour |
 * | --- | --- |
 * | model | by family: Claude orange, GPT green, Gemini blue, others lilac |
 * | provider | its own colour, the same every time it appears |
 * | account | dim |
 * | combo | magenta |
 * | ↑ tokens in | cyan |
 * | ↓ tokens out | green |
 * | duration, ttft | green when fast, amber when slow, red when very slow |
 * | status | green ✓, red ✗, Claude orange ● in flight |
 */

import type { LastCall, LiveCall } from '../types'

export const GOOD = '#2ec4b6'
export const FAIR = '#ffd60a'
export const POOR = '#ff3b3b'
export const UNKNOWN = '#6b6b6b'
export const LIVE = 'claude'

export const TOKENS_IN = '#7cc8ff'
export const TOKENS_OUT = '#9ece6a'
export const COMBO = '#ff79c6'

/** One coloured piece of a line. */
export type Seg = { text: string; color?: string; dim?: boolean; bg?: string; bold?: boolean }

/** Quota fill: green under 60%, amber to 85%, red above. */
export const percentTone = (percent: number): string =>
  percent >= 85 ? POOR : percent >= 60 ? FAIR : GOOD

/** A whole request's time: green under 10s, amber to 30s, red past it. */
export const durationTone = (ms: number): string => (ms >= 30_000 ? POOR : ms >= 10_000 ? FAIR : GOOD)

/** Time to first token: green under 1.5s, amber to 5s, red past it. */
export const ttftTone = (ms: number): string => (ms >= 5000 ? POOR : ms >= 1500 ? FAIR : GOOD)

const MODEL_FAMILIES: readonly (readonly [RegExp, string])[] = [
  [/claude|opus|sonnet|haiku|fable/i, '#d97757'],
  [/gpt|o[134]-|codex|davinci/i, '#10a37f'],
  [/gemini|gemma/i, '#4285f4'],
  [/llama|qwen|deepseek|mistral|mixtral|kimi|glm|grok/i, '#bb9af7'],
]

/** A model's colour, by family. */
export const modelTone = (model: string): string =>
  MODEL_FAMILIES.find(([re]) => re.test(model))?.[1] ?? '#c0caf5'

const KNOWN_PROVIDERS: Record<string, string> = {
  anthropic: '#d97757',
  claude: '#d97757',
  openai: '#10a37f',
  codex: '#10a37f',
  gemini: '#4285f4',
  'gemini-cli': '#4285f4',
  antigravity: '#4285f4',
  openrouter: '#8b5cf6',
  github: '#a371f7',
  copilot: '#a371f7',
  ollama: '#e0e0e0',
}

/** Not red, amber or green, so a provider never reads as a status. */
const PROVIDER_PALETTE = ['#7dcfff', '#bb9af7', '#ff9e64', '#73daca', '#e0af68', '#f7768e', '#b4f9f8', '#c3e88d']

/** A provider's colour: a known one's own, else the same hashed pick every time. */
export const providerTone = (provider: string): string => {
  const key = provider.toLowerCase()
  if (KNOWN_PROVIDERS[key]) return KNOWN_PROVIDERS[key]
  let hash = 0
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  return PROVIDER_PALETTE[hash % PROVIDER_PALETTE.length] ?? '#7dcfff'
}

/** `96.4k`, `1.2M`, `820`. */
export const fmtTokens = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return `${Math.round(n)}`
}

/** `850ms`, `4.2s`, `1m 04s`. */
export const fmtMs = (ms: number): string => {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}

/** `claude-sonnet-4-5-20250929` reads better as `claude-sonnet-4-5`. */
export const shortModel = (model: string): string =>
  model.replace(/^[a-z0-9-]+\//i, '').replace(/-\d{8}$/, '')

const hasAccount = (provider: string, account: string) =>
  account !== '' && account !== 'unknown' && account !== provider

/** What a request's line names: by default the model, the provider and the account. */
export type RouteParts = { model?: boolean; account?: boolean }

/** `model → provider/account`, coloured; `{ model: false, account: false }` is the provider alone. */
export const routeSegs = (
  one: { model: string; provider: string; account: string },
  parts: RouteParts = {},
): Seg[] => [
  ...(parts.model === false
    ? []
    : [{ text: shortModel(one.model), color: modelTone(one.model) }, { text: ' → ', dim: true }]),
  { text: one.provider, color: providerTone(one.provider) },
  ...(parts.account !== false && hasAccount(one.provider, one.account) ? [{ text: `/${one.account}`, dim: true }] : []),
]

const SEP: Seg = { text: ' · ', dim: true }

const tokenSegs = (tokensIn: number, tokensOut: number): Seg[] => [
  { text: `↑${fmtTokens(tokensIn)}`, color: TOKENS_IN },
  { text: ' ' },
  { text: `↓${fmtTokens(tokensOut)}`, color: TOKENS_OUT },
]

/** Joins groups of pieces with a dim ` · `. */
export const join = (groups: (Seg[] | null)[]): Seg[] =>
  groups
    .filter((g): g is Seg[] => g !== null && g.length > 0)
    .flatMap((g, i) => (i === 0 ? g : [SEP, ...g]))

/** A request in flight: its route, combo, live tokens and how long so far. */
export const liveSegs = (call: LiveCall, now: number, more = 0, parts: RouteParts = {}): Seg[] => {
  const ms = Math.max(0, now - call.startedAt)
  return join([
    routeSegs(call, parts),
    call.combo ? [{ text: `combo ${call.combo}`, color: COMBO }] : null,
    tokenSegs(call.tokensIn, call.tokensOut),
    [{ text: fmtMs(ms), color: durationTone(ms) }],
    more > 0 ? [{ text: `+${more} more`, dim: true }] : null,
  ])
}

export const isFailed = (call: LastCall): boolean => call.status >= 400 || call.error !== null

/** The newest finished request: its route, combo, any error, tokens and timings. */
export const lastSegs = (call: LastCall, parts: RouteParts = {}): Seg[] => {
  const failed = isFailed(call)
  return join([
    routeSegs(call, parts),
    call.combo ? [{ text: `combo ${call.combo}`, color: COMBO }] : null,
    failed
      ? [{ text: `${call.status || 'error'}${call.error ? ` ${call.error}` : ''}`, color: POOR }]
      : null,
    tokenSegs(call.tokensIn, call.tokensOut),
    [{ text: fmtMs(call.durationMs), color: durationTone(call.durationMs) }],
    call.ttftMs !== null && !failed
      ? [{ text: 'ttft ', dim: true }, { text: fmtMs(call.ttftMs), color: ttftTone(call.ttftMs) }]
      : null,
  ])
}

/** The pieces' text, as one string. */
export const plain = (segs: Seg[]): string => segs.map(s => s.text).join('')

/**
 * Drops pieces from the end until the line fits `columns`, cutting the last
 * one kept with an ellipsis, so a narrow band keeps the route and loses the
 * timings first.
 */
export const fit = (segs: Seg[], columns: number): Seg[] => {
  const out: Seg[] = []
  let used = 0
  for (const seg of segs) {
    const flat = seg.text.replace(/\s+/g, ' ')
    if (used + flat.length <= columns) {
      out.push({ ...seg, text: flat })
      used += flat.length
      continue
    }
    const room = columns - used
    if (room > 1) out.push({ ...seg, text: `${flat.slice(0, room - 1)}…` })
    break
  }
  // A dangling separator reads as a mistake.
  while (out.length > 0 && out[out.length - 1]?.text === SEP.text) out.pop()
  return out
}

/** The NVIDIA NIM budget: requests a minute the mod paces to. */
export const NIM_PER_MINUTE = 39

/** Calls a minute: green up to 20, orange 21 to 30, red from 31. */
export const rateTone = (perMinute: number): string =>
  perMinute >= 31 ? '#e01e1e' : perMinute >= 21 ? '#ff8c00' : '#1fa84f'

/** What the counter is drawn on while an NVIDIA model is in use. */
export const NIM_HIGHLIGHT = '#ffffff'
