/**
 * The NVIDIA NIM budget: at most 39 model requests a minute.
 *
 * Two parts. The model is told, in its system prompt, to make as few calls as
 * it can (NIM_GUIDANCE). And each model request is held back, just long enough,
 * so they go out at least 60s / 39 apart, which can never come to more than 39
 * in any minute (plan). Pure: no `$`, so the tests drive it with numbers.
 */

import { NIM_PER_MINUTE } from './palette'

/** The gap that keeps any 60 seconds to 39 requests: 1539 ms. */
export const SPACING_MS = Math.ceil(60_000 / NIM_PER_MINUTE)

/**
 * The longest one request is held. A hook's budget is 10 seconds and a sleep
 * spends it, so past this the request goes anyway: the budget is a best effort
 * when other clients use the same NIM key.
 */
export const MAX_WAIT_MS = 8000

/** Send times of the requests this session paced, and when the next may go. */
export type Pacer = { nextSlotAt: number; sent: readonly number[] }

export const NEW_PACER: Pacer = { nextSlotAt: 0, sent: [] }

/** The requests the pacer sent in the minute before `now`. */
export const sentInLastMinute = (p: Pacer, now: number): number =>
  p.sent.filter(at => at > now - 60_000 && at <= now + MAX_WAIT_MS).length

/**
 * How long to hold the request about to go at `now`, given how many NIM
 * requests OmniRoute saw in the last minute (other clients and subagents
 * included), and the pacer after it.
 *
 * Takes the next free slot, at least SPACING_MS after the last; when the
 * minute is already full, waits for its oldest request to age out.
 */
export const plan = (
  p: Pacer,
  now: number,
  seenPerMinute: number,
  maxWaitMs = MAX_WAIT_MS,
): { waitMs: number; pacer: Pacer } => {
  const recent = p.sent.filter(at => at > now - 60_000)
  let slot = Math.max(now, p.nextSlotAt)

  if (Math.max(recent.length, seenPerMinute) >= NIM_PER_MINUTE && recent.length > 0) {
    const oldest = Math.min(...recent)
    slot = Math.max(slot, oldest + 60_000)
  }

  const waitMs = Math.max(0, Math.min(maxWaitMs, slot - now))
  const sendAt = now + waitMs

  return {
    waitMs,
    pacer: { nextSlotAt: sendAt + SPACING_MS, sent: [...recent, sendAt] },
  }
}

/** The system prompt's section while an NVIDIA NIM model is serving the session. */
export const NIM_GUIDANCE = `# NVIDIA NIM request budget

This session runs on an NVIDIA NIM model through OmniRoute, which allows at most ${NIM_PER_MINUTE} model requests a minute. Every tool call costs one more model request, so keep the number of calls to an absolute minimum:

- Plan the whole step before acting, then do it in as few calls as possible.
- Put independent tool calls in one message (parallel calls), never one per message.
- Combine shell work into one command (\`a && b && c\`) and read several files in one call where a tool allows it.
- Read only what the task needs; do not explore speculatively or re-read what you already have.
- Do not spawn subagents unless the task cannot be done without them: each one makes its own requests.
- Do not poll, retry in a loop or check work twice; stop as soon as the task is done.
- Prefer one complete answer over several partial ones.

Requests are paced automatically to stay under the limit, so extra calls also make the session slower.`
