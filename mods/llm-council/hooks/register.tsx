import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import {
  CHAIR_SYSTEM,
  FIRST_SYSTEM,
  PROPOSAL_AUTHOR,
  REVIEW_SYSTEM,
  anonymize,
  chairPrompt,
  firstPrompt,
  isClaude,
  parseList,
  parseRanking,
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
const lastRun = atom({ plugin: 'llm-council', key: 'run' } as const, IDLE, { shape: 'run-1' })

export const GUIDANCE = `## LLM council

You have the tool ${TOOL}. It sends a question to other models through OmniRoute: each answers independently, then all of them rank every answer blind, and a chairman model writes the verdict. Your own agreement with yourself is not verification; use the council for a second opinion that isn't you.

Call it:
- before committing to a non-trivial design, architecture or approach with real trade-offs;
- before telling the user a non-trivial change is done and correct;
- when the user asks for a review or a second opinion, or when you have gone back and forth on something.

Pass your own answer as \`proposal\`: it is ranked blind against theirs, and the result tells you where it placed. The members cannot see the project, so put what they need in \`context\`: the relevant code, the diff, errors, constraints. Keep the question specific.

When the council disagrees with you, tell the user, and check the point before you dismiss it. Don't call it for trivial edits or for facts you can check by running code.`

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

type Said = { ok: true; text: string } | { ok: false; error: string }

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
    const content = (body as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content
    const text =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map(p => (typeof p?.text === 'string' ? p.text : '')).join('')
          : ''
    const answer = stripThinking(text)
    return answer === '' ? { ok: false, error: 'empty answer' } : { ok: true, text: answer }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 120) : 'no answer' }
  }
}

/** The members and chairman: `/council` choices first, then the mod's settings. */
async function seating($: EngineInterface, options: Readonly<Record<string, unknown>>) {
  const storedMembers = await $.store.get('members').catch(() => undefined)
  const storedChair = await $.store.get('chairman').catch(() => undefined)
  const members = parseList(typeof storedMembers === 'string' && storedMembers.trim() ? storedMembers : optionText(options, 'members'))
  const chair = (typeof storedChair === 'string' && storedChair.trim()) || optionText(options, 'chairman') || members[0] || ''
  return { members, chairman: chair }
}

const NO_MEMBERS =
  'The LLM council has no members yet. Run `/council models` to list what OmniRoute serves, then `/council members <model>, <model>, …` (two or more, ideally not Claude models).'

type Question = { question: string; context: string; proposal: string }

/** Runs the three stages, keeping the pane's atom current, and returns the report. */
async function convene($: EngineInterface, options: Readonly<Record<string, unknown>>, q: Question): Promise<{ text: string; isError: boolean }> {
  const { members, chairman } = await seating($, options)
  const at = await $.clock.now()
  const base: CouncilRun = { ...IDLE, at, question: q.question, hasProposal: q.proposal.trim() !== '', chairman }

  if (members.length === 0) {
    await update($, lastRun, () => ({ ...base, phase: 'failed' as const, error: NO_MEMBERS }))
    return { text: NO_MEMBERS, isError: true }
  }
  if (members.length + (base.hasProposal ? 1 : 0) < 2) {
    const why = 'The council needs at least two answers: add another member with /council members.'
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
      return { model, said }
    }),
  )
  const failed = first.filter(f => !f.said.ok).map(f => ({ model: f.model, error: (f.said as { error: string }).error }))
  const answers = first
    .filter(f => f.said.ok)
    .map(f => ({ author: f.model, text: (f.said as { text: string }).text, isProposal: false }))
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
  const reviewers = members.map((model, i) => ({ model, i })).filter(({ model }) => !failed.some(f => f.model === model))
  for (const { i } of members.map((model, i) => ({ model, i })).filter(({ model }) => failed.some(f => f.model === model))) {
    await setSeat(i, { review: 'skipped' })
  }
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
      '\n\nThen: /council members <model>, <model>, <model>'
    )
  } catch {
    return `OmniRoute did not answer at ${gw.base}.`
  }
}

