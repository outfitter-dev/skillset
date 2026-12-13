import { describe, expect, test } from "bun:test";

import {
  isScannablePathContainmentPath,
  scanPathContainmentContent,
} from "../path-containment-guard";

describe("path containment guard", () => {
  test("scans scripts and product code except the two owned helpers and tests", () => {
    expect(isScannablePathContainmentPath("packages/core/src/resolver.ts")).toBe(true);
    expect(isScannablePathContainmentPath("apps/skillset/src/setup.ts")).toBe(true);
    expect(isScannablePathContainmentPath("packages/core/src/path.ts")).toBe(false);
    expect(isScannablePathContainmentPath("packages/core/src/__tests__/path.test.ts")).toBe(
      false
    );
    expect(isScannablePathContainmentPath("scripts/test-sandbox.ts")).toBe(true);
    expect(isScannablePathContainmentPath("scripts/__tests__/sandbox.ts")).toBe(false);
    expect(isScannablePathContainmentPath("packages/env/src/config/paths.ts")).toBe(false);
    expect(isScannablePathContainmentPath("packages/env/src/config/paths-extra.ts")).toBe(true);
  });

  test("flags isAbsolute(relative) copies and relative parent-prefix checks", () => {
    const file = "packages/core/src/resolver.ts";
    const violations = scanPathContainmentContent(
      file,
      [
        'import { isAbsolute, relative } from "node:path";',
        "const relativePath = relative(root, path);",
        "if (relativePath.startsWith(\"..\") || isAbsolute(relativePath)) return false;",
        "if (relative(root, path).startsWith(`..${sep}`)) return false;",
      ].join("\n")
    );

    expect(violations.map((violation) => [violation.line, violation.label])).toEqual([
      [3, "relative(...).startsWith('..') belongs in path.ts"],
      [3, "isAbsolute(relative) belongs in path.ts"],
      [4, "relative(...).startsWith('..') belongs in path.ts"],
    ]);
  });

  test("flags realpath slash-prefix comparisons", () => {
    const violations = scanPathContainmentContent(
      "apps/skillset/src/setup.ts",
      [
        'const realRoot = await realpath(rootPath);',
        'const realSource = await realpath(absolutePath);',
        "if (!realSource.startsWith(`${realRoot}/`)) continue;",
      ].join("\n")
    );

    expect(violations).toEqual([
      {
        file: "apps/skillset/src/setup.ts",
        label: "realpath slash-prefix comparison belongs in path.ts",
        line: 3,
        text: "if (!realSource.startsWith(`${realRoot}/`)) continue;",
      },
    ]);
  });

  test("sees relative() through a local normalizer (pre-fix render-agent-skills and reconcile)", () => {
    const labels = (file: string, lines: readonly string[]): readonly string[] =>
      scanPathContainmentContent(file, lines.join("\n")).map((violation) => violation.label);

    expect(
      labels("packages/core/src/render-agent-skills.ts", [
        "const relativeFile = normalizePath(path.relative(targetSkillDir, file.path));",
        'if (relativeFile.length === 0 || relativeFile.startsWith("../")) throw new Error("x");',
      ])
    ).toEqual(["relative(...).startsWith('..') belongs in path.ts"]);
    expect(
      labels("apps/skillset/src/reconcile.ts", [
        "const normalized = normalizeReconcilePath(relative(resolve(rootPath), resolve(rootPath, path)));",
        'if (normalized === "" || normalized.startsWith("../") || isAbsolute(normalized)) throw new Error("x");',
      ])
    ).toEqual([
      "relative(...).startsWith('..') belongs in path.ts",
      "isAbsolute(relative) belongs in path.ts",
    ]);
  });

  test("flags an exact '..' comparison on a relative() result", () => {
    const violations = scanPathContainmentContent(
      "apps/skillset/src/example.ts",
      [
        "const rel = toPosix(relative(root, path));",
        'if (rel === ".." || ".." === rel) return false;',
        'if (relative(root, path) !== "..") return true;',
      ].join("\n")
    );

    expect(violations.map((violation) => [violation.line, violation.label])).toEqual([
      [2, "relative(...) === '..' belongs in path.ts"],
      [3, "relative(...) === '..' belongs in path.ts"],
    ]);
  });

  test("flags a resolve-derived slash-prefix comparison", () => {
    const violations = scanPathContainmentContent(
      "apps/skillset/src/example.ts",
      [
        "const target = resolve(root, candidate);",
        "if (!target.startsWith(`${root}/`)) throw new Error(\"x\");",
        "if (!resolve(root, other).startsWith(`${root}/`)) throw new Error(\"x\");",
      ].join("\n")
    );

    expect(violations.map((violation) => [violation.line, violation.label])).toEqual([
      [2, "resolve slash-prefix comparison belongs in path.ts"],
      [3, "resolve slash-prefix comparison belongs in path.ts"],
    ]);
  });

  test("tracks late assignments, aliases and multi-argument normalizers", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "let offset: string;",
      "offset = normalize(1, path.relative(root, source), options);",
      "const name = offset.replaceAll(path.sep, '/');",
      "if (offset.includes(`..${sep}`)) return false;",
      "if (name.includes('../')) return false;",
      "if (offset.split(path.sep)[0] === '..') return false;",
      "if ('..' !== path.relative(root, file).split(sep)[0]) return true;",
      "if (offset.startsWith('..' + sep)) return false;",
      "const first = name.split('/')[0];",
      "if (first === '..') return false;",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([4, 5, 6, 7, 8, 10]);
  });

  test("recognizes separator prefixes for resolved paths across both realpath APIs", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "let actual;",
      "actual = await fs.realpath(candidate);",
      "const alias = actual;",
      "if (alias.startsWith(root + sep)) return true;",
      "if (realpathSync(file).startsWith(root + path.sep)) return true;",
      "if (path.resolve(file).startsWith(`${root}${path.sep}`)) return true;",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([4, 5, 6]);
  });

  test("guards native separator boundaries even when callers pass absolute paths", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "function contains(parent: string, file: string) {",
      "  return file.startsWith(parent + sep);",
      "}",
      "if (name.startsWith('hooks' + sep)) return true;",
      "if (name.startsWith(logical + '/')) return true;",
      "if (candidate.startsWith(`${root}${path.sep}`)) return true;",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([2, 6]);
  });

  test("keeps separator prefixes through aliases, late assignment and concatenation", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "const offset = relative(root, file);",
      "const parent = '..' + sep;",
      "if (offset.includes(parent)) return true;",
      "let prefix = root + sep;",
      "if (candidate.startsWith(prefix)) return true;",
      "prefix = parent;",
      "if (offset.includes(prefix)) return true;",
      "prefix = root + path.sep;",
      "if (candidate.startsWith(prefix)) return true;",
      "if (candidate.startsWith(root + sep + 'child')) return true;",
      "const slash = root + '/';",
      "if (resolve(input).startsWith(slash)) return true;",
      "prefix = 'logical/';",
      "if (candidate.startsWith(prefix)) return true;",
      "if (candidate.startsWith(slash)) return true;",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([3, 5, 7, 9, 10, 12]);
  });

  test("a conditional overwrite keeps the incoming origin on the skipped path", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "let offset = relative(root, source);",
      "if (useLabel) { offset = label; }",
      "if (offset.startsWith('../')) return false;",
      "let alias = offset;",
      "if (useLabel) alias = label; else alias = resolve(file);",
      "if (alias.startsWith('../')) return false;",
      "if (alias.startsWith(root + '/')) return true;",
      "alias = label;",
      "if (alias.startsWith(root + '/')) return true;",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([3, 7]);
  });

  test("visits alternative branches independently and preserves both possible origins", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "let value = label;",
      "if (pick) { value = relative(root, source); } else {",
      "  if (value.startsWith('../')) return false;",
      "  value = realpathSync(source);",
      "}",
      "let prefix = '..' + sep;",
      "if (pick) prefix = root + '/';",
      "if (value.includes(prefix)) return false;",
      "if (value.startsWith(root + '/')) return false;",
      "if (pick) { const value = label; value.startsWith('../'); }",
      "if (isAbsolute(value)) return false;",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([8, 9, 11]);
  });

  test("conditional expressions and short circuits do not erase path alternatives", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "let item = pick ? relative(root, input) : label;",
      "ready && (item = label);",
      "if (item === '..') return false;",
      "pick ? item = label : item = resolve(file);",
      "if (item.startsWith('../')) return true;",
      "if (item.startsWith(root + '/')) return true;",
      "ready || (item = relative(root, input));",
      "if (isAbsolute(item)) return true;",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([3, 6, 8]);
  });

  test("a loop may skip its body but still evaluates its initializer", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "let item = relative(root, input);",
      "while (retry) item = label;",
      "if (item.startsWith('../')) return false;",
      "for (const label of labels) item = label;",
      "if (item === '..') return false;",
      "for (const key in labels) item = labels[key];",
      "if (isAbsolute(item)) return false;",
      "for (; retry; item = label) work();",
      "if (isAbsolute(item)) return false;",
      "for (item = label; retry;) work();",
      "if (isAbsolute(item)) return false;",
      "for (const file of files) item = relative(root, file);",
      "if (isAbsolute(item)) return false;",
      "for (const item of labels) isAbsolute(item);",
      "if (isAbsolute(item)) return false;",
      "do { item = label; } while (retry);",
      "if (isAbsolute(item)) return false;",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([3, 5, 7, 9, 13, 15]);
  });

  test("tracks function-scoped loop variables after a loop without leaking lexical names", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "for (var offset = relative(root, input); retry;) work();",
      "isAbsolute(offset);",
      "for (var offset; retry;) work();",
      "isAbsolute(offset);",
      "function scan() {",
      "  if (ready) { for (var inner = relative(root, input); retry;) work(); }",
      "  isAbsolute(inner);",
      "  for (var entry of entries) entry = relative(root, entry);",
      "  isAbsolute(entry);",
      "  for (var key in table) key = relative(root, key);",
      "  isAbsolute(key);",
      "  for (let local = relative(root, input); retry;) work();",
      "  isAbsolute(local);",
      "  for (const name of names) isAbsolute(name);",
      "  isAbsolute(name);",
      "}",
      "isAbsolute(inner);",
      "isAbsolute(entry);",
      "isAbsolute(key);",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([2, 4, 7, 9, 11]);
  });

  test("isolates catch parameters and switch declarations without hiding outer assignments", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "let offset = relative(root, input);",
      "try { work(); } catch (offset) { offset.startsWith('../'); }",
      "offset.startsWith('../');",
      "let path = relative(root, input);",
      "switch (kind) { case 'label': const path = label; path.startsWith('../'); }",
      "path.startsWith('../');",
      "let alias = label;",
      "try { work(); } catch (error) { alias = relative(root, input); }",
      "isAbsolute(alias);",
      "let entry = label;",
      "switch (kind) { case 'file': const local = relative(root, input);",
      "  entry = local; isAbsolute(local); }",
      "isAbsolute(entry);",
      "isAbsolute(local);",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([3, 6, 9, 12, 13]);
  });

  test("keeps outer bindings independent of assignments in nested functions", () => {
    const violations = scanPathContainmentContent("scripts/example.ts", [
      "let offset;",
      "{ offset = relative(root, source); }",
      "const clear = () => { offset = logical; };",
      "if (offset.startsWith('..data')) return false;",
      "if (isAbsolute(offset)) return false;",
      "offset = logical;",
      "if (offset.startsWith('..')) return false;",
    ].join("\n"));
    expect(violations.map((item) => item.line)).toEqual([4, 5]);
  });

  test("keeps logical paths, other split segments and shadowed names out of the guard", () => {
    const code = [
      "const name = relative(root, source);",
      "if (name.split(sep)[1] === '..') return false;",
      "if (name.split(sep)[0] === 'scripts') return false;",
      "if (name.includes('..cache')) return false;",
      "function logical(name: string) { return name.startsWith('../'); }",
      "const sample = 'isAbsolute(relativePath)';",
      "// isAbsolute(relative(...))",
    ].join("\n");
    expect(scanPathContainmentContent("scripts/example.ts", code)).toEqual([]);
  });

  test("allows POSIX logical prefix checks that are not OS-path relative() results", () => {
    expect(
      scanPathContainmentContent(
        "packages/core/src/authoring.ts",
        'if (sourcePath === target || sourcePath.startsWith(`${target}/`)) return true;'
      )
    ).toEqual([]);
  });
});
