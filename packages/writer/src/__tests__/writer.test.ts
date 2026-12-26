import { describe, expect, test } from "bun:test";

import {
  applyWrites,
  classifyTarget,
  defaultMarkers,
  editJson,
  planWrites,
  readManagedBlock,
  setManagedBlock,
  StaleTargetError,
  WriteSetError,
  applyWritesSync,
  type PlannedWrite,
  type WriterFs,
  type WriterFsSync,
} from "../index";

const fingerprint = (content: string): string => `fp:${content}`;
const recordOf = (content: string) => ({ fingerprint: fingerprint(content) });

describe("classifyTarget", () => {
  const cases = [
    ["absent", { desired: null, existing: null }],
    ["create", { desired: "a", existing: null }],
    ["unchanged", { desired: "a", existing: "a" }],
    ["update", { desired: "b", existing: "a", record: recordOf("a") }],
    ["remove", { desired: null, existing: "a", record: recordOf("a") }],
    ["hand-edited", { desired: "b", existing: "edited", record: recordOf("a") }],
    ["hand-edited", { desired: null, existing: "edited", record: recordOf("a") }],
    ["foreign", { desired: "b", existing: "theirs" }],
    ["foreign", { desired: null, existing: "theirs" }],
    ["update", { desired: "b", existing: "# ours\na", marked: true }],
    ["update", { desired: "b", existing: "# ours\na", marked: true, record: recordOf("other") }],
  ] as const;

  for (const [kind, target] of cases) {
    test(`${kind}: ${JSON.stringify(target)}`, () => {
      expect(classifyTarget({ path: "f", ...target }, fingerprint).kind).toBe(kind);
    });
  }

  test("equal content is not proof of ownership on its own", () => {
    expect(classifyTarget({ desired: "a", existing: "a", path: "f" }, fingerprint)).toEqual({
      kind: "unchanged",
      owned: false,
    });
    expect(
      classifyTarget({ desired: "a", existing: "a", path: "f", record: recordOf("a") }, fingerprint)
    ).toEqual({ kind: "unchanged", owned: true });
  });
});

describe("planWrites", () => {
  test("writes what it owns and refuses the rest with a diff", () => {
    const plan = planWrites(
      [
        { desired: "new", existing: null, path: "create" },
        { desired: "v2", existing: "v1", path: "ours", record: recordOf("v1") },
        { desired: "v2", existing: "mine\n", path: "edited", record: recordOf("v1") },
        { desired: null, existing: "x", path: "theirs" },
      ],
      fingerprint
    );
    expect(plan.writes).toEqual([
      { content: "new", expected: null, path: "create" },
      { content: "v2", expected: "v1", path: "ours" },
    ]);
    expect(plan.refusals).toEqual([
      { diff: "- mine\n- \n+ v2", kind: "hand-edited", path: "edited" },
      { diff: "- x\n+ ", kind: "foreign", path: "theirs" },
    ]);
  });

  test("rejects a path planned twice", () => {
    const target = { desired: "a", existing: null, path: "same" };
    expect(() => planWrites([target, target], fingerprint)).toThrow("planned twice");
  });
});

const memoryFs = (
  files: Record<string, string>,
  failOn?: string,
  onWrite?: (path: string, map: Map<string, string>) => void
): WriterFsSync & { files: Map<string, string> } => {
  const map = new Map(Object.entries(files));
  return {
    files: map,
    read: (path) => map.get(path) ?? null,
    remove: (path) => {
      map.delete(path);
    },
    write: (path, content) => {
      onWrite?.(path, map);
      if (path === failOn) throw new Error("disk full");
      map.set(path, content);
    },
  };
};

const asAsync = (fs: WriterFsSync): WriterFs => ({
  read: async (path) => fs.read(path),
  remove: async (path) => fs.remove(path),
  write: async (path, content) => fs.write(path, content),
});

type Run = (writes: readonly PlannedWrite[], fs: WriterFsSync) => Promise<void>;
const drivers: readonly (readonly [string, Run])[] = [
  ["applyWrites", (writes, fs) => applyWrites(writes, asAsync(fs))],
  ["applyWritesSync", async (writes, fs) => applyWritesSync(writes, fs)],
];

