import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { originOf, percentUsedOf, readCallLogs, readProviderLimits, titleFor } from '../hooks/omniroute'
import { durationTone, fit, lastSegs, plain, providerTone, ttftTone } from '../hooks/palette'

const NOW = 1_700_000_000_000
const iso = (ms: number) => new Date(ms).toISOString()

const BAND = {
  plugin: 'omniroute-meters',
  component: 'AbovePrompt',
  requestId: 'omniroute-meters',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 12,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 12 },
    view: {},
  },
} as const

const RUN = {
  command: 'omni',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

/** A finished request, as OmniRoute's call log writes it. */
const done = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  timestamp: iso(NOW - 5_000),
  status: 200,
  model: 'claude-sonnet-4-5-20250929',
  provider: 'anthropic',
  account: 'work',
  connectionId: 'c1',
  duration: 4200,
  ttft: 850,
  tokens: { in: 12_300, out: 420 },
  comboName: null,
  error: null,
  ...over,
})

/** A request in flight, as the call log merges it from memory. */
const inFlight = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  timestamp: iso(NOW - 3_000),
  status: 0,
  model: 'gemini-2.5-pro',
  provider: 'gemini-cli',
  account: 'personal',
  connectionId: 'c2',
  duration: 3000,
  tokens: { in: 9000, out: 0 },
  comboName: 'fast-free',
  active: true,
  ...over,
})

const LIMITS = {
  caches: {
    c1: { quotas: { session: { remainingPercentage: 58, resetAt: '2026-12-09T05:00:00Z' }, weekly: { used: 30, total: 100 } } },
    c2: { quotas: { daily: { remainingPercentage: 10 } } },
  },
}

type Answer = { status: number; body?: unknown }

