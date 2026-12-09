# LLM Council

A second opinion that isn't Claude. Claude Code asks a council of **other
models, through your OmniRoute only**. Each one answers the same question,
then every one of them ranks all the answers **blind**, Claude's own proposal
included. A chairman model then writes the verdict.

It follows Andrej Karpathy's [llm-council](https://github.com/karpathy/llm-council):

1. **First opinions.** Each member answers the question on its own.
2. **Blind peer review.** Each member reads every answer, labelled
   `Response A`, `Response B` and so on, with no model names. It critiques them
   and ends with a `FINAL RANKING:`. Claude's proposal is just another
   anonymous response here, so nobody knows which answer is Claude's.
3. **Chairman.** One model reads the answers and the reviews, still anonymous,
   and writes `VERDICT`, `ISSUES` and `ANSWER`.

It runs only when you type `/council <question>`. Claude never convenes it on
its own.

Claude gets back the verdict, the combined ranking, **where its own proposal
placed**, and every answer. It is told to report disagreement to you and to
check each issue before dismissing it.

## Set it up

1. Install it and restart Claude Code.
2. Build a council from your free models:

   ```
   /council-setup free-combo
   ```

   It reads OmniRoute's own free-model catalog and your connected providers,
   then picks **one free model per provider**. It only takes models whose free
   allowance renews (uncapped, daily or monthly), skipping one-time credits and
   discontinued models. The biggest allowance comes first and chairs. It shows
   the plan and changes nothing yet.
3. Save it:

   ```
   /council-setup free-combo create
   ```

   This creates the combo `council-free` in OmniRoute (round-robin, so calls
   to the combo itself spread across its models) and sets it as the council
   combo. Edit that combo in OmniRoute's dashboard whenever you like: the
   council reads its models at every meeting.

Building and reading combos uses OmniRoute's management API, so it needs a
manage-scope key. The mod reuses the key Claude Code sends to OmniRoute; if
that one isn't manage-scope, set one in `/config` → `llm-council`.

You can use any combo instead: `/council-setup combo <name>`, or the
**Council combo** setting in `/config` → `llm-council`. Each model in the
combo gets one seat, and its first model chairs (`/council-setup chair
<model>` picks another). If the combo's model list can't be read, three seats
each call the combo by name, OmniRoute picks the model, and each answer is
named by the model that served it. With no combo set, `/council-setup members
<a>, <b>, …` lists models directly.

## Using it: only when you ask

```
/council <question>
```

`/council` is a skill that only you can run: Claude can't invoke it. The
council tool is always listed, but it refuses to run except once in the turn
`/council` starts. Claude reads the
code it needs, writes its own answer, calls the council once, and reports:

- the chairman's verdict;
- where its own proposal ranked;
- each issue raised, and whether it held up when checked.

Once that turn ends, or once the council has met, the tool is gone again.

Each `/council` clears the pane first, so it only ever shows the council
you just called: the new question, then each stage as it happens. If the turn
ends without Claude calling the council, the pane says so.

| Command | What it does |
| --- | --- |
| `/council <question>` | Claude gathers context and its own answer, then convenes the council. |
| `/council-setup` | Opens the pane with the last council: each member's progress, the blind ranking (Claude's proposal in purple) and the verdict. |
| `/council-setup ask <question>` | The council alone on your exact words: no proposal from Claude, no project context. |
| `/council-setup free-combo [create]` | Plans, then saves, the free `council-free` combo. |
| `/council-setup combo <name>` / `combo none` | Picks the council's combo, or goes back to a members list. |
| `/council-setup members <a, b>` / `chair <model>` | Members without a combo, and who chairs. |
| `/council-setup models` | Lists what OmniRoute serves, Claude models left out. |

Depending on your other plugins, Claude Code may list the skill as
`/llm-council:council`. It's the same skill.

## Costs and limits

- One council costs **2 × members + 1** requests: each member answers and
  reviews, and the chairman writes the verdict. With three members, that's 7.
  NVIDIA NIM's 40-a-minute limit counts these calls too.
- The members can't see your project. They only see the question and the
  `context` Claude sends (cut at 24,000 characters), so a council is only as
  good as that context.
- A member that fails (out of credits, locked out, timed out) is skipped and
  named in the result. The council still meets with at least two answers.
- A Claude model as a member or chairman works, but the mod warns you: Claude
  checking Claude is not independent.
- Each call may take up to 3 minutes, and the members run at the same time.

## Files

- `hooks/council.ts`: the three stages as pure functions, which hold the
  prompts, the anonymous labels, the ranking parser and the report.
- `skills/council/SKILL.md`: the `/council` skill, which only you can run.
- `hooks/register.tsx`: the lock (the tool runs only once per `/council`
  turn), `/council-setup`, the free-combo builder, the OmniRoute calls and
  the pane.
- `types/index.d.ts`: the last run, which the pane draws.
- `tests/council.test.tsx`: a whole council against a fake OmniRoute.

## If Claude says the council is "unavailable" or "disconnected"

The council isn't an MCP server you connect: the mod supplies the tool. Before
0.2.2 the tool only appeared partway through the `/council` turn, so Claude
sometimes missed it and called it disconnected. Update the plugin and restart
Claude Code. If it still fails, run `/council-setup members` to check the
council has members, and `/council-setup ask <question>` to test OmniRoute
without Claude.
