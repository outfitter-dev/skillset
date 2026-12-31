---
description: Routes Skillset readers to the right start, task, reference, project, or contributor documentation.
---

# Skillset Documentation

Choose the question you are trying to answer. Each linked page states what it owns; exhaustive command and support facts come from generated reference rather than duplicated prose.

## I am new to Skillset

- [Why Skillset](why-skillset.md) explains the problem, the source-first model, and when the compiler is a good fit.
- [How rendering works](start/how-rendering-works.md) charts the standards baseline and provider-native output before the detailed support matrix.
- [Install Skillset](start/installation.md) compares the native global, Homebrew, GitHub asset, Bun, CI, local dependency, and contributor routes.
- [Start with Skillset](start/README.md) routes from installation into a first build, adoption, daily work, and deliberate shipping workflows.
- [Build versus activation](start/build-versus-activation.md) explains what Skillset writes and what remains a separate user or provider decision.

## I need to look something up

- [Generated reference](reference/README.md) routes to contract-owned CLI commands, feature support, schemas, and examples.
- [Configuration](configuration/README.md) explains workspace settings, source frontmatter, target overrides, and tools policy.
- [Source reference](reference/source/README.md) documents the canonical workspace layout, rules, and preprocessing.
- [CLI reference](reference/cli/README.md) lists every public command and its generated route pages.
- [Feature reference](reference/features/README.md) defines exact authoring, output, error, example, and caveat contracts by feature or workflow.
- [Feature support matrix](reference/support-matrix.md) shows registry-owned support across canonical provider targets.
- [Glossary](glossary.md) defines the source, build, destination, provider, and activation vocabulary.

## Something failed

- [Troubleshooting](troubleshooting.md) starts from source, drift, import, recovery, watch, CI, and activation symptoms.

## I need to ship or distribute work

- [Continuous integration](guides/continuous-integration.md) adds branch-aware readiness checks and bounds automatic [generated-output](glossary.md#generated-output) repair.
- [Serve a Skill Catalog Locally](guides/serving-skills.md) runs the repository’s read-only MCP server over stdio or loopback HTTP.
- [Publishing](guides/publishing.md) separates workspace releases, downstream distribution planning, and npm package publication.
- [Marketplaces](guides/marketplaces.md) verifies curated plugin entries and writes supported provider catalog indexes deliberately.
- [Generated-state rebuild](guides/generated-state-rebuild.md) gives the owner-reviewed, recoverable path from pre-v4 locks to current projection roles.

## I am contributing

- [Contributing](../CONTRIBUTING.md) covers setup, checks, source ownership, Changesets, and review expectations.
- [Development documentation](development/README.md) routes maintainers to documentation, schema, package, feature-system, and evidence guidance.
- [Project documentation](project/README.md) routes to the design tenets and active or archived plans.
- [Documentation system](development/documentation-system.md) defines authored and generated ownership, validation, migrations, and review.
- [Security policy](../SECURITY.md) gives the private vulnerability-reporting path.

## Detailed guides

These pages cover common author and maintainer workflows:

- [Compare Provider Capabilities](guides/provider-capabilities.md) explains semantic concepts, native aliases, fidelity and bundled fallback evidence.
- [Design an Agent Capability](guides/capability-design.md) helps choose the smallest artifact, write selection cues, and assess provider boundaries.
- [Build Your First Skill](start/quickstart.md) walks through the current first-author scaffold and build.
- [Import Existing Work](guides/importing.md) separates whole-repository adoption from one explicit source import.
- [Adopt Lint Rules](guides/lint-adoption.md) goes from a first rule to a shared preset, a CI check, and a verified refactor.
- [Development Loop](guides/development-loop.md) covers preview, write, watch, reconciliation, and recovery.
- [Interactive CLI](reference/features/interactive-cli.md) defines prompt eligibility and controlled-terminal behavior.
- [Package ownership](development/package-ownership.md) explains the compiler package boundaries used by maintainers.

Generated output does not grant runtime authority. Build commands render files without installing, trusting, activating, symlinking, or mutating user-level provider configuration. See [Build Versus Activation](start/build-versus-activation.md).
