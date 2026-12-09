import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import {
  CHAIR_SYSTEM,
  FIRST_SYSTEM,
  REVIEW_SYSTEM,
  anonymize,
  comboModels,
  isClaude,
  labelAt,
  pickFreeModels,
  parseList,
  parseRanking,
  standings,
  stripThinking,
} from '../hooks/council'

const NOW = 1_700_000_000_000
const TOOL = 'mcp__llm-council__council'

// --- the pure parts ------------------------------------------------------

test('labels run A to Z, then AA', () => {
  expect(labelAt(0)).toBe('Response A')
  expect(labelAt(25)).toBe('Response Z')
  expect(labelAt(26)).toBe('Response AA')
})

test('a review\'s FINAL RANKING is read best first, ignoring the critique above it', () => {
  const labels = ['Response A', 'Response B', 'Response C']
  const text = 'Response A is wrong about X. Response C is solid.\n\nFINAL RANKING:\n1. Response C\n2. Response B\n3. Response A'
  expect(parseRanking(text, labels)).toEqual(['Response C', 'Response B', 'Response A'])
  expect(parseRanking('FINAL RANKING:\n1. Response Q\n2. Response B', labels)).toEqual(['Response B'])
})

test('standings average every reviewer\'s rank, and the proposal stays anonymous until the end', () => {
  const entries = anonymize(
    [
      { author: 'm1', text: 'one', isProposal: false },
      { author: 'm2', text: 'two', isProposal: false },
      { author: 'claude', text: 'mine', isProposal: true },
    ],
    7,
  )
  const byAuthor = Object.fromEntries(entries.map(e => [e.author, e.label]))
  const ranked = standings(entries, [
    { member: 'm1', text: '', ranking: [byAuthor.m2, byAuthor.m1, byAuthor.claude] as string[] },
    { member: 'm2', text: '', ranking: [byAuthor.m2, byAuthor.claude, byAuthor.m1] as string[] },
  ])
  expect(ranked.map(s => s.author)).toEqual(['m2', 'm1', 'claude'])
  expect(ranked[0]?.meanRank).toBe(1)
  expect(ranked[2]?.isProposal).toBe(true)
})

test('thinking is stripped, lists are split, and Claude models are spotted', () => {
  expect(stripThinking('<think>hmm</think>\nThe answer.')).toBe('The answer.')
  expect(parseList('a, b\nc, a')).toEqual(['a', 'b', 'c'])
  expect(isClaude('anthropic/claude-sonnet-4-5')).toBe(true)
  expect(isClaude('cc/claude-opus-4')).toBe(true)
  expect(isClaude('nvidia/qwen3-coder-480b')).toBe(false)
  expect(isClaude('grok-cli/grok-4.7')).toBe(false)
})

// --- a whole council through a fake OmniRoute ---------------------------

type Sent = { model: string; system: string; user: string }

/** Each model answers by stage; reviewers always rank the proposal last. */
type Api = { combos?: unknown; free?: unknown; rates?: unknown; posted?: unknown[]; prompts?: string[]; messages?: unknown[]; registered?: string[] }

