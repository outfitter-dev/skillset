---
description: Pin and consume Skillset's v1 Claude, Codex, and Cursor hooks, payload field, and session legends without installing Skillset.
---

# Hooks Legend

The [v1 hooks legend](v1/hooks.json) and its [JSON Schema](v1/hooks.schema.json) describe the provider evidence recorded at a Skillset commit. They are data files, not an authoring interface or a complete inventory of the providers' current releases.

## Download And Validate

Download both files from the **same full Skillset Git commit SHA**. If starting from a tag, resolve it to its commit and pin that SHA; do not pin a moving branch.

```bash
ref=YOUR_FULL_SKILLSET_GIT_COMMIT_SHA
base="https://raw.githubusercontent.com/outfitter-dev/skillset/$ref/docs/reference/legend/v1"
curl -fsSLO "$base/hooks.json"
curl -fsSLO "$base/hooks.schema.json"
```

Once downloaded, validate and query the files offline. This example requires Python and the `jsonschema` library, not Skillset or a provider runtime.

```python
import json
from pathlib import Path

from jsonschema import Draft202012Validator

legend = json.loads(Path("hooks.json").read_text())
schema = json.loads(Path("hooks.schema.json").read_text())
Draft202012Validator.check_schema(schema)
Draft202012Validator(schema).validate(legend)

for target in legend["targets"]:
    prompt = legend["events"]["UserPromptSubmit"]["providers"][target]
    tool = legend["events"]["PreToolUse"]["providers"][target]
    native = legend["providers"][target]["events"][tool["nativeName"]]
    print(target, prompt["nativeName"], native["matcher"], native["handlerTypes"])

cursor = legend["providers"]["cursor"]
names = cursor["nativeNamesByAlias"]["beforeSubmitPrompt"]
ids = sorted({event_id for name in names for event_id in cursor["events"][name]["skillsetEventIds"]})
assert "UserPromptSubmit" in ids and "BeforeSubmitPrompt" in ids
print("Cursor reverse lookup:", ids)

workspace = legend["events"]["WorkspaceOpen"]["providers"]
assert workspace["cursor"]["fidelity"] == "provider-only"
assert workspace["codex"]["fidelity"] == "unavailable"
assert legend["events"]["BeforeSubmitPrompt"]["providers"]["cursor"]["fidelity"] == "unknown"
```

## Use A Local Package

