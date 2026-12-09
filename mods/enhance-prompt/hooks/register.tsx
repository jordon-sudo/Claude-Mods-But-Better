import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { findCouncil, gatherContext } from './context'
import { protect, restore } from './protect'

/** Which model rewrites the draft, unless `/enhance model` chose another. */
const DEFAULT_MODEL = 'haiku'
/**
 * How long one rewrite may take. Free and gateway-routed models are often far
 * slower than the API, and reasoning models think before they answer.
 */
const TIMEOUT_MS = 120_000
/** Room for the answer, and for a reasoning model's thinking before it. */
const MAX_TOKENS = 4000
/** What the model answers when the draft needs no rewrite. */
const KEEP = 'KEEP'
/** Where the `/enhance` setting is kept across sessions. */
const ENABLED_KEY = 'enabled'
/**
 * Where the `/enhance model` choice is kept across sessions. Renamed when the
 * default moved to haiku, so a choice stored before then no longer applies.
 */
const MODEL_KEY = 'model-2'

const LABEL = '★ Enhance Prompt'
const BUSY_LABEL = '★ Enhancing…'

/** Red, orange, yellow, green, blue, violet: the gradient, left to right. */
const RAINBOW = [
  '#ff3b3b',
  '#ff9f1c',
  '#ffd60a',
  '#2ec4b6',
  '#3a86ff',
  '#8338ec',
] as const

/** The text the whole button turns on hover, so the label stays readable. */
const HOVER_TEXT = '#ffffff'
/** One hover group for every letter: the pointer on any fills the whole button. */
const HOVER_SCOPE = 'enhance-prompt'

const isOn = atom({ plugin: 'enhance-prompt', key: 'isOn' } as const, true)
const isBusy = atom({ plugin: 'enhance-prompt', key: 'isBusy' } as const, false)

const SYSTEM = `You rewrite prompts that a developer has typed into Claude Code, a coding agent that works in their project.

Rewrite the draft into one clearer, more specific, actionable instruction addressed to that agent, written as the user.

Rules:
- Keep the user's intent and scope exactly. Never add goals, features, files, libraries, constraints or acceptance criteria that the user did not ask for and the project context does not already establish.
- Use the project context (instruction files, skills, tools, recent conversation) only to resolve ambiguity and to follow conventions the project has already stated. Name a skill or a tool only where it plainly fits.
- Where something is genuinely ambiguous, say what the agent should check or ask about. Do not guess on the user's behalf.
- Stay concise: a short paragraph, or a few bullets. No preamble, no sign-off.
- Markers such as ⟦T1⟧ stand for the user's attachments, pasted text, links and @-mentions. Keep every marker exactly as written, once each, where it belongs. Never invent a marker that was not in the draft.

When the context has a <council_skill>, also decide whether the draft needs a second opinion from other models. It does when the user is:
- choosing between approaches, or deciding a design with real trade-offs;
- asking for a plan or a change to be checked before they trust it (a review, "is this right", "what did I miss");
- stuck: the same problem "fixed" several times and still broken, per the recent conversation;
- facing a security or data-loss risk where being wrong is expensive.
Then rewrite the draft as that skill's command, exactly as the command attribute gives it, followed by one specific, self-contained question that names what matters (the files, the options, the constraints). Example: \`/council Should the sync use a queue or poll every second, given OmniRoute's 40-calls-a-minute NIM limit?\`
Never use the council for things checked by running them (tests, builds, "does this work"), for looking something up in the project, for small edits, or for conversational replies. Never use it without a <council_skill> in the context. A draft that already starts with a slash command keeps that command; only sharpen what follows it.

If the draft is already clear and specific, or it is a conversational reply (yes, no, "continue", picking one of the options just offered), change nothing.

Output only the rewritten prompt, or ${KEEP} on its own: no preamble, no quotes, no explanation.`

/** The colour of the character at `index` of a label `length` long. */
const colorAt = (index: number, length: number): string => {
  const step = Math.floor((index * RAINBOW.length) / Math.max(1, length))

  return RAINBOW[Math.min(RAINBOW.length - 1, step)] ?? RAINBOW[0]
}

/** Reads the stored setting into the atom the band draws from. */
const loadSetting = async ($: EngineInterface) => {
  const stored = await $.store.get(ENABLED_KEY).catch(() => undefined)
  await update($, isOn, () => stored !== false)
}

/** The model `/enhance model` chose, or the default when none was chosen. */
const chosenModel = async ($: EngineInterface): Promise<string> => {
  const stored = await $.store.get(MODEL_KEY).catch(() => undefined)

  return typeof stored === 'string' && stored.trim() !== '' ? stored.trim() : DEFAULT_MODEL
}

/**
 * Reads the draft, rewrites it and puts it back in the box.
 *
 * It never submits: the rewrite lands in the prompt box for the person to read,
 * edit and send themselves.
 */
