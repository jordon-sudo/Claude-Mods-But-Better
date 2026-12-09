/**
 * The council, after Andrej Karpathy's llm-council, as pure functions:
 *
 * 1. First opinions: each member answers the question on its own.
 * 2. Peer review: each member reads every answer, labelled `Response A`,
 *    `Response B`… with no model names, critiques them and ends with a
 *    `FINAL RANKING:` list. Claude Code's own proposal, when it gives one, is
 *    just another anonymous response here, so it is ranked blind.
 * 3. The chairman reads the answers and the reviews, still anonymous, and
 *    writes the council's final answer.
 *
 * Nothing here calls the network: register.tsx does, through OmniRoute.
 */

/** One answer the council reviews, and who wrote it (never shown to the council). */
export type Entry = { label: string; author: string; text: string; isProposal: boolean }

/** One member's review: its text and the labels in the order it ranked them. */
export type Review = { member: string; text: string; ranking: string[] }

/** A response's place across every review: its mean rank and how many ranked it. */
export type Standing = { label: string; author: string; isProposal: boolean; meanRank: number; votes: number }

/** The model id of the proposal's author, as reports name it. */
export const PROPOSAL_AUTHOR = 'Claude Code (the proposal)'

/** Long inputs are cut so a dozen models can read them; members cannot see the project. */
export const MAX_CONTEXT_CHARS = 24_000
export const MAX_ANSWER_CHARS = 8_000

export const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}\n[… cut at ${max} characters]`

/** `Response A`, `Response B`, … `Response Z`, then `Response AA`. */
export const labelAt = (i: number): string => {
  let n = i
  let s = ''
  do {
    s = String.fromCharCode(65 + (n % 26)) + s
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return `Response ${s}`
}

/** A seeded shuffle, so a test can fix the order and the proposal's slot isn't always last. */
export const shuffle = <T>(items: readonly T[], seed: number): T[] => {
  const out = [...items]
  let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 16807) % 2147483647
    const j = s % (i + 1)
    ;[out[i], out[j]] = [out[j] as T, out[i] as T]
  }
  return out
}

/** Labels the answers in a shuffled order. */
export const anonymize = (
  answers: readonly { author: string; text: string; isProposal: boolean }[],
  seed: number,
): Entry[] => shuffle(answers, seed).map((a, i) => ({ ...a, label: labelAt(i) }))

/** Reasoning models wrap their thinking in `<think>`; the council reads the answer. */
export const stripThinking = (text: string): string => text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()

const contextBlock = (context: string): string =>
  context.trim() === '' ? '' : `\n\nContext from the developer's project (you cannot see anything else):\n<context>\n${clip(context, MAX_CONTEXT_CHARS)}\n</context>`

export const FIRST_SYSTEM =
  'You are one member of a council of independent AI models advising a software developer. ' +
  'Answer the question on your own merits. Be specific and concrete. If the question rests on a wrong assumption, say so. ' +
  'Say plainly where you are unsure. Do not pad.'

/** Stage 1: what each member is asked. */
export const firstPrompt = (question: string, context: string): string =>
  `Question:\n${question.trim()}${contextBlock(context)}`

export const REVIEW_SYSTEM =
  'You are reviewing answers from several anonymous AI models to the same question. ' +
  'Judge them on correctness first, then on whether they would actually work in the project described, then on clarity. ' +
  'Point out concrete errors, risks and missing cases. Do not favour an answer for sounding confident or for its length.'

/** Stage 2: each member reviews and ranks every anonymous answer. */
export const reviewPrompt = (question: string, context: string, entries: readonly Entry[]): string => {
  const answers = entries.map(e => `${e.label}:\n${clip(e.text, MAX_ANSWER_CHARS)}`).join('\n\n')
  const example = entries.map((e, i) => `${i + 1}. ${e.label}`).join('\n')
  return (
    `Question:\n${question.trim()}${contextBlock(context)}\n\n` +
    `Here are the answers, in no particular order:\n\n${answers}\n\n` +
    'First critique each response briefly: what it gets right, what it gets wrong or misses.\n\n' +
    'Then, at the very end, give your ranking, best first, in exactly this form and nothing after it:\n' +
    `FINAL RANKING:\n${example}`
  )
}

