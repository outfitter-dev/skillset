# @skillset/env

Compile one environment source into the setup, teardown and worktree-sharing files each agent host reads, and keep track of the files it wrote.

It never imports the Skillset compiler. Unlike `@skillset/legend` and `@skillset/writer`, it runs on the host: it reads and writes files, runs Git to identify the repository, and keeps ownership state under the user's state directory.

## What it does

- **Load and check** with `loadRepo` and `check`: read the environment source, render each host's files, and report what is missing, stale or edited by hand.
- **Apply** with `apply`: write the rendered files, refusing to overwrite files it did not write or that someone changed since.
- **Diagnose** with `doctor`: report how each host's setup, teardown and sharing support looks for this repository.
- **Start a source** with `init` and `buildInit`: import an existing host setup into a new environment source.
- **Track ownership** with `loadState`, `saveState` and `contentHash`, keyed by `gatherRepoIdentity` and `stateKey`.

## Example

```ts
import { apply, check } from "@skillset/env";

const result = check(process.cwd(), process.env);
if (result.ok && result.value.report.dirty && result.value.report.refusals.length === 0) {
  apply(process.cwd(), process.env);
}
```

The engine came from Climb, which took it from Biner. See [NOTICE.md](NOTICE.md).