for (const [name, run] of drivers) describe(name, () => {

  test("writes and removes as planned", async () => {
    const fs = memoryFs({ gone: "x", old: "v1" });
    await run(
      [
        { content: "v2", expected: "v1", path: "old" },
        { content: null, expected: "x", path: "gone" },
        { content: "n", expected: null, path: "new" },
      ],
      fs
    );
    expect(Object.fromEntries(fs.files)).toEqual({ new: "n", old: "v2" });
  });

  test("writes nothing when a target changed after planning", async () => {
    const fs = memoryFs({ a: "changed", b: "v1" });
    const writes = [
      { content: "v2", expected: "v1", path: "b" },
      { content: "v2", expected: "v1", path: "a" },
    ];
    await expect(run(writes, fs)).rejects.toBeInstanceOf(StaleTargetError);
    expect(Object.fromEntries(fs.files)).toEqual({ a: "changed", b: "v1" });
  });

  test("undoes earlier writes when one fails", async () => {
    const fs = memoryFs({ a: "a1" }, "c");
    const writes = [
      { content: "a2", expected: "a1", path: "a" },
      { content: "b", expected: null, path: "b" },
      { content: "c", expected: null, path: "c" },
    ];
    const failure = await run(writes, fs).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WriteSetError);
    expect(failure).toMatchObject({ path: "c", unrestored: [] });
    expect(Object.fromEntries(fs.files)).toEqual({ a: "a1" });
  });

  test("stops and undoes earlier writes when a target is edited mid-set", async () => {
    const fs = memoryFs({ a: "a1", b: "b1" }, undefined, (path, map) => {
      if (path === "a") map.set("b", "edited");
    });
    const writes = [
      { content: "a2", expected: "a1", path: "a" },
      { content: "b2", expected: "b1", path: "b" },
    ];
    const failure = await run(writes, fs).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "StaleTargetError", path: "b" });
    expect(Object.fromEntries(fs.files)).toEqual({ a: "a1", b: "edited" });
  });

  test("leaves a file edited after its write when undoing", async () => {
    const fs = memoryFs({ a: "a1" }, "b", (path, map) => {
      if (path === "b") map.set("a", "edited");
    });
    const writes = [
      { content: "a2", expected: "a1", path: "a" },
      { content: "b", expected: null, path: "b" },
    ];
    const failure = await run(writes, fs).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "WriteSetError", path: "b", unrestored: ["a"] });
    expect(Object.fromEntries(fs.files)).toEqual({ a: "edited" });
  });
});

describe("editJson", () => {
  const settings = `{
  // keep me
  "theme": "dark",
  "hooks": {
    "Stop": [
      { "id": "theirs" },
      { "id": "ours", "command": "old" }
    ]
  }
}
`;
  const isOurs = (element: unknown): boolean =>
    typeof element === "object" && element !== null && "id" in element && element.id === "ours";

  test("sets one key and keeps every other byte", () => {
    const result = editJson(settings, [{ kind: "set", path: ["theme"], value: "light" }]);
    expect(result).toEqual({ ok: true, text: settings.replace('"dark"', '"light"') });
  });

  test("replaces only the owned array entry", () => {
    const result = editJson(settings, [
      { entry: { command: "new", id: "ours" }, isOwned: isOurs, kind: "ensure-entry", path: ["hooks", "Stop"] },
    ]);
    expect(result.ok && result.text).toContain('{ "id": "theirs" }');
    expect(result.ok && result.text).toContain('"command": "new"');
    expect(result.ok && result.text).toContain("// keep me");
  });

  test("removes the owned entry and its separator", () => {
    const result = editJson(settings, [{ isOwned: isOurs, kind: "remove-entry", path: ["hooks", "Stop"] }]);
    expect(result.ok && JSON.parse(result.text.replace("// keep me", ""))).toEqual({
      hooks: { Stop: [{ id: "theirs" }] },
      theme: "dark",
    });
  });

  test("creates a missing file and leaves unchanged values alone", () => {
    expect(editJson(null, [{ kind: "set", path: ["a", "b"], value: 1 }])).toEqual({
      ok: true,
      text: '{\n  "a": {\n    "b": 1\n  }\n}\n',
    });
    expect(editJson(settings, [{ kind: "set", path: ["theme"], value: "dark" }])).toEqual({
      ok: true,
      text: settings,
    });
  });

  test("appends after a commented last item without moving the comment", () => {
    expect(editJson('{\n  "a": 1 // about a\n}\n', [{ kind: "set", path: ["b"], value: 2 }])).toEqual({
      ok: true,
      text: '{\n  "a": 1, // about a\n  "b": 2\n}\n',
    });
    const list = '{\n  "x": [\n    1 /* one */\n  ]\n}\n';
    expect(editJson(list, [{ entry: 2, isOwned: (element) => element === 2, kind: "ensure-entry", path: ["x"] }])).toEqual({
      ok: true,
      text: '{\n  "x": [\n    1, /* one */\n    2\n  ]\n}\n',
    });
  });

  test("refuses an array index past the next free slot", () => {
    expect(editJson('{"items":["old"]}', [{ kind: "set", path: ["items", 3], value: "new" }])).toMatchObject({ ok: false });
    expect(editJson("{}", [{ kind: "set", path: ["items", 2], value: "new" }])).toMatchObject({ ok: false });
    expect(editJson('{"items":["old"]}', [{ kind: "set", path: ["items", 1], value: "new" }])).toMatchObject({ ok: true });
  });

  test("refuses invalid JSON, repeated keys and ambiguous ownership", () => {
    expect(editJson("{", [])).toEqual({ error: "the file is not valid JSON", ok: false });
    expect(editJson('{"a":1,"a":2}', [])).toEqual({ error: 'the file repeats the key "a"', ok: false });
    const twice = '{"list":[{"id":"ours"},{"id":"ours"}]}';
    expect(editJson(twice, [{ isOwned: isOurs, kind: "remove-entry", path: ["list"] }])).toMatchObject({ ok: false });
  });

  test("removing a property keeps neighbouring comments", () => {
    const text = '{\n  "a": 1, // about a\n  "b": 2\n}\n';
    const result = editJson(text, [{ kind: "remove", path: ["b"] }]);
    expect(result.ok && result.text).toContain("// about a");
    expect(result.ok && JSON.parse(result.text.replace("// about a", ""))).toEqual({ a: 1 });
  });

  test("edits a __proto__ key like any other key", () => {
    const text = '{"__proto__":{"x":1},"a":1}\n';
    expect(editJson(text, [{ kind: "remove", path: ["__proto__"] }])).toEqual({ ok: true, text: '{"a":1}\n' });
    const nested = editJson(text, [{ kind: "set", path: ["__proto__", "y"], value: 2 }]);
    expect(nested.ok && nested.text.replaceAll(/\s/g, "")).toBe('{"__proto__":{"x":1,"y":2},"a":1}');
    const added = editJson("{}", [{ kind: "set", path: ["__proto__"], value: { x: 1 } }]);
    expect(added.ok && added.text.replaceAll(/\s/g, "")).toBe('{"__proto__":{"x":1}}');
    expect(Object.hasOwn(Object.prototype, "x")).toBe(false);
  });
});

