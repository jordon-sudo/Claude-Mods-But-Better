import type { AgentInfo, On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const NOW = 1_700_000_000_000

const BAND = {
  plugin: 'savvy-progress',
  component: 'AbovePrompt',
  requestId: 'savvy-progress',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 60,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const AGENT: AgentInfo = {
  id: 'a1',
  description: 'Find the config loader',
  type: 'Explore',
  status: 'running',
  name: 'scout',
  kind: 'local_agent',
  taskStatus: 'running',
  label: 'reading\nsrc/config/load.ts',
  startTime: NOW - 42_000,
  cwd: '/',
  tokenCount: 12_400,
  tokenSamples: [12_400],
  hasRow: true,
}

/** What `/savvy` is run with, as a person typing it would. */
const RUN = {
  command: 'savvy',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

// Nothing sits beneath the plugin: each hook here stands for the engine.
const engine = (on: On) => {
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('command.register', () => ({ value: { command: 'savvy' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}

test('the band draws one row an agent, on every surface', async ($, on) => {
  engine(on)
  on('agent.list', () => ({ value: [AGENT] }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    // The agent's progress summary is drawn on one line, its breaks flattened.
    const row = await ui.find({ type: 'Text', text: /scout/ })
    expect(row?.text).toBe('scout · reading src/config/load.ts · 42s · 12k')
    await ui.unmount()
  }
})

test('no context bar is drawn, on any surface', async ($, on) => {
  engine(on)
  on('agent.list', () => ({ value: [AGENT] }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    // The bar is gone: nothing names it, and no turn is running to draw the
    // working row, so the band holds no Progress at all.
    expect(await ui.find({ type: 'Text', text: /Context/ })).toBeUndefined()
    expect(await ui.find({ type: 'Progress' })).toBeUndefined()
    await ui.unmount()
  }
})

test('with no agent and no turn the band yields to the engine', async ($, on) => {
  engine(on)
  on('agent.list', () => ({ value: [] }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  await ui.unmount()
})

test('/savvy hides the band, and shows it again', async ($, on) => {
  engine(on)
  on('agent.list', () => ({ value: [AGENT] }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const hidden = await $.command.run(RUN)
  expect(hidden.text).toMatch(/hidden/)

  const quiet = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await quiet.find({ type: 'Text', text: /scout/ })).toBeUndefined()
  await quiet.unmount()

  const shown = await $.command.run(RUN)
  expect(shown.text).toMatch(/showing/)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /scout/ })).toBeDefined()
  await ui.unmount()
})

test('the band yields while a survey holds it', async ($, on) => {
  engine(on)
  on('agent.list', () => ({ value: [AGENT] }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({
    ...BAND,
    surface: 'terminal',
    props: { ...BAND.props, hasSurvey: true },
  })

  expect(await ui.find({ type: 'Text', text: /scout/ })).toBeUndefined()
  await ui.unmount()
})

// --- OmniRoute, the spinner and the closing line --------------------------

const SPINNER = {
  plugin: 'savvy-progress',
  component: 'Spinner',
  requestId: 'savvy-spinner',
  props: { word: 'Sauteing', message: null, suffix: '…', mode: 'requesting' },
} as const

const IN_FLIGHT = {
  id: 'p1',
  timestamp: new Date(NOW - 3_000).toISOString(),
  status: 0,
  model: 'claude-sonnet-4-5-20250929',
  provider: 'anthropic',
  account: 'work',
  connectionId: 'c1',
  tokens: { in: 12_300, out: 40 },
  comboName: null,
  active: true,
}

/** OmniRoute at the URL Claude Code is pointed at, answering with `rows`. */
const omni = (on: On, rows: unknown[]) => {
  on('session.usage', () => ({
    value: { startedAt: NOW - 600_000, context: { window: 200_000 }, rateLimits: [] },
  }))
  on('env.get', (_, e) => ({
    value: e.name === 'ANTHROPIC_BASE_URL' ? 'http://localhost:20128/v1' : undefined,
  }))
  on('http.fetch', () => ({
    value: { status: 200, ok: true, headers: {}, text: JSON.stringify(rows) },
  }))
}

type Node = { type?: string; props?: Record<string, unknown>; children?: unknown[] }
const find = (node: unknown, ok: (n: Node) => boolean): Node | undefined => {
  if (typeof node !== 'object' || node === null) return undefined
  const n = node as Node
  if (ok(n)) return n
  for (const c of n.children ?? []) {
    const hit = find(c, ok)
    if (hit) return hit
  }
  return undefined
}
/** Beneath the plugin, the word the engine would draw, as the plugin handed it down. */
const seeWord = (on: On) => {
  const seen = { word: undefined as unknown }
  on('ui.render', ($, e, next) => {
    if (e.component !== 'Spinner' && e.component !== 'TurnDuration') return next(e)
    seen.word = e.props.word
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  return seen
}

/** A turn starting, as the engine raises it. */
const startTurn = ($: { turn: { start: (e: never) => Promise<unknown> } }) =>
  $.turn.start({ text: 'hi', turnId: 't1' } as never)

test('the spinner names the request OmniRoute is serving, not a random word', async ($, on) => {
  engine(on)
  omni(on, [IN_FLIGHT])
  on('agent.list', () => ({ value: [] }))
  const seen = seeWord(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await startTurn($ as never)

  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  await ui.drawn()
  expect(seen.word).toBe('claude-sonnet-4-5 → anthropic')
  await ui.unmount()
})

test('without OmniRoute the spinner says what the turn is doing', async ($, on) => {
  engine(on)
  on('agent.list', () => ({ value: [] }))
  const seen = seeWord(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const [mode, word] of [
    ['requesting', 'Requesting'],
    ['thinking', 'Thinking'],
    ['responding', 'Responding'],
    ['tool-use', 'Running tools'],
  ] as const) {
    const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal', props: { ...SPINNER.props, mode } })
    await ui.drawn()
    expect(seen.word).toBe(word)
    await ui.unmount()
  }
})

test('the desktop keeps the step it already names', async ($, on) => {
  engine(on)
  on('agent.list', () => ({ value: [] }))
  const seen = seeWord(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({
    ...SPINNER,
    surface: 'desktop',
    props: { ...SPINNER.props, word: 'Creating notes.md' },
  })
  await ui.drawn()
  expect(seen.word).toBe('Creating notes.md')
  await ui.unmount()
})

test('the closing line says Worked, not a random past tense', async ($, on) => {
  engine(on)
  on('agent.list', () => ({ value: [] }))
  const seen = seeWord(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({
    plugin: 'savvy-progress',
    component: 'TurnDuration',
    requestId: 'savvy-duration',
    surface: 'terminal',
    props: { word: 'Baked', durationMs: 3000 },
  })
  await ui.drawn()
  expect(seen.word).toBe('Worked')
  await ui.unmount()
})

test('the working row carries the live request, colour coded', async ($, on) => {
  engine(on)
  omni(on, [IN_FLIGHT])
  on('agent.list', () => ({ value: [] }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await startTurn($ as never)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: 120 } })
  const drawn = await ui.drawn()
  const model = find(drawn, n => n.type === 'Text' && (n.children ?? []).includes('claude-sonnet-4-5'))
  const provider = find(drawn, n => n.type === 'Text' && (n.children ?? []).includes('anthropic'))
  const tokens = find(drawn, n => n.type === 'Text' && (n.children ?? []).includes('↑12k'))
  expect(model?.props?.color).toBe('#d97757')
  expect(provider?.props?.color).toBe('#d97757')
  expect(tokens?.props?.color).toBe('#7cc8ff')
  await ui.unmount()
})
