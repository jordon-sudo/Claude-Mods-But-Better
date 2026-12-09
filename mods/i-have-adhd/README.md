# i-have-adhd

A copy of [**i-have-adhd**](https://github.com/ayghri/i-have-adhd) by Ayoub
Ghriss, MIT licensed (see [`LICENSE`](LICENSE)). It shapes Claude's replies for
an ADHD reader: the next action first, numbered steps, no tangents, no filler.

Copied from upstream `v0.5.0`, commit `e32d020`. Only the Claude Code parts are
kept: the manifest, the skill and the always-on hook, plus our purple-reply hook. Upstream's own README is
kept here as [`UPSTREAM-README.md`](UPSTREAM-README.md).

## Using it

Type `/i-have-adhd` in a session to turn it on. Say `stop adhd mode` to turn it
off for that session.

To have it on in every session:

```bash
touch ~/.claude/.i-have-adhd-always
```

Delete that file to turn always-on off again.

## Purple replies

While ADHD mode is on, each reply Claude writes gets a **purple bar down its
left edge**, so it stands apart from ordinary output. This part is ours, not
upstream's: `hooks/register.tsx`.

- It turns on with `/i-have-adhd`, or at session start when the always-on file
  exists.
- It turns off when you say `stop adhd mode` or `normal mode`. After a
  `/clear`, it starts again from the always-on file.
- A reply keeps the colour it was first drawn in, so replies from before you
  turned it on stay plain.

## Changing it

The rules live in [`skills/i-have-adhd/SKILL.md`](skills/i-have-adhd/SKILL.md).
After you edit them, bump `version` in `.claude-plugin/plugin.json`, or
`claude plugin update` will skip the change.
