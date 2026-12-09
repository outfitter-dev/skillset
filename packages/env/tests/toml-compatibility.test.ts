import { expect, test } from "bun:test";

import { parseBinerConfig } from "../src/config/schema";
import { parseToml } from "../src/toml";

for (const ending of ["\n", "\r\n"]) {
  for (const quotes of [0, 1, 2]) {
    test(`TOML continuation keeps ${quotes} final quotes with ${JSON.stringify(ending)}`, () => {
      const source = `command = """echo "ready\\${ending}    ${'"'.repeat(3 + quotes)}`;
      expect(parseToml(source).command).toBe(
        `echo "ready${'"'.repeat(quotes)}`
      );
    });
  }
}

test("environment setup keeps the complete authored multiline command", () => {
  const source =
    'version = 1\ntargets = ["bb"]\n[setup]\nrun = ["""echo "ready\\\n    """"]\n';
  const result = parseBinerConfig(source);
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.value.setup.run).toEqual(['echo "ready"']);
  }
});

test.each([
  "1979-05-27T07:32:00Z",
  "1979-05-27T07:32:00",
  "1979-05-27",
  "07:32:00",
])("keeps %s as a typed date/time value", (source) => {
  const value = parseToml(`date = ${source}`).date;
  expect(typeof value).toBe("object");
  expect(value).not.toBeNull();
  expect(Object.getPrototypeOf(value)).not.toBe(Object.prototype);
});

test("preserves TOML 1.1 strings and multiline inline tables", () => {
  expect(parseToml('value = {\n command = "\\e\\x41",\n}\n')).toEqual({
    value: { command: "\u001bA" },
  });
});

test("rejects integers that cannot retain their numeric value", () => {
  expect(() => parseToml("value = 9223372036854775807")).toThrow();
});
