/**
 * Savvy Progress — the values the band draws from.
 *
 * One snapshot atom, rewritten by the sampler about once a second while
 * anything is running, and one flag the `/savvy` command flips.
 */

/** Where one agent's loop stands, as `$.agent.list()` reports it. */
export type SavvyStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'idle'
  | 'completed'
  | 'failed'
  | 'killed'

/** One live agent, cut down to what a single band row shows. */
export type SavvyAgent = {
  /** Its id in `$.agent.list()`. */
  id: string
  /** What to call it: its name, else its task description, else its type. */
  name: string
  /** The agent type it was spawned as (`Explore`, `general-purpose`, ...). */
  type: string
  /** Where its loop stands. */
  status: SavvyStatus
  /** Its latest progress summary, flattened to one line. */
  label: string
  /** When it started, in milliseconds since the epoch. */
  startedAt: number
  /** Tokens it has used: its latest request's input and all its output. */
  tokens: number
}

// --- OmniRoute: the same shapes omniroute-meters keeps, so hooks/omniroute.ts,
// hooks/gateway.ts and hooks/palette.ts are identical copies in both mods.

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

/** What OmniRoute is doing, as the band and the spinner draw it. */
export type SavvyOmni = {
  reach: Reach
  /** Whether a person named the URL (option or ANTHROPIC_BASE_URL). */
  isConfigured: boolean
  live: LiveCall[]
  last: LastCall | null
}

/** Everything the band draws, read in one go by the sampler. */
export type SavvySnapshot = {
  /** When this snapshot was taken, in milliseconds since the epoch. */
  at: number
  /** When the running turn began; null between turns. */
  turnStartedAt: number | null
  /** Tool calls made since the turn began. */
  tools: number
  /** The agents still running, oldest first. */
  agents: SavvyAgent[]
  /** Agents of this session that have ended. */
  doneCount: number
  /** OmniRoute's live requests, when Claude Code runs through it. */
  omni: SavvyOmni
}

declare module 'claude-code' {
  interface PluginState {
    'savvy-progress': {
      snapshot: Shaped<SavvySnapshot>
      isHidden: boolean
    }
  }
}