/** The labels a review ranked, best first: its `FINAL RANKING:` block, else every label in order. */
export const parseRanking = (text: string, labels: readonly string[]): string[] => {
  const at = text.lastIndexOf('FINAL RANKING:')
  const tail = at >= 0 ? text.slice(at) : text
  const found: string[] = []
  const re = /Response\s+([A-Z]{1,2})\b/g
  for (let m = re.exec(tail); m !== null; m = re.exec(tail)) {
    const label = `Response ${m[1]}`
    if (labels.includes(label) && !found.includes(label)) found.push(label)
  }
  return found
}

/** Every response's mean rank across the reviews, best first. Unranked responses go last. */
export const standings = (entries: readonly Entry[], reviews: readonly Review[]): Standing[] =>
  entries
    .map(e => {
      const ranks = reviews.map(r => r.ranking.indexOf(e.label)).filter(i => i >= 0).map(i => i + 1)
      return {
        label: e.label,
        author: e.author,
        isProposal: e.isProposal,
        meanRank: ranks.length > 0 ? ranks.reduce((a, b) => a + b, 0) / ranks.length : Infinity,
        votes: ranks.length,
      }
    })
    .sort((a, b) => a.meanRank - b.meanRank)

export const CHAIR_SYSTEM =
  'You chair a council of AI models advising a software developer. Write the council\'s final answer from the answers and reviews below. ' +
  'Where the council agrees, say so briefly. Where it disagrees, or a reviewer found a real error, say what and who is right, by response label. ' +
  'Never side with an answer only because others did. Be direct and concrete.'

/** Stage 3: the chairman's brief. */
export const chairPrompt = (
  question: string,
  context: string,
  entries: readonly Entry[],
  reviews: readonly Review[],
  ranked: readonly Standing[],
): string => {
  const answers = entries.map(e => `${e.label}:\n${clip(e.text, MAX_ANSWER_CHARS)}`).join('\n\n')
  const notes = reviews.map((r, i) => `Review ${i + 1}:\n${clip(r.text, MAX_ANSWER_CHARS)}`).join('\n\n')
  const order = ranked
    .filter(s => s.votes > 0)
    .map(s => `${s.label} (mean rank ${s.meanRank.toFixed(1)})`)
    .join(', ')
  return (
    `Question:\n${question.trim()}${contextBlock(context)}\n\n` +
    `Answers:\n\n${answers}\n\nPeer reviews:\n\n${notes}\n\n` +
    (order ? `Combined ranking: ${order}\n\n` : '') +
    'Write the final answer in this form:\n' +
    'VERDICT: one or two sentences: the answer, and whether the top-ranked approach is sound.\n' +
    'ISSUES: the concrete problems reviewers raised that still stand, by response label, most serious first. "None" if none.\n' +
    'ANSWER: the best answer, combining what is right from each.'
  )
}

/** Whether a model id is Claude's own family, which can't check Claude independently. */
export const isClaude = (model: string): boolean => /(^|[/:_-])(claude|anthropic)\b|\b(opus|sonnet|haiku)\b/i.test(model)

/** `a, b ,c` or one per line → `['a','b','c']`, duplicates dropped. */
export const parseList = (text: string): string[] => [
  ...new Set(
    text
      .split(/[,\n]/)
      .map(s => s.trim())
      .filter(s => s !== ''),
  ),
]

