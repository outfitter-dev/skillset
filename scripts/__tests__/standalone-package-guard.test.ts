import { describe, expect, test } from "bun:test";

import {
  isStandaloneSourcePath,
  scanStandaloneManifest,
  scanStandaloneSource,
} from "../standalone-package-guard";

const file = "packages/legend/src/read-host-env.ts";
const rules = (content: string, path = file) =>
  scanStandaloneSource(path, content).map(({ rule, line }) => `${rule}:${line}`);

describe("standalone package guard", () => {
  test("scans source files inside standalone packages only", () => {
    expect(isStandaloneSourcePath(file)).toBe(true);
    expect(isStandaloneSourcePath("packages/legend/dist/hooks.js")).toBe(true);
    expect(isStandaloneSourcePath("packages/legend/README.md")).toBe(false);
    expect(isStandaloneSourcePath("packages/legendary/src/index.ts")).toBe(false);
    expect(isStandaloneSourcePath("packages/core/src/build.ts")).toBe(false);
  });

  test("rejects an import from the compiler", () => {
    expect(scanStandaloneSource(file, 'import { build } from "@skillset/core";')).toEqual([
      {
        file,
        line: 1,
        rule: "import",
        text: '"@skillset/core" is not a relative file inside packages/legend',
      },
    ]);
    expect(rules('import { build } from "../../core/src/build";')).toEqual(["import:1"]);
    expect(rules('export * from "../../schema/src/index";')).toEqual(["import:1"]);
    expect(rules('import type { Target } from "@skillset/schema";')).toEqual(["import:1"]);
    expect(rules('type Target = import("@skillset/schema").Target;')).toEqual(["import:1"]);
  });

  test("rejects file, process and network modules and other packages", () => {
    expect(rules('import { readFile } from "node:fs/promises";')).toEqual(["import:1"]);
    expect(rules('import path from "path";')).toEqual(["import:1"]);
    expect(rules('import { $ } from "bun";')).toEqual(["import:1"]);
    expect(rules('const toml = await import("smol-toml");')).toEqual(["import:1"]);
    expect(rules("const loaded = await import(name);")).toEqual(["import:1"]);
    expect(rules('import fs = require("node:fs");')).toEqual(["import:1"]);
  });

  test("allows relative imports that stay inside the package", () => {
    expect(rules('import { hostFacts } from "./hosts";\nexport * from "../data/hooks.json";')).toEqual(
      []
    );
    expect(rules('import { x } from "../../legend/src/x";')).toEqual([]);
  });

  test("rejects ambient runtime access", () => {
    expect(rules("export const home = process.env.HOME;")).toEqual(["ambient-global:1"]);
    expect(rules("export const text = await Bun.file(path).text();")).toEqual(["ambient-global:1"]);
    expect(rules('export const load = () => fetch("https://example.com");')).toEqual([
      "ambient-global:1",
    ]);
    expect(rules('const fs = require("node:fs");')).toEqual(["ambient-global:1"]);
  });

  test("rejects runtime access through the global object", () => {
    expect(rules("export const home = globalThis.process.env.HOME;")).toEqual(["ambient-global:1"]);
    expect(rules('export const version = globalThis["Bun"].version;')).toEqual(["ambient-global:1"]);
    expect(rules("export const load = (url: string) => globalThis.fetch(url);")).toEqual([
      "ambient-global:1",
    ]);
    expect(rules("export const env = global.process.env;")).toEqual(["ambient-global:1"]);
  });

  test("rejects CommonJS module access and other runtime globals", () => {
    const cjs = "packages/legend/src/load.cts";
    expect(rules('module.exports = module.require("node:fs");', cjs)).toEqual([
      "ambient-global:1",
      "ambient-global:1",
    ]);
    expect(rules("export const here = __dirname;")).toEqual(["ambient-global:1"]);
    expect(rules('export const run = () => eval("1");')).toEqual(["ambient-global:1"]);
    expect(rules('export const socket = () => new WebSocket("wss://example.com");')).toEqual([
      "ambient-global:1",
    ]);
  });

  test("rejects import.meta", () => {
    expect(rules('export const fs = import.meta.require("node:fs");')).toEqual(["ambient-global:1"]);
    expect(rules("export const here = import.meta.url;")).toEqual(["ambient-global:1"]);
    expect(rules('export const path = import.meta.resolve("@skillset/core");')).toEqual([
      "ambient-global:1",
    ]);
  });

  test("allows a local import that shares a global's name", () => {
    expect(
      rules(
        [
          'import { hostFacts as fetch } from "./hosts";',
          'import process from "./process";',
          'import * as self from "./self";',
          "export const snapshot = [fetch, process, self];",
        ].join("\n")
      )
    ).toEqual([]);
  });

  test("allows explicit inputs and property names that share a global's name", () => {
    expect(
      rules(
        [
          "export const resolve = (process: { env: Record<string, string> }) => process.env;",
          "export const fact = { process: 1, fetch: 2 };",
          "export const read = (host: { fetch: string }) => host.fetch;",
        ].join("\n")
      )
    ).toEqual([]);
  });

  test("a name declared in another scope does not hide a global", () => {
    expect(
      rules(
        [
          "export const resolve = (process: { env: Record<string, string> }) => process.env;",
          "export const readHome = () => process.env.HOME;",
        ].join("\n")
      )
    ).toEqual(["ambient-global:2"]);
    expect(
      rules(
        [
          "export function a() { const fetch = 1; return fetch; }",
          'export const b = () => fetch("https://example.com");',
          "type Reader = (process: string) => void;",
          "for (const self of [1]) { void self; }",
          "export const c = self;",
        ].join("\n")
      )
    ).toEqual(["ambient-global:2", "ambient-global:5"]);
    expect(rules("const process = { env: {} };\nexport const d = () => process.env;")).toEqual([]);
  });

  test("an ambient declaration does not hide a global", () => {
    expect(
      rules(
        [
          "declare const fetch: (url: string) => Promise<unknown>;",
          'export const load = () => fetch("https://example.com");',
        ].join("\n")
      )
    ).toEqual(["ambient-global:2"]);
    expect(
      rules("declare function require(id: string): unknown;\nexport const fs = require(\"node:fs\");")
    ).toEqual(["ambient-global:2"]);
    expect(
      rules(
        [
          "declare global {",
          "  const process: { env: Record<string, string> };",
          "}",
          "export const home = process.env.HOME;",
        ].join("\n")
      )
    ).toEqual(["ambient-global:4"]);
  });

  test("allows a global named only in a type annotation", () => {
    expect(
      rules("export const load = (fetch: typeof globalThis.fetch, url: string) => fetch(url);")
    ).toEqual([]);
    expect(
      rules(
        [
          "export type Env = typeof process.env;",
          "export interface Socket extends WebSocket {}",
          "export const read = (input: unknown) => input as typeof Bun;",
        ].join("\n")
      )
    ).toEqual([]);
    expect(
      rules("export const load = (url: string): ReturnType<typeof fetch> => globalThis.fetch(url);")
    ).toEqual(["ambient-global:1"]);
    expect(rules("export class Socket extends WebSocket {}")).toEqual(["ambient-global:1"]);
  });

  test("lets tests use the test runner but not the compiler", () => {
    const testFile = "packages/legend/src/__tests__/hosts.test.ts";
    expect(rules('import { expect, test } from "bun:test";', testFile)).toEqual([]);
    expect(rules('import { build } from "@skillset/core";', testFile)).toEqual(["import:1"]);
    expect(rules('import { expect } from "bun:test";')).toEqual(["import:1"]);
  });

  test("rejects any declared dependency", () => {
    expect(scanStandaloneManifest("packages/legend/package.json", '{\n  "name": "@skillset/legend"\n}')).toEqual(
      []
    );
    expect(
      scanStandaloneManifest(
        "packages/legend/package.json",
        '{\n  "name": "@skillset/legend",\n  "dependencies": { "@skillset/core": "workspace:*" },\n  "peerDependencies": {}\n}'
      ).map(({ rule, line, text }) => `${rule}:${line}:${text.split(" ")[0]}`)
    ).toEqual(["dependency:3:dependencies", "dependency:4:peerDependencies"]);
  });

  test("allows only the writer's named dependency and its import", () => {
    const writer = "packages/writer/package.json";
    const manifest = (deps: string) => `{\n  "name": "@skillset/writer",\n  "dependencies": ${deps}\n}`;
    expect(scanStandaloneManifest(writer, manifest('{ "jsonc-parser": "3.3.1" }'))).toEqual([]);
    expect(
      scanStandaloneManifest(writer, manifest('{ "jsonc-parser": "3.3.1", "zod": "4.0.0" }')).map(({ rule }) => rule)
    ).toEqual(["dependency"]);
    expect(scanStandaloneManifest("packages/legend/package.json", manifest('{ "jsonc-parser": "3.3.1" }'))).toHaveLength(1);

    const source = "packages/writer/src/json.ts";
    expect(rules('import { modify } from "jsonc-parser/lib/esm/main.js";', source)).toEqual([]);
    expect(rules('import { modify } from "jsonc-parser";', source)).toEqual(["import:1"]);
    expect(rules('import { modify } from "jsonc-parser/lib/esm/main.js";')).toEqual(["import:1"]);
    expect(rules('import { readFile } from "node:fs/promises";', source)).toEqual(["import:1"]);
  });

  test("lets the env package use the runtime but nothing else from outside", () => {
    const env = "packages/env/src/ownership/identity.ts";
    expect(rules('import { spawnSync } from "node:child_process";', env)).toEqual([]);
    expect(rules('const toml = Bun.TOML.parse(text); const home = process.env["HOME"];', env)).toEqual([]);
    expect(rules('import picomatch from "picomatch";\nimport { z } from "zod";', env)).toEqual([]);
    expect(rules('import path from "path";', env)).toEqual(["import:1"]);
    expect(rules('import { build } from "@skillset/core";', env)).toEqual(["import:1"]);
    expect(rules('import { gitSafeEnv } from "../../../core/src/git-env";', env)).toEqual(["import:1"]);
    expect(rules('import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";', env)).toEqual([
      "import:1",
    ]);
  });

  test("lets the env package's tests import the shared test helpers", () => {
    const support = "packages/env/tests/support/fixture.ts";
    const helper = 'import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";';
    expect(rules(helper, support)).toEqual([]);
    expect(rules('import { check } from "../../../../scripts/check";', support)).toEqual(["import:1"]);
    expect(rules(helper, "packages/legend/tests/support/fixture.ts")).toEqual(["import:1"]);
  });

  test("holds the env package to its named dependencies", () => {
    const env = "packages/env/package.json";
    const manifest = (field: string, body: string) => `{\n  "name": "@skillset/env",\n  "${field}": ${body}\n}`;
    expect(scanStandaloneManifest(env, manifest("dependencies", '{ "picomatch": "4.0.5", "zod": "4.6.7" }'))).toEqual([]);
    expect(scanStandaloneManifest(env, manifest("dependencies", '{ "smol-toml": "1.0.0" }'))).toHaveLength(1);
    expect(scanStandaloneManifest(env, manifest("devDependencies", '{ "@types/picomatch": "4.0.3" }'))).toHaveLength(1);
  });
});
