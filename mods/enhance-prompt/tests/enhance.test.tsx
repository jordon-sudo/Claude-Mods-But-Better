import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const FOOTER = {
  plugin: 'enhance-prompt',
  component: 'SessionMode',
  requestId: 'enhance-prompt',
  props: { modes: ['auto'] },
} as const

const RUN = {
  command: 'enhance',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

/** The draft in the box, and what the model answers, per test. */
type Box = { text: string }

/** A node of the drawn tree, as `ui.drawn()` hands it back. */
type Drawn = {
  type?: string
  props?: Record<string, unknown>
  hover?: Record<string, unknown>
  children?: unknown[]
}

/** Every Text of a drawn tree, in document order. */
const textsOf = (node: unknown, found: Drawn[] = []): Drawn[] => {
  if (typeof node !== 'object' || node === null) return found
  const one = node as Drawn
  if (one.type === 'Text') found.push(one)
  for (const child of one.children ?? []) textsOf(child, found)

  return found
}

/**
 * Nothing sits beneath the plugin: each hook here stands for the engine.
 * `box` is the prompt box the mod reads and writes; `answer` is the model's.
 */
const engine = (
  on: On,
  box: Box,
  answer: string,
  onStoreSet?: (value: unknown) => void,
  models: string[] = [],
  extra: { commands?: { name: string; description: string; source: string; plugin?: string }[]; prompts?: string[]; toasts?: string[] } = {},
) => {
  on('command.list', () => ({ value: (extra.commands ?? []) as never }))
  on('command.register', () => ({ value: { command: 'enhance' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', (_, e) => {
    onStoreSet?.(e.value)

    return { value: { isSet: true, version: 1 } }
  })
  on('session.cwd', () => ({ value: '/work' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] },
  }))
  on('session.messages', () => ({ value: [] }))
  on('tool.list', () => ({ value: [] }))
  on('model.complete', (_, e) => {
    models.push(String(e.model))
    extra.prompts?.push(String(e.prompt))

    return {
    value: {
      isAnswered: true,
      text: answer,
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
    }
  })
  on('prompt.read', () => ({ value: { text: box.text, cursor: 0 } }))
  on('prompt.fill', (_, e) => {
    box.text = e.text

    return { isFilled: true }
  })
  on('ui.toast', (_, e) => {
    extra.toasts?.push(String(e.text))
    return { value: undefined }
  })
}

test('the button reads ★ Enhance Prompt, star first, on every surface', async ($, on) => {
  engine(on, { text: '' }, '')
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...FOOTER, surface })
    const button = await ui.find({ type: 'Button', key: 'enhance' })

    expect(button?.props.label).toBe('★ Enhance Prompt')
    // The star is drawn first, and every letter carries a colour of its own.
    expect(button?.text.startsWith('★')).toBe(true)
    await ui.unmount()
  }
})

test('the star and the label are a left-to-right rainbow', async ($, on) => {
  engine(on, { text: '' }, '')
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...FOOTER, surface: 'terminal' })
  const letters = textsOf(await ui.drawn())
  const colors = letters.map(one => one.props?.color)

  expect(letters).toHaveLength('★ Enhance Prompt'.length)
  expect(colors[0]).toBe('#ff3b3b')
  expect(colors.at(-1)).toBe('#8338ec')
  // On hover the whole button fills with the same gradient, text in white.
  // One scope, so the pointer on any letter lights every letter.
  expect(letters[0]?.hover).toEqual({
    scope: 'enhance-prompt',
    color: '#ffffff',
    backgroundColor: '#ff3b3b',
  })
  expect(letters.at(-1)?.hover).toEqual({
    scope: 'enhance-prompt',
    color: '#ffffff',
    backgroundColor: '#8338ec',
  })
  await ui.unmount()
})

test('pressing it rewrites the draft in the box and sends nothing', async ($, on) => {
  const box = { text: 'fix the thing' }
  engine(on, box, 'Fix the failing test in src/thing.ts and say what changed.')
  // A submit would fail the test: the mod must never make one.
  on('prompt.submit', () => {
    throw new Error('the mod submitted the prompt')
  })

  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FOOTER, surface: 'terminal' })
  await ui.press({ key: 'enhance' })

  expect(box.text).toBe('Fix the failing test in src/thing.ts and say what changed.')
  await ui.unmount()
})

test('an already-clear prompt is left exactly as typed', async ($, on) => {
  const box = { text: 'yes' }
  engine(on, box, 'KEEP')

  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FOOTER, surface: 'terminal' })
  await ui.press({ key: 'enhance' })

  expect(box.text).toBe('yes')
  await ui.unmount()
})

