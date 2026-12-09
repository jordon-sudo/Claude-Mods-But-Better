import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import { getJson, readCalls, resolveGateway } from './gateway'
import type { Gateway } from './gateway'
import { glyphFor } from './meter'
import { NEW_PACER, NIM_GUIDANCE, plan, sentInLastMinute } from './nim'
import type { Pacer } from './nim'
import { DEFAULT_BASE_URL, isNvidia, providerLimitsUrl, readProviderLimits } from './omniroute'
import {
  FAIR,
  GOOD,
  LIVE,
  NIM_HIGHLIGHT,
  NIM_PER_MINUTE,
  POOR,
  TOKENS_IN,
  TOKENS_OUT,
  UNKNOWN,
  fit,
  fmtTokens,
  isFailed,
  lastSegs,
  liveSegs,
  percentTone,
  rateTone,
} from './palette'
import type { Seg } from './palette'
import type { OmniSnapshot, QuotaWindow } from '../types'

const EMPTY: OmniSnapshot = {
  at: 0,
  reach: 'idle',
  baseUrl: DEFAULT_BASE_URL,
  isConfigured: false,
  live: [],
  last: null,
  tally: { requests: 0, errors: 0, tokensIn: 0, tokensOut: 0 },
  quotas: {},
  rate: { perMinute: 0, isNvidia: false },
}

// Change the tag when a field of the snapshot changes: it declines what an
// earlier version stored, which outlives a reload.
const snapshot = atom(
  { plugin: 'omniroute-meters', key: 'snapshot' } as const,
  EMPTY,
  { shape: 'omni-2' },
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

/**
 * Module state: a reload starts it over and the next `session.start` fills
 * it in again.
 */
let gw: Gateway = { base: DEFAULT_BASE_URL, token: undefined, apiKey: '', isConfigured: false }
let sinceMs = 0
let ticker: Timer | null = null
let tickerMs = 0
let isTurnRunning = false
let isReading = false
let isReadAgain = false
let lastKickAt = 0
let limitsReadAt = 0
/** The NIM pacer, and whether OmniRoute last routed to NVIDIA or a step named a NIM model. */
let pacer: Pacer = NEW_PACER
let routedNvidia = false
let stepNvidia = false
let nimSeenPerMinute = 0

const isNimActive = () => routedNvidia || stepNvidia

/** One read of OmniRoute, written to the snapshot, which redraws the band. */
async function readOnce($: EngineInterface) {
  const now = await $.clock.now()
  const calls = await readCalls($, gw, sinceMs, now)

  let quotas: Record<string, QuotaWindow[]> | undefined
  if (calls.reach === 'up' && now - limitsReadAt >= LIMITS_MS) {
    const limits = await getJson($, gw, providerLimitsUrl(gw.base))
    if (limits.reach === 'up') {
      quotas = readProviderLimits(limits.body)
      limitsReadAt = now
    }
  }

  const reading = calls.reading
  if (reading !== undefined) {
    const routed = reading.live[0] ?? reading.last
    routedNvidia = routed !== null && routed !== undefined && isNvidia(routed.provider, routed.model)
    nimSeenPerMinute = reading.nvidiaPerMinute
  }
  const nim = isNimActive()
  const rate = {
    isNvidia: nim,
    perMinute: nim
      ? Math.max(nimSeenPerMinute, sentInLastMinute(pacer, now))
      : (reading?.perMinute ?? 0),
  }

  await update($, snapshot, held => ({
    at: now,
    reach: calls.reach,
    baseUrl: gw.base,
    isConfigured: gw.isConfigured,
    live: reading?.live ?? [],
    last: reading?.last ?? held.last,
    tally: reading?.tally ?? held.tally,
    quotas: quotas ?? held.quotas,
    rate: reading !== undefined || nim ? rate : held.rate,
  }))

  return reading !== undefined && reading.live.length > 0
}

/** Reads now; a call while a read is out runs one more read after it. */
async function readNow($: EngineInterface) {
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
    void readNow($)
  })
}

