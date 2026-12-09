import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import {
  CHAIR_SYSTEM,
  FIRST_SYSTEM,
  PROPOSAL_AUTHOR,
  REVIEW_SYSTEM,
  anonymize,
  chairPrompt,
  comboModels,
  firstPrompt,
  isClaude,
  parseList,
  parseRanking,
  pickFreeModels,
  readFreeModels,
  report,
  reviewPrompt,
  standings,
  stripThinking,
} from './council'
import type { Entry, Review } from './council'
import type { CouncilRun, CouncilSeat } from '../types'

const DEFAULT_BASE_URL = 'http://localhost:20128'
/** The tool's full name, as hooks match it. */
const TOOL = 'mcp__llm-council__council'
const PANE = 'llm-council'
/** One member's answer can take a while: free and reasoning models are slow. */
const CALL_MS = 180_000
const MAX_TOKENS = 4000

const IDLE: CouncilRun = {
  at: 0,
  question: '',
  hasProposal: false,
  phase: 'idle',
  seats: [],
  chairman: '',
  ranked: [],
  verdict: null,
  error: null,
}
const lastRun = atom({ plugin: 'llm-council', key: 'run' } as const, IDLE, { shape: 'run-2' })

/** Where to send requests, and with what key. */
type Gateway = { base: string; token: string | undefined }

const originOf = (url: string | undefined): string | undefined => {
  if (!url) return undefined
  try {
    const parsed = new URL(url.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : undefined
  } catch {
    return undefined
  }
}

const optionText = (options: Readonly<Record<string, unknown>>, key: string): string =>
  typeof options[key] === 'string' ? (options[key] as string).trim() : ''

async function resolveGateway($: EngineInterface, options: Readonly<Record<string, unknown>>): Promise<Gateway> {
  const optBase = originOf(optionText(options, 'baseUrl'))
  const envBase = originOf(await $.env.get('ANTHROPIC_BASE_URL').catch(() => undefined))
  const base = optBase ?? envBase ?? DEFAULT_BASE_URL
  let token = optionText(options, 'token') || undefined
  // Claude Code's own key goes back to that same gateway only.
  if (token === undefined && envBase !== undefined && envBase === base) {
    token =
      (await $.env.get('ANTHROPIC_AUTH_TOKEN').catch(() => undefined)) ||
      (await $.env.get('ANTHROPIC_API_KEY').catch(() => undefined)) ||
      undefined
  }
  return { base, token }
}

type Said = { ok: true; text: string; served: string | null } | { ok: false; error: string }

/** One chat completion through OmniRoute's OpenAI-compatible endpoint. Never rejects. */
async function ask($: EngineInterface, gw: Gateway, model: string, system: string, user: string): Promise<Said> {
  try {
    const res = await $.http.fetch(`${gw.base}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(gw.token ? { authorization: `Bearer ${gw.token}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: MAX_TOKENS,
        stream: false,
      }),
      timeoutMs: CALL_MS,
    })
    let body: unknown
    try {
      body = JSON.parse(res.text)
    } catch {
      body = null
    }
    if (!res.ok) {
      const err = (body as { error?: { message?: unknown } } | null)?.error?.message
      return { ok: false, error: `${res.status}${typeof err === 'string' ? ` ${err.slice(0, 120)}` : ''}` }
    }
    const reply = body as { model?: unknown; choices?: { message?: { content?: unknown } }[] } | null
    const content = reply?.choices?.[0]?.message?.content
    const text =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map(p => (typeof p?.text === 'string' ? p.text : '')).join('')
          : ''
    const answer = stripThinking(text)
    const served = typeof reply?.model === 'string' && reply.model.trim() !== '' ? reply.model.trim() : null
    return answer === '' ? { ok: false, error: 'empty answer' } : { ok: true, text: answer, served }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 120) : 'no answer' }
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** GETs one JSON endpoint of OmniRoute's management API; null when it can't. */
async function getJson($: EngineInterface, gw: Gateway, url: string): Promise<unknown> {
  try {
    const res = await $.http.fetch(url, {
      headers: { accept: 'application/json', ...(gw.token ? { authorization: `Bearer ${gw.token}` } : {}) },
      timeoutMs: 10_000,
    })
    return res.ok ? (JSON.parse(res.text) as unknown) : null
  } catch {
    return null
  }
}

