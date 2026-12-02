---
description: Records Antigravity's documented skill roots, local client inventory, and the first offline adapter intake fixture verification.
---

# SET-926 Antigravity intake baseline

Recorded December 2, 2026. Repository base `fb92e8d525c6197d01481db664e3a026469c8636`. This receipt establishes the first fixture and documentation baseline for [SET-926](https://linear.app/outfitter/issue/SET-926). Runtime qualification remains pending for every surface.

## Surface inventory

| Surface | Local inventory | Documentation baseline | Runtime outcome |
| --- | --- | --- | --- |
| Antigravity CLI (`agy`) | macOS arm64 executable present; version unobserved | Project `.agents/skills`; global `.gemini/config/skills`; CLI fallbacks `.gemini/antigravity-cli/skills` and `.gemini/skills` | Discovery, invocation, update, removal, precedence and isolation pending |
| Antigravity App | Bundle `com.google.antigravity`, version `2.37.0` | Project `.agents/skills`; global `.gemini/config/skills` | All runtime outcomes pending |
| Antigravity IDE | Separate bundle `com.google.antigravity-ide`, version `2.9.0` | Shared project/global roots; legacy `.gemini/antigravity/skills` also documented | Separate desktop surface, all runtime outcomes pending |

The bundle versions came from installed application metadata. The CLI file SHA-256 was `fcfb9a1f8858539d5614be91dd7466becaeeb7df48ef046c6bfa13594478c905`. No client was invoked for this inventory.

## Retrieved authority

The official skills page identifies Agent Skills as its format and distinguishes App, CLI, and IDE locations. It documents CLI-only fallback roots and interactive reload. The discovery page documents workspace and personal customization roots. These are mutable documentation observations, with retrieval hashes below. Neither page supplied a versioned schema or validator for the behavior reviewed here. [Skills](https://antigravity.google/docs/skills) · [Customization discovery](https://antigravity.google/docs/customization-discovery)

Google's download page inventories the App and the standalone IDE separately. Installed metadata above establishes which versions were available locally. [Downloads](https://antigravity.google/download)

| Retrieved page | Retrieval date (UTC) | SHA-256 of retrieved HTML |
| --- | --- | --- |
| `https://antigravity.google/docs/skills` | 2026-12-02 | `a3409c350d0d9795457078a28f1d14f15e5503771b004170786390c4bdec31dd` |
| `https://antigravity.google/docs/customization-discovery` | 2026-12-02 | `970bb19f9dbbd90ae480ddeab224129bb0c1ee2fb17829555ecbcd5e4d8ac5d3` |
| `https://antigravity.google/download` | 2026-12-02 | `a49661f1d4fff1e9479d6fffab67f6d42cda86d3984260ef2de3f9d52397064d` |

The retrieved HTML was held only in temporary local files. Those bytes are unavailable in shared evidence, and the hashes are informational retrieval observations. The table and summaries above preserve the factual observations needed to select the initial fixture. This is a dated documentation baseline. Establish a reconstructable source bundle or immutable authority before qualifying an exact pin, and recheck these observations before a runtime run.

## Compiler evidence

The [intake fixture](../../../fixtures/adapter-intake/README.md) builds through the public CLI with the existing Claude, Codex, and Cursor configuration. The emitted `.agents/skills/intake-reference` tree is the candidate standard projection for Antigravity's documented project root. Consuming that output is the next observation to establish.

A fresh disposable copy built through `bun run test:sandbox -- bun apps/skillset/src/cli.ts build --root <copy> --yes` and wrote nine files. The sandbox supplied owned XDG state. The emitted file hashes were:

- `SKILL.md` — `87197b88a9677ff2e80fbc61e7b18092d21855765de45623736c13758aa8fd0b`
- `references/marker.md` — `2ca04d75213837ad3711adada44647762e19f5607c39f292a7f861555778eba0`

An earlier build outside the test sandbox attempted to update the user known-Skillsets index. Filesystem restrictions refused that write and the build reported a warning. The repeated fresh build used the repository sandbox and completed without that warning.

A second disposable copy with the collision control already occupying `.agents/skills/intake-reference/SKILL.md` failed the confirmed build with exit `1` and the unmanaged-file diagnostic. Its SHA-256 stayed `4346d4d99c90a762531250a93f67f7eed759f34997d6961efdf1e412a6b6a0e4`. This observes the compiler’s collision boundary; client discovery precedence remains pending.

## Next evidence

The [intake procedure](../adapter-intake.md) defines the shared positive, update, removal, invalid-input, and collision cases. Establish a supported isolated profile or tested filesystem confinement and authenticated access before invoking a client. Record exact client versions and runtime results independently for the CLI, App, and IDE. Use the results to decide whether existing standard output suffices or a native adapter is needed. The Devin repeat will use the same fixture and receipt columns.
