---
description: Hook guardrails define how maintainers change, verify, and troubleshoot Git and agent-runtime integrations.
---

# Hook Guardrails

<!-- skillset:generated:start feature-support -->
| Feature | Feature status | claude | codex | cursor |
| --- | --- | --- | --- | --- |
| `runtime-context` | `implemented` | `transformed` | `transformed` | `transformed` |
<!-- skillset:generated:end feature-support -->

Support vocabulary: [Feature Reference](../../reference/features/README.md#support-vocabulary)

Hook guardrails connect repository and agent-runtime events to existing Skillset checks. They print reviewed configuration snippets and dispatch explicit runtime events; they do not install hooks or create [source truth](../../glossary.md#canonical-source). Portable and [provider-native](../../glossary.md#provider-native) plugin hooks have a separate [feature contract](../../reference/features/hooks.md).

## Ownership and Inputs

`apps/skillset/src/runtime-hooks/print.ts` owns deterministic Git-runner and agent-runtime snippets. `run.ts` owns dispatch, `source-gate.ts` owns the repository change gate, `context.ts` normalizes provider input, and `commands.ts` resolves and executes Skillset. The public route and flags are owned by the CLI registry and [projected](../../glossary.md#projection) into the [`hooks` reference](../../reference/cli/hooks.md).

The print command accepts either a Git runner or an agent-runtime [target](../../glossary.md#target):

```bash
skillset hooks print --runner lefthook --pre-commit --pre-push
skillset hooks print --runner git --pre-commit --pre-push
skillset hooks print --target claude --agent-runtime
skillset hooks print --target codex --agent-runtime
```

Runner snippets call `skillset change check --staged` at pre-commit and `skillset change check --since origin/main && skillset check` at pre-push. Agent-runtime snippets target reviewed project-local Claude or Codex configuration. Cursor documents user (`~/.cursor/hooks.json`) and project (`<project>/.cursor/hooks.json`) hook files, and the provider evidence records both as runtime-hook [destinations](../../glossary.md#destination). The print command still rejects Cursor, because Cursor hook files use a flat handler list under a `version` root rather than the matcher groups the snippet writes.

## Outputs and Runtime Behavior

| Input | Output or action | Boundary |
| --- | --- | --- |
| Git runner | Additive text for lefthook, Husky, pre-commit, or plain Git hooks | Caller reviews and installs it. |
| Claude or Codex agent runtime | JSON suggestion plus destination comment | Caller reviews and merges it into project-local runtime config. |
| `post-tool-use` | Runs `skillset change status --root .` after relevant source changes | Advisory; command failure does not block the agent event. |
| `stop` | Runs `skillset change check --root .`, then `skillset check --root .` | Blocking; stops after the first failure. |
| Skillset runtime context | Normalized `provider`, `hook.event`, and `session.id` fields | Provider input is permissively normalized at the boundary. |

The `post-tool-use` and `stop` events first inspect `skillset.yaml`, `.skillset/`, and the retired root `skillset/` migration marker, including untracked files. No relevant change produces a successful no-op. A source-gate failure blocks `stop` but remains non-blocking for `post-tool-use`.

Nested commands strip repository-targeting `GIT_*` variables so inherited hook-runner state cannot redirect the check. Resolution tries the local compiler checkout, then installed package runners on the hook's own PATH (`Bun.which`, not a login shell). `SKILLSET_HOOK_COMMAND` is the explicit reviewed override: quote an executable path that contains spaces; an executable plus optional arguments runs directly. Shell syntax runs through `/bin/sh -lc` on POSIX and `%ComSpec% /d /s /c "…"` on Windows. That includes expansions inside double quotes, a leading `NAME=value` assignment, and on POSIX `~`, globs, braces, comments, backslash escapes, and a leading reserved word, POSIX special built-in, or shell-state built-in such as `exec`, `exit`, `command`, `.`, `source`, `cd`, `export`, `if`, or `!`. Explicitly empty quoted arguments such as `""` stay in place. A spawn `ENOENT` exits 127: the executable, its interpreter, or the working directory may be missing, so the diagnostic does not identify a single cause. Permission or executable-format failures exit 126. Advisory hooks continue to suppress either failure; a successfully launched shell can return its own exit status. Discovered `.cmd` and `.bat` shims on Windows also use `ComSpec`. Git Bash is not required.

## Generated-file pre-edit decisions

`SKILLSET_PROVIDER=claude skillset hooks run pre-tool-use --root <workspace>`
reads Claude's `PreToolUse` JSON from stdin. Only `Edit` and `Write` with an
absolute `tool_input.file_path` are supported. The command returns a documented
Claude `deny` decision for a verified managed file by default.
`SKILLSET_GENERATED_EDIT_POLICY=warn` emits `additionalContext` without a
permission decision. Claude delivers this context alongside the tool result;
warning mode does not promise to prevent the edit. See the
[Claude hook contract](https://code.claude.com/docs/en/hooks#pretooluse-decision-control).

Ownership requires one full-file claim in both the current in-memory projection
and the stored current lock, with valid provenance and identical parsed item
facts. An already edited or missing output remains owned when those facts agree.
Stale source or placement, missing or invalid evidence, ambiguous claims,
partially owned settings, project hook settings, authored native root guidance,
and inspection errors produce successful empty output. Unsupported providers and tools
also receive no decision. This is a conservative guard, not exhaustive protection
against every generated-file write; shell commands are outside its scope.

The message identifies the source unit or directory scope recorded in the lock;
`skillset explain` provides further mapping. The inspection reads within the
selected workspace, rejects pre-existing symlinks below its root, and performs
no writes or subprocesses. It does not protect against concurrent path swaps.
The ownership render disables session-hook placement and excludes hook settings
so it does not run the automatic Git-ignore probe.

This command does not install or register a hook, and `hooks print` does not yet
emit its configuration. An integration must call an already installed executable
with explicit provider selection. An explicit `--root` selects the workspace.
Without `--root`, the pre-edit CLI uses the event’s absolute `cwd` and searches
upward for the nearest regular `skillset.yaml` or `.skillset` directory. It stops
at a Git repository marker (including linked-worktree `.git` files), the user
home directory, or the filesystem root. It does not read Git metadata or home
contents. Missing, unreadable, symlinked, or malformed markers and input yield no
decision; discovery never falls back to a different process working directory.
The other hook events retain their existing root selection. It does not use the nested
command resolver or download a missing CLI. Installed-provider behavior and
public-plugin packaging remain separate validation work.

## Changing or Regenerating Guardrails

When a command, path gate, destination, or event changes:

1. Change the owning runtime-hook module, not copied example text.
2. Update CLI presentation and argument contracts if public grammar changes.
3. Update exact snippet and dispatch tests for every affected runner or target.
4. Regenerate CLI reference and verify the authored hook feature page still owns provider behavior.

```bash
bun run docs:generate
bun run docs:check
bun run test:focused -- apps/skillset/src/__tests__/runtime-hooks.test.ts apps/skillset/src/__tests__/runtime-hook-spawn-failures.test.ts apps/skillset/src/__tests__/cli-args.test.ts
```

## Troubleshooting

- An empty runtime invocation usually means the source gate found no relevant change; inspect its tracked and untracked path coverage before changing dispatch.
- A `stop` event that cannot inspect Git state must fail closed. A `post-tool-use` event with the same inspection failure remains advisory by design.
- A snippet mismatch belongs to `print.ts` or CLI presentation, not generated documentation.
- A provider context mismatch belongs to the shared toolkit normalizer or runtime input adapter. Do not make source-change safety depend on successful provider detection.
- A missing executable should be repaired through the command-resolution chain or an explicit `SKILLSET_HOOK_COMMAND`, not by embedding a repository-specific command in generated snippets.

## Provenance

Guardrails call commands that derive diagnostics from [canonical source](../../glossary.md#canonical-source), change entries, locks, and [release state](../../reference/features/releases.md). The runtime result records the event, normalized context, source-gate outcome, commands run, and exit code; it does not become another source contract.

## Evidence and Decisions

- `apps/skillset/src/runtime-hooks/{print,run,source-gate,context,commands}.ts` owns the implementation boundary.
- `apps/skillset/src/__tests__/runtime-hooks.test.ts` proves snippet, gate, dispatch, resolution, override parsing, platform spawn, and environment behavior.
- `scripts/native-smoke.ts` exercises packaged discovery and execution, including Windows `.cmd` runners.
- `packages/toolkit/src/runtime.ts` and its tests own cross-provider runtime-context normalization.
- [Source Change, Release, and Dependency Provenance](../../adrs/0014-source-change-release-provenance.md) defines the provenance guardrail.
- [Reviewed Settings Suggestions](../../adrs/drafts/20260604-reviewed-settings-suggestions.md) records why runtime configuration remains reviewed and opt-in.

For Codex, select `SKILLSET_PROVIDER=codex` with the same command. The documented
`PreToolUse` input reports `tool_name: "apply_patch"` (even for matcher aliases
`Edit` or `Write`) and patch text in `tool_input.command`. The guard parses local
add, update, delete, and move operations as data and checks every path, including
both rename endpoints, relative to the event's absolute `cwd`. It never executes
the patch. Malformed input, remote environment patches, URI paths, and other
tools receive no decision. The same block-default and explicit warn policy
apply. The shared ownership rules above still apply; the invocation must select
the correct workspace root.

The dated protocol facts live in the provider evidence package. This is deterministic
protocol support, not provider installation, hook trust, or a runtime acceptance
claim. See the [Codex hook contract](https://learn.chatgpt.com/docs/hooks).
