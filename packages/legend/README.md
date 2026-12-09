# @skillset/legend

The v1 Skillset legend describes recorded evidence about Claude, Codex, and Cursor: hook events, hook payload fields, and session environment variables. It does not install hooks, load provider runtimes, or expose the Skillset compiler.

```js
import { hooks } from "@skillset/legend/hooks";

const prompt = hooks.events["UserPromptSubmit"];
console.log(prompt?.providers.cursor.nativeName);
```

The package requires Node 18 or later for Node ESM consumers and also works in Bun. Payload fields, hook placements, session environment variables, hosts, the provider list and worktree capabilities are exported the same way from `@skillset/legend/payloads`, `@skillset/legend/placements`, `@skillset/legend/sessions`, `@skillset/legend/hosts`, `@skillset/legend/providers` and `@skillset/legend/worktrees`. Raw data and schema are available at `@skillset/legend/<name>.json` and `@skillset/legend/<name>.schema.json` for `hooks`, `payloads`, `placements`, `providers`, `sessions`, `hosts`, and `worktrees`, matching the [commit-pinned Git contract](https://github.com/outfitter-dev/skillset/tree/main/docs/reference/legend). Treat the exported data as read-only and check for absent keys when looking up dynamic names.

`@skillset/legend/hooks` also exports `readHookPayload(target, payload)`, which reads one parsed hook payload into the legend's field names. Every field comes back with a status, and prompt or message text is withheld unless you pass `{ content: true }`. See [Read A Hook Payload](https://github.com/outfitter-dev/skillset/tree/main/docs/reference/legend#read-a-hook-payload).

`@skillset/legend/sessions` also exports `readSessionEnv(env)`, which reports the session environment variables that are set, grouped by provider. You pass the environment in, and personal data such as the signed-in email is withheld unless you pass `{ personal: true }`. See [Read A Session Environment](https://github.com/outfitter-dev/skillset/tree/main/docs/reference/legend#read-a-session-environment).

`@skillset/legend/hosts` also exports `readHostEnv(env)`, which reports the terminal, multiplexer, editor or agent workspace app the environment says a process runs inside, with the session, window, tab or pane each one reports. See [Read A Host Environment](https://github.com/outfitter-dev/skillset/tree/main/docs/reference/legend#read-a-host-environment).

`@skillset/legend/providers` lists every agent app and workspace host the legend knows about, including ones Skillset does not render to, with each provider's capabilities and where its release version and facts can be read. See [Providers](https://github.com/outfitter-dev/skillset/tree/main/docs/reference/legend#providers).

Install it with `npm install @skillset/legend` or `bun add @skillset/legend`. It is released on its own, apart from Skillset's coordinated npm release set, so pin an exact version.

For one provider, `@skillset/legend/claude`, `/codex` and `/cursor` each export that provider's native hook facts, event and payload field mappings, and session environment variables. The package root exports the three as `claude`, `codex` and `cursor`. See [One Provider](https://github.com/outfitter-dev/skillset/tree/main/docs/reference/legend#one-provider).
