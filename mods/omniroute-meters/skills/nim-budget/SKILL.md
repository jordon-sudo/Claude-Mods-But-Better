---
name: nim-budget
description: 'Keep model requests to an absolute minimum, at most 39 a minute, when the session runs on an NVIDIA NIM model through OmniRoute. Use whenever the model or the OmniRoute route is NVIDIA / NIM, or when the band shows the white NIM counter.'
---

# NVIDIA NIM request budget

NVIDIA NIM allows at most **39 model requests a minute** on this key. Every
tool call costs one more model request, so the work has to be done in as few
calls as possible.

The omniroute-meters mod already enforces this on its own:

- When an NVIDIA model is serving the session, it adds these rules to the
  system prompt.
- It holds each request just long enough that they go out at least 1.54s
  apart (60s / 39), so no minute can pass 39.
- The band shows ` NIM n/39 ` on white: green up to 20, orange 21–30, red
  from 31.

This skill is the same set of rules, for when you want to apply them yourself.

## Rules

1. **Plan first, then act.** Work out every call the step needs before
   making the first one.
2. **Batch.** Put independent tool calls in one message, as parallel calls.
   Never send one call per message when they could go together.
3. **Combine.** Join shell work into one command (`a && b && c`). Read
   several files in one call where the tool allows it.
4. **Read only what the task needs.** No speculative exploring, and no
   re-reading files you already have.
5. **No subagents** unless the task cannot be done without them. Each one
   makes its own requests against the same budget.
6. **No polling, retry loops or double-checking.** Stop as soon as the task
   is done.
7. **One complete answer** rather than several partial ones.
8. **Watch the counter.** When the band's NIM counter turns red (31 or
   more), finish the current step in the fewest calls left, or stop and
   report where things stand.
