# OmniRoute Meters

A Claude Code mod for when Claude Code runs through
[OmniRoute](https://github.com/diegosouzapw/OmniRoute). It shows what OmniRoute
is doing in the band right above the prompt, using the meters idea from
DubLow's [`usage-rings`](https://github.com/DubLow-Digital/Dublow_Claude_Mods/tree/main/mods/usage-rings):

```
⇄ ● gemini-cli · combo fast-free · ↑9.0k ↓312 · 3.1s
gemini-cli 1D ● 90% resets in 5h 12m · REQ 14 · TOK ↑1.2M ↓40k · 12/min   Combos
```

The main bar names the **provider only**: no model, no account.

**Row one is the request.**

- `●` (Claude orange): a request OmniRoute is serving right now. Shows the
  model it went to, the provider and account it was routed to, the combo if
  one routed it, live tokens and how long it has been running. If more than
  one is running, it says `+n more`.
- `✓` (green): no request is running, so it shows the newest finished one,
  with its duration and time to first token.
- `✗` (red): the newest request failed. Shows the HTTP status and
  OmniRoute's error summary.

Every piece has its own colour:

| Piece | Colour |
| --- | --- |
| model | by family: Claude orange, GPT green, Gemini blue, open models lilac |
| provider | its own colour, the same every time (a known provider's brand colour, otherwise a fixed pick from its name, never red, amber or green) |
| account | dim |
| combo | magenta |
| `↑` tokens in / `↓` tokens out | cyan / green |
| duration | green under 10s, amber to 30s, red past that |
| `ttft` | green under 1.5s, amber to 5s, red past that |

When the band is narrow it drops pieces from the end, so the route stays
and the timings go first.

- `✗` with `nothing reached a provider`: OmniRoute refused the request
  before sending it anywhere, for example when every combo target was
  skipped because an account hit its weekly limit. Those requests never go
  into OmniRoute's call log, so the band reads the error off Claude Code's
  retry line instead, and names the account:
  `✗ 503 OmniRoute skipped every combo target · weekly 100% max-plan · retry 6/8 · nothing reached a provider`.

**Row two is the meters.** It shows **one limit**, the one that matters for
what is running:

- An **NVIDIA NIM** route shows its calls a minute (` NIM n/39 `). NIM's
  limit is a request rate (40 a minute on the free tier, as reported by
  NVIDIA's developer forums) rather than a quota window.
- Any other route shows **the routed account's fullest window**, named by
  provider, with when it resets: `grok-cli 7D ● 92% resets in 5d`. When two
  windows are equally full, the shorter period wins (1D before 7D).
- When nothing names an account, it shows each provider that's at a limit
  (85% or more), one per provider.

About Grok's `7D`: OmniRoute's Grok CLI fetcher reads xAI's billing
`creditUsagePercent` and files it as `weekly`, reset at the end of the
current billing period. Since June 2026 SuperGrok plans use one **weekly**
pool shared across Chat, Imagine, Voice and Build, so `7D` is right for them.
Legacy (Cursor-era) Grok plans reset **monthly**. OmniRoute still calls
those `weekly`, so trust the `resets in` time over the label. `BUILD` is
Grok Build's share of the same pool, not a separate limit.


- The quota windows of the account that request went to, drawn the same way
  as `usage-rings`: a title, a circle filled to the nearest quarter, and the
  exact percent. Green under 60%, amber up to 85%, red above that. Titles are
  shortened from OmniRoute's window names: `5H`, `7D`, `1D`, `MO`, `MIN`.
- When no request names an account (nothing has got through yet, or it was
  refused), any account with a window at **85% or more** is shown instead,
  with when it resets: `max-plan 7D ● 100% resets in 2d 1h`.
- `REQ`, `ERR` (shown only when there are errors) and `TOK`: totals for the
  requests since this Claude Code session started.
- **Calls a minute**, right after `TOK`: `12/min`, or ` NIM 12/39 `
  highlighted on white while an NVIDIA NIM model is in use. The digits are
  green up to 20, orange from 21 to 30, and red from 31.

## NVIDIA NIM budget: 39 calls a minute

When the session is using an NVIDIA NIM model, the mod keeps model requests
under 39 a minute. It counts as NVIDIA when OmniRoute routed the latest
request to an `nvidia` provider, or the model name has `nvidia`/`nim` in it.
Three things kick in:

1. **The model is told to use as few calls as possible.** A section is added
   to the system prompt: batch tool calls into one message, combine shell
   commands, read only what's needed, no subagents, no polling or retries.
   It is added only while NVIDIA is in use.
2. **Requests are paced.** Each NIM request is held just long enough that
   requests go out at least 1.54s apart (60s ÷ 39). At that spacing no
   60-second window can hold more than 39. When the pacer is holding a
   request, the status line says `NIM budget: pacing 1.5s`.
3. **The `nim-budget` skill** has the same rules, for you or the model to
   use directly (`/nim-budget`).

The 39 a minute is a best effort, not a hard guarantee. Claude Code gives a
hook at most 10 seconds, so a request is never held longer than about 8
seconds. If other tools are using the same NIM key and the minute is already
full, the request goes ahead after that wait instead of stalling.

## The combos pane

Press **Combos** at the end of the meters row (or `c` while the band has
focus), or run `/omni combos`. A pane opens beside the chat listing every
OmniRoute combo, with the one routing your requests first and marked
`● in use`. Every model in each combo gets a row:

```
Combos · 1 at a limit · 1 near a limit · updated now
fast-free ● in use
  ● anthropic  · 1/min · 1 calls · ↑12k ↓420
      work  5H ● 90%  7D ◔ 30%  · 1 running · 0 queued
  ● nvidia  ·  NIM 24/39  · 24 calls · ↑295k ↓10k
      nim-key  no quota data · 0 running · 2 queued
  ✗ gemini-cli  · 0/min · 0 calls · ↑0 ↓0
      locked out: rate_limit, 2m 00s left
  ○ → backup
```

- **The dot shows how close the model is to a limit:** green means fine,
  amber means a quota window is at 60% or more (or 21+ NIM calls a minute),
  red means 85% or more (or 31+ NIM calls a minute), `✗` means OmniRoute has
  locked the model out, and grey `○` means OmniRoute has no limit data for it.
- **Refresh limits** (`r`): tells OmniRoute to fetch every provider's
  limits again, the same as the Refresh button on its Provider Limits page.
  If an account says 100% but you know it isn't, try this first. The quota
  comes from the provider, not from your requests through OmniRoute, so an
  account that has never been used through OmniRoute can still read 100%:
  the limit may have been used up elsewhere, or the cached figure may be
  stale.
- **Usage:** calls in the last minute (the NIM counter on white for NVIDIA
  models), calls this session, tokens in and out, and errors.
- **Limits:** one line per account the model can use, with its quota windows
  as meters plus what OmniRoute is running and queueing on it right now. A
  lockout shows its reason and how long it has left.
- Rows lead with the **provider**. When one combo has two models on the same
  provider, a dim model hint follows so the rows can be told apart.
- A nested combo shows as `→ name`, and its own models are listed under that
  combo.

The pane re-reads every 5 seconds while it's open and stops when you close
it. It reads `GET /api/combos` and `GET /api/rate-limits` (for accounts,
running/queued counts and lockouts), on top of the two endpoints below.

A combo step is matched to call-log rows by model name. When the step's
provider prefix is an alias rather than a real provider id (e.g. `gc/`),
the provider is left out of the match.

## Why a combo skipped a target

When a combo passes over a target, a row under the request says why:

```
⇄ ✗ grok-cli · combo coder · 402 out of credits
↳ coder: grok-cli ✗ failed · nvidia ⊘ model locked out · cloudflare … not reached
```

OmniRoute puts an `X-OmniRoute-Combo-Trace` header on every combo reply. The
mod reads that header (only the header: the reply still streams to Claude
Code untouched) and then fetches `/api/usage/combo-trace/<id>`, which lists
each target in order:

- **✗ failed / ✓**: OmniRoute sent the request to that target.
- **⊘ reason**: skipped before sending, for example `model locked out`,
  `cooling down until 14:05`, `no usable key`, `model not in catalog`,
  `context too small` or `circuit open after failures`. A skipped target
  never appears in the call logs, so this row is the only place you see it.
- **… not reached**: OmniRoute stopped before it got to this target.

The row only appears when some target was passed over, and only while the
band has room for three rows. OmniRoute keeps traces in memory for 30
minutes. Reading them needs the same manage-scope key as the rest of the mod.

## How fast it updates

It reads OmniRoute's own dashboard API, which is the same data the
OmniRoute logs page shows:

| Endpoint | What it gives the band |
| --- | --- |
| `GET /api/usage/call-logs` | Requests in flight (with live token counts), recent finished requests |
| `GET /api/usage/provider-limits` | Each connection's quota windows (read every 20s at most, since OmniRoute caches them) |

It reads right away whenever something means a request just started or
ended: the turn starts, a tool runs, an API response arrives
(`session.measure`), or the turn ends. While a turn is running it also reads
once a second. Between turns it drops to once every 15 seconds.
All requests go to your own OmniRoute and nowhere else.

## Setup

The band finds OmniRoute on its own when Claude Code is already pointed at
it (`ANTHROPIC_BASE_URL=http://localhost:20128/v1`, which
`omniroute setup-claude-code` sets). Otherwise it tries
`http://localhost:20128`, and if nothing answers there it shows nothing.

Settings, in `/config` → omniroute-meters:

| Option | When you need it |
| --- | --- |
| OmniRoute URL | Only if OmniRoute is somewhere other than `ANTHROPIC_BASE_URL` or `localhost:20128` |
| OmniRoute API key | Only if dashboard login is on and the band says `wants a manage-scope API key`. If you leave it empty, the band reuses the key Claude Code already sends to OmniRoute, and only when the URL is that same gateway |
| Only this API key | If other tools share the gateway, enter the name of Claude Code's OmniRoute API key here so only its requests show |

| Command | What it does |
| --- | --- |
| `/omni` | Hides the band, or shows it again |
| `/omni combos` | Opens the combos pane |

## Install

```bash
claude plugin marketplace add jordon-sudo/Claude-Mods-But-Better
```

```bash
claude plugin install omniroute-meters@claude-mods-but-better
```

## Files

- `hooks/register.tsx`: the poller, the hooks that trigger reads, and the band itself.
- `hooks/omniroute.ts`: pure parsing of OmniRoute's call-log and provider-limits JSON.
- `hooks/gateway.ts`: finding OmniRoute (URL, key) and reading it.
- `hooks/palette.ts`: the colour coding and the coloured pieces of a request's line.
- `hooks/nim.ts`: the NIM pacer and the system-prompt guidance.
- `hooks/alerts.ts`: reads OmniRoute's refusals off the spinner, and finds accounts at a limit.
- `hooks/combos.ts`: reads combos, accounts, lockouts and per-model usage into the pane's rows.
- `hooks/trace.ts`: reads OmniRoute's combo decision trace into the "why" row.
- `skills/nim-budget/SKILL.md`: the same rules as a skill.

`omniroute.ts`, `gateway.ts` and `palette.ts` are kept identical in
[`savvy-progress`](../savvy-progress), so both mods show the same request
the same way. Change them in both places, or copy them across.
- `hooks/meter.ts`: the quarter-circle glyphs, from `usage-rings`.
- `types/index.d.ts`: the snapshot the band draws from.

## Limits

- `REQ` and `TOK` are counted from the newest 200 call-log rows, so a very
  long session can show less than the true total.
- Without the API-key filter, anything else using the same OmniRoute during
  the session is counted too.
- A quota meter only appears for providers where OmniRoute can fetch limits.
  Other providers show only `REQ`/`TOK`.

## Developing it

```bash
claude plugin validate mods/omniroute-meters
```

```bash
claude plugin test mods/omniroute-meters
```

```bash
claude --plugin-dir mods/omniroute-meters
```
