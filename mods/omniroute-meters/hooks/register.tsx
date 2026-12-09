import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import { hotWindows, parseEngineError, primaryWindow, untilReset } from './alerts'
import { buildComboViews, combosUrl, rateLimitsUrl, readCombos, readRateLimits, usageByModel } from './combos'
import { getJson, readCalls, resolveGateway } from './gateway'
import type { Gateway } from './gateway'
import { glyphFor } from './meter'
import { NEW_PACER, NIM_GUIDANCE, plan, sentInLastMinute } from './nim'
import type { Pacer } from './nim'
import { DEFAULT_BASE_URL, callLogsUrl, isNvidia, providerLimitsUrl, readProviderLimits } from './omniroute'
import { TRACE_HEADER, comboTraceUrl, passedOver, readComboTrace, traceSegs } from './trace'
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
  fmtMs,
  fmtTokens,
  isFailed,
  join,
  lastSegs,
  liveSegs,
  percentTone,
  providerTone,
  rateTone,
  shortModel,
} from './palette'
import type { Seg } from './palette'
import type { ComboPanel, ComboTrace, EngineAlert, OmniSnapshot, QuotaWindow, StepHealth } from '../types'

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
  alert: null,
  hot: [],
  trace: null,
}

// Change the tag when a field of the snapshot changes: it declines what an
// earlier version stored, which outlives a reload.
const snapshot = atom(
  { plugin: 'omniroute-meters', key: 'snapshot' } as const,
  EMPTY,
  { shape: 'omni-4' },
)
const isHidden = atom({ plugin: 'omniroute-meters', key: 'isHidden' } as const, false)
const combosPanel = atom(
  { plugin: 'omniroute-meters', key: 'combos' } as const,
  { at: 0, reach: 'idle', combos: [], refresh: null } as ComboPanel,
  { shape: 'combos-3' },
)

/** The main bar names the provider alone: no model, no account. */
const PROVIDER_ONLY = { model: false, account: false } as const

/** The combos pane, and how often it rereads while open. */
const PANE = 'omniroute-combos'
const PANE_MS = 5000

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

/** The newest API error seen on the spinner, its text, and account names by id. */
let alert: EngineAlert | null = null
let alertText = ''
let names: Record<string, string> = {}
let providers: Record<string, string> = {}

/**
 * The newest combo reply's trace id (from its `X-OmniRoute-Combo-Trace`
 * header), its status and when it came; the id last read, and what it said.
 */
let traceId: string | null = null
let traceStatus = 0
let traceAt = 0
let traceReadId: string | null = null
let trace: ComboTrace | null = null

/** Background reads that outlive their session (a reload, the end) fail quietly. */
const quiet = () => undefined

let paneTicker: Timer | null = null
let isPaneOpen = false
let isPaneReading = false

/** Reads the four endpoints the pane lists from, and writes it. */
async function readCombosPanel($: EngineInterface) {
  if (isPaneReading) return
  isPaneReading = true
  try {
    const now = await $.clock.now()
    const [combos, limits, rates, logs] = await Promise.all([
      getJson($, gw, combosUrl(gw.base)),
      getJson($, gw, providerLimitsUrl(gw.base)),
      getJson($, gw, rateLimitsUrl(gw.base)),
      getJson($, gw, callLogsUrl(gw.base, gw.apiKey)),
    ])
    if (combos.reach !== 'up') {
      await update($, combosPanel, held => ({ ...held, at: now, reach: combos.reach }))
      return
    }
    const snap = await read($, snapshot)
    const { connections, lockouts } = readRateLimits(rates.body)
    const views = buildComboViews({
      combos: readCombos(combos.body),
      connections,
      lockouts,
      quotas: limits.reach === 'up' ? readProviderLimits(limits.body) : snap.quotas,
      usage: logs.reach === 'up' ? usageByModel(logs.body, sinceMs, now) : [],
      activeCombo: snap.live[0]?.combo ?? snap.last?.combo ?? null,
    })
    await update($, combosPanel, held => ({ at: now, reach: 'up' as const, combos: views, refresh: held.refresh }))
  } finally {
    isPaneReading = false
  }
}

/** `14:05:09`, in the machine's own time. */
const clockTime = (ms: number): string => {
  const d = new Date(ms)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
}