/** Nothing sits beneath the plugin: each hook here stands for the engine. */
const engine = (on: On, answers: { logs: Answer; limits?: Answer }, seen: string[] = []) => {
  on('clock.now', () => ({ value: NOW }))
  on('command.register', () => ({ value: { command: 'omni' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({
    value: { startedAt: NOW - 600_000, context: { window: 200_000 }, rateLimits: [] },
  }))
  on('env.get', (_, e) =>
    ({ value: e.name === 'ANTHROPIC_BASE_URL' ? 'http://localhost:20128/v1' : undefined }),
  )
  on('http.fetch', (_, e) => {
    seen.push(e.url)
    const a = e.url.includes('provider-limits') ? (answers.limits ?? { status: 200, body: { caches: {} } }) : answers.logs
    return {
      value: {
        status: a.status,
        ok: a.status >= 200 && a.status < 300,
        headers: {},
        text: JSON.stringify(a.body ?? {}),
      },
    }
  })
}

type Drawn = { type?: string; props?: Record<string, unknown>; children?: unknown[] }

const collect = (node: unknown, type: string, found: Drawn[] = []): Drawn[] => {
  if (typeof node !== 'object' || node === null) return found
  const one = node as Drawn
  if (one.type === type) found.push(one)
  for (const child of one.children ?? []) collect(child, type, found)
  return found
}

const textOf = (node: unknown): string =>
  collect(node, 'Text')
    .flatMap(one => (one.children ?? []).filter(child => typeof child === 'string' || typeof child === 'number'))
    .join('')

const start = ($: Engine, surface: 'terminal' | 'desktop' = 'terminal') =>
  $.session.start({ cwd: '/work', surface, isInteractive: true })

// --- parsing -------------------------------------------------------------

test('the dashboard origin comes from the URL Claude Code is pointed at', () => {
  expect(originOf('http://localhost:20128/v1')).toBe('http://localhost:20128')
  expect(originOf('https://omni.example.com/api/v1/')).toBe('https://omni.example.com')
  expect(originOf('ftp://x')).toBeUndefined()
  expect(originOf('')).toBeUndefined()
})

test('the call log splits into in flight, newest finished, and session totals', () => {
  const body = [
    inFlight(),
    done({ id: 'r2', timestamp: iso(NOW - 2_000), status: 502, error: 'upstream timeout', tokens: { in: 100, out: 0 } }),
    done(),
    done({ id: 'old', timestamp: iso(NOW - 3_600_000) }),
    inFlight({ id: 'swept', stale: true }),
  ]
  const r = readCallLogs(body, NOW - 600_000)

  expect(r.live.map(one => one.id)).toEqual(['p1'])
  expect(r.live[0]?.combo).toBe('fast-free')
  expect(r.last?.id).toBe('r2')
  expect(r.last?.error).toBe('upstream timeout')
  // The swept row counts as finished; the hour-old one is before the session.
  expect(r.tally.requests).toBe(3)
  expect(r.tally.errors).toBe(1)
  expect(r.tally.tokensIn).toBe(100 + 12_300 + 9000)
})

test('the totals shape answers the same as the bare array', () => {
  const r = readCallLogs({ rows: [done()], totals: {} }, 0)
  expect(r.last?.model).toBe('claude-sonnet-4-5-20250929')
})

test('quota windows get short titles and a percent used', () => {
  expect(titleFor('session')).toBe('5H')
  expect(titleFor('five_hour')).toBe('5H')
  expect(titleFor('weekly')).toBe('7D')
  expect(titleFor('seven_day')).toBe('7D')
  expect(titleFor('monthly')).toBe('MO')
  expect(titleFor('daily')).toBe('1D')
  expect(percentUsedOf({ remainingPercentage: 58 })).toBe(42)
  expect(percentUsedOf({ used: 30, total: 120 })).toBe(25)
  expect(percentUsedOf({ message: 'n/a' })).toBeNull()

  const q = readProviderLimits(LIMITS)
  expect(q.c1?.map(w => `${w.title} ${w.percent}`)).toEqual(['5H 42', '7D 30'])
  expect(q.c2?.[0]?.title).toBe('1D')
})

// --- the band ------------------------------------------------------------

test('a request in flight shows its model, route, combo and tokens', async ($, on) => {
  engine(on, { logs: { status: 200, body: [inFlight(), done()] }, limits: { status: 200, body: LIMITS } })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const shown = textOf(await ui.drawn())

  expect(shown).toContain('●')
  expect(shown).toContain('gemini-2.5-pro → gemini-cli/personal')
  expect(shown).toContain('combo fast-free')
  expect(shown).toContain('↑9.0k ↓0')
  // The routed connection's daily window: 90% used, full and red.
  expect(shown).toContain('1D ● 90%')
  expect(shown).toContain('REQ 1')
  await ui.unmount()
})

test('between requests the newest finished one shows, with its quota meters', async ($, on) => {
  engine(on, { logs: { status: 200, body: [done()] }, limits: { status: 200, body: LIMITS } })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const drawn = await ui.drawn()
  const shown = textOf(drawn)

  expect(shown).toContain('✓')
  expect(shown).toContain('claude-sonnet-4-5 → anthropic/work')
  expect(shown).toContain('4.2s')
  expect(shown).toContain('ttft 850ms')
  expect(shown).toContain('5H ◑ 42%')
  expect(shown).toContain('7D ◔ 30%')
  expect(collect(drawn, 'Text').map(one => one.props?.color)).toContain('#2ec4b6')
  await ui.unmount()
})

test('a failed request shows red with its status and error', async ($, on) => {
  engine(on, { logs: { status: 200, body: [done({ status: 429, error: 'rate limited' })] } })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const drawn = await ui.drawn()
  expect(textOf(drawn)).toContain('✗')
  expect(textOf(drawn)).toContain('429 rate limited')
  expect(textOf(drawn)).toContain('ERR 1')
  expect(collect(drawn, 'Text').map(one => one.props?.color)).toContain('#ff3b3b')
  await ui.unmount()
})

test('a gateway that wants a key says so', async ($, on) => {
  engine(on, { logs: { status: 401 } })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(textOf(await ui.drawn())).toContain('manage-scope API key')
  await ui.unmount()
})

test('a configured gateway that is down says so', async ($, on) => {
  engine(on, { logs: { status: 502 } })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(textOf(await ui.drawn())).toContain('not answering at http://localhost:20128')
  await ui.unmount()
})

test('it reads the gateway Claude Code is pointed at, with the key filter', { options: { apiKeyFilter: 'claude-code' } }, async ($, on) => {
  const seen: string[] = []
  engine(on, { logs: { status: 200, body: [] } }, seen)
  await start($)

  expect(seen[0]).toContain('http://localhost:20128/api/usage/call-logs?')
  expect(seen[0]).toContain('apiKey=claude-code')
  expect(seen.some(url => url.endsWith('/api/usage/provider-limits'))).toBe(true)
})

test('every surface draws the same rows', async ($, on) => {
  engine(on, { logs: { status: 200, body: [done()] }, limits: { status: 200, body: LIMITS } })
  await start($, 'desktop')

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const shown = textOf(await ui.drawn())
    expect(shown).toContain('claude-sonnet-4-5 → anthropic/work')
    expect(shown).toContain('5H ◑ 42%')
    await ui.unmount()
  }
})

test('/omni hides the band, and shows it again', async ($, on) => {
  engine(on, { logs: { status: 200, body: [done()] } })
  await start($)

  const off = await $.command.run(RUN)
  expect(off.text).toMatch(/hidden/)
  const quiet = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(textOf(await quiet.drawn())).not.toContain('anthropic')
  await quiet.unmount()

  const back = await $.command.run(RUN)
  expect(back.text).toMatch(/showing/)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(textOf(await ui.drawn())).toContain('anthropic')
  await ui.unmount()
})

test('each piece of the line has its own colour', async ($, on) => {
  engine(on, { logs: { status: 200, body: [done({ duration: 42_000, ttft: 900 })] } })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const texts = collect(await ui.drawn(), 'Text')
  const colorOf = (s: string) => texts.find(one => textOf(one) === s)?.props?.color

  expect(colorOf('claude-sonnet-4-5')).toBe('#d97757') // a Claude model
  expect(colorOf('anthropic')).toBe('#d97757') // its provider
  expect(colorOf('↑12k')).toBe('#7cc8ff') // tokens in
  expect(colorOf('↓420')).toBe('#9ece6a') // tokens out
  expect(colorOf('42.0s')).toBe('#ff3b3b') // a very slow request
  expect(colorOf('900ms')).toBe('#2ec4b6') // a quick first token
  await ui.unmount()
})

test('a provider keeps the same colour, and never a status colour', () => {
  expect(providerTone('some-new-provider')).toBe(providerTone('some-new-provider'))
  for (const p of ['nvidia', 'kiro', 'qoder', 'zai', 'groq']) {
    expect(['#2ec4b6', '#ffd60a', '#ff3b3b']).not.toContain(providerTone(p))
  }
  expect(durationTone(2000)).toBe('#2ec4b6')
  expect(durationTone(12_000)).toBe('#ffd60a')
  expect(ttftTone(6000)).toBe('#ff3b3b')
})

test('a narrow band keeps the route and drops the timings', () => {
  const segs = lastSegs({
    id: 'r', model: 'gpt-5', provider: 'openai', account: 'work', connectionId: null, combo: null,
    status: 200, durationMs: 3000, ttftMs: 500, tokensIn: 10, tokensOut: 5, error: null, at: 0,
  })
  const narrow = plain(fit(segs, 22))
  expect(narrow.startsWith('gpt-5 → openai/work')).toBe(true)
  expect(narrow).not.toContain('ttft')
  expect(narrow.length).toBeLessThanOrEqual(22)
})