/** A setting: what `/council` stored, else the mod's own option. */
async function setting($: EngineInterface, options: Readonly<Record<string, unknown>>, key: string): Promise<string> {
  const stored = await $.store.get(key).catch(() => undefined)
  return typeof stored === 'string' && stored.trim() !== '' ? stored.trim() : optionText(options, key)
}

/** How many seats a combo gets when its models can't be read and every call goes to the combo itself. */
const COMBO_SEATS = 3

/**
 * The members and chairman. With a council combo, its models are the members
 * (read from OmniRoute's combo list); if that list can't be read, every seat
 * calls the combo by name and OmniRoute picks. Else the members setting.
 */
async function seating($: EngineInterface, options: Readonly<Record<string, unknown>>) {
  const combo = await setting($, options, 'combo')
  let members: string[] = []
  let viaCombo: string | null = null
  if (combo !== '') {
    const gw = await resolveGateway($, options)
    const body = await getJson($, gw, `${gw.base}/api/combos?limit=200`)
    const steps = body !== null ? comboModels(body, combo) : null
    if (steps !== null && steps.length > 0) members = steps
    else {
      members = Array.from({ length: COMBO_SEATS }, () => combo)
      viaCombo = combo
    }
  } else {
    members = parseList(await setting($, options, 'members'))
  }
  const chair = (await setting($, options, 'chairman')) || members[0] || ''
  return { members, chairman: chair, combo: combo || null, viaCombo }
}

const NO_MEMBERS =
  'The LLM council has no members yet. Set a council combo (`/council-setup combo <name>`, or `/council-setup free-combo` to build one from free models), or pick models with `/council-setup members <model>, <model>, …`.'

type Question = { question: string; context: string; proposal: string }