const engine = (on: On, store: Record<string, unknown>, sent: Sent[], failing: string[] = [], api: Api = {}) => {
  on('prompt.submit', (_, e) => {
    api.prompts?.push(e.text)
    return { text: e.text }
  })
  on('clock.now', () => ({ value: NOW }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.get', (_, e) => ({ value: e.name === 'ANTHROPIC_BASE_URL' ? 'http://localhost:20128/v1' : e.name === 'ANTHROPIC_AUTH_TOKEN' ? 'sk-omni' : undefined }))
  on('store.get', (_, e) => ({ value: store[e.key] }))
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: { isSet: true, version: 1 } }
  })
  on('tool.register', (_, e) => {
    api.registered?.push(e.name)
    return { value: { tool: `mcp__llm-council__${e.name}` } } as never
  })
  on('session.messages', () => ({ value: api.messages ?? [] }) as never)
  on('command.register', () => ({ value: { command: 'council' } }))
  on('ui.status', () => ({ value: undefined }))

  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('http.fetch', (_, e) => {
    const json = (status: number, v: unknown) => ({ value: { status, ok: status < 300, headers: {}, text: JSON.stringify(v) } })
    if (e.url.endsWith('/api/combos') && e.init?.method === 'POST') {
      api.posted?.push(JSON.parse(String(e.init.body)))
      return json(201, { ok: true })
    }
    if (e.url.includes('/api/combos')) return api.combos === undefined ? json(401, {}) : json(200, api.combos)
    if (e.url.includes('/api/free-models')) return api.free === undefined ? json(401, {}) : json(200, api.free)
    if (e.url.includes('/api/rate-limits')) return api.rates === undefined ? json(401, {}) : json(200, api.rates)
    const body = JSON.parse(String(e.init?.body ?? '{}')) as { model: string; messages: { content: string }[] }
    const [system, user] = [body.messages[0]?.content ?? '', body.messages[1]?.content ?? '']
    sent.push({ model: body.model, system, user })
    if (failing.includes(body.model)) return { value: { status: 503, ok: false, headers: {}, text: '{"error":{"message":"all targets skipped"}}' } }
    let text = ''
    if (system === FIRST_SYSTEM) text = `<think>…</think>Use a queue (${body.model.length}).`
    else if (system === REVIEW_SYSTEM) {
      const labels = [...user.matchAll(/^(Response [A-Z]+):$/gm)].map(m => m[1] as string)
      const proposal = labels.find(l => user.includes(`${l}:\nMY PROPOSAL`)) as string
      const rest = labels.filter(l => l !== proposal)
      text = `Critique.\n\nFINAL RANKING:\n${[...rest, proposal].map((l, i) => `${i + 1}. ${l}`).join('\n')}`
    } else if (system === CHAIR_SYSTEM) text = 'VERDICT: use a queue.\nISSUES: the proposal polls.\nANSWER: a queue.'
    return json(200, { model: body.model === 'council-free' ? `served-${sent.length}` : body.model, choices: [{ message: { content: text } }] })
  })
}

const start = ($: Engine) => $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })

const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } }
const setup = ($: Engine, args: string) => $.command.run({ command: 'council-setup', args, ...RUN } as never) as Promise<{ text?: string }>
/** The person runs the /council skill: the prompt arrives as that command. */
const council = ($: Engine, args: string) => $.prompt.submit({ text: `/council ${args}`, command: { name: 'llm-council:council', args } } as never)

test('the council answers, ranks Claude\'s proposal blind, and the chairman rules', async ($, on) => {
  const sent: Sent[] = []
  const store: Record<string, unknown> = { members: 'nvidia/qwen3-coder, gemini/gemini-2.5-pro' }
  engine(on, store, sent)
  await start($)
  await council($, 'Poll or queue?')

  const ran = await $.tool.run({ tool: TOOL, question: 'Poll or queue?', context: 'x.ts', proposal: 'MY PROPOSAL: poll every second.' } as never)
  const text = String((ran as { result?: unknown }).result)

  // 2 answers + 2 reviews + 1 verdict, all through OmniRoute with Claude Code's own key.
  expect(sent.map(s => s.system)).toEqual([FIRST_SYSTEM, FIRST_SYSTEM, REVIEW_SYSTEM, REVIEW_SYSTEM, CHAIR_SYSTEM])
  expect(sent[4]?.model).toBe('nvidia/qwen3-coder')
  // Reviewers see labels, never model names or who wrote the proposal.
  expect(sent[2]?.user).not.toContain('nvidia/')
  expect(sent[2]?.user).not.toContain('Claude')
  expect(text).toContain('ranked 3rd of 3')
  expect(text).toContain('VERDICT: use a queue.')
  expect(text).not.toContain('<think>')
})