/**
 * Asks OmniRoute to fetch every provider's limits again (its own Refresh on
 * the Provider Limits page), then rereads the band and the pane: a stale
 * "weekly 100%" clears here.
 */
async function refreshLimits($: EngineInterface) {
  await update($, combosPanel, held => ({ ...held, refresh: 'Refreshing limits…' }))
  let result = 'Limits refreshed.'
  try {
    const res = await $.http.fetch(providerLimitsUrl(gw.base), {
      method: 'POST',
      headers: {
        accept: 'application/json',
        ...(gw.token ? { authorization: `Bearer ${gw.token}` } : {}),
      },
      timeoutMs: 60_000,
    })
    if (res.status === 401 || res.status === 403) result = 'Refresh refused: needs a manage-scope API key.'
    else if (!res.ok) result = `Refresh failed: OmniRoute answered ${res.status}.`
  } catch {
    result = 'Refresh failed: OmniRoute did not answer.'
  }
  const now = await $.clock.now()
  await update($, combosPanel, held => ({ ...held, refresh: `${result} (${clockTime(now)})` }))
  limitsReadAt = 0
  await readNow($)
  await readCombosPanel($)
}

/** Opens the pane, reads it, and keeps it fresh while it stays open. */
async function openCombos($: EngineInterface) {
  const opened = await $.ui.open({ id: PANE, title: 'OmniRoute combos' })
  isPaneOpen = true
  await readCombosPanel($)
  paneTicker?.cancel()
  paneTicker = $.clock.every(PANE_MS, () => {
    if (isPaneOpen) void readCombosPanel($).catch(quiet)
  })
  return opened
}

const HEALTH: Record<StepHealth, { glyph: string; color: string }> = {
  ok: { glyph: '●', color: GOOD },
  near: { glyph: '●', color: FAIR },
  over: { glyph: '●', color: POOR },
  locked: { glyph: '✗', color: POOR },
  unknown: { glyph: '○', color: UNKNOWN },
}

/** One read of OmniRoute, written to the snapshot, which redraws the band. */
async function readOnce($: EngineInterface) {
  const now = await $.clock.now()
  const calls = await readCalls($, gw, sinceMs, now)

  let quotas: Record<string, QuotaWindow[]> | undefined
  if (calls.reach === 'up' && now - limitsReadAt >= LIMITS_MS) {
    const [limits, rates] = await Promise.all([
      getJson($, gw, providerLimitsUrl(gw.base)),
      getJson($, gw, rateLimitsUrl(gw.base)),
    ])
    if (limits.reach === 'up') {
      quotas = readProviderLimits(limits.body)
      limitsReadAt = now
    }
    if (rates.reach === 'up') {
      const conns = readRateLimits(rates.body).connections
      names = Object.fromEntries(conns.map(c => [c.id, c.name]))
      providers = Object.fromEntries(conns.map(c => [c.id, c.provider]))
    }
  }

  // A new combo reply: read why it went where it did, once.
  if (calls.reach === 'up' && traceId !== null && traceId !== traceReadId) {
    const id = traceId
    const got = await getJson($, gw, comboTraceUrl(gw.base, id))
    if (got.reach === 'up' || got.reach === 'down') {
      traceReadId = id
      const read = got.reach === 'up' ? readComboTrace(got.body, traceAt, traceStatus) : null
      trace = read !== null && passedOver(read) ? read : null
    }
  }

  const reading = calls.reading
  // A request that got through after the error means it is over.
  const newest = Math.max(reading?.last?.at ?? 0, reading?.live[0]?.startedAt ?? 0)
  if (alert !== null && newest > alert.at) alert = null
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
    alert,
    hot: hotWindows(quotas ?? held.quotas, names, providers),
    trace,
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
    void readNow($).catch(quiet)
  })
}

