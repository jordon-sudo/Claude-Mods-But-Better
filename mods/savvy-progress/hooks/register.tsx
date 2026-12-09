import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import { readCalls, resolveGateway } from './gateway'
import type { Gateway } from './gateway'
import { DEFAULT_BASE_URL } from './omniroute'
import { FAIR, GOOD, LIVE, POOR, fit, fmtTokens, join, liveSegs, shortModel } from './palette'
import type { Seg } from './palette'
import type { SavvyAgent, SavvyOmni, SavvySnapshot } from '../types'

const NO_OMNI: SavvyOmni = { reach: 'idle', isConfigured: false, live: [], last: null }

const EMPTY: SavvySnapshot = {
  at: 0,
  turnStartedAt: null,
  tools: 0,
  agents: [],
  doneCount: 0,
  omni: NO_OMNI,
}

// Change the tag when a field of the snapshot changes: it declines what an
// earlier version stored, which outlives a reload.
const snapshot = atom(
  { plugin: 'savvy-progress', key: 'snapshot' } as const,
  EMPTY,
  { shape: 'snapshot-3' },
)
const isHidden = atom(
  { plugin: 'savvy-progress', key: 'isHidden' } as const,
  false,
)

/** How often the sampler looks while anything is running. */
const TICK_MS = 1000
/** Agent rows the band draws before it says `+n more`. */
const MAX_AGENT_ROWS = 6

const LIVE_STATUSES: readonly string[] = ['pending', 'running', 'waiting', 'idle']

/** What the spinner says for each thing a turn does, in place of a random word. */
const MODE_WORDS: Record<string, string> = {
  requesting: 'Requesting',
  thinking: 'Thinking',
  responding: 'Responding',
  'tool-input': 'Writing tool call',
  'tool-use': 'Running tools',
}

/**
 * The turn's own figures, which no engine call reports: the module's, so a
 * reload starts them over and the next turn fills them in again.
 */
let ticker: Timer | null = null
let turnStartedAt: number | null = null
let tools = 0
let lastTool: string | null = null
/** OmniRoute, or null when the person turned that part off. */
let gw: Gateway | null = null
let sinceMs = 0

/** A whole turn's time: green under a minute, amber to three, red past it. */
const turnTone = (ms: number): string => (ms >= 180_000 ? POOR : ms >= 60_000 ? FAIR : GOOD)

const isLive = (status: string) => LIVE_STATUSES.includes(status)

