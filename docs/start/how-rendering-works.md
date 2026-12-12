---
description: Traces canonical Skillset source through validation and target rendering into deterministic provider-native destinations.
---

# How Rendering Works

In a Skillset [workspace](../glossary.md#workspace), `skillset.yaml` selects workspace behavior and `.skillset/` holds the [canonical source](../glossary.md#canonical-source). Native mode also reads the authored root `AGENTS.md`. Skillset derives output from those inputs and explicit operational state.

Adopted standards establish the portable floor. Provider renderers can preserve additional native capabilities, so the floor does not limit every provider to the same feature set.

```mermaid
flowchart TD
    A["skillset.yaml + .skillset/"] --> B["Resolve intent and validate source"]
    N["Authored root AGENTS.md in native mode"] --> B
    B --> C["Applicable adopted standards: portable baseline"]
    B --> D["Selected providers: native deltas or independent files"]
    C --> E["Destination plan: share compatible files, retain distinct formats"]
    D --> E
    E --> F["Confirmed build: generated files and lock provenance"]
```

A provider consumes a baseline only where its format and behavior are compatible. The planner records that relationship; it does not assume every provider reads every standard file. See the [distribution example](../../examples/distribution/README.md) for one shared plugin package with multiple native manifests.


## Resolve source intent

Skillset loads addressable [source units](../glossary.md#source-unit)—skills, rules, [project agents](../glossary.md#project-agent), plugins, hooks, and related resources—into one graph. Workspace and plugin defaults can [cascade](../glossary.md#cascade) into a unit, while narrower explicit configuration wins.

The graph expresses author intent, not a promise that every provider has the same file format or capability.

## Validate before writing

Skillset validates source shape, references, [target](../glossary.md#target) compatibility, [destination](../glossary.md#destination) safety, and ownership before a confirmed [build](../glossary.md#build) writes output. The generated [support matrix](../reference/support-matrix.md) describes registry-owned feature support; it does not guarantee that every source unit can reach every target.

When a target cannot represent an intent faithfully, the build reports that boundary instead of inventing parity. The [feature reference](../reference/features/README.md) explains the public behavior; [render-result internals](../development/features/render-results.md) explain the maintainer contract behind per-build [render-result](../glossary.md#render-result) evidence.

## Render target-native output

Rendering has two independent axes. Each applicable adopted [Agent standard](../glossary.md#agent-standard) produces its portable [baseline](../glossary.md#baseline) from the source graph; `compile.targets` selects provider [renderers](../glossary.md#render), which emit independent [provider-native](../glossary.md#provider-native) files or add a native [delta](../glossary.md#delta) to a compatible baseline. There is no standards selector in workspace, plugin, or frontmatter configuration.

In the first-author fixture, one [rule](../glossary.md#rule) becomes a Claude rule and contributes to Codex `AGENTS.md`; when Agent Instructions is adopted, the same source also inherently owns the portable root or scoped `AGENTS.md` baseline. The planner writes a compatible shared file once and records its standard [owner](../glossary.md#owner) plus provider [consumer](../glossary.md#consumer).

A workspace that already owns its root `AGENTS.md` can use that file as [authored guidance](../reference/features/rules.md). In native mode, the compiler reads it to derive applicable provider guidance and leaves the original bytes untouched. Scoped rules can still produce nested `AGENTS.md` files.

A destination is the concrete path and format receiving one output. A render is the transformation that produces it. The complete deterministic set is a [projection](../glossary.md#projection).

## Preview, confirm, and record ownership

`skillset build` computes and displays a destination plan. It writes nothing by default. `skillset build --yes` confirms that plan and writes managed files plus nearby `skillset.lock` provenance, the [lock](../glossary.md#lock).

Locks connect source paths, generated paths, hashes, target state, and ownership. They let later checks distinguish managed output from unrelated neighboring files.

## Detect drift

If canonical source changes without regeneration, the expected projection and checked-in files have [drift](../glossary.md#drift). `skillset diff` and preview builds show the change; `skillset check --only outputs` fails until a confirmed build makes output current.

Generated files remain reviewable and committable, but they are not source truth. Edit `.skillset/`, then regenerate. If an intentional target-side edit must become source, use the bounded reconciliation workflow in the [development loop](../guides/development-loop.md).

## Stop at the repository boundary

Deterministic files are not runtime authority. Build commands render files without installing, trusting, activating, symlinking, or mutating user-level provider configuration. See [Build Versus Activation](build-versus-activation.md).
