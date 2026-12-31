---
id: 51
slug: serve-portable-skill-catalogs-separately-from-compilation
title: Serve Portable Skill Catalogs Separately From Compilation
status: accepted
created: 2026-12-31
updated: 2026-12-31
owners: ['[galligan](https://github.com/galligan)']
depends_on: [19, 36, 37, 47]
amends: [4, 28, 32]
---

# ADR-0051: Serve Portable Skill Catalogs Separately From Compilation

## Context

A team can distribute a versioned set of Agent Skills to MCP clients without installing a plugin on each machine. [SEP-2640](https://modelcontextprotocol.io/seps/2640-skills-extension) reached Final on [September 13, 2026](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2640). The [extension specification](https://github.com/modelcontextprotocol/ext-skills/blob/0daf88cf65b3ce45b75a8c76e05564561d758a62/specification/beta/skills.mdx) is separately versioned as Beta. Claude Code documents a [consumer](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers), including its own approval and scanning rules.

A provider copy can contain host-specific fields. Serving the source directory can expose draft material and bypass reference expansion. Starting a listener as part of a build would give every checkout the authority to distribute its contents.

## Decision

Skillset builds an explicitly requested, portable release catalog. A separate read-only server serves exactly one selected revision per request.

### Authority and adoption

This amends [ADR-0004](0004-core-library-boundary.md#placement-test). Core owns rendering, diagnostics and file provenance. A private server package owns the transport, a Web-standard fetch handler, a stdio entry and a catalog-source interface. Its command requires an explicit catalog. Build and check never import the server to start it, open a listener, publish, grant trust or run skill files. Serving never builds, repairs, installs or changes the workspace. First use reads local files. Bundles and object storage can implement the same interface without bringing filesystem APIs into the protocol core.

Adopt `io.modelcontextprotocol/skills` as a served contract under [ADR-0028](0028-open-standards-are-the-portability-floor.md#standard-adoption). This specializes [ADR-0032](0032-standards-compilation-is-inherent.md#applicable-adopted-standards-derive-from-source-and-the-registry) for distribution. Only an explicitly selected release catalog makes the transport applicable. The three inherent Agent file projections and the provider list stay unchanged. The compatibility registry records the pin, separately from file-profile selection and from evidence about individual clients.

Pin protocol `2026-07-28` and extension revision `0daf88cf65b3ce45b75a8c76e05564561d758a62` with SHA-256 `6e33a33762783a02dc4c13c889dda5b8d7c525649012cf77da12d80c04ce6851`. Change the registry lifecycle from candidate to adopted with the local implementation after offline rendering, negative fixtures and a real SDK client have exercised the contract over both transports. Test the pinned bytes offline. Upgrade only by reviewing the upstream diff and rerunning those checks. Retiring the pin stops new catalog builds with an explicit diagnostic and leaves reviewed releases intact. A client-specific acceptance claim needs evidence from that client.

### Release files and checks

A workspace opts into the `mcp` build output with `compile.mcp` specifying the release version and full source commit. These are explicit inputs so two checkouts can reproduce the same revision without consulting Git, the clock or a remote. An eventual publisher must verify the declaration against the release it promotes. A commit cannot contain its own future hash.

Write `mcp/workspace/manifest.json` for standalone skills and `mcp/plugins/<plugin>/manifest.json` per plugin with skills. Each catalog contains a portable `skills/` tree. Use the Agent Skills rendering before any provider delta, strip source controls, expand shared references, and include every supporting file, including scripts, tests and binary assets. Keep drafts, project-use copies and generated bookkeeping outside the catalog. A flat list identifies each published skill by its `skill://…/<name>/SKILL.md` URI. Preserve nested paths, include nested resources in the enclosing inventory and never infer a separate publication from a supporting filename alone.

Copy the rendered frontmatter object verbatim. List every resource exactly once per skill with its URI, byte length and SHA-256 digest. Use one per-file digest calculation for the manifest and lock entry. Retain the existing aggregate hash over paths, modes and bytes to protect writes and cleanup. Check the manifest and files for drift together.

Only workspaces requesting this output get the serving checks. Fail for mismatched directory and name, unsafe or ambiguous output, more than 512 files or more than 16 MiB per skill. The last two are conservative build errors for the extension's interoperability bounds. Report named consumer limits separately as warnings, including the 100-skill catalog limit. Label older client constraints with their observation date. Never drop a file to satisfy one client.

### Client contract

Support `skills/list`, `skills/get` and `resources/read`. The static inventory supplies all file URIs, so omit optional directory reads and their capability. Offer `resources/list` with `skill://` entry points and server instructions for clients without the extension. Omit a tool-based skill fallback to keep approval and discovery on the resource path. SET-887 owns future search. A feedback tool (SET-866) is independent and requires an available endpoint and explicit confirmation.

Use stdio or stateless Streamable HTTP. The local HTTP command binds to loopback. Serve the collection at `/gh/<owner>/<repo>` on the same host as its browser page. Resolve known collections only. Include version and commit, explicit cache scope and lifetime for skill results, and vary HTTP responses on Accept. Browser HTML shares the route. Stream probes take precedence over HTML and receive a method response when no stream is offered. Keep a separate endpoint as a contingency only if client testing requires it.

Phase one serves public collections without credentials. An authorization hook precedes discovery and reads. In phase two, SET-861 adds bearer access and OAuth protected-resource metadata, verifies tokens from a configured issuer and restricts listing and reading to the same grants. A deployment may use a shared identity provider. The server issues no tokens. Public routes remain available.

## Consequences

SET-856 refreshes evidence independently. Together these decisions unblock SET-857 checks and SET-858 rendering, then SET-859 local serving. Static output costs additional disk space and records the same digest in two places. It also makes the release auditable without exposing an authoring checkout.

The self-hostable server stops at reading a revision. SET-862 covers deployment adapters. SET-864 defines how a publisher may promote a verified release when its release commit reaches main. Write immutable blobs and the revision before changing the live pointer. SET-865 starts with a self-hosted pilot serving one reviewed repository. SET-863 covers the separate hosted application, including accounts, private collections, profiles and forks. These operations each require separate authority. No rollout or trust follows from this decision.

## References

- [Builds do not imply trust](../project/tenets.md#builds-do-not-imply-trust) separates generating artifacts from activating them.
- [ADR-0019](0019-deterministic-projection-and-adapter-conformance.md#projection-comparison) defines deterministic comparisons.
- [ADR-0036](0036-plugin-skills-belong-to-the-standard-package.md#decision) and [ADR-0037](0037-one-shared-plugin-package-per-plugin.md#one-writer-per-path) keep package and workspace ownership distinct.
- [ADR-0047](0047-public-registry-ships-data-only.md#decision) keeps evidence in the private provider registry and the public data contract separate.
