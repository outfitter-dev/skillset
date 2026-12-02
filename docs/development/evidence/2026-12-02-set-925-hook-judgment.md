---
description: Records the semantic review of the native Claude plugin-hook judgment after the CLI destination-scope cutover.
---

# SET-925 hook judgment review

Reviewed December 2, 2026 against branch base `fb92e8d525c6197d01481db664e3a026469c8636` and the SET-925 changes through `a641facc151c05a9b67b58097477c09c1263a881`.

The `native-hooks` / `plugin-hooks` / `claude` capability judgment remains `provider-only` for validated Claude-native plugin hook declarations without explicit marked resource arguments. The cited `hooks.ts`, `render-hooks.ts`, and `hook-capabilities.ts` implementation bytes match the base. The provider authority, judgment scope, and exclusions are unchanged.

The cited [hooks reference](../../reference/features/hooks.md#explicit-generated-edit-guard-setup) changed only the explicit generated-edit setup section. Claude's repository-local setup is spelled `--scope local` and still selects `.claude/settings.local.json`. Codex's `--scope project` still selects `.codex/hooks.json`. The parser and setup fixture verify those exact destinations. These setup commands operate independently of provider-native plugin hook pass-through. No stronger runtime activation claim follows from the wording change.

After reviewing that boundary, the implementation-evidence receipt for `docs/reference/features/hooks.md` is refreshed from `sha256:9cf3a16b4ee2be4d5fb9f445e81691bd61c454704ab152b6feadb702fbdc43ad` to `sha256:aa32348c7e8a9f732848f56c424fe455b944dfe8bc6400618fd380e7d2453a9a`, using canonical LF bytes. The semantic authority digest remains unchanged.

Verification used the repository test sandbox. All 80 tests passed across CLI presentation, capability crosswalk, hook setup, hook capabilities, and adaptive hook attachments. The crosswalk tests confirm current evidence and preserve invalidation when a cited renderer changes. Native hook capability and attachment coverage remains green. Live provider execution remains outside this evidence receipt.
