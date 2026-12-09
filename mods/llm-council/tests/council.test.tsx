import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import {
  CHAIR_SYSTEM,
  FIRST_SYSTEM,
  REVIEW_SYSTEM,
  anonymize,
  isClaude,
  labelAt,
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
const engine = (on: On, store: Record<string, unknown>, sent: Sent[], failing: string[] = []) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.get', (_, e) => ({ value: e.name === 'ANTHROPIC_BASE_URL' ? 'http://localhost:20128/v1' : e.name === 'ANTHROPIC_AUTH_TOKEN' ? 'sk-omni' : undefined }))
  on('store.get', (_, e) => ({ value: store[e.key] }))
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: { isSet: true, version: 1 } }
  })
  on('tool.register', (_, e) => ({ value: { tool: `mcp__llm-council__${e.name}` } }) as never)
  on('command.register', () => ({ value: { command: 'council' } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('http.fetch', (_, e) => {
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
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ choices: [{ message: { content: text } }] }) } }
  })
}

const start = ($: Engine) => $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })

test('the council answers, ranks Claude\'s proposal blind, and the chairman rules', async ($, on) => {
  const sent: Sent[] = []
  const store: Record<string, unknown> = { members: 'nvidia/qwen3-coder, gemini/gemini-2.5-pro' }
  engine(on, store, sent)
  await start($)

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
  const ran = await $.tool.run({ tool: TOOL, question: 'Q?' } as never)
  const text = String((ran as { result?: unknown }).result)
  expect(text).toContain('Did not answer: b/two (503 all targets skipped)')
  expect(sent.filter(s => s.system === REVIEW_SYSTEM).map(s => s.model)).toEqual(['a/one', 'c/three'])
})

test('with no members it says how to pick some, and calls nothing', async ($, on) => {
  const sent: Sent[] = []
  engine(on, {}, sent)
  await start($)
  const ran = await $.tool.run({ tool: TOOL, question: 'Q?' } as never)
  expect(String((ran as { deny?: unknown }).deny)).toContain('/council members')
  expect(sent).toHaveLength(0)
})

test('/council members stores the list and warns about Claude models', async ($, on) => {
  const store: Record<string, unknown> = {}
  engine(on, store, [])
  await start($)
  const out = await $.command.run({ command: 'council', args: 'members nvidia/qwen3-coder, cc/claude-opus-4', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as never)
  expect(store.members).toBe('nvidia/qwen3-coder, cc/claude-opus-4')
  expect(String((out as { text?: unknown }).text)).toContain('is a Claude model')
})

test('the guidance is in the system prompt unless /council auto off', async ($, on) => {
  const store: Record<string, unknown> = {}
  engine(on, store, [])
  on('prompt.compose', () => ({ sections: [] }))
  await start($)
  const ask = { model: 'claude-sonnet-4-5', promptModel: 'claude-sonnet-4-5', surfaces: ['terminal'] as const, tools: [], outputStyle: null, traits: [] }
  const ids = async () => (await $.prompt.compose(ask as never)).sections.map(s => s.id)
  expect(await ids()).toContain('llm-council:guidance')
  store.auto = false
  expect(await ids()).not.toContain('llm-council:guidance')
})

test('the pane shows each member, the blind ranking with the proposal marked, and the verdict', async ($, on) => {
  engine(on, { members: 'nvidia/qwen3-coder, gemini/gemini-2.5-pro' }, [])
  await start($)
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
