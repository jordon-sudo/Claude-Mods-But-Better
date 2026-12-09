/**
 * The combos pane's data: every combo, each of its models, how much each is
 * being used and how close it is to a limit.
 *
 * Pure functions over OmniRoute's JSON, from four endpoints:
 *
 * | Endpoint | What it gives |
 * | --- | --- |
 * | `GET /api/combos` | the combos and their steps, in routing order |
 * | `GET /api/rate-limits` | each connection's provider and name, what it is running and queueing, and the models locked out |
 * | `GET /api/usage/provider-limits` | each connection's quota windows |
 * | `GET /api/usage/call-logs` | the requests, counted per model |
 */

import { isNvidia } from './omniroute'
import { NIM_PER_MINUTE } from './palette'
import type { ComboView, QuotaWindow, StepAccount, StepHealth, StepView } from '../types'

type Json = Record<string, unknown>

const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : null)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const strList = (v: unknown): string[] | null =>
  Array.isArray(v) ? v.map(str).filter((s): s is string => s !== null) : null

export const combosUrl = (base: string): string => `${base}/api/combos?limit=200`
export const rateLimitsUrl = (base: string): string => `${base}/api/rate-limits`

/** One step of a combo, as OmniRoute stores it. */
export type Step = {
  id: string
  kind: 'model' | 'wildcard' | 'combo-ref'
  /** The model as written in the combo, its provider prefix removed when there is one. */
  model: string
  /** The provider id or prefix the step names, or null. */
  provider: string | null
  connectionIds: string[] | null
  label: string | null
}

export type Combo = { name: string; steps: Step[] }

/** `gemini-cli/gemini-2.5-pro` → `gemini-cli`, `gemini-2.5-pro`. */
const splitModel = (model: string): { provider: string | null; model: string } => {
  const at = model.indexOf('/')
  return at > 0 ? { provider: model.slice(0, at), model: model.slice(at + 1) } : { provider: null, model }
}

const readStep = (raw: unknown, index: number): Step | null => {
  // Legacy combos list bare `provider/model` strings.
  if (typeof raw === 'string') {
    const split = splitModel(raw)
    return { id: `s${index}`, kind: 'model', ...split, connectionIds: null, label: null }
  }
  if (!isRecord(raw)) return null
  const id = str(raw.id) ?? `s${index}`
  const label = str(raw.label)

  if (raw.kind === 'combo-ref') {
    const name = str(raw.comboName)
    return name === null ? null : { id, kind: 'combo-ref', model: name, provider: null, connectionIds: null, label }
  }

  const ids = [str(raw.connectionId), ...(strList(raw.allowedConnectionIds) ?? [])].filter(
    (s): s is string => s !== null,
  )
  const connectionIds = ids.length > 0 ? [...new Set(ids)] : null

  if (raw.kind === 'provider-wildcard') {
    const provider = str(raw.providerId)
    return provider === null
      ? null
      : { id, kind: 'wildcard', model: str(raw.modelPattern) ?? '*', provider, connectionIds, label }
  }

  const model = str(raw.model)
  if (model === null) return null
  const split = splitModel(model)
  const providerId = str(raw.providerId)
  // `nvidia` + `meta/llama-3.3-70b`: the slash is part of the model, keep it.
  const bare = providerId === null || split.provider === providerId ? split.model : model
  return { id, kind: 'model', model: bare, provider: providerId ?? split.provider, connectionIds, label }
}

/** The combos in `GET /api/combos`, steps in routing order. */
export const readCombos = (body: unknown): Combo[] => {
  const list = isRecord(body) && Array.isArray(body.combos) ? body.combos : Array.isArray(body) ? body : []
  const out: Combo[] = []
  for (const raw of list) {
    if (!isRecord(raw)) continue
    const name = str(raw.name)
    if (name === null || !Array.isArray(raw.models)) continue
    const steps = raw.models.map(readStep).filter((s): s is Step => s !== null)
    out.push({ name, steps })
  }
  return out
}

export type Connection = { id: string; provider: string; name: string; running: number; queued: number }
export type Lockout = { provider: string; connectionId: string | null; model: string; reason: string; remainingMs: number }

/** The connections and model lockouts in `GET /api/rate-limits`. */
export const readRateLimits = (body: unknown): { connections: Connection[]; lockouts: Lockout[] } => {
  const b = isRecord(body) ? body : {}
  const connections: Connection[] = (Array.isArray(b.connections) ? b.connections : [])
    .filter(isRecord)
    .map(c => ({
      id: str(c.connectionId) ?? '',
      provider: str(c.provider) ?? 'unknown',
      name: str(c.name) ?? str(c.connectionId) ?? 'unknown',
      running: num(c.running) + num(c.executing),
      queued: num(c.queued),
    }))
    .filter(c => c.id !== '')
  const lockouts: Lockout[] = (Array.isArray(b.lockouts) ? b.lockouts : [])
    .filter(isRecord)
    .map(l => ({
      provider: str(l.provider) ?? '',
      connectionId: str(l.connectionId),
      model: str(l.model) ?? '',
      reason: str(l.reason) ?? 'locked',
      remainingMs: num(l.remainingMs),
    }))
    .filter(l => l.remainingMs > 0)
  return { connections, lockouts }
}

/** Requests to one model, counted from the call log. */
export type ModelUsage = {
  provider: string
  model: string
  perMinute: number
  calls: number
  errors: number
  tokensIn: number
  tokensOut: number
}

