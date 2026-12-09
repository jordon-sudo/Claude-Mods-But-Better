import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { OFF, PURPLE, isAdhdCommand } from '../hooks/register'

type Drawn = { type?: string; props?: Record<string, unknown>; children?: unknown[] }

/** Whether the drawn tree holds the purple bar. */
const hasBar = (node: unknown): boolean => {
  if (typeof node !== 'object' || node === null) return false
  const one = node as Drawn
  if (one.type === 'Box' && one.props?.backgroundColor === PURPLE) return true
  return (one.children ?? []).some(hasBar)
}

/** Nothing sits beneath the plugin: each hook here stands for the engine. */
const engine = (on: On, flag: boolean) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.exists', (_, e) => ({ value: flag && e.path === '/home/me/.claude/.i-have-adhd-always' }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
}

const reply = (id: string) => ({
  plugin: 'i-have-adhd',
  surface: 'terminal' as const,
  component: 'AssistantMessage' as const,
  requestId: id,
  props: { text: 'Edit `src/auth.ts:42`.', isFirstOfReply: true },
})

const start = ($: Engine) => $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })

test('the skill\'s command and off switches are recognised', () => {
  expect(isAdhdCommand('i-have-adhd')).toBe(true)
  expect(isAdhdCommand('i-have-adhd:i-have-adhd')).toBe(true)
  expect(isAdhdCommand('compact')).toBe(false)
  expect(OFF.test('ok, stop adhd mode please')).toBe(true)
  expect(OFF.test('Normal mode')).toBe(true)
  expect(OFF.test('fix the adhd mode bug')).toBe(false)
})

test('replies are plain while ADHD mode is off', async ($, on) => {
  engine(on, false)
  await start($)
  const ui = await $.ui.mount(reply('m1'))
  expect(hasBar(await ui.drawn())).toBe(false)
  await ui.unmount()
})

test('with the always-on file, replies get the purple bar', async ($, on) => {
  engine(on, true)
  await start($)
  const ui = await $.ui.mount(reply('m2'))
  expect(hasBar(await ui.drawn())).toBe(true)
  await ui.unmount()
})

test('/i-have-adhd turns the bar on, "stop adhd mode" off, and old replies keep theirs', async ($, on) => {
  engine(on, false)
  await start($)
  const before = await $.ui.mount(reply('a'))
  expect(hasBar(await before.drawn())).toBe(false)

  await $.prompt.submit({ text: '/i-have-adhd', command: { name: 'i-have-adhd', args: '' } } as never)
  const during = await $.ui.mount(reply('b'))
  expect(hasBar(await during.drawn())).toBe(true)

  await $.prompt.submit({ text: 'stop adhd mode' })
  const after = await $.ui.mount(reply('c'))
  expect(hasBar(await after.drawn())).toBe(false)
  // The reply written in ADHD mode stays purple.
  expect(hasBar(await during.drawn())).toBe(true)

  await Promise.all([before.unmount(), during.unmount(), after.unmount()])
})
