---
description: Skillset output safety distinguishes managed output, protects neighboring files, and restores reversible backups.
---

# Output Safety

<!-- skillset:generated:start feature-support -->
| Feature | Feature status | claude | codex | cursor |
| --- | --- | --- | --- | --- |
| `output-safety` | `implemented` | `not_applicable` | `not_applicable` | `not_applicable` |
<!-- skillset:generated:end feature-support -->

Support vocabulary: [Feature Reference](README.md#support-vocabulary)

Output safety uses `skillset.lock` ownership to protect hand-authored files near [generated output](../../glossary.md#generated-output). There is no author-facing configuration key: the current [projection](../../glossary.md#projection), prior locks, on-disk bytes, and Unix modes determine whether a write is safe or needs a reversible backup.

## Ownership Cases

| Case | Behavior |
| --- | --- |
| Unmanaged neighbor inside an output root | Diff, output check, and stale cleanup ignore it |
| Unmanaged file at an exact [destination](../../glossary.md#destination) Skillset must write | Build refuses before writing; move, adopt, or remove the file, then rebuild. Root `AGENTS.md` is the [native source exception](../source/rules.md#native-root-guidance) |
| Managed generated file edited since the last lock | Confirmed replacement or deletion backs it up first |
| Managed file missing | Plan warns and a confirmed build regenerates it |
| Corrupt lock | Build and output inspection fail before making ownership decisions |

A schema-v1 through schema-v3 lock is recognizable only for a bounded rebuild diagnostic. It cannot grant current ownership or cleanup authority. Follow the [generated-state rebuild guide](../../guides/generated-state-rebuild.md), preserve canonical source and user edits, and move only owner-reviewed generated paths to a recoverable backup before rebuilding with the current release. An old lock with `items: []` also blocks the build rather than upgrading automatically; after confirming no generated output remains under it, back up that lock before previewing a fresh build.

[Workspace](../../glossary.md#workspace)-managed project files, plugin output, standalone skills, and generated changelogs are recorded in the root or nearest generated `skillset.lock`. Skillset never claims an entire directory merely because generated files live there.

## Preview Before Writing

```bash
skillset diff
skillset build
skillset build --yes
```

`skillset diff` presents a path-level output plan. Each familiar diff glyph is followed by an authority label:

- **New output** is a destination that does not yet have managed output and is planned from active source.
- **Source ahead** means active source would change or remove established managed output while the recorded output itself has not diverged.
- **Output changed** means established managed output differs from its recorded baseline, including a managed file that is missing.
- **Unmanaged collision** means an unowned file occupies a required destination and blocks an ordinary write.

The output plan preserves its added, changed, missing, and removed counts. A blocked plan exits nonzero and asks you to resolve its blockers; it does not recommend `build --yes` when that write would be refused.

A build without `--yes` previews and writes no generated output, even in an interactive terminal. A successful preview can still register the workspace in Skillset's user-global XDG operational index; this is not provider configuration or activation. Unmanaged output collisions block an ordinary build; warnings describe the required recovery decision, not permission to overwrite. An existing unmanaged root `AGENTS.md` is the [native source exception](../source/rules.md#native-root-guidance): a successful build records native mode and never writes that file. Authorized replacements of managed target-side edits prepare recovery snapshots before writing. `compile.build: updated` changes missing, changed, or stale managed files; `all` selects every configured generated file. Neither deletes unmanaged neighbors.

[Build scopes](build-scopes.md#errors-and-recovery) distinguishes generated-output authority from operational state and from the separate `dev --write` and `eval run` routes. `--isolated` applies the same rules inside the logical `.skillset/cache/latest/` mirror without touching live output roots. The generated [`build`](../cli/build.md), [`diff`](../cli/diff.md), and [`restore`](../cli/restore.md) pages own exact syntax.

## Choose the Recovery Path

| Symptom | Action |
| --- | --- |
| Managed file is missing | Preview and confirm a build |
| Generated edit should be discarded | Preview `skillset reconcile <path> --use source`, then confirm |
| Clean generated skill or rule body edit should become source | Preview `skillset reconcile <path> --use output`, check the source patch it prints, then confirm if eligible |
| Unmanaged file blocks a destination | Move, adopt, or remove it, then preview the build again |
| Managed edit was replaced | Inspect the reported backup and preview restore |
| A `.skillset-workspace-transaction-*` directory is left in the workspace | Run a confirmed write such as `skillset build --yes`; see [Interrupted Writes](#interrupted-writes) |
| Lock is corrupt | Stop; repair or regenerate ownership evidence from trusted source |
| Generated changelog wording is wrong | Use `change reason`, `change amend`, or `release amend`, not reverse patching |

[Reconciliation](reconcile.md) owns source/output conflict direction. [Troubleshooting](../../troubleshooting.md) routes from the observed symptom.

## Interrupted Writes

A confirmed write moves each file it replaces into a `.skillset-workspace-transaction-*` directory at the workspace root, installs the new files, and removes that directory when it finishes. Before the first file moves, the directory records where every held file belongs and which process owns the write.

Ctrl-C, `SIGTERM`, and `SIGHUP` stop a write between steps. Skillset puts every file back, removes the directory, and then exits by that signal. Repeating the signal while files are being put back changes nothing.

A process that ends without that chance, such as one stopped with `SIGKILL` or by a power loss, leaves the directory behind. Files it replaced are inside it, not lost. Read-only commands such as `skillset status`, `skillset diff`, and `skillset check` report the directory and list where its files belong; `check` exits with status 1 while a directory is waiting to be rolled back or refuses writes. The next confirmed write (`--yes`, `--write`, or `--fix`) puts the files back and reports that it did before it continues. A write that was not confirmed on the command line stops with a message to run it again once the files are back. A path that already holds the same content as the held file, for example because you restored it from version control, counts as put back.

Skillset puts files back only when the record was written by the same user, on the same host, for the same workspace path, and its owning process has ended. The record is sealed with a key in the Skillset state directory, `$XDG_STATE_HOME/skillset/workspace-transaction.key` (by default `~/.local/state/skillset/`). A record that arrives with a checkout or was edited carries no valid seal and is never acted on. The same holds when the key is lost, the state directory does not persist between runs, or the workspace was moved or is mounted at another path.

When Skillset cannot put the files back itself, the directory decides what happens next:

| Directory | Read-only commands | Next write |
| --- | --- | --- |
| The owning process is still running | Report it | Refused until that process ends |
| The record cannot be verified, was written on another host, or is missing (older releases kept none), and the directory holds workspace files | Report it and list the files; `check` exits 1 | Refused, with every held file listed, until you remove the directory |
| No usable record, the directory holds no workspace files, and its process is not running on this host | Report it | Removes the directory and continues |
| Written on another host, and the directory holds no workspace files | Report it | Reports it and continues |
| A path it would restore holds different content | Report it | Puts back everything else, then stops and names the path |

To clear a directory that refuses writes, move each held file under `preimages/` and `late-preimages/` back to its path if the file is missing there, delete the directory, and run the command again. The message lists a path for each held file when the record names one. Paths from a record that could not be verified are shown as recorded, so check each one first; without a record, compare the held files with `git status`.

The owning process is identified by its process id together with its start time, so an unrelated program that later receives the same id does not hold writes up. On Windows, and wherever the start time cannot be read, the process id alone decides; if the message names a process that is not a Skillset command, wait for it to end or clear the directory by hand as above.

A marketplace update that is stopped the same way leaves each file either as it was or fully replaced; rerun the update to finish it.

## Restore a Backup

```bash
skillset restore --list
skillset restore <backup-id>
skillset restore <backup-id> --yes
```

Backups live under `.skillset/snapshots/<backup-id>/` with a schema-versioned manifest and per-run bare Git object store. The manifest is published atomically only after those payloads are stored, so readers see a complete previous snapshot or a complete replacement, never partial JSON. A snapshot directory without that published manifest is incomplete. List and restore previews are read-only. Restore reads only the local snapshot store: a store with Git settings or files that Skillset does not write, such as a remote, is reported as corrupt or unavailable and is not opened. Confirmed restore verifies the saved Git payload and hash before writing.

For an overwrite backup, restore also requires the current target bytes and Unix mode to still match the generated replacement. For a deletion backup, the target must still be absent. A newer edit or recreated path blocks restore instead of being clobbered. Windows preserves byte safety but does not apply physical Unix-mode checks.

`restore --list` classifies each run as `restorable-now`, `blocked-by-current-target`, or `corrupt-or-unavailable`. It cannot be combined with a backup id or `--yes`.

## Diagnostics

| Code | Meaning |
| --- | --- |
| `unmanaged-output-collision` | An unowned file occupied a required destination |
| `managed-output-edited` | Lock-owned output no longer matched its previous hash |
| `managed-output-missing` | Lock-owned output was absent and will be regenerated |

These cases are warnings when a reversible plan exists. A malformed lock is an error because safe ownership cannot be inferred.

## Provenance

Locks remain generated-output ownership authority. Snapshot manifests record backup id, target and source paths when known, action, reason, original/generated hashes and modes, tree path, and owning Git commit. Snapshots are recovery aids, not [canonical source](../../glossary.md#canonical-source), and stay separate from delete-safe cache output.
