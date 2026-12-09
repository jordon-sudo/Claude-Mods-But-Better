---
name: council
description: 'Convene the LLM council through OmniRoute: other models answer the question, rank every answer blind (Claude''s proposal included), and a chairman writes the verdict. Only the person runs this, with /council <question>.'
disable-model-invocation: true
argument-hint: <question>
---

# Convene the LLM council

The person asked the LLM council about:

$ARGUMENTS

The council is a group of other models reached through OmniRoute. They answer
independently, rank every answer blind, and a chairman writes the verdict. The
point is a check that isn't you, so do it properly:

1. Gather what the council needs. Read the relevant code, the diff, errors and
   constraints. The members cannot see this project: anything you leave out,
   they don't know.
2. Write your own answer to the question.
3. Call `mcp__llm-council__council` once, with:
   - `question`: the question, specific and self-contained;
   - `proposal`: your own answer, which is ranked blind against theirs;
   - `context`: what you gathered.
   The tool comes from the llm-council mod, not from an MCP server you
   connect. If it isn't in your tool list, look for it with ToolSearch
   (`select:mcp__llm-council__council`) before saying it is unavailable.
4. Report to the person:
   - the chairman's verdict;
   - where your proposal ranked;
   - each issue the council raised, and whether it holds after you check it;
   - what you recommend now.

Don't dismiss a point because you disagree with it: check it first. If the
council couldn't meet, quote the tool's own error (no members, OmniRoute
down) and stop; don't guess at a cause it didn't give.