Released versions install from npm with `npm install @skillset/legend` or `bun add @skillset/legend`; see [Release the legend](../../development/package-releases.md#release-the-legend). To test data that is not released yet, build and pack it from a Skillset checkout with dependencies installed:

```bash
bun run build:legend
(cd packages/legend && bun pm pack --ignore-scripts)
```

From an empty consumer project, install the resulting tarball with `npm install /path/to/skillset-legend-0.0.0.tgz` or `bun add /path/to/skillset-legend-0.0.0.tgz`. Use the named ESM export in Node 18 or later or in Bun:

```js
import { hooks } from "@skillset/legend/hooks";

console.log(hooks.events["UserPromptSubmit"]?.providers.cursor.nativeName);
```

TypeScript declarations come with the ESM export. Dynamic lookups can return `undefined`; guard a key before using its value. Resolve the raw files through `@skillset/legend/hooks.json` and `@skillset/legend/hooks.schema.json`. These are byte-for-byte copies of the Git files. The [payload fields](#payload-fields), [hook placements](#hook-placements), [session environment variables](#session-environment-variables), [hosts](#hosts) and [worktree capabilities](#worktree-capabilities) legends follow the same pattern under `payloads`, `placements`, `sessions`, `hosts` and `worktrees`. No other subpaths are public. Bun can also read package metadata directly; it is not a registry API.

`bun run check:pack` tests the tarball in clean consumers and compares every JSON file against `HEAD`. Set `SKILLSET_LEGEND_NODE` to a Node executable to check a specific version, such as the 18.0.0 floor.

## Read The Results

- `events[id].providers[target]` resolves a Skillset event ID. A `nativeName` records name resolution, not behavioral equivalence or a guarantee that an arbitrary hook definition renders. Read `fidelity` together with `scope` and `reason`.
- `providers[target].events[nativeName]` records native matcher, handler, and payload facts and all matching `skillsetEventIds`. Use `nativeNamesByAlias` for exact alias lookup. Keep every returned match instead of choosing the first one.
- `provider-only` is a reviewed native relationship without a portability claim. `unavailable` is a reviewed absence within the stated scope. `unknown` means no current reviewed claim, even when name resolution is known.
- `placement.skillsetWrites.plugin` is relative to the generated plugin. It is not a provider read location. Installed runtime behavior is outside this legend.
- `field-inventory` lists observed fields, not an upstream schema or a validation contract. A null `required` flag means requiredness is unknown. Where provided, `schemaRef` pins upstream schema bytes separately.
- `evidenceIds` join to `evidence`. Its digests fingerprint the recorded facts, not the live documentation pages. Documentation URLs help you find the source; the Skillset SHA pins the legend facts.

## Payload Fields

The [payload fields legend](v1/payloads.json) and its [JSON Schema](v1/payloads.schema.json) say which native hook input field carries a shared meaning on each provider, such as the conversation, the turn, or the subagent. Download, pin, and validate them the same way as the hooks legend.

```js
import { payloads } from "@skillset/legend/payloads";

for (const target of payloads.targets) {
  const turn = payloads.fields.turnId?.providers[target];
  console.log(target, turn?.fidelity, turn?.nativeFields, turn?.scope);
}
```

- `fields[id].providers[target]` answers one question for one provider. `nativeFields` names the hook input fields to read, and `scope` names the events that carry them.
- `equivalent` means the native field carries the meaning throughout the stated scope. `partial` means it does so with the limit given in `reason`. `unavailable` is a reviewed absence, and `unknown` means no reviewed claim. Both leave `nativeFields` empty.
- `values` lists the provider's own documented values. Providers that share a field name can still differ in values, as `sessionEndReason` shows.
- The legend maps field names and meanings. It does not normalize values, and it is not a complete inventory of any provider's hook input.
- `kind` says what a value looks like: a single-line `token`, a `path`, a `boolean`, or free `text` such as the prompt. `events`, where present, lists the native events that carry the field (`only`) or the ones that do not (`except`). `scope` says the same thing in prose.

### Read A Hook Payload

`readHookPayload` reads one parsed hook payload against these two legends and returns every legend field with a status.

```js
import { readHookPayload } from "@skillset/legend/hooks";

const reading = readHookPayload("codex", JSON.parse(stdin));
if (reading.ok) {
  const conversation = reading.fields.conversationId;
  if (conversation?.status === "read") {
    console.log(reading.nativeEvent, conversation.value);
  }
}
```

- `read` carries the value, the native field it came from, and the mapping's fidelity. `absent` means the event should carry the field and the payload has none.
- `outOfScope` means the legend says this event does not carry the field. The reader does not read a same-named key there, and `present` says whether one was sent. A payload without a valid event name has every event-scoped field out of scope.
- `invalid` means the value is not of the field's kind: a token longer than 256 characters, a path longer than 4096, either with a line break or control character, or the wrong type. The value is not returned.
- `withheld` means a `text` field was present. Pass `{ content: true }` as the third argument to receive prompt and message text; by default the result holds identifiers and paths only.
- `unavailable` and `unknown` repeat the legend: the provider has no such field, or none has been reviewed.
- `events` lists the legend events whose native name matches. It is empty for a native event the hooks legend does not record, and holds two names where a provider uses one native event for two legend events.
- Only the native field names the legend lists for the target are read, so `sessionId` is never taken for `session_id`. A payload that is not an object, or a target the legend does not cover, returns `{ ok: false, error }`.

The reader does no I/O and does not check where the payload came from. `readHookPayloadWith` is the same function with the two legends passed in, for a caller that pins its own copy of the data.

## Hook Placements

The [placements legend](v1/placements.json) and its [JSON Schema](v1/placements.schema.json) list the places each provider reads hooks from, and say whether a hook that ships in a plugin behaves the same as one written in a settings or config file.

```js
import { placements } from "@skillset/legend/placements";

const { pluginParity } = placements.providers.codex;
const differences = Object.entries(pluginParity).filter(([, entry]) => entry.parity === "differs");
console.log(differences.map(([aspect, entry]) => `${aspect}: ${entry.detail}`));
```

- `placements` names each hook location the provider documents, such as `user`, `project`, `managed` and `plugin`. The names are the provider's own, so they differ between providers.
- `pluginParity` has one entry for each key in `aspects`, such as `events`, `handlers`, `trust`, `environment` and `merging`.
- `parity` is `same` when the provider documents the same behavior for plugin hooks, `differs` when it documents a difference, and `undocumented` when the provider's documentation does not say. `undocumented` is not `same`: test the behavior before relying on it.
- `detail` states the documented behavior, and `evidenceIds` point at the provider pages it came from.

The legend records what the provider documentation says on the date in each evidence record. It was not checked against a running provider.

## Session Environment Variables

The [sessions legend](v1/sessions.json) and its [JSON Schema](v1/sessions.schema.json) list the environment variables each provider sets for the commands, hooks, and plugins it runs, with the role each one plays.

```js
import { sessions } from "@skillset/legend/sessions";

const { envVars } = sessions.providers.claude;
const sessionIds = Object.entries(envVars).filter(([, envVar]) => envVar.role === "session-id" && envVar.status !== "unverified");
console.log(sessionIds.map(([name]) => name));
```

- `status` says how the name is known. `documented` comes from provider documentation, `source` from provider source pinned to a commit, and `unverified` means a consumer reads the name but no public provider source has been reviewed. Do not build on an `unverified` name without checking it yourself.
- `setIn` names the processes that receive the variable. A variable set for hook commands is not necessarily set for tool commands or MCP servers.
- `hookField` names the hook input field documented to hold the same value.
- An inherited environment variable is not proof of where a process runs. A shared daemon or background job can carry another session's values.

### Read A Session Environment

`readSessionEnv` reads an environment against this legend and returns, for each provider, the listed variables that are set.

```js
import { readSessionEnv } from "@skillset/legend/sessions";

const { providers } = readSessionEnv(process.env);
const session = providers.claude?.vars.CLAUDE_CODE_SESSION_ID;
if (session?.status === "read") {
  console.log(session.role, session.value, session.evidence);
}
```

- Pass the environment yourself. The reader never reads `process.env`, and it reads only exact names from the legend, so `claude_code_session_id` and unrelated variables are ignored. A variable that is not set is left out.
- `read` carries the value with its `role`, the legend's `evidence` (`documented`, `source` or `unverified`) and `hookField` where the legend names one. `matchesRecordedValue` is present when the legend records the value the provider sets, such as `CLAUDECODE=1`.
- `invalid` means the value is empty, longer than 4096 characters, or has a line break or control character. The value is not returned.
- `withheld` means the variable holds personal data, such as `CURSOR_USER_EMAIL`. Pass `{ personal: true }` as the second argument to receive it.
- `sharedWith` lists the other providers whose legend has the same name. `CLAUDE_PLUGIN_ROOT` is set by both Claude Code and Codex, so the name alone does not say which one started the process.
- `distinctive` is true for a provider when a variable was read that only its legend lists, that has a `setIn`, and that is not `unverified`. It is a hint. More than one provider can be distinctive in the same environment, for example when one agent starts another, and an inherited value proves nothing about where the process runs now.

The reader does no I/O. `readSessionEnvWith` is the same function with the legend passed in.

Evidence in both legends carries a `retrieved` date instead of a content digest. Documentation URLs help you find the source, Codex source links are pinned to a full commit, and the Skillset SHA pins the legend facts.

## Hosts

The [hosts legend](v1/hosts.json) and its [JSON Schema](v1/hosts.schema.json) list the apps an agent can run inside, such as a terminal, a multiplexer, an editor or an agent workspace app, with the environment variables each one sets.

```js
import { hosts } from "@skillset/legend/hosts";

const tmux = hosts.hosts.find((host) => host.id === "tmux");
console.log(tmux?.markers, tmux?.fields.pane);
```

- `markers` are the variables that say the host is present. A marker is a name, or a name with the exact value it must have.
- `fields` maps a location field, such as `session`, `window`, `tab`, `pane` or `worktree`, to the variables that can hold it, in the order to try them. `locationFields` lists every field name in a fixed order.
- `hides` names the hosts this one is built on. When both are detected, only the outer one is reported.
- `envPrefixes` lists the name prefixes the host uses for its own variables, for a consumer that wants to pass a host's variables through to another process. It is not a filter for credentials: check names yourself before forwarding values.
- `evidence.status` is `inherited` for every host. The names were carried over from the Treads project, with the source it used in `evidence.source`, and have not been reviewed against each app's own documentation.

### Read A Host Environment

`readHostEnv` reads an environment against this legend and returns the hosts it finds, with the location each one reports.

```js
import { readHostEnv } from "@skillset/legend/hosts";

for (const { host, fields, sources } of readHostEnv(process.env).hosts) {
  console.log(host, fields.pane, sources.pane);
}
```

- Pass the environment yourself. The reader never reads `process.env`, and it reads only exact names from the legend.
- Hosts come back in legend order. Values are trimmed and a blank value counts as unset.
- A location value longer than 4096 characters, or with a line break or control character, is skipped and the next variable for that field is tried. `sources` names the variable each field came from.
- These are inherited claims. A multiplexer server or a background job can carry another pane's variables, so nothing here says the location is still alive.

The reader does no I/O. `readHostEnvWith` is the same function with the legend passed in.

## Worktree Capabilities

The [worktrees legend](v1/worktrees.json) and its [JSON Schema](v1/worktrees.schema.json) say what each provider does when it creates or removes a worktree: run setup commands, run teardown commands, copy files Git ignores, and link directories from the main checkout.

```js
import { worktrees } from "@skillset/legend/worktrees";

for (const target of worktrees.targets) {
  const copy = worktrees.providers[target]?.capabilities["share.copy"];
  console.log(target, copy?.support, copy?.activatingSurface);
}
```

- `capabilities` has one entry for each key in `intents`: `setup`, `teardown`, `share.copy` and `share.link`.
- `support` is `supported` when the provider documents the behavior for the stated boundary, `limited` when it documents it only for some paths or with conditions, `observed` when it was seen in a released app but is not documented, and `unsupported` when the provider documents no way to do it. An `observed` fact cites evidence with the `observed` basis.
- `activatingSurface` names the file or setting that turns the behavior on, such as `.worktreeinclude` or `.cursor/worktrees.json`, and is `null` when the intent is unsupported. `lifecyclePath` says which provider path runs it, and `platformBoundary` which worktrees the fact covers. A Claude Code `SessionStart` hook runs for every session, not only in new worktrees, so its setup is `limited`.
- `caveat` states the condition a consumer must handle, such as idempotent commands or a cleanup pass that removes worktrees with uncommitted work.

Cursor's worktree documentation now redirects to docs.grok.com, and Grok Build reads the same `.cursor/worktrees.json` file. The legend records both targets with the same source page.

## Providers

The [providers legend](v1/providers.json) and its [JSON Schema](v1/providers.schema.json) list every agent app and workspace host the legend knows about, including ones Skillset does not render to. Each entry records its capabilities under the provider umbrella, where its release version can be read, and its fact sources in fidelity order.

```js
import { providers } from "@skillset/legend/providers";

const t3code = providers.providers.find((provider) => provider.id === "t3code");
console.log(t3code?.capabilities, t3code?.version.locator, t3code?.sources[0]?.locator);
```

- `rendered` is true for the providers Skillset renders output for. Those are the `targets` of the hooks, payloads, sessions and placements legends. A provider with `rendered: false` has no column in those four legends.
- `capabilities` expresses what the provider does under the broader provider umbrella: `agent` (runs an AI coding agent runtime directly), `host` (wraps or orchestrates agents as a workspace host and sets markers recorded in the `hosts` legend), `hooks` (exposes lifecycle hooks), and `worktrees` (manages Git worktrees with facts recorded in the `worktrees` legend).
- `version` says where the current release version is read from in one fetch: an npm package (`npm`), a URL whose body is the version (`text`), a URL returning JSON with the version at `field` (`json`), or an install script with the version written into it (`script`). `command` is the app's own command that prints its version, when it has one.
- `sources` lists where facts can be read, best first. `kind` says what the source is: `cli` (the released app describes itself), `schema` (a published JSON Schema or OpenAPI document), `types` (type declarations shipped in a released package), `source` (source code at a commit), `documented` (vendor documentation) or `observed` (payloads captured from a running app). `rung` orders sources by fidelity, 1 highest. `subjects` names the kinds of fact the source can supply.
- `retrieved` is the day the version pointer and sources were last checked to exist.

This legend lists sources. It holds no facts read from them, and a listed source does not mean the other legends carry facts for that provider.

## One Provider

Each provider has its own entry point for a consumer that works with one provider only. It holds that provider's part of each legend, with native names and no normalization.

```js
import { envVars, hookEvents, hooks, payloadFields } from "@skillset/legend/codex";

console.log(Object.keys(hooks.events)); // Codex's native hook events
console.log(hookEvents.UserPromptSubmit?.nativeName);
console.log(payloadFields.conversationId?.nativeFields);
console.log(envVars.CODEX_THREAD_ID?.role);
```

- `hooks` is the provider's entry in the hooks legend: config shape, handler types and native events.
- `hookEvents` and `payloadFields` are keyed by the legend's event and field names. Each value is that provider's mapping, including `unavailable` and `unknown` entries, so a missing native name is a recorded fact and not a gap.
- `envVars` is the provider's entry in the sessions legend.
- `target` is the provider's name, and the module also exports all of the above as one object named after it.

The package root exports those objects together: `import { claude, codex, cursor } from "@skillset/legend"`. The provider entry points are views over the same data as `@skillset/legend/hooks`, `/payloads` and `/sessions`, so `codex.envVars` and `sessions.providers.codex.envVars` are the same object.
