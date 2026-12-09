/**
 * Why a combo answered the way it did: OmniRoute's decision trace.
 *
 * Every combo reply carries an `X-OmniRoute-Combo-Trace` header naming one
 * invocation, and `GET /api/usage/combo-trace/<id>` (management auth) lists
 * each target in routing order: tried, skipped before dispatch and why, or
 * never reached. Targets skipped before dispatch never show in the call logs,
 * so this is the one place that says why a fallback was passed over.
 *
 * Kept for 30 minutes in OmniRoute's memory. The trace holds routing metadata
 * only: provider/model, decision, reason, never prompts or keys.
 */

import { POOR, FAIR, GOOD, UNKNOWN, providerTone, shortModel } from './palette'
import type { Seg } from './palette'
import type { ComboTrace, TraceStep } from '../types'

type Json = Record<string, unknown>
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : null)

export const TRACE_HEADER = 'x-omniroute-combo-trace'

export const comboTraceUrl = (base: string, id: string): string =>
  `${base}/api/usage/combo-trace/${encodeURIComponent(id)}`

/** OmniRoute's skip reasons, in plain words. */
const REASONS: Record<string, string> = {
  circuit_open: 'circuit open after failures',
  provider_cooldown: 'provider cooling down',
  persisted_cooldown: 'cooling down',
  request_exhaustion: 'out of requests',
  model_lockout: 'model locked out',
  quota_cutoff: 'at its quota',
  context_window: 'context too small',
  context_requirements: 'context too small',
  availability: 'no usable account',
  model_not_in_catalog: 'model not in catalog',
  agent_guard_refused: 'refused by agent guard',
  credential_gate: 'no usable key',
  concurrency_cap: 'busy (concurrency cap)',
  admission_lane: 'admission lane full',
  predictive_ttft: 'predicted too slow',
  auto_resilience_filter: 'filtered (resilience)',
  auto_strict_zero_cost: 'not free',
  auto_constraint_filter: 'filtered (constraints)',
  below_probability_floor: 'filtered (low odds)',
  dominated: 'outranked',
  low_confidence: 'filtered (low confidence)',
  jev_unavailable: 'unavailable',
  cliproxy_management_health: 'proxy unhealthy',
}

export const reasonWords = (reason: string | null): string =>
  reason === null ? 'skipped' : (REASONS[reason] ?? reason.replace(/_/g, ' '))

const readStep = (raw: unknown): TraceStep | null => {
  if (!isRecord(raw)) return null
  const target = str(raw.target)
  if (target === null) return null
  const at = target.indexOf('/')
  const outcome =
    raw.decision === 'dispatched' ? 'tried' : raw.decision === 'skipped_before_dispatch' ? 'skipped' : 'not_reached'
  return {
    provider: at > 0 ? target.slice(0, at) : target,
    model: at > 0 ? target.slice(at + 1) : target,
    outcome,
    reason: str(raw.reason),
    detail: str(raw.detail),
  }
}

/** One trace from OmniRoute's JSON, or null when it holds no decisions. */
export const readComboTrace = (body: unknown, at: number, status: number): ComboTrace | null => {
  if (!isRecord(body) || !Array.isArray(body.decisions)) return null
  const steps = body.decisions.map(readStep).filter((s): s is TraceStep => s !== null)
  if (steps.length === 0) return null
  const terminal = isRecord(body.terminal) ? body.terminal : null
  return {
    at,
    combo: str(body.comboName),
    strategy: str(body.strategy),
    status: typeof terminal?.status === 'number' ? terminal.status : status,
    steps,
  }
}

/** Whether any target was passed over: what makes the trace worth a row. */
export const passedOver = (trace: ComboTrace): boolean => trace.steps.some(s => s.outcome !== 'tried')

/** A cooldown's ISO reset in `detail`, as `until 14:05`; else the detail as it came. */
const detailWords = (detail: string | null): string | null => {
  if (detail === null) return null
  const ms = Date.parse(detail)
  if (!Number.isFinite(ms) || !/^\d{4}-\d\d-\d\dT/.test(detail)) return detail
  const d = new Date(ms)
  return `until ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * `grok-cli ✗ tried · nvidia ⊘ model locked out · cloudflare … not reached`,
 * provider first, a model hint where two steps share a provider.
 */
export const traceSegs = (trace: ComboTrace): Seg[] => {
  const counts = new Map<string, number>()
  for (const s of trace.steps) counts.set(s.provider, (counts.get(s.provider) ?? 0) + 1)
  const failed = trace.status !== null && trace.status >= 400
  const segs: Seg[] = []
  trace.steps.forEach((s, i) => {
    if (i > 0) segs.push({ text: ' · ', dim: true })
    segs.push({ text: s.provider, color: providerTone(s.provider), bold: true })
    if ((counts.get(s.provider) ?? 0) > 1) segs.push({ text: ` ${shortModel(s.model)}`, dim: true })
    if (s.outcome === 'tried') {
      // Only the last one tried can have answered a success.
      const isAnswer = !failed && trace.steps.slice(i + 1).every(n => n.outcome !== 'tried')
      segs.push(isAnswer ? { text: ' ✓', color: GOOD } : { text: ' ✗ failed', color: POOR })
    } else if (s.outcome === 'skipped') {
      const extra = detailWords(s.detail)
      segs.push({ text: ` ⊘ ${reasonWords(s.reason)}${extra ? ` ${extra}` : ''}`, color: FAIR })
    } else {
      segs.push({ text: ' … not reached', color: UNKNOWN })
    }
  })
  return segs
}
