import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const NOW = 1_700_000_000_000

/** The footer under the prompt, with the permission mode already drawn. */
const FOOTER = {
  plugin: 'ponytail',
  component: 'SessionMode',
  requestId: 'ponytail',
  surface: 'terminal',
  props: { modes: ['auto'] },
} as const

const MENU = {
  command: 'ponytail-menu',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

/** Nothing sits beneath the plugin: each hook here stands for the engine. */
const engine = (on: On) => {
  on('clock.now', () => ({ value: NOW }))
  // No .ponytail-band flag, so the footer is not hidden.
  on('fs.read', () => ({ value: '' }))
  on('session.usage', () => ({
    value: { startedAt: NOW - 600_000, context: { window: 200_000 }, rateLimits: [] },
  }))
}

/** Which Buttons the footer drew, by key. */
const keysOf = async (ui: { findAll: (q: { type: string }) => Promise<{ props?: Record<string, unknown> }[]> }) =>
  (await ui.findAll({ type: 'Button' })).map(one => one.props?.key)

test('the footer shows one Ponytail button, and none of the rest', async ($, on) => {
  engine(on)

  const ui = await $.ui.mount({ ...FOOTER })
  const keys = await keysOf(ui)

  expect(keys).toEqual(['ponytail'])
  expect(keys).not.toContain('review')
  expect(keys).not.toContain('board')
  await ui.unmount()
})

test('opening the menu brings out the rest of the buttons', async ($, on) => {
  engine(on)

  const opened = await $.command.run(MENU)
  expect(opened.text).toMatch(/open/)

  const ui = await $.ui.mount({ ...FOOTER })
  const keys = await keysOf(ui)

  // The trigger stays, and the band's own actions come with it.
  expect(keys).toContain('ponytail')
  expect(keys).toContain('copy')
  expect(keys).toContain('review')
  expect(keys).toContain('audit')
  expect(keys).toContain('board')
  // The four levels are there too.
  for (const level of ['off', 'lite', 'full', 'ultra']) expect(keys).toContain(`level-${level}`)
  await ui.unmount()
})

test('/ponytail-menu closes it again', async ($, on) => {
  engine(on)

  await $.command.run(MENU)
  const closed = await $.command.run(MENU)
  expect(closed.text).toMatch(/closed/)

  const ui = await $.ui.mount({ ...FOOTER })
  expect(await keysOf(ui)).toEqual(['ponytail'])
  await ui.unmount()
})

test('nothing is drawn above the prompt any more', async ($, on) => {
  engine(on)

  const band = await $.ui.mount({
    plugin: 'ponytail',
    component: 'AbovePrompt',
    requestId: 'ponytail',
    surface: 'terminal',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns: 80,
      scroll: { offset: 0, bodyRows: 10 },
      view: {},
    },
  })

  expect(await band.find({ type: 'Button', key: 'ponytail' })).toBeUndefined()
  await band.unmount()
})
