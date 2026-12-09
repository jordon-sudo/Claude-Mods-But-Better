/**
 * What the rewrite is allowed to know: the project's instruction files, its
 * skills, its tools and the last few turns. Read fresh on each press, since
 * any of them may have changed since the session started.
 */
import type { EngineInterface } from 'claude-code'

/** A single instruction file is clipped to this many characters. */
const MAX_FILE_CHARS = 8000
/** All of them together are clipped to this many. */
const MAX_MEMORY_CHARS = 24000
/** How many of the newest messages are quoted. */
const RECENT_MESSAGES = 6
/** Each of those is clipped to this many characters. */
const MAX_MESSAGE_CHARS = 800
/** A built-in tool's line is clipped to this many. */
const MAX_TOOL_CHARS = 160
/** At most this many MCP tool names are listed. */
const MAX_MCP_TOOLS = 200

const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}…` : text

/** A tool's first sentence, which is what says whether it fits the draft. */
const firstSentence = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  const stop = flat.indexOf('. ')

  return clip(stop === -1 ? flat : flat.slice(0, stop + 1), MAX_TOOL_CHARS)
}

const escape = (text: string): string => text.replace(/]]>/g, ']]&gt;')

/** The project's CLAUDE.md and the other instruction files in the context. */
async function memory($: EngineInterface, paths: readonly string[]): Promise<string> {
  const parts: string[] = []
  let spent = 0

  for (const path of paths) {
    if (spent >= MAX_MEMORY_CHARS) break
    const body = await $.fs.read(path).catch(() => undefined)
    if (body === undefined || body.trim() === '') continue
    const room = Math.min(MAX_FILE_CHARS, MAX_MEMORY_CHARS - spent)
    const text = clip(body.trim(), room)
    spent += text.length
    parts.push(`<instructions path="${escape(path)}">\n${escape(text)}\n</instructions>`)
  }

  return parts.join('\n')
}

/**
 * Builds the context block the rewrite is given, as far as each piece can be
 * read. A piece the engine refuses is left out rather than failing the press.
 */
export async function gatherContext($: EngineInterface): Promise<string> {
  const parts: string[] = []

  const cwd = await $.session.cwd().catch(() => '')
  if (cwd !== '') parts.push(`<cwd>${escape(cwd)}</cwd>`)

  const usage = await $.session
    .usage({ breakdown: 'summary' })
    .catch(() => undefined)
  const breakdown = usage?.context.breakdown

  if (breakdown !== undefined) {
    const files = await memory($, breakdown.memoryFiles.map(one => one.path))
    if (files !== '') parts.push(files)

    const skills = breakdown.skills?.skillFrontmatter ?? []
    if (skills.length > 0) {
      parts.push(`<skills>\n${skills.map(one => escape(one.name)).join('\n')}\n</skills>`)
    }
  }

  const tools = await $.tool.list().catch(() => [])
  if (tools.length > 0) {
    const built = tools
      .filter(one => !one.mcp)
      .map(one => `${one.name}: ${escape(firstSentence(one.description))}`)
    const mcp = tools
      .filter(one => one.mcp)
      .slice(0, MAX_MCP_TOOLS)
      .map(one => one.name)
    parts.push(`<tools>\n${[...built, ...mcp].join('\n')}\n</tools>`)
  }

  const messages = await $.session.messages({ last: RECENT_MESSAGES }).catch(() => [])
  const recent = Array.isArray(messages) ? messages : []
  const said = recent
    .filter(one => one.text.trim() !== '')
    .map(one => `<${one.role}>\n${escape(clip(one.text.trim(), MAX_MESSAGE_CHARS))}\n</${one.role}>`)
  if (said.length > 0) {
    parts.push(`<recent_conversation>\n${said.join('\n')}\n</recent_conversation>`)
  }

  return parts.join('\n\n')
}