test('a member that fails is skipped, and the rest still meet', async ($, on) => {
  const sent: Sent[] = []
  engine(on, { members: 'a/one, b/two, c/three' }, sent, ['b/two'])
  await start($)
  await council($, 'Q?')
  const ran = await $.tool.run({ tool: TOOL, question: 'Q?' } as never)
  const text = String((ran as { result?: unknown }).result)
  expect(text).toContain('Did not answer: b/two (503 all targets skipped)')
  expect(sent.filter(s => s.system === REVIEW_SYSTEM).map(s => s.model)).toEqual(['a/one', 'c/three'])
})

test('with no members it says how to pick some, and calls nothing', async ($, on) => {
  const sent: Sent[] = []
  engine(on, {}, sent)
  await start($)
  await council($, 'Q?')
  const ran = await $.tool.run({ tool: TOOL, question: 'Q?' } as never)
  expect(String((ran as { deny?: unknown }).deny)).toContain('/council-setup combo')
  expect(sent).toHaveLength(0)
})

test('/council members stores the list and warns about Claude models', async ($, on) => {
  const store: Record<string, unknown> = {}
  engine(on, store, [])
  await start($)
  const out = await setup($, 'members nvidia/qwen3-coder, cc/claude-opus-4')
  expect(store.members).toBe('nvidia/qwen3-coder, cc/claude-opus-4')
  expect(String((out as { text?: unknown }).text)).toContain('is a Claude model')
})

test('Claude can\'t convene the council on its own; /council arms it for one call', async ($, on) => {
  const sent: Sent[] = []
  const prompts: string[] = []
  engine(on, { members: 'a/one, b/two' }, sent, [], { prompts })
  await start($)

  const unasked = await $.tool.run({ tool: TOOL, question: 'Q?' } as never)
  expect(String((unasked as { deny?: unknown }).deny)).toContain('only meets when the person runs /council')
  expect(sent).toHaveLength(0)

  await council($, 'Is this migration safe?')

  await $.tool.run({ tool: TOOL, question: 'Is this migration safe?', proposal: 'MY PROPOSAL: yes.' } as never)
  expect(sent.length).toBe(5)
  // Once is all: a second call is refused.
  const again = await $.tool.run({ tool: TOOL, question: 'Again?' } as never)
  expect(String((again as { deny?: unknown }).deny)).toContain('only meets')
})

test('a combo\'s models are the members, one seat each', () => {
  const body = {
    combos: [
      {
        name: 'Council-Free',
        models: [
          'nvidia/qwen/qwen3-coder',
          { kind: 'model', providerId: 'logfare', model: 'deepseek-v4.1-flash' },
          { kind: 'combo-ref', comboName: 'other' },
          { kind: 'model', model: 'gemini/gemini-2.5-flash' },
        ],
      },
    ],
  }
  expect(comboModels(body, 'council-free')).toEqual(['nvidia/qwen/qwen3-coder', 'logfare/deepseek-v4.1-flash', 'gemini/gemini-2.5-flash'])
  expect(comboModels(body, 'missing')).toBeNull()
})

test('the council combo sets the members, and without its list each seat asks the combo', async ($, on) => {
  const sent: Sent[] = []
  engine(on, { combo: 'council-free' }, sent, [], {
    combos: { combos: [{ name: 'council-free', models: ['nvidia/m1', 'logfare/m2'] }] },
  })
  await start($)
  await council($, 'Q?')
  await $.tool.run({ tool: TOOL, question: 'Q?' } as never)
  expect(sent.filter(s => s.system === FIRST_SYSTEM).map(s => s.model).sort()).toEqual(['logfare/m2', 'nvidia/m1'])
})

test('with the combo list unreadable, three seats ask the combo and are named by who served', async ($, on) => {
  const sent: Sent[] = []
  engine(on, { combo: 'council-free' }, sent)
  await start($)
  await council($, 'Q?')
  const ran = await $.tool.run({ tool: TOOL, question: 'Q?' } as never)
  expect(sent.filter(s => s.system === FIRST_SYSTEM).map(s => s.model)).toEqual(['council-free', 'council-free', 'council-free'])
  expect(String((ran as { result?: unknown }).result)).toMatch(/served-\d+ \(via council-free, seat 1\)/)
})