test('links and @-mentions survive the rewrite', async ($, on) => {
  const box = { text: 'read @src/app.ts and https://example.com/spec then fix it' }
  // The model answers with the markers it was given, in its own sentence.
  engine(on, box, 'Read ⟦T1⟧ and the spec at ⟦T2⟧, then fix the bug they describe.')

  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FOOTER, surface: 'terminal' })
  await ui.press({ key: 'enhance' })

  expect(box.text).toBe(
    'Read @src/app.ts and the spec at https://example.com/spec, then fix the bug they describe.',
  )
  await ui.unmount()
})

test('an attachment the rewrite dropped is added back', async ($, on) => {
  const box = { text: 'what is wrong here [Image #1]' }
  // The model lost the marker: the image must still come back.
  engine(on, box, 'Explain what is wrong in the screenshot and how to fix it.')

  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FOOTER, surface: 'terminal' })
  await ui.press({ key: 'enhance' })

  expect(box.text).toContain('[Image #1]')
  expect(box.text).toContain('Explain what is wrong in the screenshot')
  await ui.unmount()
})

test('/enhance off hides the button, /enhance on brings it back', async ($, on) => {
  engine(on, { text: '' }, '')
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })

  const off = await $.command.run({ ...RUN, args: 'off' })
  expect(off.text).toMatch(/off/)

  const hidden = await $.ui.mount({ ...FOOTER, surface: 'terminal' })
  expect(await hidden.find({ type: 'Button', key: 'enhance' })).toBeUndefined()
  await hidden.unmount()

  const on_ = await $.command.run({ ...RUN, args: 'on' })
  expect(on_.text).toMatch(/on\./)

  const shown = await $.ui.mount({ ...FOOTER, surface: 'terminal' })
  expect(await shown.find({ type: 'Button', key: 'enhance' })).toBeDefined()
  await shown.unmount()
})

test('a bare /enhance flips the setting and stores it', async ($, on) => {
  const stored: unknown[] = []
  engine(on, { text: '' }, '', value => stored.push(value))

  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  await $.command.run(RUN)

  // On by default, so the first bare run turns it off, and that is persisted.
  expect(stored).toEqual([false])
})

test('the footer keeps the mode labels, and sets the button after them', async ($, on) => {
  engine(on, { text: '' }, '')
  on('ui.render', { component: 'SessionMode' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.modes.join(' & ')}</Text>
  })

  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FOOTER, surface: 'terminal' })

  // next(e) is kept in the tree, so `auto` is still drawn beside the button.
  expect(await ui.find({ type: 'Text', text: /auto/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'enhance' })).toBeDefined()
  await ui.unmount()
})

test('the button draws nowhere above the prompt any more', async ($, on) => {
  engine(on, { text: '' }, '')
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })

  const band = await $.ui.mount({
    plugin: 'enhance-prompt',
    component: 'AbovePrompt',
    requestId: 'enhance-prompt',
    surface: 'terminal',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns: 60,
      scroll: { offset: 0, bodyRows: 10 },
      view: {},
    },
  })

  expect(await band.find({ type: 'Button', key: 'enhance' })).toBeUndefined()
  await band.unmount()
})

test('the rewrite runs on haiku', async ($, on) => {
  const models: string[] = []
  const box = { text: 'fix the thing' }
  engine(on, box, 'Fix the failing test in src/thing.ts.', undefined, models)

  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FOOTER, surface: 'terminal' })
  await ui.press({ key: 'enhance' })

  expect(models).toEqual(['haiku'])
  await ui.unmount()
})

const COUNCIL = { name: 'llm-council:council', description: 'Convene the LLM council', source: 'plugin', plugin: 'llm-council' }

test('with the council installed, a trade-off draft can become a /council question', async ($, on) => {
  const prompts: string[] = []
  const toasts: string[] = []
  const box = { text: 'should i use a queue or polling for the sync' }
  engine(on, box, '/llm-council:council Should the sync use a queue or poll every second, given the 40-a-minute NIM limit?', undefined, [], {
    commands: [COUNCIL],
    prompts,
    toasts,
  })
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FOOTER, surface: 'terminal' })
  await ui.press({ key: 'enhance' })

  expect(prompts[0]).toContain('<council_skill command="/llm-council:council">')
  expect(box.text.startsWith('/llm-council:council Should the sync')).toBe(true)
  expect(toasts.some(t => t.includes('council of other models checks it'))).toBe(true)
  await ui.unmount()
})

test('without the council installed, the rewrite is never told about it', async ($, on) => {
  const prompts: string[] = []
  engine(on, { text: 'should i use a queue or polling' }, 'Compare a queue and polling for the sync.', undefined, [], { prompts })
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FOOTER, surface: 'terminal' })
  await ui.press({ key: 'enhance' })
  expect(prompts[0]).not.toContain('council_skill')
  await ui.unmount()
})
