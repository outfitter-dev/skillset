import { describe, expect, test } from "bun:test";
import { Parser } from "commonmark";

import { verifiedLinks } from "../source-refactor-link-probes";

/** Every relative destination is a candidate, and a rewrite puts it under `moved/`. */
const next = (target: string): string | undefined => (target.includes(":") ? undefined : `moved/${target}`);

function read(body: string): { readonly parses: number; readonly text: string } {
  let parses = 0;
  const text = verifiedLinks(body, next, (markdown) => {
    parses += 1;
    return new Parser().parse(markdown);
  }).rewrite((_, rewritten) => rewritten);
  return { parses, text };
}

describe("source refactor link verification", () => {
  test("two thousand links are verified with one parse of the document, not one for each", () => {
    const body = Array.from({ length: 2000 }, (_, index) => `Step ${index}: read [note ${index}](notes/${index}.md).\n`).join("\n");
    const { parses, text } = read(body);
    expect(parses).toBe(1);
    expect(text.match(/\]\(moved\/notes\/\d+\.md\)/gu)).toHaveLength(2000);
  });

  test("a document with text that only looks like a link is read with three parses, however many matches it has", () => {
    const body = Array.from({ length: 500 }, (_, index) => String.raw`A [link](a/${index}.md) and an escaped \[bracket](b/${index}.md).`).join("\n\n");
    const { parses, text } = read(body);
    expect(parses).toBe(3);
    expect(text.match(/\]\(moved\/a\//gu)).toHaveLength(500);
    expect(text).not.toContain("moved/b/");
  });

  test("links, images and definitions are rewritten, and the same characters elsewhere are left as written", () => {
    const body = [
      "An [inline](a.md \"title\") link, an ![image](b.png) and a [used] definition.",
      "",
      String.raw`An escaped \[bracket](c.md), a code span ` + "`[x](d.md)`" + " and a URL [out](https://example.test/e.md).",
      "",
      "<!-- a comment [x](f.md) -->",
      "",
      "<div>\n[x](g.md)\n</div>",
      "",
      "```\n[x](h.md)\n```",
      "",
      "[used]: i.md",
      "[unused]: j.md 'title'",
      "",
    ].join("\n");
    expect(read(body).text).toBe(body
      .replace("](a.md", "](moved/a.md")
      .replace("](b.png", "](moved/b.png")
      .replace("[used]: i.md", "[used]: moved/i.md")
      .replace("[unused]: j.md", "[unused]: moved/j.md"));
  });

  test("the same characters inside a link title are left as written, whoever the title belongs to", () => {
    const body = [
      "See [chart](chart.md) and [help](https://example.test \"[chart](chart.md)\") and [used].",
      "",
      "[used]: https://example.test/used \"[chart](chart.md)\"",
      "[unused]: https://example.test/unused \"[chart](chart.md)\"",
      "[other]: other.md \"[chart](chart.md)\"",
      "",
    ].join("\n");
    expect(read(body).text).toBe(body.replace("See [chart](chart.md)", "See [chart](moved/chart.md)").replace("[other]: other.md", "[other]: moved/other.md"));
  });

  test("a document with no candidate is not parsed", () => {
    expect(read("See [out](https://example.test/a.md).\n")).toEqual({ parses: 0, text: "See [out](https://example.test/a.md).\n" });
  });
});