test('free models: one renewing model per connected provider, biggest first, no one-time credits', () => {
  const picked = pickFreeModels(
    [
      { provider: 'nvidia', modelId: 'qwen/qwen3-coder', freeType: 'recurring-monthly', monthlyTokens: 90_000_000, tos: 'ok' },
      { provider: 'nvidia', modelId: 'meta/llama-3.3', freeType: 'recurring-monthly', monthlyTokens: 50_000_000, tos: 'ok' },
      { provider: 'logfare', modelId: 'deepseek-v4.1-flash', freeType: 'recurring-daily', monthlyTokens: 60_000_000, tos: 'caution' },
      { provider: 'alibaba', modelId: 'qwen3.8-max', freeType: 'one-time-initial', monthlyTokens: 0, tos: 'caution' },
      { provider: 'groq', modelId: 'llama', freeType: 'recurring-daily', monthlyTokens: 99_000_000, tos: 'ok' },
      { provider: 'gemini', modelId: 'gemini-2.5-flash-lite', freeType: 'recurring-uncapped', monthlyTokens: 0, tos: 'ok' },
      { provider: 'gemini', modelId: 'gemini-2.5-flash', freeType: 'recurring-uncapped', monthlyTokens: 0, tos: 'ok' },
      { provider: 'gemini', modelId: 'gemma-old', freeType: 'discontinued', monthlyTokens: 0, tos: 'ok' },
    ],
    ['nvidia', 'logfare', 'alibaba', 'grok-cli', 'gemini'],
  )
  // Uncapped first, then the biggest allowance; full models over lite ones.
  expect(picked).toEqual(['gemini/gemini-2.5-flash', 'nvidia/qwen/qwen3-coder', 'logfare/deepseek-v4.1-flash'])
})

test('/council free-combo shows the plan, and create saves it round-robin and selects it', async ($, on) => {
  const store: Record<string, unknown> = {}
  const posted: unknown[] = []
  engine(on, store, [], [], {
    free: {
      models: [
        { provider: 'nvidia', modelId: 'qwen/qwen3-coder', freeType: 'recurring-monthly', monthlyTokens: 90_000_000 },
        { provider: 'logfare', modelId: 'deepseek-v4.1-flash', freeType: 'recurring-daily', monthlyTokens: 60_000_000 },
      ],
    },
    rates: { connections: [{ provider: 'nvidia' }, { provider: 'logfare' }, { provider: 'grok-cli' }] },
    posted,
  })
  await start($)
  const plan = await setup($, 'free-combo')
  expect(plan.text).toContain('1. nvidia/qwen/qwen3-coder  (chairman)')
  expect(posted).toHaveLength(0)

  const made = await setup($, 'free-combo create')
  expect(made.text).toContain('Saved `council-free`')
  expect(posted[0]).toEqual({
    name: 'council-free',
    description: 'Free models for the LLM council, one per provider. Made by the llm-council mod.',
    models: ['nvidia/qwen/qwen3-coder', 'logfare/deepseek-v4.1-flash'],
    strategy: 'round-robin',
  })
  expect(store.combo).toBe('council-free')
})