const enhanceDraft = async ($: EngineInterface) => {
  if (await read($, isBusy)) return

  const box = await $.prompt.read()
  const draft = box.text.trim()
  if (draft === '') {
    $.ui.toast('Type a draft first, then press ★ Enhance Prompt.')

    return
  }

  await update($, isBusy, () => true)
  try {
    const guarded = protect(box.text)
    const council = await findCouncil($)
    const context = await gatherContext($, council)
    const model = await chosenModel($)
    const reply = await $.model.complete({
      model,
      system: SYSTEM,
      prompt: `${context}\n\n<prompt>\n${guarded.text}\n</prompt>`,
      maxTokens: MAX_TOKENS,
      effort: 'low',
      timeoutMs: TIMEOUT_MS,
    })

    if (!reply.isAnswered) {
      $.ui.toast(
        `Could not enhance this prompt with ${model}; it was left as typed. ` +
          'Try a faster model with /enhance model <name>.',
      )

      return
    }

    const answer = reply.text.trim()
    if (answer === '' || answer === KEEP) {
      $.ui.toast('This prompt is already clear; it was left as typed.')

      return
    }

    const restored = restore(answer, guarded.tokens)
    if (restored.text.trim() === draft) {
      $.ui.toast('This prompt is already clear; it was left as typed.')

      return
    }

    // The person kept typing while the model answered: their draft wins.
    const now = await $.prompt.read()
    if (now.text !== box.text) {
      $.ui.toast('Your draft changed while it was being enhanced; it was left as typed.')

      return
    }

    const filled = await $.prompt.fill({ text: restored.text, mode: 'replace' })
    if (!filled.isFilled) {
      $.ui.toast('Could not write the enhanced prompt back; it was left as typed.')

      return
    }

    if (council !== null && restored.text.trimStart().startsWith(`${council} `) && !draft.startsWith(council)) {
      $.ui.toast(`Enhanced into a ${council} question: the council of other models checks it. Review, then send.`)
    }

    if (restored.readded > 0) {
      const what = restored.readded === 1 ? 'attachment' : 'attachments'
      $.ui.toast(`Enhanced. ${restored.readded} ${what} the rewrite dropped were added back at the end.`)
    }
  } catch {
    $.ui.toast('Could not enhance this prompt; it was left as typed.')
  } finally {
    await update($, isBusy, () => false)
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'enhance',
      description: 'Show or hide the ★ Enhance Prompt button, or choose the model it uses',
      argumentHint: '[on|off|model <name>|model default]',
    })
    await loadSetting($)

    return next(e)
  })

  on('command.run', { command: 'enhance' }, async ($, e) => {
    const asked = e.args.trim().toLowerCase()

    // `/enhance model`, `/enhance model <name>`, `/enhance model default`.
    if (asked === 'model' || asked.startsWith('model ')) {
      const wanted = e.args.trim().slice('model'.length).trim()

      if (wanted === '') {
        return { text: `★ Enhance Prompt uses ${await chosenModel($)}.` }
      }

      const value = wanted.toLowerCase() === 'default' ? '' : wanted
      await $.store.set(MODEL_KEY, value).catch(() => undefined)

      return { text: `★ Enhance Prompt now uses ${value === '' ? DEFAULT_MODEL : value}.` }
    }

    const next =
      asked === 'on' ? true : asked === 'off' ? false : !(await read($, isOn))

    await update($, isOn, () => next)
    await $.store.set(ENABLED_KEY, next).catch(() => undefined)

    return {
      text: next
        ? '★ Enhance Prompt is on. Type a draft, then press it or hit `e`.'
        : '★ Enhance Prompt is off. /enhance on brings it back.',
    }
  })

  // The footer under the prompt, where the mode labels sit. The engine's own
  // labels are kept, so the button lands after `auto` rather than over it.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    if (!(await read($, isOn))) {
      return next(e)
    }

    const busy = await read($, isBusy)
    const label = busy ? BUSY_LABEL : LABEL
    const { Box, Button, Text } = $.ui.resolve(e)
    const letters = [...label]
    const beneath = await next(e)

    return (
      // A keyed Box is the hover scope: the pointer anywhere over it lights
      // every Text beneath, so the whole button fills with the gradient.
      <Box key="enhance-prompt" gap={1}>
        {beneath}
        <Button
          key="enhance"
          label={label}
          onPress={() => {
            void enhanceDraft($)
          }}
        >
          {letters.map((letter, index) => {
            const color = colorAt(index, letters.length)

            return (
              <Text
                color={color}
                dimColor={busy}
                hover={{
                  scope: HOVER_SCOPE,
                  color: HOVER_TEXT,
                  backgroundColor: color,
                }}
              >
                {letter}
              </Text>
            )
          })}
        </Button>
      </Box>
    )
  })
}
