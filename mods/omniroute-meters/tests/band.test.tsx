import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { originOf, percentUsedOf, readCallLogs, readProviderLimits, titleFor } from '../hooks/omniroute'
import { durationTone, fit, lastSegs, plain, providerTone, rateTone, ttftTone } from '../hooks/palette'
import { MAX_WAIT_MS, NEW_PACER, NIM_GUIDANCE, SPACING_MS, plan } from '../hooks/nim'
import { isNvidia } from '../hooks/omniroute'
import { hotWindows, parseEngineError, primaryWindow } from '../hooks/alerts'
import { buildComboViews, readCombos, readRateLimits, usageByModel } from '../hooks/combos'
import { readComboTrace, traceSegs } from '../hooks/trace'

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
const engine = (
  on: On,
  answers: { logs: Answer; limits?: Answer; combos?: Answer; rates?: Answer; trace?: Answer; posts?: string[] },
  seen: string[] = [],
) => {
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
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
    if (e.init?.method === 'POST') {
      answers.posts?.push(e.url)
      return { value: { status: 200, ok: true, headers: {}, text: '{}' } }
    }
    const a = e.url.includes('/api/usage/combo-trace/')
      ? (answers.trace ?? { status: 404, body: {} })
      : e.url.includes('provider-limits')
      ? (answers.limits ?? { status: 200, body: { caches: {} } })
      : e.url.includes('/api/combos')
        ? (answers.combos ?? { status: 200, body: { combos: [] } })
        : e.url.includes('/api/rate-limits')
          ? (answers.rates ?? { status: 200, body: { connections: [], lockouts: [] } })
          : answers.logs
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

test('a request in flight shows its provider (no model), combo and tokens', async ($, on) => {
  engine(on, { logs: { status: 200, body: [inFlight(), done()] }, limits: { status: 200, body: LIMITS } })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const shown = textOf(await ui.drawn())

  expect(shown).toContain('●')
  expect(shown).toContain('⇄ ● gemini-cli · combo fast-free')
  expect(shown).not.toContain('gemini-2.5-pro')
  expect(shown).not.toContain('personal')
  expect(shown).toContain('combo fast-free')
  expect(shown).toContain('↑9.0k ↓0')
  // The routed connection's daily window: 90% used, full and red.
  expect(shown).toContain('gemini-cli 1D ● 90%')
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
  expect(shown).toContain('⇄ ✓ anthropic · ')
  expect(shown).not.toContain('claude-sonnet')
  expect(shown).toContain('4.2s')
  expect(shown).toContain('ttft 850ms')
  expect(shown).toContain('anthropic 5H ◑ 42%')
  // One limit: the fullest window.
  expect(shown).not.toContain('7D')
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
    expect(shown).toContain('⇄ ✓ anthropic')
    expect(shown).toContain('anthropic 5H ◑ 42%')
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

  expect(colorOf('anthropic')).toBe('#d97757') // the provider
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

// --- NVIDIA NIM budget ----------------------------------------------------

test('NVIDIA providers and models are told apart from the rest', () => {
  expect(isNvidia('nvidia')).toBe(true)
  expect(isNvidia('nvidia-nim')).toBe(true)
  expect(isNvidia('openrouter', 'nvidia/llama-3.1-nemotron-70b-instruct')).toBe(true)
  expect(isNvidia('nim')).toBe(true)
  expect(isNvidia('anthropic', 'claude-sonnet-4-5')).toBe(false)
  expect(isNvidia('animals', 'minimax-m2')).toBe(false)
})

test('the pacer never lets more than 39 requests into any minute', () => {
  let pacer = NEW_PACER
  let now = NOW
  const sent: number[] = []
  // A burst of 120 requests, each asked for the moment the last one went.
  for (let i = 0; i < 120; i += 1) {
    const p = plan(pacer, now, 0, 60_000)
    pacer = p.pacer
    now += p.waitMs
    sent.push(now)
  }
  for (const at of sent) {
    expect(sent.filter(t => t > at - 60_000 && t <= at).length).toBeLessThanOrEqual(39)
  }
  expect(SPACING_MS).toBe(1539)
})

test('a request is held no longer than the hook can wait', () => {
  // The minute is full (other clients): wait for its oldest, but not past the cap.
  const full = { nextSlotAt: NOW, sent: Array.from({ length: 39 }, (_, i) => NOW - 50_000 + i * 100) }
  const p = plan(full, NOW, 39)
  expect(p.waitMs).toBe(MAX_WAIT_MS)
  expect(plan(NEW_PACER, NOW, 0).waitMs).toBe(0)
})

test('the counter is green to 20, orange to 30, red from 31', () => {
  expect(rateTone(0)).toBe('#1fa84f')
  expect(rateTone(20)).toBe('#1fa84f')
  expect(rateTone(21)).toBe('#ff8c00')
  expect(rateTone(30)).toBe('#ff8c00')
  expect(rateTone(31)).toBe('#e01e1e')
  expect(rateTone(39)).toBe('#e01e1e')
})

/** `n` NVIDIA requests in the last minute, the newest in flight. */
const nimRows = (n: number) => [
  inFlight({ id: 'n0', provider: 'nvidia', model: 'meta/llama-3.3-70b-instruct', connectionId: 'cn' }),
  ...Array.from({ length: n - 1 }, (_, i) =>
    done({ id: `n${i + 1}`, provider: 'nvidia', model: 'meta/llama-3.3-70b-instruct', timestamp: iso(NOW - 1000 * (i + 2)) }),
  ),
]

test('with an NVIDIA model the counter sits on white, coloured by the count', async ($, on) => {
  engine(on, { logs: { status: 200, body: nimRows(25) } })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const counter = collect(await ui.drawn(), 'Text').find(one => textOf(one).includes('NIM'))
  expect(textOf(counter)).toBe(' NIM 25/39 ')
  expect(counter?.props?.backgroundColor).toBe('#ffffff')
  expect(counter?.props?.color).toBe('#ff8c00')
  await ui.unmount()
})

test('without one the counter is plain calls a minute, no highlight', async ($, on) => {
  engine(on, { logs: { status: 200, body: [done(), done({ id: 'r2', timestamp: iso(NOW - 2000) })] } })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const counter = collect(await ui.drawn(), 'Text').find(one => textOf(one).endsWith('/min'))
  expect(textOf(counter)).toBe('2/min')
  expect(counter?.props?.backgroundColor).toBeUndefined()
  expect(counter?.props?.color).toBe('#1fa84f')
  await ui.unmount()
})

test('an NVIDIA route adds the budget to the system prompt, others do not', async ($, on) => {
  const base = { sections: [{ id: 'intro', text: 'hi', scope: 'shared' as const }] }
  on('prompt.compose', () => base)
  const ask = { model: 'claude-sonnet-4-5', promptModel: 'claude-sonnet-4-5', surfaces: ['terminal'] as const, tools: [], outputStyle: null, traits: [] }

  engine(on, { logs: { status: 200, body: [done()] } })
  await start($)
  const plainPrompt = await $.prompt.compose(ask as never)
  expect(plainPrompt.sections.map(one => one.id)).toEqual(['intro'])

  const nim = await $.prompt.compose({ ...ask, model: 'nvidia/llama-3.3-70b-instruct' } as never)
  const added = nim.sections.find(one => one.id === 'omniroute-meters:nim-budget')
  expect(added?.text).toBe(NIM_GUIDANCE)
  expect(added?.scope).toBe('session')
})

test('back-to-back NIM requests are spaced 1.54s apart; others go at once', async ($, on) => {
  const sleeps: number[] = []
  on('clock.sleep', (_, e) => {
    sleeps.push(e.ms)
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  // eslint-disable-next-line require-yield
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  engine(on, { logs: { status: 200, body: [done()] } })
  await start($)

  const step = async (index: number, model: string) => {
    for await (const _ of $.turn.step({ turnId: 't1', index, model, messageCount: 1 })) {
      // drain
    }
  }

  await step(0, 'claude-sonnet-4-5')
  await step(1, 'claude-sonnet-4-5')
  expect(sleeps).toEqual([])

  // The mocked clock stands still, so each NIM request waits a full gap more.
  await step(2, 'nvidia/llama-3.3-70b-instruct')
  await step(3, 'nvidia/llama-3.3-70b-instruct')
  await step(4, 'nvidia/llama-3.3-70b-instruct')
  expect(sleeps).toEqual([1539, 3078])
})

// --- the combos pane --------------------------------------------------------

const COMBOS = {
  combos: [
    {
      name: 'fast-free',
      models: [
        { id: 's1', kind: 'model', model: 'anthropic/claude-sonnet-4-5-20250929', weight: 1 },
        { id: 's2', kind: 'model', model: 'meta/llama-3.3-70b-instruct', providerId: 'nvidia', weight: 1 },
        { id: 's3', kind: 'model', model: 'gemini-cli/gemini-2.5-pro', weight: 1 },
        { id: 's4', kind: 'combo-ref', comboName: 'backup', weight: 1 },
      ],
    },
    { name: 'backup', models: ['openrouter/deepseek-chat'] },
  ],
}

const RATES = {
  connections: [
    { connectionId: 'c1', provider: 'anthropic', name: 'work', running: 1, queued: 0 },
    { connectionId: 'cn', provider: 'nvidia', name: 'nim-key', running: 0, queued: 2 },
    { connectionId: 'c2', provider: 'gemini-cli', name: 'personal', running: 0, queued: 0 },
  ],
  lockouts: [{ provider: 'gemini-cli', connectionId: 'c2', model: 'gemini-2.5-pro', reason: 'rate_limit', remainingMs: 120_000 }],
}

const COMBO_LIMITS = {
  caches: {
    c1: { quotas: { session: { remainingPercentage: 10 }, weekly: { remainingPercentage: 70 } } },
  },
}

const comboLogs = [
  done({ comboName: 'fast-free' }),
  ...Array.from({ length: 24 }, (_, i) =>
    done({ id: `n${i}`, provider: 'nvidia', model: 'meta/llama-3.3-70b-instruct', connectionId: 'cn', comboName: 'fast-free', timestamp: iso(NOW - 1000 * (i + 1)) }),
  ),
]

test('combo steps read in each of OmniRoute\'s forms', () => {
  const [fast, backup] = readCombos(COMBOS)
  expect(fast?.steps.map(one => [one.kind, one.provider, one.model])).toEqual([
    ['model', 'anthropic', 'claude-sonnet-4-5-20250929'],
    ['model', 'nvidia', 'meta/llama-3.3-70b-instruct'],
    ['model', 'gemini-cli', 'gemini-2.5-pro'],
    ['combo-ref', null, 'backup'],
  ])
  expect(backup?.steps[0]?.provider).toBe('openrouter')
})

test('each step gets its accounts, usage, lockout and health', () => {
  const { connections, lockouts } = readRateLimits(RATES)
  const views = buildComboViews({
    combos: readCombos(COMBOS),
    connections,
    lockouts,
    quotas: readProviderLimits(COMBO_LIMITS),
    usage: usageByModel(comboLogs, NOW - 600_000, NOW),
    activeCombo: 'fast-free',
  })
  const [fast] = views
  expect(fast?.isActive).toBe(true)
  const [claude, nim, gemini, ref] = fast?.steps ?? []

  // 90% of the five-hour window used: at a limit.
  expect(claude?.accounts[0]?.name).toBe('work')
  expect(claude?.worstPercent).toBe(90)
  expect(claude?.health).toBe('over')
  expect(claude?.calls).toBe(1)

  // 24 NIM calls in the last minute: orange territory, near the 39 budget.
  expect(nim?.isNvidia).toBe(true)
  expect(nim?.perMinute).toBe(24)
  expect(nim?.health).toBe('near')
  expect(nim?.accounts[0]?.queued).toBe(2)

  expect(gemini?.locked?.reason).toBe('rate_limit')
  expect(gemini?.health).toBe('locked')
  expect(ref?.title).toBe('→ backup')
})

test('the band has a Combos button that opens the pane', async ($, on) => {
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  engine(on, { logs: { status: 200, body: [done()] }, combos: { status: 200, body: COMBOS }, rates: { status: 200, body: RATES } })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'combos' } as never)
  expect(opened).toEqual(['omniroute-combos'])
  await ui.unmount()
})

const COMBO_PANE = {
  plugin: 'omniroute-meters',
  component: 'Pane',
  requestId: 'omniroute-combos',
  props: { title: 'OmniRoute combos', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('the pane lists every combo model with its usage and limits', async ($, on) => {
  on('ui.open', () => ({ value: { isPlaced: true } }))
  engine(on, {
    logs: { status: 200, body: comboLogs },
    limits: { status: 200, body: COMBO_LIMITS },
    combos: { status: 200, body: COMBOS },
    rates: { status: 200, body: RATES },
  })
  await start($)
  const ran = await $.command.run({ ...RUN, args: 'combos' })
  expect(ran.text).toMatch(/combos pane opened/)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...COMBO_PANE, surface })
    const drawn = await ui.drawn()
    const shown = textOf(drawn)

    expect(shown).toContain('fast-free')
    expect(shown).toContain('● in use')
    // Rows lead with the provider; the model is left out.
    expect(shown).toContain('● anthropic')
    expect(shown).not.toContain('claude-sonnet')
    expect(shown).toContain('5H ● 90%')
    expect(shown).toContain(' NIM 24/39 ')
    expect(shown).toContain('locked out: rate_limit, 2m 00s left')
    expect(shown).toContain('→ backup')
    expect(shown).toContain('○ openrouter')
    expect(shown).toContain('at a limit')
    const nim = collect(drawn, 'Text').find(one => textOf(one) === ' NIM 24/39 ')
    expect(nim?.props?.backgroundColor).toBe('#ffffff')
    await ui.unmount()
  }
})

// --- refused before dispatch ------------------------------------------------

/** The spinner line Claude Code showed, word for word. */
const BLOCKED =
  '503 Service temporarily unavailable: all targets were skipped by pre-dispatch filters (weekly 100% conn:d97608a4… · retrying… · attempt 6/8'

test('the spinner\'s 503 reads as what OmniRoute refused and why', () => {
  const a = parseEngineError(BLOCKED, NOW)
  expect(a?.status).toBe(503)
  expect(a?.summary).toBe('OmniRoute skipped every combo target')
  expect(a?.detail).toBe('weekly 100% conn:d97608a4')
  expect(a?.connectionIds).toEqual(['d97608a4'])
  expect(a?.attempt).toBe('6/8')
  expect(parseEngineError('Sauteing', NOW)).toBeNull()
  expect(parseEngineError(null, NOW)).toBeNull()
})

const SPINNER = {
  plugin: 'omniroute-meters',
  component: 'Spinner',
  requestId: 'spinner',
  props: { word: 'Working', message: BLOCKED, suffix: '…', mode: 'requesting' },
} as const

const BLOCKED_LIMITS = {
  caches: { 'd97608a4-1111-2222': { quotas: { weekly: { remainingPercentage: 0, resetAt: iso(NOW + 2 * 86_400_000 + 3_600_000) } } } },
}
const BLOCKED_RATES = {
  connections: [{ connectionId: 'd97608a4-1111-2222', provider: 'claude', name: 'max-plan', running: 0, queued: 0 }],
  lockouts: [],
}

test('a request OmniRoute refused shows red, naming the account, not "no requests yet"', async ($, on) => {
  on('ui.render', ($, e, next) => {
    if (e.component !== 'Spinner') return next(e)
    const { Text } = $.ui.resolve(e)
    return <Text>spinner</Text>
  })
  engine(on, {
    logs: { status: 200, body: [] },
    limits: { status: 200, body: BLOCKED_LIMITS },
    rates: { status: 200, body: BLOCKED_RATES },
  })
  await start($)
  const spin = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  await spin.drawn()
  await spin.unmount()

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const drawn = await ui.drawn()
  const shown = textOf(drawn)
  expect(shown).toContain('✗')
  expect(shown).toContain('503 OmniRoute skipped every combo target')
  expect(shown).toContain('weekly 100% claude')
  expect(shown).toContain('retry 6/8')
  expect(shown).toContain('nothing reached a provider')
  expect(shown).not.toContain('no requests yet')
  // And the account itself, on the meters row, with when it resets.
  expect(shown).toContain('claude 7D ● 100% resets in 2d 1h')
  expect(shown).not.toContain('max-plan')
  await ui.unmount()
})

test('accounts at a limit show even before any request', async ($, on) => {
  engine(on, {
    logs: { status: 200, body: [] },
    limits: { status: 200, body: BLOCKED_LIMITS },
    rates: { status: 200, body: BLOCKED_RATES },
  })
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const shown = textOf(await ui.drawn())
  expect(shown).toContain('at a limit')
  expect(shown).toContain('claude 7D ● 100%')
  await ui.unmount()
})

test('only windows at 85% or more count as at a limit', () => {
  const hot = hotWindows(
    { a: [{ key: 'weekly', title: '7D', percent: 100, resetsAt: null }, { key: 'session', title: '5H', percent: 40, resetsAt: null }], b: [{ key: 'daily', title: '1D', percent: 86, resetsAt: null }] },
    { a: 'max-plan' },
  )
  expect(hot.map(w => `${w.name} ${w.title}`)).toEqual(['max-plan 7D', 'b 1D'])
})

test('Refresh limits asks OmniRoute to fetch them again', async ($, on) => {
  const posts: string[] = []
  on('ui.open', () => ({ value: { isPlaced: true } }))
  engine(on, { logs: { status: 200, body: [] }, combos: { status: 200, body: COMBOS }, rates: { status: 200, body: RATES }, posts })
  await start($)
  await $.command.run({ ...RUN, args: 'combos' })

  const ui = await $.ui.mount({ ...COMBO_PANE, surface: 'terminal' })
  await ui.press({ key: 'refresh-limits' } as never)
  expect(posts).toEqual(['http://localhost:20128/api/usage/provider-limits'])
  expect(textOf(await ui.drawn())).toContain('Limits refreshed.')
  await ui.unmount()
})

test('Grok reads as one 7D pool, with its Build share titled BUILD', () => {
  // As OmniRoute's grokCli fetcher writes it: the pool is `weekly`, each product `product_<name>`.
  const q = readProviderLimits({
    caches: { g: { quotas: { weekly: { remainingPercentage: 8, resetAt: null }, product_grok_build: { remainingPercentage: 8, resetAt: null } } } },
  })
  expect(q.g?.map(w => w.title)).toEqual(['7D', 'BUILD'])
  expect(primaryWindow(q.g ?? [])?.title).toBe('7D')
})

test('the limit shown is the fullest, the shorter period on a tie', () => {
  const w = (title: string, percent: number) => ({ key: title, title, percent, resetsAt: null })
  expect(primaryWindow([w('7D', 50), w('1D', 90)])?.title).toBe('1D')
  expect(primaryWindow([w('7D', 90), w('1D', 90)])?.title).toBe('1D')
  expect(primaryWindow([w('7D', 95), w('5H', 20)])?.title).toBe('7D')
  expect(primaryWindow([])).toBeNull()
})

test('an NVIDIA route shows its calls a minute, not a quota window', async ($, on) => {
  engine(on, {
    logs: { status: 200, body: nimRows(12) },
    limits: { status: 200, body: { caches: { cn: { quotas: { monthly: { remainingPercentage: 50 } } } } } },
  })
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const shown = textOf(await ui.drawn())
  expect(shown).toContain('⇄ ● nvidia')
  expect(shown).toContain(' NIM 12/39 ')
  expect(shown).not.toContain('MO ')
  await ui.unmount()
})

test('two models of one provider in a combo keep a model hint', async ($, on) => {
  on('ui.open', () => ({ value: { isPlaced: true } }))
  engine(on, {
    logs: { status: 200, body: [] },
    combos: {
      status: 200,
      body: {
        combos: [
          { name: 'duo', models: ['anthropic/claude-sonnet-4-5', 'anthropic/claude-haiku-4-5'] },
          // Labelled steps: the hint is still the model, not the label.
          { name: 'free', models: [
            { id: 'a', kind: 'model', model: 'logfare/deepseek-v4.1-flash', label: 'main' },
            { id: 'b', kind: 'model', model: 'logfare/logfare/auto', providerId: 'logfare', label: 'main' },
          ] },
        ],
      },
    },
    rates: { status: 200, body: RATES },
  })
  await start($)
  await $.command.run({ ...RUN, args: 'combos' })
  const ui = await $.ui.mount({ ...COMBO_PANE, surface: 'terminal' })
  const shown = textOf(await ui.drawn())
  expect(shown).toContain('anthropic claude-sonnet-4-5')
  expect(shown).toContain('anthropic claude-haiku-4-5')
  expect(shown).toContain('logfare deepseek-v4.1-flash')
  expect(shown).toContain('logfare auto')
  expect(shown).not.toContain('logfare main')
  await ui.unmount()
})

// --- why a combo went where it did ------------------------------------

const TRACE = {
  invocationId: 'combo-abc',
  comboName: 'coder',
  strategy: 'priority',
  decisions: [
    { step: 's1', target: 'grok-cli/grok-4.7', decision: 'dispatched', ts: NOW },
    { step: 's2', target: 'nvidia/qwen3-coder-480b', decision: 'skipped_before_dispatch', reason: 'model_lockout', ts: NOW },
    { step: 's3', target: 'logfare/deepseek-v4.1-flash', decision: 'not_reached', ts: NOW },
  ],
  terminal: { status: 402, errorClass: 'quota' },
}

test('the trace reads each target as tried, skipped and why, or not reached', () => {
  const t = readComboTrace(TRACE, NOW, 402)
  expect(t?.combo).toBe('coder')
  expect(t?.steps.map(s => s.outcome)).toEqual(['tried', 'skipped', 'not_reached'])
  const shown = plain(traceSegs(t!))
  expect(shown).toBe('grok-cli ✗ failed · nvidia ⊘ model locked out · logfare … not reached')
  expect(readComboTrace({ decisions: [] }, NOW, 200)).toBeNull()
})

test('a fallback that worked shows the one that answered', () => {
  const t = readComboTrace(
    { ...TRACE, decisions: [TRACE.decisions[0], { ...TRACE.decisions[1], decision: 'dispatched', reason: undefined }], terminal: { status: 200 } },
    NOW,
    200,
  )
  expect(plain(traceSegs(t!))).toBe('grok-cli ✗ failed · nvidia ✓')
})

test('a combo\'s failed final row names the target that failed, not the combo', () => {
  const r = readCallLogs(
    [done({ status: 402, provider: 'coder', model: 'coder', comboName: 'coder', error: '[402] grok-cli/grok-4.7: model — out of credits' })],
    NOW - 600_000,
  )
  expect(r.last?.provider).toBe('grok-cli')
  expect(readCallLogs([done()], NOW - 600_000).last?.provider).toBe('anthropic')
})
