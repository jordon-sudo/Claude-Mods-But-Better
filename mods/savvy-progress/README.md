# Savvy Progress

A Claude Code mod that puts a working row and a live agents panel in the band
directly above the prompt, so the state of the session is in front of you while
you type instead of behind a command.

It draws, in that order:

- **A working row,** only while a turn is running: how long the turn has been
  going (green under a minute, amber to three, red past that) and how many
  tool calls it has made so far. When Claude Code runs through
  [OmniRoute](https://github.com/diegosouzapw/OmniRoute), the request in
  flight follows on the same row, colour coded the same way
  [`omniroute-meters`](../omniroute-meters) draws it:
  `● Working 12s · 3 tool calls · claude-sonnet-4-5 → anthropic/work · ↑12k ↓40 · 3.0s`.
- **One row per live agent:** a coloured dot for its status (running, waiting,
  pending), its name, its latest progress summary flattened to one line, how
  long it has been going, and the tokens it has used. Up to six rows, then
  `+n more`. Background agents keep their rows after the turn that spawned
  them ends.

It also replaces the random words Claude Code shows while working:

- **The spinner** (`Sauteing…`) says what is actually happening: the request
  OmniRoute is serving (`claude-sonnet-4-5 → anthropic…`), or, without
  OmniRoute, `Requesting`, `Thinking`, `Responding`, `Writing tool call` or
  `Running Bash` (the tool that was called). On the desktop app, which already
  names the step (`Creating notes.md`), that name is kept.
- **The closing line** (`Baked for 3s`) reads `Worked for 3s`.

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

Nothing to configure. OmniRoute is found the same way as in `omniroute-meters`
(from `ANTHROPIC_BASE_URL`, else `localhost:20128`, and nothing is shown if it
isn't there). `/config` → savvy-progress has **Show OmniRoute** to turn that
part off, plus the same URL, API key and key-filter options. One command:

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

- With OmniRoute on, each sample also reads OmniRoute's
  `/api/usage/call-logs`, and `session.measure` (raised after each API
  response) reads it again right away. `hooks/omniroute.ts`,
  `hooks/gateway.ts` and `hooks/palette.ts` are identical copies of the files in
  `omniroute-meters`.
- `ui.render` hooks on `Spinner` and `TurnDuration` rewrite only their `word`.
  The engine still draws the elapsed time and token count.

It changes nothing about your work: no tool call is blocked or rewritten and
no prompt is touched. The only requests it makes go to your own OmniRoute.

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