describe("managed Markdown blocks", () => {
  const markers = defaultMarkers("rules");

  test("appends, replaces and removes only the block", () => {
    const added = setManagedBlock("# Notes\n\nMine.\n", markers, "Ours.");
    expect(added).toEqual({
      ok: true,
      text: "# Notes\n\nMine.\n\n<!-- skillset:managed:start rules -->\nOurs.\n<!-- skillset:managed:end rules -->\n",
    });
    const text = added.ok ? `${added.text}\nAfter.\n` : "";
    const replaced = setManagedBlock(text, markers, "New.\n");
    expect(replaced.ok && replaced.text).toBe(text.replace("Ours.", "New."));
    expect(readManagedBlock(text, markers)).toEqual({ body: "Ours.\n" });
    const removed = setManagedBlock(text, markers, null);
    expect(removed).toEqual({ ok: true, text: "# Notes\n\nMine.\n\nAfter.\n" });
    expect(setManagedBlock(added.ok ? added.text : "", markers, null)).toEqual({ ok: true, text: "# Notes\n\nMine.\n" });
  });

  test("refuses broken or repeated markers and ignores markers inside a line", () => {
    const broken = `${markers.start}\nbody\n`;
    expect(setManagedBlock(broken, markers, "x")).toMatchObject({ ok: false });
    expect(setManagedBlock(`${markers.end}\n${markers.start}\n`, markers, "x")).toMatchObject({ ok: false });
    const quoted = `Use \`${markers.start}\` to mark it.\n`;
    expect(setManagedBlock(quoted, markers, "x").ok).toBe(true);
    expect(() => defaultMarkers("bad id")).toThrow("not a block id");
  });

  test("refuses a body that contains its own marker lines", () => {
    expect(setManagedBlock(null, markers, `a\n${markers.end}\nb`)).toMatchObject({ ok: false });
    expect(setManagedBlock(null, markers, `${markers.start}\n`)).toMatchObject({ ok: false });
    const fenced = `\`\`\`\n${markers.start}\n\`\`\`\n`;
    const result = setManagedBlock(null, markers, fenced);
    expect(result.ok).toBe(true);
    if (result.ok) expect(readManagedBlock(result.text, markers)).toEqual({ body: fenced });
  });

  test("refuses a block that would sit inside an unclosed fence", () => {
    expect(setManagedBlock("# Notes\n\n```md\nunfinished example\n", markers, "live")).toMatchObject({ ok: false });
    const live = `${markers.start}\nold\n${markers.end}\n`;
    expect(setManagedBlock(live, markers, "```\nopen")).toMatchObject({ ok: false });
  });

  test("ignores markers shown inside fenced code", () => {
    const example = `Example:\n\n\`\`\`md\n${markers.start}\nsample\n${markers.end}\n\`\`\`\n`;
    expect(readManagedBlock(example, markers)).toEqual({ body: undefined });
    const added = setManagedBlock(example, markers, "live");
    expect(added).toEqual({ ok: true, text: `${example}\n${markers.start}\nlive\n${markers.end}\n` });
    if (!added.ok) throw new Error("expected an edit");
    expect(readManagedBlock(added.text, markers)).toEqual({ body: "live\n" });
    expect(setManagedBlock(added.text, markers, null)).toEqual({ ok: true, text: example });
    const tilde = `~~~~\n${markers.start}\n~~~\nstill code\n${markers.end}\n`;
    expect(readManagedBlock(tilde, markers)).toEqual({ body: undefined });
  });
});
