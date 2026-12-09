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
}

declare module 'claude-code' {
  interface PluginState {
    'savvy-progress': {
      snapshot: Shaped<SavvySnapshot>
      isHidden: boolean
    }
  }
}
