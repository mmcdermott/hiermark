import { describe, it, expect } from "vitest";
import { previewText } from "../src/previewText";

const md = (markdown: string) => previewText({ kind: "markdown", markdown });

describe("previewText (#121)", () => {
  it("keeps punctuation that belongs to the words", () => {
    expect(md("few-shot learning on MIMIC-IV")).toBe("few-shot learning on MIMIC-IV");
    expect(md("an early-warning score > 0.5 for `snake_case_name`")).toBe(
      "an early-warning score > 0.5 for snake_case_name",
    );
    expect(md("2 * 3 = 6 and a_b_c")).toBe("2 * 3 = 6 and a_b_c");
    expect(md("C# and F# -- both")).toBe("C# and F# -- both");
  });

  it("strips leading block markers", () => {
    expect(md("# Title\n\n## Sub-title")).toBe("Title Sub-title");
    expect(md("> quoted\n> > nested")).toBe("quoted nested");
    expect(md("- one\n* two\n+ three\n  - nested-item")).toBe("one two three nested-item");
    expect(md("1. first\n2) second")).toBe("first second");
    expect(md("- [ ] todo\n- [x] done-item")).toBe("todo done-item");
    expect(md("---\n\ntext\n\n***")).toBe("text");
  });

  it("strips paired emphasis and code markers only", () => {
    expect(md("**bold** and *it* and __b__ and _i_ and ~~gone~~")).toBe(
      "bold and it and b and i and gone",
    );
    expect(md("***both*** `code-span`")).toBe("both code-span");
    expect(md("```ts\nconst a_b = 1;\n```")).toBe("const a_b = 1;");
  });

  it("drops the editor's id comments and collapses whitespace", () => {
    expect(md("Para <!-- hiermark:block=blk_1 -->\n\n\nnext   line")).toBe("Para next line");
  });

  it("unescapes backslash escapes and decodes character references (#155)", () => {
    expect(md("\\$5 and \\$10, snake\\_case\\_name and 2\\*3\\*4")).toBe(
      "$5 and $10, snake_case_name and 2*3*4",
    );
    expect(md("AT&amp;T &amp; co; a &lt; b &gt; c &#36;1 &#x24;2 &quot;q&quot;")).toBe(
      'AT&T & co; a < b > c $1 $2 "q"',
    );
    // Text typed to look like a link is escaped by the serializer: it reads as typed.
    expect(md("See \\[the proposal\\](https://example.org/p?a=1&amp;b=2) now")).toBe(
      "See [the proposal](https://example.org/p?a=1&b=2) now",
    );
    // An escaped ampersand is not a reference; an unknown name is left alone.
    expect(md("\\&amp; and &bogus; and a\\\\b")).toBe("&amp; and &bogus; and a\\b");
    // An escaped marker is text, not emphasis.
    expect(md("\\*not emphasis\\* and \\# not a heading")).toBe(
      "*not emphasis* and # not a heading",
    );
  });

  it("reads links, images and math as their text (#155)", () => {
    expect(
      md('See [the *proposal*](https://example.org/a_(b)?x=1&y=2 "Title") and ![a cat](c.png)'),
    ).toBe("See the proposal and a cat");
    expect(md("Visit <https://example.org/a_b_c> or <u>this</u><br>")).toBe(
      "Visit https://example.org/a_b_c or this",
    );
    expect(md("Inline $x_1 + y_2$ and $$E = mc^2$$ cost \\$5")).toBe(
      "Inline x_1 + y_2 and E = mc^2 cost $5",
    );
    // Unescaped prices are not math.
    expect(md("from $5 to $10")).toBe("from $5 to $10");
  });

  it("keeps code literal (#155)", () => {
    expect(md("`a\\_b &amp; [x](y) $z$`")).toBe("a\\_b &amp; [x](y) $z$");
    expect(md("```\n# not a heading \\* &lt;\n```\nafter")).toBe("# not a heading \\* &lt; after");
  });

  it("reads tiptap-json text as-is and truncates to 240 characters", () => {
    expect(
      previewText({
        kind: "tiptap-json",
        json: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "few-shot a_b" }] }],
        },
      }),
    ).toBe("few-shot a_b");
    expect(md("x".repeat(500))).toHaveLength(240);
    expect(previewText({ kind: "markdown" })).toBe("");
  });
});
