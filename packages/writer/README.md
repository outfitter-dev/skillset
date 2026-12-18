# @skillset/writer

Write files, keys and blocks you own into places people also edit, without overwriting their changes.

It holds no provider facts and never imports the Skillset compiler. The record of what was written last stays with the caller (a lock, a manifest, local state) and is passed in as a fingerprint, so each tool keeps its own record format.

## What it does

- **Classify a target** with `classifyTarget`: `create`, `unchanged`, `update` (ours, out of date), `remove` (ours, no longer wanted), `hand-edited` (we wrote it, someone changed it) or `foreign` (no record of writing it). Ownership is proved by a matching record or by the caller's own provenance marker (`marked`). Equal content alone is not proof.
- **Plan a set of writes** with `planWrites`: the writes it may make, and a refusal with a short diff for each hand-edited or foreign target.
- **Apply the set** with `applyWrites` through a `WriterFs` the caller supplies, which must write each file atomically. Nothing is written if any target changed after planning, each target is checked again just before it is written, and a failure part-way puts back every file that still holds what the set wrote. These checks narrow the window for losing a concurrent edit but cannot close it, so hold your own lock when other writers may race you. `applyWritesSync` gives the same guarantees through a synchronous `WriterFsSync`.
- **Edit keys in JSON or JSONC** with `editJson`: set or remove a key, or keep exactly one owned entry in an array. Comments, key order and spacing outside the edited range are kept. Files that do not parse or repeat a key are refused.
- **Own a block in Markdown** with `setManagedBlock` and `readManagedBlock`, between two marker lines (`defaultMarkers(id)` or your own).

## Example

```ts
import { applyWrites, planWrites } from "@skillset/writer";

const plan = planWrites(
  [{ path: ".codex/config.toml", existing, desired, record: lock.get(".codex/config.toml") }],
  sha256
);
if (plan.refusals.length > 0) throw new Error(plan.refusals.map((r) => `${r.path}: ${r.kind}\n${r.diff}`).join("\n"));
await applyWrites(plan.writes, nodeFs);
```

Editing keys inside TOML is not supported yet: no caller needs it today.
