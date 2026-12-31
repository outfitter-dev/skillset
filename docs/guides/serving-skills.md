---
description: Build a portable skill catalog and inspect it locally over stdio or loopback Streamable HTTP from a Skillset checkout.
---

# Serve a Skill Catalog Locally

Start with a reviewed catalog from a workspace you trust. The private `@skillset/mcp` package in this repository reads an existing manifest. It has no install step in a provider, no automatic publication and no access to your authoring configuration. Serving is a separate decision from [building and checking](../start/build-versus-activation.md).

## Build and review the release

Set [`compile.mcp`](../configuration/project-configuration.md#select-providers) in the content workspace. Choose a version and the exact source commit you intend to distribute. The compiler records the supplied values. It does not verify the Git history behind them.

```sh
skillset build --yes
skillset check
```

Open `mcp/workspace/manifest.json` for standalone skills or `mcp/plugins/<id>/manifest.json` for a plugin. Keep the adjacent `skills/` directory with it. Review the rendered text and every listed resource before serving. Scripts, tests, archives, hidden files and binary content can all travel with a skill. The [serving checks](../reference/features/skills.md#mcp-serving-checks) report incompatibilities without trimming the inventory. On each read, the server checks the byte length and digest against the manifest. For a primary `SKILL.md` it also compares the parsed frontmatter with the listing. These checks cannot establish who supplied the manifest or whether the content is safe to use.

## Start one local transport

Use a Skillset source checkout with its pinned Bun and workspace dependencies installed. From the repository root, pass the absolute path of the selected manifest. The command lives in this checkout and is independent of the installed compiler.

For stdio, configure the client to launch the following command with the checkout as its working directory.

```sh
bun run skillset:serve /absolute/path/to/mcp/workspace/manifest.json
```

Standard output carries only protocol messages. Close the client connection to stop the process.

Check the client's message size limit when serving large files. The TypeScript SDK 2.4.0 stdio client defaults to a 10 MiB read buffer. A skill within the 16 MiB catalog limit can still exceed that buffer because a binary response includes base64 encoding. In a local test with a 16,777,085-byte binary, the default client rejected the response. Setting `maxBufferSize: 24 * 1024 * 1024` on `StdioClientTransport` let that client read it. Streamable HTTP also passed with the default client. Size the buffer for the encoded response and the client's memory budget.

For Streamable HTTP, choose the collection path you want the local server to answer.

```sh
bun run skillset:serve /absolute/path/to/mcp/plugins/kit/manifest.json --http /gh/example/kit
```

The command prints a URL on standard error. It binds to `127.0.0.1` on an available port. To choose a port, add `--port 8123`. Open the printed URL in a browser to inspect the skill descriptions, file lists, version and commit. Select the address under **Connect** and copy it into a local MCP client using Streamable HTTP. Both use the same URL, including the collection path. Other collection paths return 404. No credentials are required, so any process with access to that socket can read the catalog. Stop the command with Control-C. Restart it after changing releases.

Both transports use a fixed inventory. A missing file, changed size or SHA-256 mismatch fails the read. Unlisted files stay inaccessible. The server does not repair files, execute skill scripts or change the source. If a read fails, stop the server and check the content workspace before trying again.

## Verify the protocol

From the repository root, run the local conformance tests.

```sh
bun run test:focused -- packages/mcp/src/__tests__/*.test.ts
```

The tests compile a fixture and drive the workspace command over stdio and the HTTP entry over a real loopback socket. The tests pin the official TypeScript SDK 2.4.0 client to `2026-07-28` with `versionNegotiation: { mode: { pin: "2026-07-28" } }`. They check `ttlMs` and `cacheScope`, call `skills/list` and `skills/get`, and compare every `resources/read` result with the released bytes and digest. The [Skills extension](https://github.com/modelcontextprotocol/ext-skills/blob/0daf88cf65b3ce45b75a8c76e05564561d758a62/specification/beta/skills.mdx) advertises static inventories. Directory reads and a tool-based discovery fallback are absent.

With its default settings, the same client negotiated `2025-11-25` over both transports in local testing. It could still list and read skills, but the listing lacked the newer cache hints. Clients without the extension can use the server instructions, `resources/list` and `skill://` entry points.

### Check a client separately

[Claude Code](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers) documents direct MCP skills starting in version 2.1.331. A compatible interactive session can show `<server>:<skill>`. The user controls approval, which can depend on the version and permission mode. The December 31, 2026 documentation excludes `-p`, GitHub Actions and the Agent SDK. Some cloud sessions support skills subject to the connection, plan and settings. The [implementations list](https://github.com/modelcontextprotocol/ext-skills/blob/main/docs/implementations.md) describes ChatGPT and Codex runtime support as planned. The former OpenAI plugin-submission import flow is withdrawn.

A server marked `Pending approval` by `claude mcp list` has been discovered in configuration. The client still needs permission before it can connect. For an authorized acceptance check, record the client version, connection type, exact release and observed skill names for each transport. Verify the client can inspect the skill and that its approval boundary remains intact. For a shared browser and MCP URL, record the probe method, Accept header and status without recording any credentials. Successful SDK traffic alone cannot establish a particular client's behavior. A hosted connector cannot reach a loopback listener on another machine.

## Embed the Web handler

`createSkillsetHandler({ source })` returns a Web-standard `fetch(request)` handler. Supply a function that resolves the exact `/gh/<owner>/<repo>` path to a catalog, or returns `undefined` for an unknown collection. The default directory uses the selected manifest and reads no skill content. It shows the path without trusting forwarded host headers. The local command also knows the listener address, so it can display a complete URL. A host may supply an authorization hook and a custom page renderer. Only a browser GET accepting `text/html` receives HTML. An MCP probe or GET accepting event streams receives 405 with `Allow: GET, POST`, even if the client also accepts HTML. HTTP replies vary on Accept and disable storage. Catalog replies identify the version and commit in `Skillset-Version` and `Skillset-Commit`. Stdio carries the release in `_meta["sh.skillset/release"]` on results.

`r2CatalogSource(bucket)` uses a read-only `get` interface. For `/gh/example/kit`, the pointer at `gh/example/kit/live.json` contains `version`, `commit`, `manifestDigest` and `publishedAt`. Each request verifies the exact bytes of `gh/example/kit/revisions/<version>.json` against the pointer's `sha256:<hex>` digest and checks the release identity. Resources come from `gh/example/kit/blobs/sha256/<hex>`. The adapter never updates the pointer or uploads files. Its tests use an in-memory bucket.
