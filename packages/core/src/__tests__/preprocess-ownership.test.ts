import { expect, test } from "bun:test";
import path from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { preprocessText } from "../preprocess";
import type { PreprocessContext } from "../preprocess";

const fixture = async (extension = "md"): Promise<PreprocessContext> => {
  const rootPath = await createTestFixtureRoot(
    "skillset-preprocess-ownership-"
  );
  return {
    frontmatter: { description: "Example" },
    rootPath,
    sourcePath: path.join(
      rootPath,
      `.skillset/skills/demo/example.${extension}`
    ),
    sourceRoot: ".skillset",
  };
};

test.each(["md", "yaml", "json", "toml", "rules", "txt"])(
  "reserved and explicit variables win over adjacent files in preprocessed %s",
  async (extension) => {
    const context = await fixture(extension);
    const files = [
      "this.description",
      "parent.name",
      "skillset.source_root",
      "custom.value",
    ];
    await Promise.all(
      files.map((file) =>
        Bun.write(
          path.join(path.dirname(context.sourcePath), file),
          "unrelated"
        )
      )
    );
    const rendered = await preprocessText(
      "{{this.description}} {{ parent.name }} {{skillset.source_root}} {{custom.value}} {{$ARGUMENTS[1]}}",
      {
        ...context,
        target: "claude",
        variables: { "custom.value": "custom", "this.description": "ignored" },
      }
    );
    expect(rendered).toBe("Example demo .skillset custom $ARGUMENTS[1]");
  }
);

test.each([
  "this.missing",
  "skillset.missing",
  "parent.missing",
  "this.constructor",
])(
  "missing reserved field %s reports the variable, token and source even with a sibling",
  async (key) => {
    const context = await fixture();
    await Bun.write(
      path.join(path.dirname(context.sourcePath), key),
      "unrelated"
    );
    const token = `{{ ${key} }}`;
    const result = preprocessText(token, context);
    await expect(result).rejects.toThrow(
      /missing this\.|unknown preprocess variable/u
    );
    await expect(result).rejects.toThrow(token);
    await expect(result).rejects.toThrow(
      path.join(".skillset", "skills", "demo", "example.md")
    );
  }
);

test.each(["{{fragment.md}}", "{{ fragment.md }}"])(
  "a dotted %s only signals a retired include when the sibling exists",
  async (token) => {
    const context = await fixture();
    expect(await preprocessText(token, context)).toBe(token);
    await Bun.write(
      path.join(path.dirname(context.sourcePath), "fragment.md"),
      "unrelated"
    );
    await expect(preprocessText(token, context)).rejects.toThrow(
      /unsupported reference syntax.*fragment\.md.*example\.md.*use \{\{> X\}\}/u
    );
  }
);

test("a partial's sibling cannot change a document variable into a retired include", async () => {
  const context = await fixture();
  const shared = path.join(context.rootPath, ".skillset/shared/partials");
  await Bun.write(path.join(shared, "intro.md"), "{{this.description}}");
  await Bun.write(path.join(shared, "this.description"), "unrelated");
  const dependencies = new Set<string>();
  expect(
    await preprocessText("{{> intro}}", {
      ...context,
      preprocessDependencies: dependencies,
    })
  ).toBe("Example");
  expect([...dependencies]).toEqual([path.join(shared, "intro.md")]);
});

test.each(["md", "yaml", "json", "toml", "rules", "txt"])(
  "applies the foreign-token and opt-out policy when preprocessing %s",
  async (extension) => {
    const context = await fixture(extension);
    const foreign = "{{user.name}} {{ user.name }} {{constructor}}";
    const text = `${foreign} {{ this.missing }}`;
    const result = preprocessText(foreign, { ...context, variables: {} });
    if (extension === "md") {
      expect(await result).toBe(foreign);
    } else {
      await expect(result).rejects.toThrow(
        "unknown preprocess variable {{user.name}}"
      );
    }
    expect(
      await preprocessText(text, {
        ...context,
        frontmatter: { skillset: { preprocess: false } },
      })
    ).toBe(text);
  }
);

test.each(["`", "```\n"])(
  "code examples using %s keep references inert while variables and arguments expand",
  async (fence) => {
    const context = await fixture();
    const line =
      "{{> missing}} @{{shared:absent.md}} {{this.description}} {{$ARGUMENTS}} {{user.name}}";
    const expected =
      "{{> missing}} @{{shared:absent.md}} Example $ARGUMENTS {{user.name}}";
    const close = fence.trim();
    expect(
      await preprocessText(`${fence}${line}\n${close}`, {
        ...context,
        target: "claude",
      })
    ).toBe(`${fence}${expected}\n${close}`);
  }
);
