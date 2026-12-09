/**
 * LLM council: the last run, which the pane draws.
 */

/** Where one member is in a run. */
export type CouncilSeat = {
  model: string
  /** Stage 1 and 2: waiting, answered, or failed with why. */
  answer: 'waiting' | 'done' | string
  review: 'waiting' | 'done' | 'skipped' | string
}

export type CouncilRun = {
  /** When it started, in milliseconds since the epoch; 0 before any run. */
  at: number
  question: string
  hasProposal: boolean
  /** `gathering`: /council ran and Claude is reading the code and writing its own answer. */
  phase: 'idle' | 'gathering' | 'answering' | 'reviewing' | 'chairing' | 'done' | 'failed'
  seats: CouncilSeat[]
  chairman: string
  /** Best first: label, author, mean rank (null when unranked), whether it is Claude's proposal. */
  ranked: { label: string; author: string; meanRank: number | null; isProposal: boolean }[]
  verdict: string | null
  /** Why a run could not start or finish. */
  error: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'llm-council': {
      run: Shaped<CouncilRun>
    }
  }
}
