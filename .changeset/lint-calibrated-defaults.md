---
"skillset": minor
---

Change two lint defaults after measuring them on 133 skills. `skillset check --only lint` now warns about a skill body over 20,000 characters instead of 10,000, and `eval/skill-coverage` is off until a policy turns it on. To keep the earlier behavior, set `skill/body-characters: { max: 10000 }` and `eval/skill-coverage: warning` under `rules` in `skillset.lint.yaml`.

Add two presets. `lean` tightens the limits on body and description size, skills per plugin, and what a plugin adds to discovery. `portable` reports where a target gets less than the source asks for, with unsupported, degraded, and unproven output as separate rules.

Add `workspace/grant-widened`, which is off by default. With `--since <ref>`, it reports a skill or project agent that may do more than it could at that baseline, such as a skill that no longer waits for a person to start it.
