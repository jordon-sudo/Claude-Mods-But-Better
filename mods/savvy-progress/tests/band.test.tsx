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
