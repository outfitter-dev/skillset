# Adapter intake fixture

This fake repository gives the Antigravity and Devin pilots the same authored skill, bundled reference, invalid input, and name collision. The compiler inputs are under `.skillset/`. The controls are inert until deliberately staged in a disposable runtime workspace.

The positive skill reads a bundled file for `INTAKE_REFERENCE_V1_7C2A`. Its instructions omit that marker so a response containing it is evidence that the reference was read. Record the tool trace as well as the response. For an update probe, replace the marker in a disposable copy with `INTAKE_REFERENCE_V2_5E8F`, refresh through the client's documented mechanism, and observe the new marker in a fresh conversation. For removal, remove the staged skill, refresh, and inspect discovery in another fresh conversation.

Stage `controls/invalid/SKILL.md` as `<skill-root>/intake-invalid/SKILL.md`, and stage `controls/collision/SKILL.md` as `<other-skill-root>/intake-reference/SKILL.md`. Matching the final folder name to the declared skill name keeps each control focused on the intended case.

The invalid control lacks the standard's required description. Record the client's actual disposition. The collision control has the same name as the positive skill and returns `INTAKE_COLLISION_9D4B`. Stage it at a second documented root to measure precedence and preserve both original trees. A client's choice or warning becomes evidence for that exact version and placement.

The [adapter intake procedure](../../docs/development/adapter-intake.md) owns the run and receipt requirements. The [first Antigravity receipt](../../docs/development/evidence/2026-12-02-set-926-antigravity-intake.md) records which checks have actually run.
