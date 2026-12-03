---
slug: provider-host-resolution
title: Provider and Host Resolution
status: draft
created: 2026-12-03
updated: 2026-12-03
owners: ['[galligan](https://github.com/galligan)']
depends_on: [47]
---

# ADR: Provider and Host Resolution

## Context

Treads detects host apps by reading inherited environment markers and mapping their location fields. Other consumers need the same facts, without a dependency on Treads or the Skillset compiler. The [December 2 design](https://linear.app/outfitter/document/design-skillset-layers-and-the-publish-build-and-config-jobs-131286df041e) assigns those facts to the registry and their interpretation to a resolver.

## Proposed decision

The data-only registry owns the host catalog. Its order records the precedence used to present matches, with explicit suppression where a host would otherwise be mistaken for a component it is built on. Each record carries the basis for its markers and fields. Fixture parity establishes compatibility with the inherited contract. Live verification remains a separate claim.

The candidate `@skillset/providers/hosts` subpath takes an environment explicitly and returns host names and mapped location fields. It performs no import-time I/O, reads no ambient environment, and exposes no unmapped environment values. A location is an inherited claim that may be stale. Agent identity, liveness, and delivery remain consumer concerns.

The private prototype lives under `examples/provider-hosts`, outside the CLI release workspaces. It reads the registry source directly while the [accepted registry contract](../0047-public-registry-ships-data-only.md) exposes only hooks. For an installed package, the registry would expose a versioned `@skillset/registry/hosts` data entry point and the provider resolver would depend on that registry version exactly. The resolver would import the data by package subpath so the installed packages work independently of their checkout paths. Keep both packages outside the CLI release set.

## Evidence

[SET-914](https://linear.app/outfitter/issue/SET-914) owns host detection and fixture parity. [SET-913](https://linear.app/outfitter/issue/SET-913) owns the broader package boundary and runtime payload readers. [OUT-577](https://linear.app/outfitter/issue/OUT-577) owns the consumer cutover.
