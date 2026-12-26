# @skillset/env

Compile one environment source into the setup, teardown and worktree-sharing files each agent host reads, and keep track of the files it wrote.

It never imports the Skillset compiler. Unlike `@skillset/legend` and `@skillset/writer`, it runs on the host: it reads and writes files, runs Git to identify the repository, and keeps ownership state under the user's state directory.

## What it does

- **Load and check** with `loadRepo` and `check`: read the environment source, render each host's files, and report what is missing, stale or edited by hand.
- **Apply** with `apply`: write the rendered files as one set, refusing to overwrite files it did not write or that someone changed since. If a write fails part-way, the files it already wrote are put back.
- **Diagnose** with `doctor`: report how each host's setup, teardown and sharing support looks for this repository.
- **Start a source** with `init` and `buildInit`: import an existing host setup into a new environment source.
- **Track ownership** with `loadState`, `saveState` and `contentHash`, keyed by `gatherRepoIdentity` and `stateKey`.

## Install

```sh
npm install @skillset/env
```

The package shares Skillset's coordinated version and release workflow. Stable releases use the npm `latest` tag, and previews use `@skillset/env@next`. Pin an exact version when upgrading a consumer so its ownership and rendering behavior can be verified together.

## Example

```ts
import { apply, check } from "@skillset/env";

const result = check(process.cwd(), process.env);
if (
  result.ok &&
  result.value.report.dirty &&
  result.value.report.refusals.length === 0
) {
  apply(process.cwd(), process.env);
}
```

## Leaving other targets alone

When the source stops selecting a target, `check`, `apply` and `doctor` retire the files they wrote for it. A consumer that manages only some targets can pass `managedTargets` in the source input. Only those targets, and the shared files that only they produce, are retired; files of other targets stay as they are and are not reported.

```ts
check(process.cwd(), process.env, {
  source,
  value,
  managedTargets: ["claude", "codex", "bb", "cursor"],
});
```

Without `managedTargets`, every registered target the source does not select is retired, as before.

## Files shared with a host

Some hosts keep their own settings in a file this package also writes. A rewrite keeps the host's other settings and always sets the managed fields back to the declared values, so change those in the environment source.

Comments in Codex's `.codex/environments/environment.toml` are not kept: a rewrite carries over `[[actions]]` and other settings it does not manage, but drops comments, including your own.

The engine came from Climb, which took it from Biner. See [NOTICE.md](NOTICE.md).

## Upgrading from Climb

Climb supplies a checkout-specific state directory. When a linked worktree first uses the per-worktree key, the compiler can read that checkout's earlier Climb manifest. A preview only reads history. A successful apply records the current key. Sibling worktrees keep separate histories.

If a pull updates both a generated BB setup script and its environment declaration, apply the matching declaration once before editing it again. Matching output refreshes local ownership without rewriting the script. If you already edited the declaration, save that change first, apply the version matching the pulled script, then reapply your change. Reconcile hand edits to the generated script in the environment source.

## Runtimes and packed consumers

The package supports Bun and Node 20 or newer. A packed install exposes built ESM to Node and declarations compatible with TypeScript Bundler and NodeNext resolution. The Node entry bundles the JSONC implementation and its MIT notice so consumers can bundle the package again. Its other runtime dependencies install separately. `bun pm pack` builds that entry through the package's `prepack` script. The archive includes the MIT license and Biner/Climb attribution. It does not ship the TypeScript source, which imports workspace packages that are not published.

`bun scripts/env-smoke.ts` packs and installs the archive outside the workspace and exercises its public API under both runtimes. It checks that every bare import in the packed code and declarations names a declared dependency or a Node built-in, multiline TOML quote preservation, repeated Codex apply and refusal to rewrite foreign date/time values.
