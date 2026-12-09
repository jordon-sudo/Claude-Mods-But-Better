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

Claude gets back the verdict, the combined ranking, **where its own proposal
placed**, and every answer. It is told to report disagreement to you and to
check each issue before dismissing it.

## Set it up

1. Install it and restart Claude Code.
2. See which models OmniRoute serves (Claude models are left off the list):

   ```
   /council models
   ```

3. Pick two to five members from different providers. The first one is the
   chairman unless you name another:

   ```
   /council members nvidia/qwen3-coder-480b, gemini/gemini-2.5-pro, grok-cli/grok-4.7
   /council chair gemini/gemini-2.5-pro
   ```

It finds OmniRoute the way `omniroute-meters` does: from `ANTHROPIC_BASE_URL`,
reusing the key Claude Code already sends there. `/config` → `llm-council`
sets another URL or key.

## Using it

| You | What happens |
| --- | --- |
| Nothing | Claude calls the council by itself: before committing to a non-trivial approach, before saying a non-trivial change is done, and when it's been going back and forth. |
| "ask the council …" | Claude calls it with your question, its own answer as the proposal, and the code the members need. |
| `/council ask <question>` | Runs a council on your question directly and opens the pane. |
| `/council` | Opens the pane with the last council: each member's progress, the blind ranking (Claude's proposal in purple) and the verdict. |
| `/council members` / `/council chair` | Show or change who sits on it. |
| `/council auto off` | Claude uses it only when you ask. `/council auto on` brings the habit back. |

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
- `hooks/register.tsx`: the `council` tool, `/council`, the system-prompt
  guidance, the OmniRoute calls and the pane.
- `types/index.d.ts`: the last run, which the pane draws.
- `tests/council.test.tsx`: a whole council against a fake OmniRoute.
