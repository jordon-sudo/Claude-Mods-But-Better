# Claude-Mods-But-Better
This is my repo i use for my claude mods so i can change parts of the plugin to suit my needs

Each mod lives in its own folder under `mods/`, with its manifest, its hooks and
its tests, so a folder can be installed, copied or changed on its own.

| Mod | What it does | From |
| --- | --- | --- |
| [`enhance-prompt`](mods/enhance-prompt) | A rainbow ★ Enhance Prompt button in the prompt footer that rewrites your draft into a clearer prompt. | [DubLow Claude Mods](https://github.com/DubLow-Digital/Dublow_Claude_Mods) |
| [`savvy-progress`](mods/savvy-progress) | A working row and a live agents panel in the band above the prompt, colour coded with OmniRoute's live request; the spinner says what's happening instead of random words. | [DubLow Claude Mods](https://github.com/DubLow-Digital/Dublow_Claude_Mods) |
| [`ponytail`](mods/ponytail) | Lazy senior dev mode: the simplest solution that works. DubLow's fork, with its band moved below the prompt. | [DubLow Claude Mods](https://github.com/DubLow-Digital/Dublow_Claude_Mods), forked from [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) |
| [`omniroute-meters`](mods/omniroute-meters) | Colour-coded live OmniRoute activity above the prompt: the request in flight, where it was routed, tokens, timings, calls per minute, and the routed account's quota meters. Keeps NVIDIA NIM models under 39 calls a minute. | Built here, on the meters from DubLow's `usage-rings` |
| [`llm-council`](mods/llm-council) | `/council <question>`: a council of other models (free ones, through OmniRoute) answers the same question, ranks every answer blind (Claude's own included), and a chairman writes the verdict, so Claude Code isn't just checking its own work. | Built here, after [karpathy/llm-council](https://github.com/karpathy/llm-council) |
| [`i-have-adhd`](mods/i-have-adhd) | ADHD-friendly replies: next action first, numbered steps, no filler, marked with a purple bar. | [ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd) |

## Installing one

This repository is a plugin marketplace (`.claude-plugin/marketplace.json`).
Add it once:

```bash
claude plugin marketplace add jordon-sudo/Claude-Mods-But-Better
```

Then install whichever mods you want:

```bash
claude plugin install enhance-prompt@claude-mods-but-better
claude plugin install savvy-progress@claude-mods-but-better
claude plugin install ponytail@claude-mods-but-better
claude plugin install i-have-adhd@claude-mods-but-better
claude plugin install omniroute-meters@claude-mods-but-better
claude plugin install llm-council@claude-mods-but-better
```

Restart Claude Code after installing.

## Changing one

Edit the files in its folder, then bump `version` in that mod's
`.claude-plugin/plugin.json` so `claude plugin update` picks up the change.
Before pushing, check it:

```bash
claude plugin validate mods/<mod>
claude plugin test mods/<mod>
```