/** An event that means a request just started or ended: read right away. */
async function kick($: EngineInterface) {
  const now = await $.clock.now()
  if (now - lastKickAt < KICK_GAP_MS) return
  lastKickAt = now
  void readNow($).catch(quiet)
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'omni',
      description: 'Show or hide the OmniRoute meters above the prompt; /omni combos lists your combos and their limits',
    })
    gw = await resolveGateway($, options)
    const usage = await $.session.usage().catch(() => undefined)
    sinceMs = usage?.startedAt ?? (await $.clock.now())
    limitsReadAt = 0
    await readNow($)

    return next(e)
  })

  on('command.run', { command: 'omni' }, async ($, e) => {
    if (e.args.trim() === 'combos') {
      const opened = await openCombos($)
      return {
        text: opened.isPlaced
          ? 'OmniRoute combos pane opened.'
          : 'Could not place the combos pane here (no pane on this surface).',
      }
    }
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

  // Every reply OmniRoute sends through a combo names its decision trace in a
  // header. Read the header alone: the body streams on to the engine untouched.
  on('http.fetch', async ($, e, next) => {
    const res = await next(e)
    const id = res.headers?.[TRACE_HEADER]
    if (typeof id === 'string' && id.startsWith('combo-') && id !== traceId) {
      traceId = id
      traceStatus = res.status
      traceAt = await $.clock.now()
      void readNow($).catch(quiet)
    }
    return res
  })

  on('turn.start', async ($, e, next) => {
    isTurnRunning = true
    alert = null
    alertText = ''
    pace($, false)
    await kick($)
    return next(e)
  })

  // Each tool call ends one model request and the next one follows it.
  on('tool.call', async ($, e, next) => {
    void kick($).catch(quiet)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Raised after each API response: the request OmniRoute just finished.
  on('session.measure', async ($, e, next) => {
    void kick($).catch(quiet)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    isTurnRunning = false
    limitsReadAt = 0
    lastKickAt = 0
    void kick($).catch(quiet)
    return next(e)
  })

  on('turn.abort', async ($, e, next) => {
    isTurnRunning = false
    lastKickAt = 0
    void kick($).catch(quiet)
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

  // An error OmniRoute answered before any provider saw the request never
  // reaches its call log; Claude Code shows it on the spinner while it retries.
  on('ui.render', { component: 'Spinner' }, ($, e, next) => {
    const text = e.props.message ?? ''
    if (text !== alertText) {
      alertText = text
      void $.clock
        .now()
        .then(now => {
          const seen = parseEngineError(text, now)
          if (seen !== null) {
            const firstSeen = alert !== null && alert.summary === seen.summary ? alert.at : now
            alert = { ...seen, at: firstSeen }
            lastKickAt = 0
            return kick($)
          }
          return undefined
        })
        .catch(quiet)
    }
    return next(e)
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
      void kick($).catch(quiet)
    }

    return yield* next(e)
  })

  on('ui.close', ($, e, next) => {
    if (e.id === PANE) {
      isPaneOpen = false
      paneTicker?.cancel()
      paneTicker = null
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const panel = await read($, combosPanel)
    const now = (await read($, snapshot)).at

    if (panel.reach !== 'up') {
      return (
        <Box flexDirection="column">
          <Text color={panel.reach === 'auth' ? FAIR : panel.reach === 'idle' ? UNKNOWN : POOR}>
            {panel.reach === 'idle'
              ? 'Reading OmniRoute…'
              : panel.reach === 'auth'
                ? 'OmniRoute wants a manage-scope API key: /config → omniroute-meters'
                : `OmniRoute not answering at ${gw.base}`}
          </Text>
        </Box>
      )
    }

    const steps = panel.combos.flatMap(c => c.steps)
    const near = steps.filter(one => one.health === 'near').length
    const over = steps.filter(one => one.health === 'over' || one.health === 'locked').length
    const age = Math.max(0, now - panel.at)

    return (
      <Box flexDirection="column">
        <Box key="head">
          <Text bold>Combos </Text>
          {over > 0 && <Text color={POOR}>{`· ${over} at a limit `}</Text>}
          {near > 0 && <Text color={FAIR}>{`· ${near} near a limit `}</Text>}
          {over === 0 && near === 0 && steps.length > 0 && <Text color={GOOD}>· all clear </Text>}
          <Text dimColor>{`· updated ${age < 2000 ? 'now' : `${fmtMs(age)} ago`}`}</Text>
        </Box>
        <Text dimColor>● fine  ● 60%+  ● 85%+  ✗ locked  ○ no limit data</Text>
        <Box key="refresh" gap={1}>
          <Button key="refresh-limits" label="Refresh limits" hotkey="r" onPress={() => refreshLimits($)} />
          {panel.refresh !== null && <Text dimColor>{panel.refresh}</Text>}
        </Box>
        {panel.combos.length === 0 && <Text dimColor>No combos in OmniRoute.</Text>}
        {panel.combos.map(combo => (
          <Box key={`c-${combo.name}`} flexDirection="column" marginTop={1}>
            <Box>
              <Text bold color={combo.isActive ? LIVE : undefined}>{combo.name}</Text>
              {combo.isActive && <Text color={LIVE}> ● in use</Text>}
            </Box>
            {combo.steps.length === 0 && <Text dimColor>  (no models)</Text>}
            {combo.steps.map(step => {
              const mark = HEALTH[step.health]
              return (
                <Box key={`s-${combo.name}-${step.id}`} flexDirection="column">
                  <Box>
                    <Text color={mark.color}>{`  ${mark.glyph} `}</Text>
                    {step.kind === 'model' && step.provider !== null ? (
                      <Box>
                        <Text bold color={providerTone(step.provider)}>{step.provider}</Text>
                        {combo.steps.some(o => o !== step && o.kind === 'model' && o.provider === step.provider) && (
                          <Text dimColor>{` ${shortModel(step.model)}`}</Text>
                        )}
                      </Box>
                    ) : (
                      <Text bold>{step.title}</Text>
                    )}
                    {step.kind !== 'combo-ref' && (
                      <Box>
                        <Text dimColor>{'  · '}</Text>
                        {step.isNvidia ? (
                          <Text color={rateTone(step.perMinute)} backgroundColor={NIM_HIGHLIGHT} bold>
                            {` NIM ${step.perMinute}/${NIM_PER_MINUTE} `}
                          </Text>
                        ) : (
                          <Text color={rateTone(step.perMinute)}>{`${step.perMinute}/min`}</Text>
                        )}
                        <Text dimColor>{` · ${step.calls} calls · `}</Text>
                        <Text color={TOKENS_IN}>↑{fmtTokens(step.tokensIn)}</Text>
                        <Text> </Text>
                        <Text color={TOKENS_OUT}>↓{fmtTokens(step.tokensOut)}</Text>
                        {step.errors > 0 && <Text color={POOR}>{` · ${step.errors} errors`}</Text>}
                      </Box>
                    )}
                  </Box>
                  {step.locked !== null && (
                    <Text color={POOR}>
                      {`      locked out: ${step.locked.reason}, ${fmtMs(step.locked.remainingMs)} left`}
                    </Text>
                  )}
                  {step.kind !== 'combo-ref' && step.accounts.length === 0 && (
                    <Text dimColor>      no account limits known</Text>
                  )}
                  {step.accounts.map(acct => (
                    <Box key={`a-${combo.name}-${step.id}-${acct.connectionId}`}>
                      <Text dimColor>{`      ${acct.name}  `}</Text>
                      {acct.windows.length === 0 && <Text dimColor>no quota data </Text>}
                      {acct.windows.map(w => (
                        <Text key={`w-${w.key}`} color={percentTone(w.percent)}>
                          {`${w.title} ${glyphFor(w.percent / 100)} ${Math.round(w.percent)}%  `}
                        </Text>
                      ))}
                      {(acct.running > 0 || acct.queued > 0) && (
                        <Text dimColor>{`· ${acct.running} running · ${acct.queued} queued`}</Text>
                      )}
                    </Box>
                  ))}
                </Box>
              )
            })}
          </Box>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isHidden))) return next(e)

    const snap = await read($, snapshot)
    // Not pointed at OmniRoute and nothing on the default port: stay out of the way.
    if (snap.reach === 'idle' || (snap.reach === 'down' && !snap.isConfigured)) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const columns = Math.max(24, e.props.bodyColumns)
    const draw = (segs: Seg[]) =>
      segs.map((s, i) => (
        <Text key={`s${i}`} color={s.color} dimColor={s.dim === true} backgroundColor={s.bg} bold={s.bold}>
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
      line = liveSegs(first, snap.at, snap.live.length - 1, PROVIDER_ONLY)
      connectionId = first.connectionId
    } else if (snap.alert !== null) {
      // Refused before any provider saw it: say why, naming the account.
      const a = snap.alert
      const nameOf = (id: string) =>
        Object.entries(providers).find(([full]) => full.startsWith(id))?.[1] ?? `${id.slice(0, 8)}…`
      const detail = a.detail?.replace(/conn:([0-9a-z-]+)…?/gi, (_, id: string) => nameOf(id)) ?? null
      glyph = { text: '✗', color: POOR }
      line = [
        { text: `${a.status} ${a.summary}`, color: POOR },
        ...(detail ? [{ text: ' · ', dim: true }, { text: detail, color: POOR }] : []),
        ...(a.attempt ? [{ text: ' · ', dim: true }, { text: `retry ${a.attempt}`, dim: true }] : []),
        { text: ' · ', dim: true },
        { text: 'nothing reached a provider', dim: true },
      ]
    } else if (last !== null) {
      const failed = isFailed(last)
      glyph = { text: failed ? '✗' : '✓', color: failed ? POOR : GOOD }
      line = lastSegs(last, PROVIDER_ONLY)
      connectionId = last.connectionId
    } else if (snap.hot.length > 0) {
      line = [{ text: 'OmniRoute · no requests yet this session · at a limit:', color: FAIR }]
    }

    const windows = connectionId !== null ? (snap.quotas[connectionId] ?? []) : []
    const routedProvider = first?.provider ?? (snap.alert === null ? last?.provider : undefined) ?? null
    const t = snap.tally
    const showMeters = e.props.maxRows >= 2
    // Why the combo went where it did, while a target was passed over.
    const showTrace = snap.trace !== null && e.props.maxRows >= 3

    // The one limit that matters for what is running: NIM's calls a minute,
    // else the routed account's fullest window, else every provider at a limit.
    const limitSegs = (provider: string, w: { title: string; percent: number; resetsAt: string | null }): Seg[] => {
      const reset = untilReset(w.resetsAt, snap.at)
      return [
        { text: `${provider} `, color: providerTone(provider) },
        { text: `${w.title} ${glyphFor(w.percent / 100)} ${Math.round(w.percent)}%`, color: percentTone(w.percent) },
        ...(reset !== null ? [{ text: ` resets ${reset}`, dim: true }] : []),
      ]
    }
    const top = primaryWindow(windows)
    const limits: Seg[][] =
      routedProvider !== null && isNvidia(routedProvider)
        ? []
        : top !== null && routedProvider !== null
          ? [limitSegs(routedProvider, top)]
          : snap.hot.slice(0, 2).map(w => limitSegs(w.provider, w))

    const rateSeg: Seg = snap.rate.isNvidia
      ? { text: ` NIM ${snap.rate.perMinute}/${NIM_PER_MINUTE} `, color: rateTone(snap.rate.perMinute), bg: NIM_HIGHLIGHT, bold: true }
      : { text: `${snap.rate.perMinute}/min`, color: rateTone(snap.rate.perMinute) }

    const meters = join([
      ...limits,
      [{ text: 'REQ ', dim: true }, { text: String(t.requests) }],
      t.errors > 0 ? [{ text: `ERR ${t.errors}`, color: POOR }] : null,
      [
        { text: 'TOK ', dim: true },
        { text: `↑${fmtTokens(t.tokensIn)}`, color: TOKENS_IN },
        { text: ' ' },
        { text: `↓${fmtTokens(t.tokensOut)}`, color: TOKENS_OUT },
      ],
      [rateSeg],
    ])

    return (
      <Box flexDirection="column">
        <Box>{draw(fit([{ text: '⇄ ', dim: true }, glyph, { text: ' ' }, ...line], columns))}</Box>
        {showTrace && snap.trace !== null && (
          <Box>
            {draw(
              fit(
                [
                  { text: '↳ ', dim: true },
                  { text: snap.trace.combo !== null ? `${snap.trace.combo}: ` : 'combo: ', dim: true },
                  ...traceSegs(snap.trace),
                ],
                columns,
              ),
            )}
          </Box>
        )}
        {showMeters && (
          <Box>
            {draw(fit(meters, Math.max(12, columns - 10)))}
            <Text> </Text>
            <Button key="combos" label="Combos" hotkey="c" dimColor onPress={() => openCombos($)} />
          </Box>
        )}
      </Box>
    )
  })
}
