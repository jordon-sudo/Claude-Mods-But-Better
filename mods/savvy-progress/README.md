# Savvy Progress

A Claude Code mod that puts a working row and a live agents panel in the band
directly above the prompt, so the state of the session is in front of you while
you type instead of behind a command.

It draws, in that order:

- **A working row,** only while a turn is running: how long the turn has been
  going and how many tool calls it has made so far.
- **One row per live agent:** a coloured dot for its status (running, waiting,
  pending), its name, its latest progress summary flattened to one line, how
  long it has been going, and the tokens it has used. Up to six rows, then
  `+n more`. Background agents keep their rows after the turn that spawned
  them ends.

With nothing running the band draws nothing and yields its slot back to the
engine. For a standing read of the context window, see
[`usage-rings`](../usage-rings).

## Install

At the prompt of a terminal session:

```bash
/plugin install savvy-progress --marketplace DubLow-Digital/Dublow_Claude_Mods
```

From a shell:

```bash
claude plugin install savvy-progress --marketplace DubLow-Digital/Dublow_Claude_Mods
```

In the desktop app, where `/plugin` does not run: click **+** next to the
prompt box, then **Plugins**, **Add marketplace** with
`DubLow-Digital/Dublow_Claude_Mods`, then **Add plugin**.

Answer `y` to add the marketplace, then pick a scope (user scope loads it in
every session you start afterwards).

## Use

Nothing to configure. One command:

| Command  | What it does                        |
| -------- | ----------------------------------- |
| `/savvy` | Hides the band, or shows it again.  |

The engine's own `[-]` beside the band collapses it too (`ctrl+x ctrl+a` on the
terminal), and the band yields on its own while a survey holds that slot.

## How it works

`hooks/register.tsx` is the whole mod.

- A sampler reads `$.agent.list()` and writes one snapshot to `$.state`; a
  `ui.render` hook on `AbovePrompt` draws from it.
  Reading state while drawing subscribes the drawing, so each write redraws the
  band and nothing calls `$.ui.invalidate`.
- The sampler runs on a `$.clock.every` ticker of one second, started at
  `turn.start` and at `agent.spawn`, and stopped once the turn is over and no
  agent is live. Between turns it costs nothing.
- `turn.start`, `tool.call`, `turn.complete` and `turn.abort` keep the turn's
  own elapsed time and tool count, which no engine call reports.

It reads; it changes nothing. No tool call is blocked or rewritten, no prompt
is touched, and nothing leaves the machine.

## Developing it

```bash
claude plugin validate mods/savvy-progress
```

```bash
claude plugin test mods/savvy-progress
```

The tests in `tests/band.test.tsx` mount the band on all four surfaces
(terminal, desktop, vscode, mobile) with a stubbed engine beneath.

To run it from this folder without installing it:

```bash
claude --plugin-dir mods/savvy-progress
```
