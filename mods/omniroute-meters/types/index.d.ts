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
}

/** Model requests in the last minute, and whether an NVIDIA NIM model is in use. */
export type CallRate = {
  /** NIM requests while one is in use, else all requests. */
  perMinute: number
  isNvidia: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'omniroute-meters': {
      snapshot: Shaped<OmniSnapshot>
      isHidden: boolean
    }
  }
}
