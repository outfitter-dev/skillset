---
description: Qualify a provider surface with a shared fixture, versioned evidence, isolated runtime probes, and a repeatable upstream refresh.
---

# Qualify an adapter

Start by testing whether the runtime consumes a projection Skillset already emits. The [Antigravity pilot](https://linear.app/outfitter/issue/SET-926) and [Devin pilot](https://linear.app/outfitter/issue/SET-874) used the same generated workspace skill and bundled reference. Both used the standard `.agents/skills` projection for the tested flow.

## Run the first probe

1. Pick one capability and identify the provider, runtime or harness, host app, execution mode, platform, and delivery route. Record a runtime version or session/deployment ID and the documented root. A desktop host running a cloud session has two identities. Use a headless client to test a shared local harness when upstream documents the relationship. Record the CLI version and mode as observed and any desktop UI behavior as untested.
2. Build the [shared fixture](../../fixtures/adapter-intake/README.md) from a clean compiler checkout. Copy the candidate tree into a separate disposable runtime workspace. Keep the source fixture and other generated copies outside that workspace so another copy cannot satisfy the probe.
3. Verify native discovery, invoke the skill, and capture a read of the bundled file and the exact returned marker. Give the agent the skill name and task. Keep the path and expected marker out of its prompt and setup output. If a hosted API cannot pre-stage files, attach only the generated tree and extract it silently before explicit discovery and activation. Record this as in-session staging. Startup discovery needs its own observation.
4. Record the result and use [the ownership table](#choose-the-smallest-change) to decide whether code is needed. Run the lifecycle checks that can affect the support claim before expanding it.

From the compiler checkout, with Bun installed and dependencies from the lockfile available, build and stage the standard workspace projection. Use the documented root for the runtime under test.

```bash
intake=$(mktemp -d)
cp -R fixtures/adapter-intake "$intake/source"
bun run test:sandbox -- bun apps/skillset/src/cli.ts build --root "$intake/source" --only skills --yes
bun run test:sandbox -- bun apps/skillset/src/cli.ts check --root "$intake/source" --only skills
shasum -a 256 "$intake/source/.agents/skills/intake-reference/SKILL.md" \
  "$intake/source/.agents/skills/intake-reference/references/marker.md"
mkdir -p "$intake/workspace/.agents/skills"
git -C "$intake/workspace" init -q
cp -R "$intake/source/.agents/skills/intake-reference" "$intake/workspace/.agents/skills/"
```

Use the runtime's documented isolation mechanism, existing authentication, and a disposable workspace. Record trust and permission prerequisites. Scope file reads and writes to that workspace and keep test setup out of user-global and shared organization settings. If isolation or access is unavailable, record the blocked case and continue independent checks.

## Check lifecycle behavior

| Case | Evidence to keep |
| --- | --- |
| Discovery and invocation | Record native inventory or UI discovery. Capture the activation event or tool result, the bundled-file read, and the returned marker. General file access shows readability. |
| Reference update | Change only the marker, retain the original and updated hashes, and use the documented refresh mechanism before a fresh turn. If a second workspace or VM must be staged from scratch, report fresh consumption of the new bytes. Reserve a refresh claim for the original workspace. |
| Removal | Run the same native lookup twice with the fixture still present. If the result is stable, move only the test skill outside the scanned roots and repeat from the same root. Restore and repeat if the tool supports it. For Devin Cloud, identical lookups changed from present to empty while the files were still on disk. Treat removal as inconclusive when the unchanged control behaves the same way. Record separately any evidence about cached activation. |
| Invalid frontmatter | Use the fixture with no description. Record whether the runtime rejects, ignores, or lists it, along with diagnostics. Listing an invalid fixture proves only inventory behavior. |
| Same-name collision | Place the control at a second documented root inside the isolated workspace. Record which definition is visible, remove it to see if the other appears, and verify both files against their original hashes. Record compiler destination protection separately from runtime precedence. |

Use a fresh conversation for each marker assertion. Keep the workspace and lookup inputs fixed when testing a file change. Record unavailable checks and the exact boundary they leave unverified.

## Choose the smallest change

| Observation | Owning change |
| --- | --- |
| The runtime consumes an existing projection | Record the evidence and, when publishing a support claim, update the applicable runtime support fact. |
| The runtime needs different invocation or setup | Record the compatibility or activation prerequisite. Add an executable test adapter only when isolated invocation is repeatable. |
| The provider needs a different artifact shape | Locate the precise format mismatch and change the owning renderer and its conformance coverage. |
| The behavior comes from a host or delivery route | Record the host or distribution constraint with evidence from that surface. |

Use the [runtime adapter ownership guide](features/runtime-adapters.md#ownership-and-inputs) for concrete code owners. Keep support facts in their owning registry or runtime evidence source and derive the lookup and generated reference from them. When the support or output contract changes, update the relevant conformance case and run `bun run conformance:adapters` and `bun run docs:check`. Keep ordinary builds on adopted inputs.

## Keep upstream contracts current

For each claimed capability, record the primary upstream authority and the maintainer or issue that owns the refresh. Prefer the upstream schema, parser, or validator at an exact release or commit. Record its URL and path, version, retrieval time, SHA-256, and where the original bytes can be recovered. Record the runtime version separately. If the authority is documentation only, retain the relevant bytes or an immutable revision and describe the exact behavior it supports. If those bytes are unavailable, record a dated observation with that limitation. Keep authoring and consumption claims separate. A schema or validator result establishes format acceptance within its covered surface. Runtime observations establish discovery and invocation for the tested version and configuration.

1. **Detect drift.** Run `bun run providers:check` and `bun run providers:diff` for registered schema snapshots. Run `bun run providers:validate:check` for the hosted validator lanes. For a docs-only or runtime-only surface, recheck the recorded authority when the source or client version changes. A failed fetch leaves freshness unknown. A stale validation receipt can require a rerun at the same pin.
2. **Review the affected contract.** Compare the actual upstream paths and behavior. A new repository tip or page hash warrants inspection. Review changed fields, defaults, acceptance rules, or discovery behavior before deciding whether to open a pin update.
3. **Test and adopt.** Prepare the exact candidate in an isolated branch and update the adopted bytes, registry metadata, and validator dependencies together as applicable. Validate generated positives and nearby negatives. Use the hosted lane for the exact candidate when required and rerun the scoped runtime probe if consumption may change. Keep the known-good pin and last successful receipt on acquisition or validation failure. After the candidate passes, record the run URL, timestamp, exact pin, and covered surfaces, then regenerate affected references.

The [provider evidence runbook](features/feature-registry.md#provider-evidence-refresh) owns the refresh commands and hosted receipt rules. Follow the existing issues for [vendored inputs](https://linear.app/outfitter/issue/SET-920), [scheduled detection](https://linear.app/outfitter/issue/SET-921), and [targeted hosted validation](https://linear.app/outfitter/issue/SET-922).

## Copy this receipt

Keep a dated receipt under `docs/development/evidence/` and link it from the owning issue. See the [Antigravity fixture baseline](evidence/2026-12-02-set-926-antigravity-intake.md) and [Devin Cloud lifecycle receipt](https://linear.app/outfitter/issue/SET-874#comment-3847b4eb-1dc3-42e1-b506-6fc2f07af25f). Copy one record per tested surface. Record setup and probe time and shared-code changes so the next maintainer can see what was reusable.

```text
Capability and decision:
Provider / runtime or harness / host / mode / platform:
Version or session ID / distribution route / discovery roots:
Authority URL / path / revision / retrieved UTC / SHA-256 / retained bytes:
Refresh owner or issue:
Compiler revision / fixture path / artifact hashes:
Isolation / trust / permissions:
Case / command or UI action / expected and observed result / trace or artifact link:
Untested or blocked cases / reason:
Owning change or registry entry / checks / elapsed setup and probe / shared-code changes:
```
