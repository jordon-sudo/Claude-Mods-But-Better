import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import { glyphFor } from './meter'
import {
  DEFAULT_BASE_URL,
  callLogsUrl,
  originOf,
  providerLimitsUrl,
  readCallLogs,
  readProviderLimits,
} from './omniroute'
import type { OmniSnapshot, QuotaWindow, Reach } from '../types'

const EMPTY: OmniSnapshot = {
  at: 0,
  reach: 'idle',
  baseUrl: DEFAULT_BASE_URL,
  isConfigured: false,
  live: [],
  last: null,
  tally: { requests: 0, errors: 0, tokensIn: 0, tokensOut: 0 },
  quotas: {},
}

// Change the tag when a field of the snapshot changes: it declines what an
// earlier version stored, which outlives a reload.
const snapshot = atom(
  { plugin: 'omniroute-meters', key: 'snapshot' } as const,
  EMPTY,
  { shape: 'omni-1' },
)
const isHidden = atom({ plugin: 'omniroute-meters', key: 'isHidden' } as const, false)

/** While a turn runs or OmniRoute is serving a request: read every second. */
const FAST_MS = 1000
/** Between turns: often enough to catch other clients and quota syncs. */
const IDLE_MS = 15_000
/** Quotas move slowly and OmniRoute caches them: read them at most this often. */
const LIMITS_MS = 20_000
/** Events closer together than this share one read. */
const KICK_GAP_MS = 250
/** Localhost answers fast; a dead gateway must not hold the band. */
const TIMEOUT_MS = 3000

/** Colours: the same scale as usage-rings. */
const GOOD = '#2ec4b6'
const FAIR = '#ffd60a'
const POOR = '#ff3b3b'
const UNKNOWN = '#6b6b6b'

const tone = (percent: number): string => (percent >= 85 ? POOR : percent >= 60 ? FAIR : GOOD)

/**
 * Where to read and with what key. Module state: a reload starts it over and
 * the next `session.start` fills it in again.
 */
type Target = { base: string; token: string | undefined; apiKey: string; isConfigured: boolean }
let target: Target = { base: DEFAULT_BASE_URL, token: undefined, apiKey: '', isConfigured: false }

let sinceMs = 0
let ticker: Timer | null = null
let tickerMs = 0
let isTurnRunning = false
let isReading = false
let isReadAgain = false
let lastKickAt = 0
let limitsReadAt = 0

/** `96.4k`, `1.2M`, `820`. */
const fmtTokens = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return `${Math.round(n)}`
}

/** `850ms`, `4.2s`, `1m 04s`. */
const fmtMs = (ms: number): string => {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}