/** Runs the three stages, keeping the pane's atom current, and returns the report. */
async function convene($: EngineInterface, options: Readonly<Record<string, unknown>>, q: Question): Promise<{ text: string; isError: boolean }> {
  const { members, chairman, viaCombo } = await seating($, options)
  const at = await $.clock.now()
  const base: CouncilRun = { ...IDLE, at, question: q.question, hasProposal: q.proposal.trim() !== '', chairman }

  if (members.length === 0) {
    await update($, lastRun, () => ({ ...base, phase: 'failed' as const, error: NO_MEMBERS }))
    return { text: NO_MEMBERS, isError: true }
  }
  if (members.length + (base.hasProposal ? 1 : 0) < 2) {
    const why = 'The council needs at least two answers: add another member with /council-setup members.'
    await update($, lastRun, () => ({ ...base, phase: 'failed' as const, error: why }))
    return { text: why, isError: true }
  }

  const gw = await resolveGateway($, options)
  const seats: CouncilSeat[] = members.map(model => ({ model, answer: 'waiting', review: 'waiting' }))
  const setSeat = (i: number, patch: Partial<CouncilSeat>) => {
    seats[i] = { ...(seats[i] as CouncilSeat), ...patch }
    return update($, lastRun, held => ({ ...held, seats: seats.map(s => ({ ...s })) }))
  }
  await update($, lastRun, () => ({ ...base, phase: 'answering' as const, seats: seats.map(s => ({ ...s })) }))
  const status = (text: string | undefined) => $.ui.status(text)

  // 1. First opinions, all at once.
  let answered = 0
  status(`Council: 0/${members.length} answered`)
  const first = await Promise.all(
    members.map(async (model, i) => {
      const said = await ask($, gw, model, FIRST_SYSTEM, firstPrompt(q.question, q.context))
      await setSeat(i, { answer: said.ok ? 'done' : said.error })
      answered += 1
      status(`Council: ${answered}/${members.length} answered`)
      return { model, said, i }
    }),
  )
  const failed = first.filter(f => !f.said.ok).map(f => ({ model: f.model, error: (f.said as { error: string }).error }))
  const authorOf = (model: string, i: number, served: string | null) =>
    model === viaCombo ? `${served ?? 'unknown model'} (via ${model}, seat ${i + 1})` : model
  const answers = first
    .filter(f => f.said.ok)
    .map(f => {
      const ok = f.said as { text: string; served: string | null }
      return { author: authorOf(f.model, f.i, ok.served), text: ok.text, isProposal: false }
    })
  if (base.hasProposal) answers.push({ author: PROPOSAL_AUTHOR, text: q.proposal.trim(), isProposal: true })

  if (answers.length < 2) {
    status(undefined)
    const why = `Too few answers to compare: ${failed.map(f => `${f.model} (${f.error})`).join('; ') || 'none came back'}.`
    await update($, lastRun, held => ({ ...held, phase: 'failed' as const, error: why }))
    return { text: `LLM council could not run. ${why}`, isError: true }
  }

  // 2. Peer review: every member that answered ranks every answer, blind.
  const entries: Entry[] = anonymize(answers, at)
  const labels = entries.map(e => e.label)
  await update($, lastRun, held => ({ ...held, phase: 'reviewing' as const }))
  let reviewed = 0
  const reviewers = first.filter(f => f.said.ok).map(f => ({ model: f.model, i: f.i }))
  for (const f of first.filter(f => !f.said.ok)) await setSeat(f.i, { review: 'skipped' })
  status(`Council: 0/${reviewers.length} reviews`)
  const reviews: Review[] = (
    await Promise.all(
      reviewers.map(async ({ model, i }) => {
        const said = await ask($, gw, model, REVIEW_SYSTEM, reviewPrompt(q.question, q.context, entries))
        await setSeat(i, { review: said.ok ? 'done' : said.error })
        reviewed += 1
        status(`Council: ${reviewed}/${reviewers.length} reviews`)
        return said.ok ? { member: model, text: said.text, ranking: parseRanking(said.text, labels) } : null
      }),
    )
  ).filter((r): r is Review => r !== null)
  const ranked = standings(entries, reviews)

  // 3. The chairman's verdict.
  await update($, lastRun, held => ({
    ...held,
    phase: 'chairing' as const,
    ranked: ranked.map(s => ({ ...s, meanRank: Number.isFinite(s.meanRank) ? s.meanRank : null })),
  }))
  status(`Council: ${chairman} is writing the verdict`)
  const chair = await ask($, gw, chairman, CHAIR_SYSTEM, chairPrompt(q.question, q.context, entries, reviews, ranked))
  status(undefined)
  const verdict = chair.ok ? chair.text : null
  if (!chair.ok) failed.push({ model: `${chairman} (chairman)`, error: chair.error })

  await update($, lastRun, held => ({ ...held, phase: 'done' as const, verdict, error: chair.ok ? null : `Chairman: ${chair.error}` }))

  const notIndependent = [...members, chairman].filter(isClaude)
  const text = report({ members, chairman, failed, entries, ranked, verdict })
  return {
    text: notIndependent.length > 0 ? `Note: ${[...new Set(notIndependent)].join(', ')} is a Claude model, so not an independent check.\n${text}` : text,
    isError: false,
  }
}

/** The model ids OmniRoute serves, Claude's own marked. */
async function listModels($: EngineInterface, options: Readonly<Record<string, unknown>>): Promise<string> {
  const gw = await resolveGateway($, options)
  try {
    const res = await $.http.fetch(`${gw.base}/v1/models`, {
      headers: { accept: 'application/json', ...(gw.token ? { authorization: `Bearer ${gw.token}` } : {}) },
      timeoutMs: 10_000,
    })
    if (!res.ok) return `OmniRoute answered ${res.status} at ${gw.base}/v1/models.`
    const body = JSON.parse(res.text) as { data?: { id?: unknown }[] }
    const ids = (body.data ?? []).map(m => m.id).filter((id): id is string => typeof id === 'string')
    if (ids.length === 0) return 'OmniRoute lists no models.'
    const others = ids.filter(id => !isClaude(id))
    return (
      `OmniRoute serves ${ids.length} models; ${others.length} are not Claude (pick from these):\n` +
      others.map(id => `  ${id}`).join('\n') +
      '\n\nThen: /council-setup members <model>, <model>, <model>'
    )
  } catch {
    return `OmniRoute did not answer at ${gw.base}.`
  }
}

