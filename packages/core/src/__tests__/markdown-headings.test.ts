import { expect, test } from "bun:test";

import { markdownHeadings } from "../markdown-headings";

const texts = (markdown: string) => markdownHeadings(markdown).map(({ text }) => text);

test("headings are read with their level, line and plain text", () => {
  const markdown = ["# Review *code* with `git diff`", "", "Text.", "", "## Usage ##", "", "Setext", "------", "", "###### [Links](https://example.com) too"].join("\n");
  expect(markdownHeadings(markdown)).toEqual([
    { level: 1, line: 1, text: "Review code with git diff" },
    { level: 2, line: 5, text: "Usage" },
    { level: 2, line: 7, text: "Setext" },
    { level: 6, line: 10, text: "Links too" },
  ]);
  // A body that starts on line 6 of its file, after frontmatter.
  expect(markdownHeadings("\n## Usage\n", 6)).toEqual([{ level: 2, line: 7, text: "Usage" }]);
});

test.each([
  ["a backtick fence", "```md\n## Usage\n```"],
  ["a tilde fence", "~~~\n## Usage\n~~~"],
  ["a longer fence that holds a shorter one", "````\n```\n## Usage\n```\n````"],
  ["an indented code block", "Text.\n\n    ## Usage\n"],
  ["an HTML comment", "<!--\n## Usage\n-->"],
  ["an HTML block", "<details>\n## Usage\n</details>"],
  ["a quote", "> ## Usage"],
  ["a list item", "- ## Usage"],
  ["a fence inside a list item", "- item\n\n  ```\n  ## Usage\n  ```"],
  ["inline code", "`## Usage`"],
  ["an escaped marker", "\\## Usage"],
  ["no space after the marker", "##Usage"],
  ["seven markers", "####### Usage"],
  ["a paragraph that mentions it", "See the ## Usage section."],
])("text in %s is not a heading", (_name, markdown) => {
  expect(texts(`# Title\n\n${markdown}\n\n## After\n`)).toEqual(["Title", "After"]);
});
