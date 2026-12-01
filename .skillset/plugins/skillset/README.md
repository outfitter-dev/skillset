# Skillset Plugin

This plugin teaches your coding agent how to use [Skillset](https://github.com/outfitter-dev/skillset), a compiler that turns one source tree of skills, rules, agents, hooks, and plugins into native Claude, Codex, and Cursor output.

## Install the CLI

The `skillset` skill drives the `skillset` command line tool. Install it from npm for workspace operations:

```bash
npm install --global skillset
skillset --version
```

Homebrew, Bun, and per-repository installs are covered in the [installation guide](https://github.com/outfitter-dev/skillset/blob/main/docs/start/installation.md).

## What the skill covers

The `skillset` router selects the workflow. `skillset-init` owns repository setup and adoption/import; `skillset-maintain` owns build/check/drift and recovery. Setup and maintenance bundle shared preflight and references. `skillset-provider-capabilities` compares semantic concepts and native terminology using structured lookup or its generated bundled reference without requiring a CLI installation. The family explains how to:

- set up a workspace with `skillset init` and add skills, rules, agents, hooks, and plugins with `skillset new`;
- preview and write generated output with `skillset build` and `skillset build --yes`, and verify it with `skillset check`;
- repair stale, missing, or hand-edited generated files with `skillset build --repair`, `skillset resolve`, and `skillset restore`;
- record changes and cut releases with `skillset change` and `skillset release`;
- import existing provider skills and plugins, and check marketplace catalogs;
- compare provider realizations, fidelity limits and canonical source boundaries without inventing support.

`skillset-provider-capabilities` compares native fields, portable representations, and fidelity across providers. It uses an eligible installed CLI or the bundled offline reference; comparison alone does not require installation.

The plugin never installs, trusts, or enables anything in your user-level agent config.
