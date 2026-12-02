---
description: Qualify a provider surface with a shared fixture, versioned evidence, isolated runtime probes, and a repeatable upstream refresh.
---

# Qualify an adapter

Use this procedure for [SET-926](https://linear.app/outfitter/issue/SET-926) and the Devin repeat in [SET-874](https://linear.app/outfitter/issue/SET-874). Keep a dated receipt in `docs/development/evidence/` with the exact repository revision and each surface's version. The [intake fixture](../../fixtures/adapter-intake/README.md) supplies the shared cases.

## Establish the surface and authority

Inventory the provider family, concrete agent client, host app, distribution route, platform, and version separately. A desktop app that launches a cloud session needs both identities. Record which layer supplies each path, event, or capability. Use the [runtime adapter owners](features/runtime-adapters.md#ownership-and-inputs) and the existing capability crosswalk for support decisions.

For every claimed behavior, record the official schema, validator, source revision, or versioned runtime observation that supports it. Capture retrieval time and SHA-256 for mutable documentation. A reconstructable baseline needs a retained copy in a shared evidence bundle or an immutable source. When that is unavailable, record the specific factual observations as a dated documentation baseline and mark the source bytes unavailable in shared evidence. Resolve that gap before using the baseline to qualify an exact pin. Record the client version separately, along with absent public schemas and conflicting sources.

## Prove output before runtime consumption

Copy the fixture into a disposable repository and build it through `bun run test:sandbox -- bun apps/skillset/src/cli.ts build --root <copy> --yes` from the compiler checkout. The wrapper confines the compiler’s XDG state as well as the fixture outputs. Inspect the emitted skill and reference, retain their hashes, and run the applicable existing adapter conformance checks. This establishes compiler output for the configured targets. Record which emitted standard or provider artifact is the candidate for each new client.

Before invoking a client, establish a supported isolated profile or a tested filesystem sandbox, authenticated access, and the provider effects the run may cause. Record the confinement boundary and prerequisites in the receipt. Preserve existing user state. Stop that runtime probe when isolation or required access is unavailable and continue checks that have independent evidence.

## Observe the lifecycle

Use a fresh workspace and conversation per case. Record the command or UI action, exit or discovery state, tool trace, response assertion, and retained artifact identity.

1. Stage the positive skill at one documented project root. Observe discovery separately from invoking it. Ask it to verify adapter intake and retain evidence of the bundled reference read.
2. Change the reference marker in the disposable copy, apply the documented reload mechanism, and verify the new marker in a fresh conversation.
3. Remove the staged skill, reload, and record its absence from discovery. An old conversation's remembered response cannot establish removal.
4. Stage the invalid control and record its actual disposition.
5. Stage the collision control at a second documented root and record precedence or diagnostics. Compare the staged trees before and after to detect unexpected writes.

Keep CLI, desktop, local, and cloud outcomes in separate rows. Record unsupported operations and unavailable checks. Add a native renderer or invocation adapter only when these observations show what the existing seams cannot express. Deterministic builds continue to use adopted registry facts.

## Repeat and maintain

On Devin, reuse the fixture and receipt columns and record elapsed work and the shared-code edits required. Consolidate repeated steps after both pilots have supplied evidence. Leave each support decision attributable to its authority and observations.

Use the existing maintenance lanes for [vendored validation inputs](https://linear.app/outfitter/issue/SET-920), [scheduled drift detection](https://linear.app/outfitter/issue/SET-921), and [targeted hosted validation](https://linear.app/outfitter/issue/SET-922). Record a real upstream change, review the affected contract diff, validate a candidate pin with positive and negative cases, and retain the pin, run revision, and result. For a documentation-only contract, review the relevant semantic changes before changing a support decision. A changed page hash alone is a maintenance signal.