/** An event that means a request just started or ended: read right away. */
async function kick($: EngineInterface) {
  const now = await $.clock.now()
  if (now - lastKickAt < KICK_GAP_MS) return
  lastKickAt = now
  void readNow($)
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'omni',
      description: 'Show or hide the OmniRoute meters above the prompt',
    })
    gw = await resolveGateway($, options)
    const usage = await $.session.usage().catch(() => undefined)
    sinceMs = usage?.startedAt ?? (await $.clock.now())
    limitsReadAt = 0
    await readNow($)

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

  // While an NVIDIA NIM model serves the session, the model is told to keep
  // its calls to a minimum.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!isNimActive() && !isNvidia(null, e.model)) return composed

    return {
      sections: [
        ...composed.sections,
        { id: 'omniroute-meters:nim-budget', text: NIM_GUIDANCE, scope: 'session' as const },
      ],
    }
  })

  // And each NIM request is held just long enough to stay under 39 a minute.
  on('turn.step', async function* ($, e, next) {
    stepNvidia = isNvidia(null, e.model)
    if (isNimActive()) {
      const now = await $.clock.now()
      const room = Math.max(0, next.budget.remainingMs - 1500)
      const planned = plan(pacer, now, nimSeenPerMinute, room)
      pacer = planned.pacer
      if (planned.waitMs > 0) {
        await $.ui.status(`NIM budget: pacing ${(planned.waitMs / 1000).toFixed(1)}s`)
        await $.clock.sleep(planned.waitMs, { signal: next.signal }).catch(() => undefined)
        await $.ui.status(undefined)
      }
      void kick($)
    }

    return yield* next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isHidden))) return next(e)

    const snap = await read($, snapshot)
    // Not pointed at OmniRoute and nothing on the default port: stay out of the way.
    if (snap.reach === 'idle' || (snap.reach === 'down' && !snap.isConfigured)) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const columns = Math.max(24, e.props.bodyColumns)
    const draw = (segs: Seg[]) =>
      segs.map((s, i) => (
        <Text key={`s${i}`} color={s.color} dimColor={s.dim === true}>
          {s.text}
        </Text>
      ))

    if (snap.reach !== 'up') {
      const segs = fit(
        snap.reach === 'auth'
          ? [{ text: '⇄ ', color: FAIR }, { text: 'OmniRoute wants a manage-scope API key — /config → omniroute-meters', color: FAIR }]
          : [{ text: '⇄ ', color: POOR }, { text: `OmniRoute not answering at ${snap.baseUrl}`, color: POOR }],
        columns,
      )
      return <Box>{draw(segs)}</Box>
    }

    const first = snap.live[0]
    const last = snap.last

    let glyph: Seg = { text: '·', color: UNKNOWN }
    let line: Seg[] = [{ text: 'OmniRoute · no requests yet this session', dim: true }]
    let connectionId: string | null = null

    if (first !== undefined) {
      glyph = { text: '●', color: LIVE }
      line = liveSegs(first, snap.at, snap.live.length - 1)
      connectionId = first.connectionId
    } else if (last !== null) {
      const failed = isFailed(last)
      glyph = { text: failed ? '✗' : '✓', color: failed ? POOR : GOOD }
      line = lastSegs(last)
      connectionId = last.connectionId
    }

    const windows = connectionId !== null ? (snap.quotas[connectionId] ?? []) : []
    const t = snap.tally
    const showMeters = e.props.maxRows >= 2

    return (
      <Box flexDirection="column">
        <Box>{draw(fit([{ text: '⇄ ', dim: true }, glyph, { text: ' ' }, ...line], columns))}</Box>
        {showMeters && (
          <Box gap={2}>
            {windows.map(w => (
              <Box key={w.key}>
                <Text color={percentTone(w.percent)}>
                  {w.title} {glyphFor(w.percent / 100)} {Math.round(w.percent)}%
                </Text>
              </Box>
            ))}
            <Box key="req">
              <Text dimColor>REQ </Text>
              <Text>{t.requests}</Text>
            </Box>
            {t.errors > 0 && (
              <Box key="err">
                <Text color={POOR}>ERR {t.errors}</Text>
              </Box>
            )}
            <Box key="tok">
              <Text dimColor>TOK </Text>
              <Text color={TOKENS_IN}>↑{fmtTokens(t.tokensIn)}</Text>
              <Text> </Text>
              <Text color={TOKENS_OUT}>↓{fmtTokens(t.tokensOut)}</Text>
            </Box>
            <Box key="rate">
              {snap.rate.isNvidia ? (
                <Text color={rateTone(snap.rate.perMinute)} backgroundColor={NIM_HIGHLIGHT} bold>
                  {` NIM ${snap.rate.perMinute}/${NIM_PER_MINUTE} `}
                </Text>
              ) : (
                <Text color={rateTone(snap.rate.perMinute)}>{`${snap.rate.perMinute}/min`}</Text>
              )}
            </Box>
          </Box>
        )}
      </Box>
    )
  })
}
