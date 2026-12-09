/**
 * What OmniRoute refused before a request reached any provider, and which
 * accounts are at a limit.
 *
 * A request OmniRoute turns away before dispatch (every combo target skipped
 * for quota, every account inactive, every circuit open) never reaches the
 * call log, so the band cannot see it there. Claude Code shows the error on
 * its spinner while it retries (`503 Service temporarily unavailable: all
 * targets were skipped by pre-dispatch filters (weekly 100% conn:d97608a4…) ·
 * retrying… · attempt 6/8`); these functions read that line.
 */

import type { EngineAlert, HotWindow, QuotaWindow } from '../types'

/** Windows at or above this count as at a limit, whatever request is in view. */
export const HOT_PERCENT = 85

/** OmniRoute's refusals, in words a person can act on. */
const KNOWN: readonly (readonly [RegExp, string])[] = [
  [/all targets were skipped by pre-dispatch filters/i, 'OmniRoute skipped every combo target'],
  [/all upstream accounts are inactive/i, 'every OmniRoute account is inactive'],
  [/circuit breaker open|cooling down/i, 'every target is cooling down'],
  [/rate.?limit/i, 'rate limited'],
]

/**
 * Reads an API error off the spinner's message, or null when it holds none.
 * `at` is when it was seen.
 */
export const parseEngineError = (message: string | null | undefined, at: number): EngineAlert | null => {
  if (!message) return null
  const m = /(?:^|\s)([45]\d\d)\s+(.+)$/.exec(message.replace(/\s+/g, ' ').trim())
  if (m === null) return null
  const status = Number(m[1])
  let rest = m[2] ?? ''

  const attempt = /attempt\s+(\d+\s*\/\s*\d+)/i.exec(rest)?.[1]?.replace(/\s+/g, '') ?? null
  rest = rest.replace(/\s*·\s*(retrying|attempt)\b.*$/i, '').trim()

  // OmniRoute's own detail, in its parentheses: `weekly 100% conn:d97608a4…`.
  const detail = /\(([^)]*)\)?/.exec(rest)?.[1]?.replace(/[…\s]+$/, '').trim() ?? null
  const connectionIds = [...rest.matchAll(/conn:([0-9a-z-]+)/gi)].map(x => x[1] ?? '').filter(Boolean)
  const summary =
    KNOWN.find(([re]) => re.test(rest))?.[1] ??
    rest.replace(/\s*\(.*$/, '').replace(/^Service temporarily unavailable:\s*/i, '').slice(0, 80)

  return { status, summary, detail: detail || null, connectionIds, attempt, at }
}

/**
 * Every account window at or above HOT_PERCENT, fullest first: what the band
 * shows when no request names an account, so a blocked one is still in view.
 */
export const hotWindows = (
  quotas: Record<string, QuotaWindow[]>,
  names: Record<string, string>,
): HotWindow[] =>
  Object.entries(quotas)
    .flatMap(([connectionId, windows]) =>
      windows
        .filter(w => w.percent >= HOT_PERCENT)
        .map(w => ({ connectionId, name: names[connectionId] ?? connectionId.slice(0, 8), title: w.title, percent: w.percent, resetsAt: w.resetsAt })),
    )
    .sort((a, b) => b.percent - a.percent)

/** `in 2d 4h`, `in 35m`: until a window resets. */
export const untilReset = (resetsAt: string | null, now: number): string | null => {
  if (resetsAt === null) return null
  const ms = Date.parse(resetsAt) - now
  if (!Number.isFinite(ms) || ms <= 0) return null
  const m = Math.round(ms / 60_000)
  if (m < 60) return `in ${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return `in ${h}h ${m % 60}m`
  return `in ${Math.floor(h / 24)}d ${h % 24}h`
}
