# Enhance Prompt

A Claude Code mod that puts a **★ Enhance Prompt** button in the footer under
the prompt box, beside the mode labels (`auto` and the rest).
Type a rough draft, press the button, and your draft is rewritten
into a clearer, more specific prompt — in the box, for you to read, edit and
send yourself.

It never sends anything. The rewrite lands in the prompt box and stops there.

## The button

| State | Star and text | Button |
| --- | --- | --- |
| Resting | A left-to-right rainbow across the star and the label | The surface's own plain button |
| Hover | Every letter turns white | Fills with the same rainbow, letter by letter |
| Working | Reads `★ Enhancing…`, dimmed, and ignores presses | Unchanged |

The colours are `#ff3b3b → #ff9f1c → #ffd60a → #2ec4b6 → #3a86ff → #8338ec`.
A terminal has no smooth gradient, so the gradient is per-letter: each
character of the label carries its own colour, and its own hover colour, in one
hover group — so the pointer anywhere on the button lights the whole of it.

## What the rewrite does

- **Keeps your intent.** It never adds goals, features, files, libraries,
  constraints or acceptance criteria you did not ask for.
- **Uses the project as context.** Your `CLAUDE.md` and the other instruction
  files in context, the session's skills, its tools and the last six messages —
  to resolve ambiguity and follow conventions the project already states.
- **Protects what you typed verbatim.** Images, pasted text, links and
  `@`-mentions are swapped for markers before the rewrite and swapped back
  after. Anything the rewrite drops is added back at the end and you are told.
- **Leaves good prompts alone.** An already-specific prompt, or a conversational
  reply like "yes" or "continue", comes back unchanged with a note.
- **Yields to you.** If you keep typing while it thinks, your draft wins and the
  rewrite is discarded.

## Install

At the prompt of a terminal session:

```bash
/plugin install enhance-prompt --marketplace DubLow-Digital/Dublow_Claude_Mods
```

From a shell:

```bash
claude plugin install enhance-prompt --marketplace DubLow-Digital/Dublow_Claude_Mods
```

In the desktop app, where `/plugin` does not run: click **+** next to the
prompt box, then **Plugins**, **Add marketplace** with
`DubLow-Digital/Dublow_Claude_Mods`, then **Add plugin**.

## Use

Type a draft, then click the button in the footer under the prompt box.

The button sits in the `SessionMode` site, after the engine's own mode labels,
so `auto` stays where it is and the button follows it. That site takes no
keyboard focus, so there is no hotkey: only the band above the prompt can arm
one, and the button no longer sits there. Clicks land where the terminal
reports them (the fullscreen, alternate-screen layout) and in the desktop app.

| Command | What it does |
| --- | --- |
| `/enhance` | Flips the button on or off |
| `/enhance on` | Shows it |
| `/enhance off` | Hides it |
| `/enhance model` | Shows which model the rewrite uses |
| `/enhance model <name>` | Uses that model: a tier (`haiku`, `sonnet`, `opus`) or any model ID your setup serves |
| `/enhance model default` | Goes back to `haiku` |

Both settings are kept in `$.store`, so they survive a restart.

Behind a gateway such as OmniRoute, the tiers map to whatever
`ANTHROPIC_DEFAULT_HAIKU_MODEL`, `..._SONNET_MODEL` and `..._OPUS_MODEL` name.
The default is `haiku`, the fastest tier, so point
`ANTHROPIC_DEFAULT_HAIKU_MODEL` at a quick model.

## The LLM council

With the [`llm-council`](../llm-council) mod installed, the rewrite also asks
whether your draft needs a second opinion from other models. It does when you
are:

- choosing between approaches, or deciding a design with real trade-offs;
- asking for a plan or a change to be checked before you trust it;
- stuck, with the same problem "fixed" several times;
- facing a security or data-loss risk.

Then the draft becomes `/council <one specific question>` in the box, and a
toast says so. It never sends anything: read it, edit it, and send it to
convene the council, or change it back. Anything you can check by running it
(tests, builds), small edits and replies are never sent to the council.
Without `llm-council` installed, the rewrite doesn't know the council exists.

## How it works

- `hooks/register.tsx` — the `/enhance` command, a `ui.render` hook on
  `SessionMode` that draws the button after what the engine and any mod beneath
  drew there (`next(e)` is kept in the tree), and the rewrite itself: `$.prompt.read()`,
  `$.model.complete()`, then `$.prompt.fill({ mode: 'replace' })`. It calls
  `$.prompt.submit` nowhere, which a test enforces.
- `hooks/protect.ts` — swaps attachments, links and `@`-mentions for `⟦T1⟧`
  markers and puts them back, appending any the rewrite lost.
- `hooks/context.ts` — gathers the instruction files, skills, tools and recent
  conversation, each clipped, each failure survivable, and finds the
  `llm-council` skill's command when it's installed.
- `types/index.d.ts` — the two `$.state` values the button draws from.

The rewrite runs on `haiku` (or the model `/enhance model` chose) at `low`
effort with a 120-second timeout, and costs one small model call per press.

## Developing it

```bash
claude plugin validate mods/enhance-prompt
```

```bash
claude plugin test mods/enhance-prompt
```

To run it from this folder without installing it:

```bash
claude --plugin-dir mods/enhance-prompt
```

## Credit

Inspired by [Prompt Enhancer](https://github.com/Djdhmf/prompt-enhancer) by
Djdhmf (MIT) — the idea of a button beside the prompt that rewrites your draft
in place using the project's own context. This is an independent
implementation: no code from that project was copied, and the pixel-art crab is
replaced by the ★ Enhance Prompt button.