const PHASE: Record<CouncilRun['phase'], string> = {
  idle: 'No council has met yet.',
  gathering: 'Claude is reading the code and writing its own answer…',
  answering: 'Members are answering…',
  reviewing: 'Members are ranking the answers blind…',
  chairing: 'The chairman is writing the verdict…',
  done: 'Done.',
  failed: 'Could not run.',
}

const seatMark = (state: string): { glyph: string; color: string } =>
  state === 'done'
    ? { glyph: '✓', color: '#2ec4b6' }
    : state === 'waiting'
      ? { glyph: '…', color: '#6b6b6b' }
      : state === 'skipped'
        ? { glyph: '–', color: '#6b6b6b' }
        : { glyph: '✗', color: '#ff3b3b' }

/** The council's tool, as Claude sees it. Always listed, so Claude never finds it missing; it only runs in a turn `/council` started. */
const TOOL_SPEC = {
  name: 'council',
  title: 'LLM council',
  description:
    'Ask a council of other models, through OmniRoute, for an independent answer and a blind peer review. ' +
    'Each member answers the question, every member ranks all answers anonymously (your `proposal` included), and a chairman writes the verdict. ' +
    'Returns the verdict, the ranking, where your proposal placed, and each answer. Takes a minute or more. ' +
    'Only available when the person ran /council; call it once.',
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'string', description: 'The question or decision, specific and self-contained.' },
      context: {
        type: 'string',
        description: 'What the members need to answer well: relevant code, the diff, errors, constraints. They cannot see the project.',
      },
      proposal: { type: 'string', description: 'Your own answer or plan, to be ranked blind against theirs.' },
    },
    required: ['question'],
  },
  isReadOnly: true as const,
  isDeferred: false,
}

/** Whether a slash command is this mod's /council skill, however the engine names it. */
export const isCouncilSkill = (name: string): boolean => /(^|:)council$/i.test(name)

/** A line of the /council skill's text, which the conversation holds once the skill runs. */
export const SKILL_MARK = '# Convene the LLM council'

/**
 * The lock: the tool is always registered, but it only runs when the person
 * ran `/council <question>`, once, in that turn. So Claude can't convene the
 * council on its own.
 */
let isArmed = false
let hasTurnStarted = false

function arm() {
  isArmed = true
  hasTurnStarted = false
}

function disarm() {
  isArmed = false
  hasTurnStarted = false
}

/**
 * The fallback when prompt.submit didn't see the skill: the newest messages
 * hold the /council skill's text, with no finished council call after it.
 */
async function skillPending($: EngineInterface): Promise<boolean> {
  const rows = await $.session.messages({ last: 40 }).catch(() => null)
  if (rows === null || 'deny' in rows) return false
  let at = -1
  rows.forEach((m, i) => {
    if (m.role === 'user' && m.text.includes(SKILL_MARK)) at = i
  })
  if (at < 0) return false
  const isCouncil = (tool: string) => tool === TOOL || tool === 'council'
  return !rows.slice(at + 1).some(m => m.toolUses.some(t => isCouncil(t.tool) && t.result !== undefined))
}

/** The /council turn ended without the council meeting: say so on the pane, and lock it again. */
async function endUnmet($: EngineInterface) {
  disarm()
  await update($, lastRun, held =>
    held.phase === 'gathering' ? { ...held, phase: 'failed' as const, error: 'The turn ended before Claude called the council.' } : held,
  )
}

export const COMBO_NAME = 'council-free'

