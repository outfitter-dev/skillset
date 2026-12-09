// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import nodePath from "node:path";

describe("cold-start guard", () => {
  // jsonc-parser and zod are bundled into the compiled binary; nothing in
  test("emit modules import no runtime-external packages beyond bundled deps", () => {
    // emit/ may reach for anything else at runtime.

    const allowed = new Set([
      "@skillset/writer",
      "jsonc-parser/lib/esm/main.js",
      "zod",
    ]);
    const dir = nodePath.join(
      import.meta.dir,
      "../src/emit"
    );
    for (const file of readdirSync(dir)) {
      const source = readFileSync(nodePath.join(dir, file), "utf-8");
      for (const match of source.matchAll(
        /from\s+["'](?<specifier>[^."'][^"']*)["']/gu
      )) {
        const spec = match[1] ?? "";
        if (spec.startsWith("node:")) {
          continue;
        }
        expect(allowed.has(spec), `${file} imports ${spec}`).toBe(true);
      }
    }
    expect(existsSync(dir)).toBe(true);
  });
});