const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, Math.max(1, max - 1))}…` : flat
}

/** `claude-sonnet-4-5-20250929` reads better as `claude-sonnet-4-5`. */
const shortModel = (model: string): string =>
  model.replace(/^[a-z0-9-]+\//i, '').replace(/-\d{8}$/, '')

const route = (provider: string, account: string): string =>
  account && account !== 'unknown' && account !== provider ? `${provider}/${account}` : provider

/** Works out the URL and key from the options and Claude Code's own environment. */
async function resolveTarget($: EngineInterface, options: Readonly<Record<string, unknown>>) {
  const optBase = typeof options.baseUrl === 'string' ? originOf(options.baseUrl) : undefined
  const envBase = originOf(await $.env.get('ANTHROPIC_BASE_URL').catch(() => undefined))
  const base = optBase ?? envBase ?? DEFAULT_BASE_URL

  let token = typeof options.token === 'string' && options.token ? options.token : undefined
  // The key Claude Code already sends to OmniRoute goes back to that same
  // gateway only, never to another URL.
  if (token === undefined && envBase !== undefined && envBase === base) {
    token =
      (await $.env.get('ANTHROPIC_AUTH_TOKEN').catch(() => undefined)) ||
      (await $.env.get('ANTHROPIC_API_KEY').catch(() => undefined)) ||
      undefined
  }

  target = {
    base,
    token,
    apiKey: typeof options.apiKeyFilter === 'string' ? options.apiKeyFilter.trim() : '',
    isConfigured: optBase !== undefined || envBase !== undefined,
  }
}

type Got = { reach: Reach; body?: unknown }

async function getJson($: EngineInterface, url: string): Promise<Got> {
  try {
    const res = await $.http.fetch(url, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        ...(target.token ? { authorization: `Bearer ${target.token}` } : {}),
      },
      timeoutMs: TIMEOUT_MS,
    })
    if (res.status === 401 || res.status === 403) return { reach: 'auth' }
    if (!res.ok) return { reach: 'down' }
    return { reach: 'up', body: JSON.parse(res.text) as unknown }
  } catch {
    return { reach: 'down' }
  }
}

/** One read of OmniRoute, written to the snapshot, which redraws the band. */
async function readOnce($: EngineInterface) {
  const now = await $.clock.now()
  const logs = await getJson($, callLogsUrl(target.base, target.apiKey))

  let quotas: Record<string, QuotaWindow[]> | undefined
  if (logs.reach === 'up' && now - limitsReadAt >= LIMITS_MS) {
    const limits = await getJson($, providerLimitsUrl(target.base))
    if (limits.reach === 'up') {
      quotas = readProviderLimits(limits.body)
      limitsReadAt = now
    }
  }

  const reading = logs.reach === 'up' ? readCallLogs(logs.body, sinceMs) : undefined

  await update($, snapshot, held => ({
    at: now,
    reach: logs.reach,
    baseUrl: target.base,
    isConfigured: target.isConfigured,
    live: reading?.live ?? [],
    last: reading?.last ?? held.last,
    tally: reading?.tally ?? held.tally,
    quotas: quotas ?? held.quotas,
  }))

  return reading !== undefined && reading.live.length > 0
}

/** Reads now; a call while a read is out runs one more read after it. */
async function read$($: EngineInterface) {
  if (isReading) {
    isReadAgain = true
    return
  }
  isReading = true
  try {
    let hasLive = await readOnce($)
    while (isReadAgain) {
      isReadAgain = false
      hasLive = await readOnce($)
    }
    pace($, hasLive)
  } finally {
    isReading = false
  }
}

/** Fast while anything is happening, slow otherwise. */
function pace($: EngineInterface, hasLive: boolean) {
  const want = isTurnRunning || hasLive ? FAST_MS : IDLE_MS
  if (ticker !== null && tickerMs === want) return
  ticker?.cancel()
  tickerMs = want
  ticker = $.clock.every(want, () => {
    void read$($)
  })
}

/** An event that means a request just started or ended: read right away. */
async function kick($: EngineInterface) {
  const now = await $.clock.now()
  if (now - lastKickAt < KICK_GAP_MS) return
  lastKickAt = now
  void read$($)
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'omni',
      description: 'Show or hide the OmniRoute meters above the prompt',
    })
    await resolveTarget($, options)
    const usage = await $.session.usage().catch(() => undefined)
    sinceMs = usage?.startedAt ?? (await $.clock.now())
    limitsReadAt = 0
    await read$($)

    return next(e)
  })

  on('command.run', { command: 'omni' }, async $ => {
    const hidden = await update($, isHidden, was => !was)
    const snap = await read($, snapshot)
    const where =
      snap.reach === 'up'
        ? `reading ${snap.baseUrl}`
        : snap.reach === 'auth'
          ? `${snap.baseUrl} wants a manage-scope API key (set it in /config)`
          : `${snap.baseUrl} is not answering`

    return {
      text: hidden
        ? 'OmniRoute meters hidden. /omni shows them again.'
        : `OmniRoute meters are showing above the prompt, ${where}.`,
    }
  })

  on('turn.start', async ($, e, next) => {
    isTurnRunning = true
    pace($, false)
    await kick($)
    return next(e)
  })

  // Each tool call ends one model request and the next one follows it.
  on('tool.call', async ($, e, next) => {
    void kick($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Raised after each API response: the request OmniRoute just finished.
  on('session.measure', async ($, e, next) => {
    void kick($)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    isTurnRunning = false
    limitsReadAt = 0
    lastKickAt = 0
    void kick($)
    return next(e)
  })

  on('turn.abort', async ($, e, next) => {
    isTurnRunning = false
    lastKickAt = 0
    void kick($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isHidden))) return next(e)

    const snap = await read($, snapshot)
    // Not pointed at OmniRoute and nothing on the default port: stay out of the way.
    if (snap.reach === 'idle' || (snap.reach === 'down' && !snap.isConfigured)) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const columns = Math.max(24, e.props.bodyColumns)

    if (snap.reach !== 'up') {
      return (
        <Box>
          <Text color={snap.reach === 'auth' ? FAIR : POOR} wrap="truncate-end" maxLines={1}>
            {oneLine(
              snap.reach === 'auth'
                ? `⇄ OmniRoute wants a manage-scope API key — /config → omniroute-meters`
                : `⇄ OmniRoute not answering at ${snap.baseUrl}`,
              columns,
            )}
          </Text>
        </Box>
      )
    }

    const now = snap.at
    const first = snap.live[0]
    const more = snap.live.length - 1
    const last = snap.last

    let glyph = '·'
    let color = UNKNOWN
    let line = 'OmniRoute · no requests yet this session'
    let connectionId: string | null = null

    if (first !== undefined) {
      glyph = '●'
      color = 'claude'
      connectionId = first.connectionId
      line = [
        `${shortModel(first.model)} → ${route(first.provider, first.account)}`,
        first.combo ? `combo ${first.combo}` : null,
        `↑${fmtTokens(first.tokensIn)} ↓${fmtTokens(first.tokensOut)}`,
        fmtMs(Math.max(0, now - first.startedAt)),
        more > 0 ? `+${more} more` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    } else if (last !== null) {
      const failed = last.status >= 400 || last.error !== null
      glyph = failed ? '✗' : '✓'
      color = failed ? POOR : GOOD
      connectionId = last.connectionId
      line = [
        `${shortModel(last.model)} → ${route(last.provider, last.account)}`,
        last.combo ? `combo ${last.combo}` : null,
        failed ? `${last.status || 'error'}${last.error ? ` ${last.error}` : ''}` : null,
        `↑${fmtTokens(last.tokensIn)} ↓${fmtTokens(last.tokensOut)}`,
        fmtMs(last.durationMs),
        last.ttftMs !== null && !failed ? `ttft ${fmtMs(last.ttftMs)}` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    }

    const windows = connectionId !== null ? (snap.quotas[connectionId] ?? []) : []
    const t = snap.tally
    const showMeters = e.props.maxRows >= 2

    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Text color={color}>⇄ {glyph}</Text>
          <Text wrap="truncate-end" maxLines={1}>
            {oneLine(line, columns - 4)}
          </Text>
        </Box>
        {showMeters && (
          <Box gap={2}>
            {windows.map(w => (
              <Box key={w.key}>
                <Text color={tone(w.percent)}>
                  {w.title} {glyphFor(w.percent / 100)} {Math.round(w.percent)}%
                </Text>
              </Box>
            ))}
            <Box key="req">
              <Text dimColor>REQ {t.requests}</Text>
            </Box>
            {t.errors > 0 && (
              <Box key="err">
                <Text color={POOR}>ERR {t.errors}</Text>
              </Box>
            )}
            <Box key="tok">
              <Text dimColor>
                TOK ↑{fmtTokens(t.tokensIn)} ↓{fmtTokens(t.tokensOut)}
              </Text>
            </Box>
          </Box>
        )}
      </Box>
    )
  })
}