/** `9s`, `1m 04s`, `1h 02m`. */
const fmtElapsed = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 1000))
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, '0')}s`
  const hours = Math.floor(minutes / 60)

  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
}

/** A model's progress summary keeps its line breaks: the band has one line. */
const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()

  return flat.length > max ? `${flat.slice(0, Math.max(1, max - 1))}…` : flat
}

const toneOf = (status: string): string => {
  if (status === 'running') return 'claude'
  if (status === 'waiting') return 'warning'
  if (status === 'failed' || status === 'killed') return 'error'
  if (status === 'completed') return 'success'

  return 'subtle'
}

const glyphOf = (status: string): string => {
  if (status === 'running') return '●'
  if (status === 'waiting') return '◐'
  if (status === 'pending') return '○'

  return '·'
}

/** OmniRoute's call log, or the last reading kept when it did not answer. */
const readOmni = async ($: EngineInterface, held: SavvyOmni, now: number): Promise<SavvyOmni> => {
  if (gw === null) return NO_OMNI
  const calls = await readCalls($, gw, sinceMs, now)

  return {
    reach: calls.reach,
    isConfigured: gw.isConfigured,
    live: calls.reading?.live ?? [],
    last: calls.reading?.last ?? held.last,
  }
}

/**
 * Reads the live agents and OmniRoute and writes the snapshot, which redraws
 * the band. Resolves whether anything is still live.
 */
const take = async ($: EngineInterface): Promise<boolean> => {
  const at = await $.clock.now()
  const held = await read($, snapshot)
  const [list, omni] = await Promise.all([
    $.agent.list().catch(() => []),
    readOmni($, held.omni, at),
  ])

  const agents: SavvyAgent[] = list
    .filter(one => isLive(one.status))
    .sort((a, b) => a.startTime - b.startTime)
    .map(one => ({
      id: one.id,
      name: one.name ?? one.description ?? one.type,
      type: one.type,
      status: one.status,
      label: oneLine(one.label ?? one.description ?? '', 120),
      startedAt: one.startTime,
      tokens: one.tokenCount,
    }))

  await update($, snapshot, () => ({
    at,
    turnStartedAt,
    tools,
    agents,
    doneCount: Math.max(0, list.length - agents.length),
    omni,
  }))

  return agents.length > 0 || omni.live.length > 0
}

/** Samples every second while a turn runs or an agent is live. */
const startTicker = ($: EngineInterface) => {
  if (ticker) return
  ticker = $.clock.every(TICK_MS, () => {
    void take($).then(hasLive => {
      if (hasLive || turnStartedAt !== null) return
      ticker?.cancel()
      ticker = null
    })
  })
}

/** One last reading at the end of a turn, and quiet again if nothing is left. */
const settle = async ($: EngineInterface) => {
  const hasLive = await take($)
  if (hasLive || !ticker) return
  ticker.cancel()
  ticker = null
}

/** The spinner's word: the request OmniRoute is serving, else what the turn is doing. */
const spinnerWord = (mode: string, omni: SavvyOmni): string => {
  const call = omni.live[0]
  if (call !== undefined && mode !== 'tool-use' && mode !== 'tool-input') {
    return `${shortModel(call.model)} → ${call.provider}`
  }
  if (mode === 'tool-use' && lastTool !== null) return `Running ${lastTool}`

  return MODE_WORDS[mode] ?? 'Working'
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'savvy',
      description: 'Show or hide the Savvy Progress band',
    })
    gw = options.omniroute === false ? null : await resolveGateway($, options)
    const usage = await $.session.usage().catch(() => undefined)
    sinceMs = usage?.startedAt ?? (await $.clock.now())
    await take($)

    return next(e)
  })

  on('command.run', { command: 'savvy' }, async $ => {
    const hidden = await update($, isHidden, was => !was)
    await take($)

    return {
      text: hidden
        ? 'Savvy Progress is hidden. /savvy shows it again.'
        : 'Savvy Progress is showing above the prompt.',
    }
  })

  on('turn.start', async ($, e, next) => {
    turnStartedAt = await $.clock.now()
    tools = 0
    lastTool = null
    startTicker($)
    await take($)

    return next(e)
  })

  on('tool.call', ($, e, next) => {
    tools += 1
    lastTool = e.tool

    return next(e)
  }).catch(($, e, next) => next(e))

  // Raised after each API response: read OmniRoute again right away.
  on('session.measure', ($, e, next) => {
    if (gw !== null && turnStartedAt !== null) void take($)

    return next(e)
  })

  // A background agent outlives the turn that spawned it: keep sampling.
  on('agent.spawn', ($, e, next) => {
    startTicker($)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    turnStartedAt = null
    await settle($)

    return next(e)
  })

  on('turn.abort', async ($, e, next) => {
    turnStartedAt = null
    await settle($)

    return next(e)
  })

  // The animated line's random word (`Sauteing…`) becomes what is happening.
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    // The desktop already names the step (`Creating notes.md`); keep that.
    if (e.surface !== 'terminal' && e.props.word !== 'Working') return next(e)
    const snap = await read($, snapshot)

    return next({ ...e, props: { ...e.props, word: spinnerWord(e.props.mode, snap.omni) } })
  })

  // The closing line's random past tense (`Baked for 3s`) becomes plain words.
  on('ui.render', { component: 'TurnDuration' }, ($, e, next) =>
    next({ ...e, props: { ...e.props, word: 'Worked' } }),
  )

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isHidden))) {
      return next(e)
    }

    const snap = await read($, snapshot)
    if (snap.agents.length === 0 && snap.turnStartedAt === null) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)
    const columns = Math.max(24, e.props.bodyColumns)
    const room = Math.max(1, Math.min(MAX_AGENT_ROWS, e.props.maxRows - 2))
    const shown = snap.agents.slice(0, room)
    const more = snap.agents.length - shown.length
    const now = Math.max(snap.at, snap.turnStartedAt ?? 0)

    // The working row, colour coded the way omniroute-meters draws a request.
    let working: Seg[] = []
    if (snap.turnStartedAt !== null) {
      const elapsed = now - snap.turnStartedAt
      const call = snap.omni.live[0]
      working = fit(
        [
          { text: '● ', color: LIVE },
          ...join([
            [
              { text: 'Working ', dim: true },
              { text: fmtElapsed(elapsed), color: turnTone(elapsed) },
            ],
            [{ text: `${snap.tools} ${snap.tools === 1 ? 'tool call' : 'tool calls'}`, dim: true }],
            call !== undefined ? liveSegs(call, snap.at, snap.omni.live.length - 1) : null,
          ]),
        ],
        columns,
      )
    }

    return (
      <Box flexDirection="column">
        {working.length > 0 && (
          <Box key="working">
            {working.map((s, i) => (
              <Text key={`w${i}`} color={s.color} dimColor={s.dim === true}>
                {s.text}
              </Text>
            ))}
          </Box>
        )}
        {shown.map(one => (
          <Box key={one.id} gap={1}>
            <Text color={toneOf(one.status)}>{glyphOf(one.status)}</Text>
            <Text wrap="truncate-end" maxLines={1}>
              {oneLine(
                `${one.name} · ${one.label || one.type} · ${fmtElapsed(now - one.startedAt)} · ${fmtTokens(one.tokens)}`,
                columns - 2,
              )}
            </Text>
          </Box>
        ))}
        {more > 0 && (
          <Text dimColor>
            +{more} more {more === 1 ? 'agent' : 'agents'}
          </Text>
        )}
      </Box>
    )
  })
}