/** `/council-setup free-combo`: the free council OmniRoute can field, and with `create`, the combo saved and chosen. */
async function freeCombo($: EngineInterface, options: Readonly<Record<string, unknown>>, create: boolean): Promise<string> {
  const gw = await resolveGateway($, options)
  const [catalog, rates] = await Promise.all([
    getJson($, gw, `${gw.base}/api/free-models`),
    getJson($, gw, `${gw.base}/api/rate-limits`),
  ])
  if (catalog === null || rates === null) {
    return `OmniRoute's management API didn't answer at ${gw.base}. It needs a manage-scope API key: /config → llm-council → OmniRoute API key.`
  }
  const connections = isObject(rates) && Array.isArray(rates.connections) ? rates.connections : []
  const providers = connections.map(c => (isObject(c) && typeof c.provider === 'string' ? c.provider : '')).filter(p => p !== '')
  const picks = pickFreeModels(readFreeModels(catalog), providers)
  if (picks.length < 2) {
    return (
      `Only ${picks.length} free model${picks.length === 1 ? '' : 's'} among your connected providers (${[...new Set(providers)].join(', ') || 'none'}). ` +
      'A council needs two or more: connect another free provider in OmniRoute, or pick models with /council-setup members.'
    )
  }
  const plan = picks.map((m, i) => `  ${i + 1}. ${m}${i === 0 ? '  (chairman)' : ''}`).join('\n')
  if (!create) {
    return `A free council from your connected providers, one model each:\n${plan}\n\nRun /council-setup free-combo create to save it in OmniRoute as \`${COMBO_NAME}\` and use it.`
  }
  try {
    const res = await $.http.fetch(`${gw.base}/api/combos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(gw.token ? { authorization: `Bearer ${gw.token}` } : {}) },
      body: JSON.stringify({
        name: COMBO_NAME,
        description: 'Free models for the LLM council, one per provider. Made by the llm-council mod.',
        models: picks,
        strategy: 'round-robin',
      }),
      timeoutMs: 15_000,
    })
    if (res.status === 400 && /already exists/i.test(res.text)) {
      await $.store.set('combo', COMBO_NAME)
      return `\`${COMBO_NAME}\` already exists in OmniRoute; the council now uses it as it is. Delete it in OmniRoute and run this again to rebuild it.`
    }
    if (!res.ok) return `OmniRoute refused the combo (${res.status}): ${res.text.slice(0, 200)}`
  } catch {
    return `OmniRoute did not answer at ${gw.base}.`
  }
  await $.store.set('combo', COMBO_NAME)
  return `Saved \`${COMBO_NAME}\` in OmniRoute and set it as the council combo:\n${plan}`
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'council-setup',
      description: 'Set up the LLM council (/council <question> convenes it), or show the last verdict',
      argumentHint: 'combo <name> | free-combo [create] | members … | chair … | models | ask <question>',
    })
    // Listed from the start, so the /council turn finds it connected.
    await $.tool.register(TOOL_SPEC)
    return next(e)
  })

  // `/council <question>` is the skill: it alone arms the tool, for that turn.
  on('prompt.submit', async ($, e, next) => {
    if (e.command !== undefined && isCouncilSkill(e.command.name)) {
      arm()
      // A new council: clear the last one off the pane before it opens.
      const at = await $.clock.now()
      await update($, lastRun, () => ({ ...IDLE, at, question: e.command?.args.trim() ?? '', phase: 'gathering' as const }))
      void $.ui.open({ id: PANE, title: 'LLM council' }).catch(() => undefined)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (isArmed) hasTurnStarted = true
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    if (isArmed && hasTurnStarted) await endUnmet($)
    return next(e)
  })
  on('turn.abort', async ($, e, next) => {
    if (isArmed && hasTurnStarted) await endUnmet($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.run', { tool: TOOL }, async ($, e) => {
    if (!isArmed && !(await skillPending($))) {
      return { deny: 'The LLM council only meets when the person runs /council <question>. Do not retry; tell them to run it.' }
    }
    const input = e as unknown as Record<string, unknown>
    const text = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
    if (text('question').trim() === '') return { deny: 'The council needs a question.' }
    disarm()
    const ran = await convene($, options, { question: text('question'), context: text('context'), proposal: text('proposal') })
    return ran.isError ? { deny: ran.text } : { result: ran.text, content: [{ type: 'text' as const, text: ran.text }] }
  })

  on('command.run', { command: 'council-setup' }, async ($, e) => {
    const args = e.args.trim()
    const [verb = ''] = args.split(/\s+/)
    const tail = args.slice(verb.length).trim()

    switch (verb.toLowerCase()) {
      case '':
      case 'pane':
        await $.ui.open({ id: PANE, title: 'LLM council' })
        return { text: 'Opened the council pane. /council <question> convenes one.' }
      case 'models':
        return { text: await listModels($, options) }
      case 'combo': {
        if (tail === '') {
          const combo = await setting($, options, 'combo')
          return { text: combo === '' ? 'No council combo is set: /council-setup combo <name>, or /council-setup free-combo.' : `The council uses the combo \`${combo}\`.` }
        }
        const name = tail.toLowerCase() === 'none' ? '' : tail
        await $.store.set('combo', name)
        if (name === '') return { text: 'The council no longer uses a combo; it uses /council-setup members.' }
        const { members, viaCombo } = await seating($, options)
        return {
          text:
            viaCombo !== null
              ? `The council uses \`${name}\`. Its models couldn't be read, so each of ${members.length} seats asks the combo and OmniRoute picks (round-robin spreads them).`
              : `The council uses \`${name}\`: ${members.join(', ')}.`,
        }
      }
      case 'free-combo':
        return { text: await freeCombo($, options, tail.toLowerCase() === 'create') }
      case 'members': {
        if (tail === '') {
          const { members, chairman, combo } = await seating($, options)
          return {
            text:
              members.length > 0
                ? `${combo ? `From combo \`${combo}\`: ` : 'Members: '}${members.join(', ')}. Chairman: ${chairman}.`
                : NO_MEMBERS,
          }
        }
        const list = parseList(tail)
        await $.store.set('members', list.join(', '))
        const claude = list.filter(isClaude)
        const combo = await setting($, options, 'combo')
        return {
          text:
            `Council members: ${list.join(', ')}.` +
            (claude.length > 0 ? ` ${claude.join(', ')} is a Claude model: it won't check Claude independently.` : '') +
            (list.length < 2 ? ' Add at least one more for a real council.' : '') +
            (combo !== '' ? ` The combo \`${combo}\` still comes first: /council-setup combo none to use these.` : ''),
        }
      }
      case 'chair':
      case 'chairman':
        await $.store.set('chairman', tail)
        return { text: tail === '' ? 'The chairman is the first member again.' : `Chairman: ${tail}.` }
      case 'ask': {
        // The council alone, on your words: no proposal from Claude, no project context.
        if (tail === '') return { text: 'Usage: /council-setup ask <question>' }
        void $.ui.open({ id: PANE, title: 'LLM council' }).catch(() => undefined)
        const ran = await convene($, options, { question: tail, context: '', proposal: '' })
        return { text: ran.text }
      }
      default:
        return {
          text:
            'Usage: /council-setup combo <name> | free-combo [create] | members <a, b> | chair <model> | models | ask <question>. ' +
            'To convene the council with Claude, use /council <question>.',
        }
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const run = await read($, lastRun)
    const width = Math.max(20, e.props.bodyColumns)

    return (
      <Box flexDirection="column" width={width}>
        <Text bold>LLM council</Text>
        {run.question !== '' && <Text wrap="truncate-end">{`Q: ${run.question}`}</Text>}
        <Text dimColor>{PHASE[run.phase]}</Text>
        {run.error !== null && <Text color="#ff3b3b">{run.error}</Text>}
        {run.seats.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>answer · review · member</Text>
            {run.seats.map((s, i) => {
              const a = seatMark(s.answer)
              const r = seatMark(s.review)
              return (
                <Box key={`seat-${i}`}>
                  <Text color={a.color}>{`  ${a.glyph}      `}</Text>
                  <Text color={r.color}>{`${r.glyph}      `}</Text>
                  <Text>{s.model}</Text>
                  {s.model === run.chairman && <Text dimColor> (chair)</Text>}
                  {s.answer !== 'done' && s.answer !== 'waiting' && <Text color="#ff3b3b">{` ${s.answer}`}</Text>}
                </Box>
              )
            })}
          </Box>
        )}
        {run.ranked.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Ranked blind</Text>
            {run.ranked.map((s, i) => (
              <Box key={`rank-${s.label}`}>
                <Text>{`  ${i + 1}. `}</Text>
                <Text bold={s.isProposal} color={s.isProposal ? '#a855f7' : undefined}>
                  {s.isProposal ? 'Claude’s proposal' : s.author}
                </Text>
                <Text dimColor>{s.meanRank !== null ? `  mean rank ${s.meanRank.toFixed(1)}` : '  unranked'}</Text>
              </Box>
            ))}
          </Box>
        )}
        {run.verdict !== null && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Verdict</Text>
            <Text>{run.verdict}</Text>
          </Box>
        )}
      </Box>
    )
  })
}
