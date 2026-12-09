/**
 * Purple for ADHD mode: every reply Claude writes while the mode is on gets a
 * purple bar down its left edge, so it stands apart from ordinary output.
 *
 * The mode is on when:
 * - the always-on flag file exists (`~/.claude/.i-have-adhd-always`, or under
 *   `CLAUDE_CONFIG_DIR`), checked as the session starts; or
 * - the person runs `/i-have-adhd`.
 * It goes off when the person says "stop adhd mode" or "normal mode", as the
 * skill itself does, and a /clear starts over from the flag file.
 *
 * Each reply keeps the mode it was first drawn in, so replies from before the
 * mode was turned on, or after it was turned off, stay as they were.
 */
import type { EngineInterface, Register } from 'claude-code'

/** The bar's colour: a purple that reads on dark and light terminals alike. */
export const PURPLE = '#a855f7'

/** "stop adhd mode", "normal mode": the skill's own off switches. */
export const OFF = /\b(stop adhd mode|normal mode)\b/i

/** Whether a slash command is this skill's, however the engine names it. */
export const isAdhdCommand = (name: string): boolean => /(^|:)i-have-adhd$/i.test(name)

let isOn = false
/** The mode each reply was first drawn in, by its id; oldest dropped past the cap. */
const drawnIn = new Map<string, boolean>()
const CAP = 2000

/** Whether the person opted in to always-on, as the skill's SessionStart hook checks. */
const alwaysOn = async ($: EngineInterface): Promise<boolean> => {
  const configured = await $.env.get('CLAUDE_CONFIG_DIR')
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  const dir = configured ?? (home !== undefined ? `${home}/.claude` : undefined)
  if (dir === undefined) return false

  return $.fs.exists(`${dir}/.i-have-adhd-always`).catch(() => false)
}

/** The mode a reply is drawn in: the one it was first drawn in. */
const modeOf = (id: string): boolean => {
  const kept = drawnIn.get(id)
  if (kept !== undefined) return kept
  drawnIn.set(id, isOn)
  if (drawnIn.size > CAP) {
    const oldest = drawnIn.keys().next().value
    if (oldest !== undefined) drawnIn.delete(oldest)
  }

  return isOn
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    isOn = await alwaysOn($).catch(() => false)

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command !== undefined && isAdhdCommand(e.command.name)) isOn = true
    else if (e.command === undefined && OFF.test(e.text)) isOn = false

    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (!modeOf(e.requestId)) return next(e)

    const { Box } = $.ui.resolve(e)
    const reply = await next(e)

    return (
      <Box flexDirection="row" alignItems="stretch">
        <Box width={1} flexShrink={0} backgroundColor={PURPLE} />
        <Box width={1} flexShrink={0} />
        <Box flexDirection="column" flexGrow={1}>
          {reply}
        </Box>
      </Box>
    )
  })
}