/** The call log counted per provider and model: the last minute, and since `sinceMs`. */
export const usageByModel = (body: unknown, sinceMs: number, now: number): ModelUsage[] => {
  const rows = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.rows) ? body.rows : []
  const byKey = new Map<string, ModelUsage>()
  for (const row of rows) {
    if (!isRecord(row)) continue
    const provider = str(row.provider) ?? 'unknown'
    const model = str(row.model) ?? str(row.requestedModel) ?? 'unknown'
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
    if (!Number.isFinite(at)) continue
    const key = `${provider}|${model}`
    const u = byKey.get(key) ?? { provider, model, perMinute: 0, calls: 0, errors: 0, tokensIn: 0, tokensOut: 0 }
    if (at > now - 60_000) u.perMinute += 1
    if (at >= sinceMs) {
      const tokens = isRecord(row.tokens) ? row.tokens : {}
      const status = num(row.status)
      u.calls += 1
      if (status >= 400 || (status === 0 && row.active !== true && str(row.error) !== null)) u.errors += 1
      u.tokensIn += num(tokens.in)
      u.tokensOut += num(tokens.out)
    }
    byKey.set(key, u)
  }
  return [...byKey.values()]
}

/** The last path segment, lower case: `meta/llama-3.3-70b` and `llama-3.3-70b` meet. */
const tail = (model: string): string => model.toLowerCase().split('/').pop() ?? ''

const sameModel = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase() || tail(a) === tail(b)

/** A wildcard's `gemini-*` as a test. */
const matchesPattern = (pattern: string, model: string): boolean => {
  if (pattern === '*' || pattern === '') return true
  const re = new RegExp(`^${pattern.split('*').map(p => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i')
  return re.test(model) || re.test(tail(model))
}

const healthOf = (locked: boolean, worst: number | null, perMinute: number, nvidia: boolean, hasData: boolean): StepHealth => {
  if (locked) return 'locked'
  const rpmPercent = nvidia ? (perMinute / NIM_PER_MINUTE) * 100 : 0
  const level = Math.max(worst ?? 0, rpmPercent)
  if (level >= 85 || (nvidia && perMinute >= 31)) return 'over'
  if (level >= 60 || (nvidia && perMinute >= 21)) return 'near'
  return hasData || nvidia ? 'ok' : 'unknown'
}

/**
 * Everything the pane lists: each combo, active one first, each step with its
 * accounts' limits, its usage and its health.
 */
export const buildComboViews = (input: {
  combos: Combo[]
  connections: Connection[]
  lockouts: Lockout[]
  quotas: Record<string, QuotaWindow[]>
  usage: ModelUsage[]
  activeCombo: string | null
}): ComboView[] => {
  const { combos, connections, lockouts, quotas, usage, activeCombo } = input
  const realProviders = new Set(connections.map(c => c.provider))

  const viewOf = (step: Step): StepView => {
    if (step.kind === 'combo-ref') {
      return {
        id: step.id, title: `→ ${step.model}`, kind: 'combo-ref', provider: null,
        perMinute: 0, calls: 0, errors: 0, tokensIn: 0, tokensOut: 0, isNvidia: false,
        accounts: [], locked: null, worstPercent: null, health: 'unknown',
      }
    }

    // A provider OmniRoute has connections for is matched exactly; a prefix
    // that is only an alias (`gc/`) leaves the provider out of the match.
    const isReal = step.provider !== null && realProviders.has(step.provider)
    const providerOk = (p: string) => !isReal || p === step.provider
    const modelOk = (m: string) => (step.kind === 'wildcard' ? matchesPattern(step.model, m) : sameModel(step.model, m))

    const conns = connections.filter(c =>
      step.connectionIds !== null ? step.connectionIds.includes(c.id) : isReal && c.provider === step.provider,
    )
    const accounts: StepAccount[] = conns.map(c => ({
      connectionId: c.id,
      name: c.name,
      windows: quotas[c.id] ?? [],
      running: c.running,
      queued: c.queued,
    }))

    const used = usage.filter(u => providerOk(u.provider) && modelOk(u.model))
    const sum = (k: 'perMinute' | 'calls' | 'errors' | 'tokensIn' | 'tokensOut') => used.reduce((n, u) => n + u[k], 0)

    const lock = lockouts.find(
      l => providerOk(l.provider) && (l.model === '' || modelOk(l.model)) &&
        (step.connectionIds === null || l.connectionId === null || step.connectionIds.includes(l.connectionId)),
    )
    const percents = accounts.flatMap(a => a.windows.map(w => w.percent))
    const worstPercent = percents.length > 0 ? Math.max(...percents) : null
    const nvidia = isNvidia(step.provider, step.model) || used.some(u => isNvidia(u.provider, u.model))
    const perMinute = sum('perMinute')

    return {
      id: step.id,
      title: step.kind === 'wildcard' ? `${step.provider}/${step.model}` : step.label ?? step.model,
      kind: step.kind,
      provider: step.provider,
      model: step.model,
      perMinute,
      calls: sum('calls'),
      errors: sum('errors'),
      tokensIn: sum('tokensIn'),
      tokensOut: sum('tokensOut'),
      isNvidia: nvidia,
      accounts,
      locked: lock ? { reason: lock.reason, remainingMs: lock.remainingMs } : null,
      worstPercent,
      health: healthOf(lock !== undefined, worstPercent, perMinute, nvidia, worstPercent !== null),
    }
  }

  return combos
    .map(c => ({ name: c.name, isActive: c.name === activeCombo, steps: c.steps.map(viewOf) }))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive))
}

