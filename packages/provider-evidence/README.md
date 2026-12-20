# @skillset/provider-evidence

`@skillset/provider-evidence` is Skillset's private provider evidence package. It stores deterministic, versioned facts that the compiler and CLI use to reason about provider support without reaching out to live provider docs during normal builds.

External consumers use the versioned [hooks legend](../../docs/reference/legend/README.md) instead of importing this package.

## Owns

- Provider destination-format snapshots.
- Provider schema snapshots and manual overlays.
- The upstream schema bodies those snapshots summarize, stored byte for byte under [`schemas/<snapshot id>/`](schemas). Each body's sha256 is the `contentHash` its snapshot records, and the snapshot's `fetchedAt` dates it. `bun run providers:update` rewrites a snapshot's bodies when it writes the snapshot; tests check every hash and that no unlisted body is left behind.
- Hook evidence and provider capability facts.
- Known provider migration classifications.
- Candidate-standard compatibility evidence and bounded consumer profiles.
- Candidate, adopted, and retired open-standard profiles with immutable instruction, skill, and plugin-schema evidence.
- Shared evidence types and validation helpers.

## Does Not Own

- Compiler graph construction.
- Rendering behavior.
- Import/adopt execution.
- Dynamic loading of third-party evidence packages.

Provider evidence should make provider knowledge inspectable and deterministic. Compiler behavior still belongs in `@skillset/core`, where the recorded facts can be consumed through explicit interfaces.
