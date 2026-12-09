/**
 * Reading OmniRoute's dashboard API into the snapshot's shapes.
 *
 * Pure functions over parsed JSON: no `$`, so the tests feed them rows as
 * OmniRoute writes them. The fields read are the ones
 * `src/app/api/usage/call-logs/route.ts` and `src/lib/usage/callLogs.ts`
 * build, and the quota fields `open-sse/services/usage.ts` reports
 * (`remainingPercentage`, or `used` over `total`, and `resetAt`).
 */

import type { LastCall, LiveCall, QuotaWindow, SessionTally } from '../types'

export const DEFAULT_BASE_URL = 'http://localhost:20128'

type Json = Record<string, unknown>

const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : 0
}

const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)

const timeOf = (v: unknown): number => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : 0
}

/**
 * The origin OmniRoute's dashboard answers on, from a URL Claude Code is
 * pointed at: `http://localhost:20128/v1` and `http://host:20128` both give
 * `http://host:20128`. Undefined for anything that is not http(s).
 */
export const originOf = (url: string | undefined): string | undefined => {
  if (!url) return undefined
  try {
    const parsed = new URL(url.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
    return parsed.origin
  } catch {
    return undefined
  }
}

/** The call-logs query: the newest rows, active ones always first. */
export const callLogsUrl = (base: string, apiKey: string): string => {
  const q = new URLSearchParams({ limit: '200', excludeTests: '1' })
  if (apiKey) q.set('apiKey', apiKey)
  return `${base}/api/usage/call-logs?${q.toString()}`
}

export const providerLimitsUrl = (base: string): string => `${base}/api/usage/provider-limits`

/** Rows from either answer shape: a bare array, or `{ rows }` with totals. */
const rowsOf = (body: unknown): Json[] => {
  if (Array.isArray(body)) return body.filter(isRecord)
  if (isRecord(body) && Array.isArray(body.rows)) return body.rows.filter(isRecord)
  return []
}

/**
 * The provider a row names. A combo's failed final row names the combo
 * itself (`coder`) as its provider: read the target from the error
 * (`[402] grok-cli/grok-4.7: …`) or a `provider/model` model instead.
 */
const providerOf = (row: Json): string => {
  const named = str(row.providerDisplay) ?? str(row.provider)
  const combo = str(row.comboName)
  if (named !== null && named !== combo) return named
  const fromError = /\b([a-z0-9][\w.-]*)\/[\w.:-]+/i.exec(str(row.error) ?? '')
  if (fromError?.[1]) return fromError[1]
  const model = str(row.model) ?? str(row.requestedModel)
  if (model !== null && model.includes('/')) return model.slice(0, model.indexOf('/'))
  return named ?? 'unknown'
}

const tokensOf = (row: Json): { in: number; out: number } => {
  const t = isRecord(row.tokens) ? row.tokens : {}
  return { in: num(t.in), out: num(t.out) }
}

export type CallLogReading = {
  live: LiveCall[]
  last: LastCall | null
  tally: SessionTally
  /** Requests started in the minute before `now`, in flight or not. */
  perMinute: number
  /** Of those, the ones that went to an NVIDIA NIM provider or model. */
  nvidiaPerMinute: number
}

/** An NVIDIA NIM provider (`nvidia`, `nvidia-nim`) or model (`nvidia/...`, `nim/...`). */
export const isNvidia = (provider: string | null | undefined, model?: string | null): boolean =>
  /nvidia|(^|[^a-z])nim([^a-z]|$)/i.test(provider ?? '') || /nvidia|(^|[^a-z])nim([^a-z]|$)/i.test(model ?? '')

/**
 * Splits OmniRoute's call log into what is in flight, the newest finished
 * request, and the totals since `sinceMs`. A row OmniRoute swept as stale is
 * not in flight any more, whatever its `active` says.
 */
export const readCallLogs = (body: unknown, sinceMs: number, now = 0): CallLogReading => {
  const rows = rowsOf(body)
  const live: LiveCall[] = []
  let last: LastCall | null = null
  const tally: SessionTally = { requests: 0, errors: 0, tokensIn: 0, tokensOut: 0 }
  let perMinute = 0
  let nvidiaPerMinute = 0

  for (const row of rows) {
    const at = timeOf(row.timestamp)
    const tokens = tokensOf(row)
    const isLive = row.active === true && row.stale !== true

    if (now > 0 && at > now - 60_000 && at <= now + 5_000) {
      perMinute += 1
      if (isNvidia(str(row.provider), str(row.model) ?? str(row.requestedModel))) nvidiaPerMinute += 1
    }

    if (isLive) {
      live.push({
        id: String(row.id ?? `${at}`),
        model: str(row.model) ?? str(row.requestedModel) ?? 'unknown',
        provider: providerOf(row),
        account: str(row.account) ?? 'unknown',
        connectionId: str(row.connectionId),
        combo: str(row.comboName),
        startedAt: at,
        tokensIn: tokens.in,
        tokensOut: tokens.out,
      })
      continue
    }

    if (at < sinceMs) continue
    const status = num(row.status)
    const isError = status >= 400 || (status === 0 && str(row.error) !== null)
    tally.requests += 1
    if (isError) tally.errors += 1
    tally.tokensIn += tokens.in
    tally.tokensOut += tokens.out

    if (last === null || at > last.at) {
      last = {
        id: String(row.id ?? `${at}`),
        model: str(row.model) ?? str(row.requestedModel) ?? 'unknown',
        provider: providerOf(row),
        account: str(row.account) ?? 'unknown',
        connectionId: str(row.connectionId),
        combo: str(row.comboName),
        status,
        durationMs: num(row.duration),
        ttftMs: numOrNull(row.ttft),
        tokensIn: tokens.in,
        tokensOut: tokens.out,
        error: str(row.error),
        at,
      }
    }
  }

  live.sort((a, b) => a.startedAt - b.startedAt)
  return { live, last, tally, perMinute, nvidiaPerMinute }
}

/**
 * The meter's title for a window key: `session`, `five_hour`, `5h` → `5H`;
 * `weekly`, `seven_day` → `7D`; and so on. Anything else, its first letters.
 */
export const titleFor = (key: string): string => {
  const k = key.toLowerCase()
  // A provider's per-product share of a pool (Grok's `product_grok_build`):
  // the product, not the period, which is the pool's own.
  if (k.startsWith('product_')) {
    const product = k.slice('product_'.length)
    if (product.includes('build')) return 'BUILD'
    return product.replace(/[^a-z0-9]/g, '').slice(0, 5).toUpperCase() || 'PROD'
  }
  if (/(^|[^0-9])5\s*h|five|session|hourly/.test(k)) return '5H'
  if (/7\s*d|week|seven/.test(k)) return '7D'
  if (/month|30\s*d/.test(k)) return 'MO'
  if (/(^|[^0-9])1\s*d|daily|day/.test(k)) return '1D'
  if (/minute|rpm|1\s*m\b/.test(k)) return 'MIN'
  return key.replace(/[^a-z0-9]/gi, '').slice(0, 4).toUpperCase() || 'Q'
}

/** Percent used of one quota entry, or null when it reports neither form. */
export const percentUsedOf = (q: unknown): number | null => {
  if (!isRecord(q)) return null
  const remaining = numOrNull(q.remainingPercentage)
  if (remaining !== null) return 100 - Math.max(0, Math.min(100, remaining))
  const used = numOrNull(q.used)
  const total = numOrNull(q.total)
  if (used !== null && total !== null && total > 0) {
    return Math.max(0, Math.min(100, (used / total) * 100))
  }
  return null
}

/** Meters for each connection OmniRoute holds limits for, worst first, three at most. */
export const readProviderLimits = (body: unknown): Record<string, QuotaWindow[]> => {
  const caches = isRecord(body) && isRecord(body.caches) ? body.caches : {}
  const out: Record<string, QuotaWindow[]> = {}

  for (const [connectionId, entry] of Object.entries(caches)) {
    if (!isRecord(entry) || !isRecord(entry.quotas)) continue
    const windows: QuotaWindow[] = []
    for (const [key, q] of Object.entries(entry.quotas)) {
      const percent = percentUsedOf(q)
      if (percent === null) continue
      windows.push({
        key,
        title: titleFor(key),
        percent,
        resetsAt: isRecord(q) ? str(q.resetAt) : null,
      })
    }
    // Keep 5H and 7D in their usual order, then the fullest of the rest.
    const rank = (w: QuotaWindow) => (w.title === '5H' ? 0 : w.title === '7D' ? 1 : 2)
    windows.sort((a, b) => rank(a) - rank(b) || b.percent - a.percent)
    if (windows.length > 0) out[connectionId] = windows.slice(0, 3)
  }

  return out
}
