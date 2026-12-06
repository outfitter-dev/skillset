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

The npm package is not published. To test the data package, build and pack it from a Skillset checkout with dependencies installed:

```bash
bun run build:legend
(cd packages/legend && bun pm pack --ignore-scripts)
```

From an empty consumer project, install the resulting tarball with `npm install /path/to/skillset-legend-0.0.0.tgz` or `bun add /path/to/skillset-legend-0.0.0.tgz`. Use the named ESM export in Node 18 or later or in Bun:

```js
import { hooks } from "@skillset/legend/hooks";

console.log(hooks.events["UserPromptSubmit"]?.providers.cursor.nativeName);
```

TypeScript declarations come with the ESM export. Dynamic lookups can return `undefined`; guard a key before using its value. Resolve the raw files through `@skillset/legend/hooks.json` and `@skillset/legend/hooks.schema.json`. These are byte-for-byte copies of the Git files. The [payload fields](#payload-fields) and [session environment variables](#session-environment-variables) legends follow the same pattern under `payloads` and `sessions`. No other subpaths are public. Bun can also read package metadata directly; it is not a registry API.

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

Evidence in both legends carries a `retrieved` date instead of a content digest. Documentation URLs help you find the source, Codex source links are pinned to a full commit, and the Skillset SHA pins the legend facts.
