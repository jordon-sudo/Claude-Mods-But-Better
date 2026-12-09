/**
 * OmniRoute Meters — the one snapshot the band draws from.
 *
 * Written by the poller, which reads OmniRoute's own dashboard API
 * (`/api/usage/call-logs` for requests, `/api/usage/provider-limits` for
 * quotas) every second while a turn runs and right after each event that
 * means a request just started or ended.
 */

/** A request OmniRoute is serving right now. */
export type LiveCall = {
  id: string
  /** The model OmniRoute sent it to. */
  model: string
  /** The provider id, e.g. `anthropic`, `openrouter`, `gemini-cli`. */
  provider: string
  /** The connection's display name, or its id. */
  account: string
  connectionId: string | null
  /** The combo that routed it, when one did. */
  combo: string | null
  /** When OmniRoute started it, in milliseconds since the epoch. */
  startedAt: number
  tokensIn: number
  tokensOut: number
}

/** The newest finished request. */
export type LastCall = {
  id: string
  model: string
  provider: string
  account: string
  connectionId: string | null
  combo: string | null
  /** The HTTP status OmniRoute answered with. */
  status: number
  durationMs: number
  /** Time to first token, when OmniRoute measured it. */
  ttftMs: number | null
  tokensIn: number
  tokensOut: number
  /** OmniRoute's one-line error summary, when it failed. */
  error: string | null
  /** When it started, in milliseconds since the epoch. */
  at: number
}

/** One quota window of a provider connection, as OmniRoute last fetched it. */
export type QuotaWindow = {
  /** OmniRoute's key for the window, e.g. `session`, `weekly`. */
  key: string
  /** A short title for the meter: `5H`, `7D`, `MO`, ... */
  title: string
  /** How much of the window is used, 0 to 100. */
  percent: number
  /** When it resets, ISO 8601, when OmniRoute knows. */
  resetsAt: string | null
}

/** Totals over the requests since this session started. */
export type SessionTally = {
  requests: number
  errors: number
  tokensIn: number
  tokensOut: number
}

/**
 * - `idle`: not read yet.
 * - `up`: the last read answered.
 * - `down`: OmniRoute did not answer at the URL.
 * - `auth`: it answered 401/403: a manage-scope key is needed.
 */
export type Reach = 'idle' | 'up' | 'down' | 'auth'

/** Everything the band draws, read in one go. */
export type OmniSnapshot = {
  /** When this snapshot was taken, in milliseconds since the epoch. */
  at: number
  reach: Reach
  /** The URL that was read, for the band's own messages. */
  baseUrl: string
  /** Whether a person named the URL (option or ANTHROPIC_BASE_URL). */
  isConfigured: boolean
  live: LiveCall[]
  last: LastCall | null
  tally: SessionTally
  /** Quota windows by connection id. */
  quotas: Record<string, QuotaWindow[]>
  /** The calls-a-minute counter. */
  rate: CallRate
  /** An error OmniRoute answered Claude Code with before any provider saw the request. */
  alert: EngineAlert | null
  /** Account windows at a limit, whichever request is in view. */
  hot: HotWindow[]
  /** The newest combo reply's decision trace, when a target was passed over. */
  trace: ComboTrace | null
}

/** One combo target in OmniRoute's decision trace. */
export type TraceStep = {
  provider: string
  model: string
  /** Sent to the provider, skipped before sending, or never reached. */
  outcome: 'tried' | 'skipped' | 'not_reached'
  /** OmniRoute's skip reason, e.g. `model_lockout`. */
  reason: string | null
  /** A safe elaboration, e.g. a cooldown's ISO reset. */
  detail: string | null
}

/** What a combo did with each target for one reply. */
export type ComboTrace = {
  /** When the reply came, in milliseconds since the epoch. */
  at: number
  combo: string | null
  strategy: string | null
  /** The reply's HTTP status. */
  status: number | null
  steps: TraceStep[]
}

/** An API error read off Claude Code's spinner while it retries. */
export type EngineAlert = {
  /** The HTTP status, e.g. 503. */
  status: number
  /** In plain words: `OmniRoute skipped every combo target`. */
  summary: string
  /** OmniRoute's own detail, e.g. `weekly 100% conn:d97608a4`. */
  detail: string | null
  /** Connection ids the detail names. */
  connectionIds: string[]
  /** Claude Code's retry count, e.g. `6/8`. */
  attempt: string | null
  /** When it was seen, in milliseconds since the epoch. */
  at: number
}

/** One account window at or above 85%. */
export type HotWindow = {
  connectionId: string
  /** The account's name, or the start of its id. */
  name: string
  /** The account's provider, e.g. `grok-cli`: what the band names it by. */
  provider: string
  title: string
  percent: number
  resetsAt: string | null
}

/** Model requests in the last minute, and whether an NVIDIA NIM model is in use. */
export type CallRate = {
  /** NIM requests while one is in use, else all requests. */
  perMinute: number
  isNvidia: boolean
}

/** One account a combo step can be served by, with its limits. */
export type StepAccount = {
  connectionId: string
  name: string
  /** Its quota windows, fullest-first after 5H and 7D; empty when OmniRoute has none. */
  windows: QuotaWindow[]
  /** Requests OmniRoute is running and queueing on it right now. */
  running: number
  queued: number
}

/** - `ok`: limits known and comfortable. - `near`: a limit at 60% or more.
 *  - `over`: a limit at 85% or more. - `locked`: OmniRoute locked the model out.
 *  - `unknown`: no limit data for it. */
export type StepHealth = 'ok' | 'near' | 'over' | 'locked' | 'unknown'

/** One model of a combo, as the pane lists it. */
export type StepView = {
  id: string
  /** `model`, `provider/*` for a wildcard, or `→ combo` for a nested combo. */
  title: string
  kind: 'model' | 'wildcard' | 'combo-ref'
  provider: string | null
  /** The model the step names, without its provider prefix. */
  model: string
  /** Requests to it in the last minute and since the session started. */
  perMinute: number
  calls: number
  errors: number
  tokensIn: number
  tokensOut: number
  isNvidia: boolean
  accounts: StepAccount[]
  /** Why and for how long OmniRoute locked it out, when it did. */
  locked: { reason: string; remainingMs: number } | null
  /** Its fullest quota window, 0 to 100, or null without any. */
  worstPercent: number | null
  health: StepHealth
}

export type ComboView = {
  name: string
  /** Whether the newest request was routed through it. */
  isActive: boolean
  steps: StepView[]
}

/** What the combos pane draws. */
export type ComboPanel = {
  /** When it was read, in milliseconds since the epoch; 0 before the first read. */
  at: number
  reach: Reach
  combos: ComboView[]
  /** What the last Refresh limits press came to, or null. */
  refresh: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'omniroute-meters': {
      snapshot: Shaped<OmniSnapshot>
      isHidden: boolean
      combos: Shaped<ComboPanel>
    }
  }
}