test('the pane shows each member, the blind ranking with the proposal marked, and the verdict', async ($, on) => {
  engine(on, { members: 'nvidia/qwen3-coder, gemini/gemini-2.5-pro' }, [])
  await start($)
  await council($, 'Poll or queue?')
  await $.tool.run({ tool: TOOL, question: 'Poll or queue?', proposal: 'MY PROPOSAL: poll.' } as never)
  const ui = await $.ui.mount({
    plugin: 'llm-council',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'llm-council',
    props: { title: 'LLM council', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  } as never)
  const texts: string[] = []
  const walk = (n: unknown) => {
    if (typeof n !== 'object' || n === null) return
    const one = n as { type?: string; children?: unknown[] }
    if (one.type === 'Text') texts.push((one.children ?? []).filter(c => typeof c === 'string').join(''))
    for (const c of one.children ?? []) walk(c)
  }
  walk(await ui.drawn())
  const shown = texts.join('\n')
  expect(shown).toContain('Q: Poll or queue?')
  expect(shown).toContain('nvidia/qwen3-coder')
  expect(shown).toContain('Claude’s proposal')
  expect(shown).toContain('VERDICT: use a queue.')
  await ui.unmount()
})

test('the turn /council started ends, and the tool is locked again', async ($, on) => {
  const sent: Sent[] = []
  engine(on, { members: 'a/one, b/two' }, sent)
  on('turn.start', (_, e) => ({ turnId: e.turnId }) as never)
  on('turn.complete', () => ({ text: '' }))
  await start($)
  await council($, 'Q?')
  await $.turn.start({ text: 'hi', turnId: 't1' } as never)
  await $.turn.complete({ answer: 'done', durationMs: 10, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  const late = await $.tool.run({ tool: TOOL, question: 'Q?' } as never)
  expect(String((late as { deny?: unknown }).deny)).toContain('only meets')
  expect(sent).toHaveLength(0)
})

test('each /council clears the pane of the last council before the new one', async ($, on) => {
  engine(on, { members: 'nvidia/qwen3-coder, gemini/gemini-2.5-pro' }, [])
  await start($)
  await council($, 'Poll or queue?')
  await $.tool.run({ tool: TOOL, question: 'Poll or queue?', proposal: 'MY PROPOSAL: poll.' } as never)

  const PANE_PROPS = { title: 'LLM council', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} }
  const shownNow = async () => {
    const ui = await $.ui.mount({ plugin: 'llm-council', surface: 'terminal', component: 'Pane', requestId: 'llm-council', props: PANE_PROPS } as never)
    const texts: string[] = []
    const walk = (n: unknown) => {
      if (typeof n !== 'object' || n === null) return
      const one = n as { type?: string; children?: unknown[] }
      if (one.type === 'Text') texts.push((one.children ?? []).filter(c => typeof c === 'string').join(''))
      for (const c of one.children ?? []) walk(c)
    }
    walk(await ui.drawn())
    await ui.unmount()
    return texts.join('\n')
  }
  expect(await shownNow()).toContain('VERDICT: use a queue.')

  await council($, 'Is the migration safe?')
  const fresh = await shownNow()
  expect(fresh).toContain('Q: Is the migration safe?')
  expect(fresh).toContain('Claude is reading the code')
  expect(fresh).not.toContain('Poll or queue?')
  expect(fresh).not.toContain('VERDICT')
  expect(fresh).not.toContain('Ranked blind')
})

test('the tool is listed from the session start, so Claude never finds it missing', async ($, on) => {
  const registered: string[] = []
  engine(on, { members: 'a/one, b/two' }, [], [], { registered })
  await start($)
  expect(registered).toEqual(['council'])
  await council($, 'Q?')
  expect(registered).toEqual(['council'])
})

test('if the skill run was missed, the /council text in the conversation still unlocks one call', async ($, on) => {
  const sent: Sent[] = []
  const messages: unknown[] = [
    { role: 'user', text: '# Convene the LLM council\n\nThe person asked the LLM council about:\n\nQ?', toolUses: [] },
    { role: 'assistant', text: 'Reading the code.', toolUses: [] },
  ]
  engine(on, { members: 'a/one, b/two' }, sent, [], { messages })
  await start($)
  await $.tool.run({ tool: TOOL, question: 'Q?', proposal: 'MY PROPOSAL: yes.' } as never)
  expect(sent.length).toBe(5)

  // Once that call has a result, the same skill text doesn't unlock another.
  messages.push({ role: 'assistant', text: '', toolUses: [{ tool_use_id: 'u1', tool: TOOL, input: {}, result: 'verdict' }] })
  const again = await $.tool.run({ tool: TOOL, question: 'Again?' } as never)
  expect(String((again as { deny?: unknown }).deny)).toContain('only meets')
})