const PHASE: Record<CouncilRun['phase'], string> = {
  idle: 'No council has met yet.',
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

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'council',
      title: 'LLM council',
      description:
        'Ask a council of other models, through OmniRoute, for an independent answer and a blind peer review. ' +
        'Each member answers the question, every member ranks all answers anonymously (your `proposal` included), and a chairman writes the verdict. ' +
        'Returns the verdict, the ranking, where your proposal placed, and each answer. Takes a minute or more.',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The question or decision, specific and self-contained.' },
          context: {
            type: 'string',
            description: 'What the members need to answer well: relevant code, the diff, errors, constraints. They cannot see the project.',
          },
          proposal: {
            type: 'string',
            description: 'Your own answer or plan, to be ranked blind against theirs. Leave out to only ask.',
          },
        },
        required: ['question'],
      },
      isReadOnly: true,
      isDeferred: false,
    })
    await $.command.register({
      name: 'council',
      description: 'LLM council through OmniRoute: ask, pick members, show the last verdict',
      argumentHint: '[ask <question>|models|members <a, b, c>|chair <model>|auto on|off]',
    })
    return next(e)
  })

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    const text = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
    if (text('question').trim() === '') return { deny: 'The council needs a question.' }
    const ran = await convene($, options, { question: text('question'), context: text('context'), proposal: text('proposal') })
    return ran.isError ? { deny: ran.text } : { result: ran.text, content: [{ type: 'text' as const, text: ran.text }] }
  })

  on('command.run', { command: 'council' }, async ($, e) => {
    const args = e.args.trim()
    const [verb = '', ...rest] = args.split(/\s+/)
    const tail = args.slice(verb.length).trim()

    switch (verb.toLowerCase()) {
      case 'models':
        return { text: await listModels($, options) }
      case 'members': {
        if (tail === '') {
          const { members, chairman } = await seating($, options)
          return { text: members.length > 0 ? `Members: ${members.join(', ')}. Chairman: ${chairman}.` : NO_MEMBERS }
        }
        const list = parseList(tail)
        await $.store.set('members', list.join(', '))
        const claude = list.filter(isClaude)
        return {
          text:
            `Council members: ${list.join(', ')}.` +
            (claude.length > 0 ? ` ${claude.join(', ')} is a Claude model: it won't check Claude independently.` : '') +
            (list.length < 2 ? ' Add at least one more for a real council.' : ''),
        }
      }
      case 'chair':
      case 'chairman':
        await $.store.set('chairman', tail)
        return { text: tail === '' ? 'The chairman is the first member again.' : `Chairman: ${tail}.` }
      case 'auto': {
        const isOn = rest[0]?.toLowerCase() !== 'off'
        await $.store.set('auto', isOn)
        return {
          text: isOn
            ? 'Claude will consult the council at big decisions and before calling work done.'
            : 'Claude will only use the council when you ask (/council ask, or "ask the council").',
        }
      }
      case 'ask': {
        if (tail === '') return { text: 'Usage: /council ask <question>' }
        void $.ui.open({ id: PANE, title: 'LLM council' }).catch(() => undefined)
        const ran = await convene($, options, { question: tail, context: '', proposal: '' })
        return { text: ran.text }
      }
      default:
        await $.ui.open({ id: PANE, title: 'LLM council' })
        return { text: 'Opened the council pane. /council ask <question> starts one; Claude can call it too.' }
    }
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const auto = await $.store.get('auto').catch(() => undefined)
    if (auto === false) return composed
    return { sections: [...composed.sections, { id: 'llm-council:guidance', text: GUIDANCE, scope: 'session' as const }] }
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
            {run.seats.map(s => {
              const a = seatMark(s.answer)
              const r = seatMark(s.review)
              return (
                <Box key={`seat-${s.model}`}>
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