const ordinal = (n: number): string => {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`
}

/** What the run hands back to Claude Code: the verdict first, then how its proposal fared. */
export const report = (args: {
  members: readonly string[]
  chairman: string
  failed: readonly { model: string; error: string }[]
  entries: readonly Entry[]
  ranked: readonly Standing[]
  verdict: string | null
}): string => {
  const { members, chairman, failed, entries, ranked, verdict } = args
  const lines: string[] = []
  lines.push(`LLM council via OmniRoute: ${members.join(', ')}; chairman ${chairman}.`)
  if (failed.length > 0) lines.push(`Did not answer: ${failed.map(f => `${f.model} (${f.error})`).join('; ')}.`)

  const proposal = ranked.findIndex(s => s.isProposal)
  if (proposal >= 0) {
    const s = ranked[proposal] as Standing
    lines.push(
      s.votes === 0
        ? 'Your proposal: no reviewer ranked it.'
        : `Your proposal (${s.label}) ranked ${ordinal(proposal + 1)} of ${ranked.length}, mean rank ${s.meanRank.toFixed(1)}, reviewed blind.`,
    )
  }
  lines.push('')
  lines.push('Ranking (best first, by mean rank across reviewers):')
  ranked.forEach((s, i) =>
    lines.push(`${i + 1}. ${s.label}: ${s.author}${s.votes > 0 ? ` (${s.meanRank.toFixed(1)})` : ' (unranked)'}`),
  )
  lines.push('')
  lines.push("Chairman's synthesis:")
  lines.push(verdict ?? '(the chairman did not answer; read the responses below)')
  lines.push('')
  lines.push('Responses:')
  for (const e of entries) lines.push(`\n${e.label} (${e.author}):\n${clip(e.text, 3000)}`)
  lines.push('')
  lines.push(
    'Tell the user what the council concluded, including any disagreement with your proposal. ' +
      'Check each issue the council raised before you dismiss it; your own agreement with yourself is not evidence.',
  )
  return lines.join('\n')
}

type Json = Record<string, unknown>
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

/**
 * The model ids a combo routes to, in its order, from `GET /api/combos`:
 * `provider/model` strings and model steps. Nested combos and wildcards are
 * left out: a council needs named models. Null when there is no such combo.
 */
export const comboModels = (body: unknown, name: string): string[] | null => {
  const list = isRecord(body) && Array.isArray(body.combos) ? body.combos : Array.isArray(body) ? body : []
  const combo = list.find(c => isRecord(c) && str(c.name)?.toLowerCase() === name.toLowerCase())
  if (!isRecord(combo) || !Array.isArray(combo.models)) return null
  const out: string[] = []
  for (const step of combo.models) {
    if (typeof step === 'string') {
      if (step.includes('/')) out.push(step.trim())
      continue
    }
    if (!isRecord(step) || (step.kind !== undefined && step.kind !== 'model')) continue
    const model = str(step.model)
    if (model === null) continue
    const provider = str(step.providerId)
    out.push(provider !== null && !model.startsWith(`${provider}/`) ? `${provider}/${model}` : model)
  }
  return [...new Set(out)]
}

/** One entry of OmniRoute's free-model catalog (`GET /api/free-models`). */
export type FreeModel = { provider: string; modelId: string; freeType: string; monthlyTokens: number; tos: string }

export const readFreeModels = (body: unknown): FreeModel[] =>
  (isRecord(body) && Array.isArray(body.models) ? body.models : [])
    .filter(isRecord)
    .map(m => ({
      provider: str(m.provider) ?? '',
      modelId: str(m.modelId) ?? '',
      freeType: str(m.freeType) ?? '',
      monthlyTokens: typeof m.monthlyTokens === 'number' ? m.monthlyTokens : 0,
      tos: str(m.tos) ?? '',
    }))
    .filter(m => m.provider !== '' && m.modelId !== '')

/** The most different providers a free council takes. */
export const FREE_SEATS = 5

/** A free model's allowance: an uncapped one beats any capped one. */
const allowance = (m: FreeModel): number => (m.freeType === 'recurring-uncapped' ? Infinity : m.monthlyTokens)

/** Cut-down variants rank after the full model when allowances tie. */
const isSmall = (id: string): boolean => /(^|[-_/.])(lite|mini|nano|tiny)\b/i.test(id)

/**
 * A free council: for each provider you have connected, its free model that
 * renews (daily, monthly or uncapped, never one-time credits or discontinued)
 * with the largest allowance, a full model over a lite one, one per provider
 * so the members differ, Claude left out. The biggest allowances first: the
 * first one is the chairman.
 */
export const pickFreeModels = (catalog: readonly FreeModel[], connected: readonly string[]): string[] => {
  const have = new Set(connected.map(p => p.toLowerCase()))
  const better = (a: FreeModel, b: FreeModel) =>
    allowance(a) !== allowance(b) ? allowance(a) > allowance(b) : isSmall(b.modelId) && !isSmall(a.modelId)
  const best = new Map<string, FreeModel>()
  for (const m of catalog) {
    if (!have.has(m.provider.toLowerCase())) continue
    if (!m.freeType.startsWith('recurring')) continue
    const id = `${m.provider}/${m.modelId}`
    if (isClaude(id)) continue
    const held = best.get(m.provider)
    if (held === undefined || better(m, held)) best.set(m.provider, m)
  }
  return [...best.values()]
    .sort((a, b) => (allowance(b) === allowance(a) ? 0 : allowance(b) > allowance(a) ? 1 : -1))
    .slice(0, FREE_SEATS)
    .map(m => `${m.provider}/${m.modelId}`)
}
