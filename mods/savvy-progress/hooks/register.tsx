import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { SavvyAgent, SavvySnapshot } from '../types'

const EMPTY: SavvySnapshot = {
  at: 0,
  turnStartedAt: null,
  tools: 0,
  agents: [],
  doneCount: 0,
}

// Change the tag when a field of the snapshot changes: it declines what an
// earlier version stored, which outlives a reload.
const snapshot = atom(
  { plugin: 'savvy-progress', key: 'snapshot' } as const,
  EMPTY,
  { shape: 'snapshot-2' },
)
const isHidden = atom(
  { plugin: 'savvy-progress', key: 'isHidden' } as const,
  false,
)

/** How often the sampler looks while anything is running. */
const TICK_MS = 1000
/** Agent rows the band draws before it says `+n more`. */
const MAX_AGENT_ROWS = 6

const LIVE: readonly string[] = ['pending', 'running', 'waiting', 'idle']

/**
 * The turn's own figures, which no engine call reports: the module's, so a
 * reload starts them over and the next turn fills them in again.
 */
let ticker: Timer | null = null
let turnStartedAt: number | null = null
let tools = 0

const isLive = (status: string) => LIVE.includes(status)

/** `96.4k`, `1.2M`, `820`. */
const fmtTokens = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`

  return `${Math.round(n)}`
}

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

/**
 * Reads the live agents and writes the snapshot, which redraws the band.
 * Resolves whether any agent is still live.
 */
const take = async ($: EngineInterface): Promise<boolean> => {
  const at = await $.clock.now()
  const list = await $.agent.list().catch(() => [])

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
  }))

  return agents.length > 0
}

/** Samples every second while a turn runs or an agent is live. */
const startTicker = ($: EngineInterface) => {
  if (ticker) return
  ticker = $.clock.every(TICK_MS, () => {
    void take($).then(hasAgents => {
      if (hasAgents || turnStartedAt !== null) return
      ticker?.cancel()
      ticker = null
    })
  })
}

/** One last reading at the end of a turn, and quiet again if nothing is left. */
const settle = async ($: EngineInterface) => {
  const hasAgents = await take($)
  if (hasAgents || !ticker) return
  ticker.cancel()
  ticker = null
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'savvy',
      description: 'Show or hide the Savvy Progress band',
    })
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
    startTicker($)
    await take($)

    return next(e)
  })

  on('tool.call', ($, e, next) => {
    tools += 1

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

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isHidden))) {
      return next(e)
    }

    const snap = await read($, snapshot)
    if (snap.agents.length === 0 && snap.turnStartedAt === null) {
      return next(e)
    }

    const { Box, Text, Progress } = $.ui.resolve(e)
    const columns = Math.max(24, e.props.bodyColumns)
    const room = Math.max(1, Math.min(MAX_AGENT_ROWS, e.props.maxRows - 2))
    const shown = snap.agents.slice(0, room)
    const more = snap.agents.length - shown.length
    const now = Math.max(snap.at, snap.turnStartedAt ?? 0)

    return (
      <Box flexDirection="column">
        {snap.turnStartedAt !== null && (
          <Progress
            label={`Working ${fmtElapsed(now - snap.turnStartedAt)}`}
            valueText={`${snap.tools} ${snap.tools === 1 ? 'tool call' : 'tool calls'}`}
            color="claude"
          />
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
