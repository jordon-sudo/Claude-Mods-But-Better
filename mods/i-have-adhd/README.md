# i-have-adhd

A copy of [**i-have-adhd**](https://github.com/ayghri/i-have-adhd) by Ayoub
Ghriss, MIT licensed (see [`LICENSE`](LICENSE)). It shapes Claude's replies for
an ADHD reader: the next action first, numbered steps, no tangents, no filler.

Copied from upstream `v0.5.0`, commit `e32d020`. Only the Claude Code parts are
kept: the manifest, the skill and the always-on hook. Upstream's own README is
kept here as [`UPSTREAM-README.md`](UPSTREAM-README.md).

## Using it

Type `/i-have-adhd` in a session to turn it on. Say `stop adhd mode` to turn it
off for that session.

To have it on in every session:

```bash
touch ~/.claude/.i-have-adhd-always
```

Delete that file to turn always-on off again.

## Changing it

The rules live in [`skills/i-have-adhd/SKILL.md`](skills/i-have-adhd/SKILL.md).
After you edit them, bump `version` in `.claude-plugin/plugin.json`, or
`claude plugin update` will skip the change.
