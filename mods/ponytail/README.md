# Ponytail (DubLow fork)

A fork of [**Ponytail**](https://github.com/DietrichGebert/ponytail) by Dietrich
Gebert, MIT licensed, with one change: **the band moved out from above the
prompt and into the footer below it, collapsed behind a single button.**

Forked from upstream `v5.3.3`, commit `ebd8654`, 2026-11-22.
Upstream's own README is kept here as [`UPSTREAM-README.md`](UPSTREAM-README.md).

## What changed

Everything about how Ponytail thinks — the laziness ladder, the skills, the
commands, the ledger, the metrics it counts — is upstream's and untouched. One
file differs from upstream: `hooks/band/register.tsx`.

| Upstream | Here |
| --- | --- |
| A band above the prompt, always open | One `● Ponytail` button in the footer below the prompt, beside `auto` and the other mode labels |
| Level, Review, Audit, Board, Copy, Details on that band | Behind the button: press it and they open inline |
| Band collapsed/expanded with the `Details` button | Same toggle, plus `/ponytail-menu` |

The dot on the button carries the level: grey when Ponytail is `off`, lit
otherwise.

## Read this before you rely on the buttons

A Button below the prompt is pressed by **mouse click only, and only where the
terminal reports clicks** — the fullscreen (alternate-screen) layout. Keyboard
presses need the site to take focus, and only the band above the prompt and a
Pane can. So on a plain main-screen terminal the menu is visible but not
clickable.

That is why this fork adds **`/ponytail-menu`** — it opens and closes the menu
from the keyboard. Every action behind the menu already has its own command, and
those are unaffected:

| Button | Command |
| --- | --- |
| Review | `/ponytail:ponytail-review` |
| Audit | `/ponytail:ponytail-audit` |
| Level | `/ponytail:ponytail <off\|lite\|full\|ultra>` |

If you want the buttons actually pressable, upstream's placement above the
prompt is the one that works everywhere.

## What the footer cannot show

Upstream's expanded band draws a column of metric cards (cost, tokens, agent
time, reuse, callers, tests), and an SVG of them on the desktop. The footer is
one row, so the open menu carries those figures inline as short text instead:
spend, last turn, agent time, reuse, open callers, tests. The board (`Board`,
`/ponytail-gain`) still has the full picture.

## Telemetry, as upstream ships it

Worth knowing before you install this on a team:

- `ledger` (**on** by default) writes each task's row — cost, turns, agent time,
  tokens, reuse, tests — to `~/.config/ponytail/band/<project>.csv`.
- `webhookUrl` (**empty** by default) will POST that row as JSON to an address
  you set. Nothing leaves the machine until you set one. It requires `https`
  (or `http` on localhost), and `webhookToken` goes to the system keychain.
- `sendNames` (**on** by default) includes the task's name in that POST — which
  is the session's sidebar name, or **your first prompt**. Turn it off, or leave
  `webhookUrl` empty, if that matters.

## What was left out of the fork

Upstream's repo also carries benchmarks, its own test suite, 11 MB of README
images, build scripts, and plugin manifests for Codex, Cursor, Grok, Kimi,
Qoder, OpenClaw and others. None of it is needed to run the plugin in Claude
Code, so none of it is vendored here. What is here: the manifest, the hooks, the
commands and the skills.

## Developing it

```bash
claude plugin validate mods/ponytail
```

```bash
claude plugin test mods/ponytail
```

`tests/menu.test.tsx` is this fork's own, covering the move: collapsed the
footer draws one button, open it draws the rest, and nothing is drawn above the
prompt. Two TypeScript warnings in `hooks/band/metrics.ts` come from upstream
and are present in an unmodified checkout too.

## Licence

MIT, Copyright (c) 2026 Dietrich Gebert. See [`LICENSE`](LICENSE), which is
upstream's, unchanged.
