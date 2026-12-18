import { describe, it, expect, afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

import { mountEditor, structure } from "./helpers";

afterEach(() => cleanup());

/**
 * Load `markdown`, serialize, load the OUTPUT in a fresh editor and serialize
 * again. The second document must equal the first and the second output must
 * equal the first: what the editor writes is what it reads back.
 */
async function reparse(markdown: string) {
  const a = await mountEditor(markdown);
  const first = structure(a.editor);
  const out = a.handle.getMarkdown();
  a.unmount();
  const b = await mountEditor(out);
  const second = structure(b.editor);
  const out2 = b.handle.getMarkdown();
  b.unmount();
  expect(second).toEqual(first);
  expect(out2).toBe(out);
  return { out, doc: first as { content: { type: string; content?: unknown[] }[] } };
}

const textOf = (n: unknown): string => {
  const node = n as { text?: string; content?: unknown[] };
  return (node.text ?? "") + (node.content ?? []).map(textOf).join("");
};

describe("the serializer's output re-parses to the same document (#133)", () => {
  it("keeps a pipe inside a table cell in its cell, and the inline code beside it", async () => {
    const { doc, out } = await reparse("| a | b |\n| --- | --- |\n| x \\| y | `c\\|d` |");
    const table = doc.content.find((n) => n.type === "table")!;
    const rows = table.content as { content: unknown[] }[];
    expect(rows.every((r) => r.content.length === 2)).toBe(true);
    expect(textOf(rows[1]!.content[0])).toBe("x | y");
    expect(textOf(rows[1]!.content[1])).toBe("c|d");
    expect(JSON.stringify(rows[1]!.content[1])).toContain('"code"');
    expect(out).toContain("x \\| y");
  });

  it("fences a code block longer than any backtick run inside it", async () => {
    const { doc } = await reparse("````md\n```js\ninner\n```\n````");
    // (StarterKit's TrailingNode adds an empty paragraph after a final code block.)
    expect(doc.content.filter((n) => n.type === "codeBlock")).toHaveLength(1);
    expect(doc.content[0]!.type).toBe("codeBlock");
    expect(textOf(doc.content[0])).toBe("```js\ninner\n```");
    expect(textOf(doc)).toBe("```js\ninner\n```");
  });

  it.each([
    ["\\# not a heading", "# not a heading"],
    ["2024\\. A year", "2024. A year"],
    ["1\\) one", "1) one"],
    ["\\- not a list", "- not a list"],
    ["\\+ not a list", "+ not a list"],
    ["\\---", "---"],
    ["a  \n\\---", "a---"],
    ["a  \n\\# b", "a# b"],
  ])("keeps the paragraph %j a paragraph", async (md, text) => {
    const { doc } = await reparse(md);
    expect(doc.content).toHaveLength(1);
    expect(doc.content[0]!.type).toBe("paragraph");
    expect(textOf(doc.content[0])).toBe(text);
  });

  it.each([
    "See https://example.com/a_b_c for more",
    "https://example.com/a_b_c",
    "(https://example.com/a_b*c*d) and <https://example.com/x_y_z>.",
  ])("does not add backslashes to the bare URL in %j", async (md) => {
    const { out, doc } = await reparse(md);
    expect(out).not.toContain("\\");
    expect(JSON.stringify(doc)).toContain('"link"');
  });

  it.each([
    ["inline <sub>", "H<sub>2</sub>O", "<sub>2</sub>"],
    ["an inline comment", "a <!-- note --> b", "<!-- note -->"],
    ["a block comment", "<!-- todo: rewrite -->\n\ntext", "<!-- todo: rewrite -->"],
    [
      "<details>",
      "before\n\n<details>\n<summary>S</summary>\n\nbody\n\n</details>\n\nafter",
      "<summary>S</summary>",
    ],
  ])("keeps %s", async (_n, md, needle) => {
    const { out } = await reparse(md);
    expect(out).toContain(needle);
  });

  it("still drops Hiermark's own stable-id comments (they are carriers, not content)", async () => {
    const m = await mountEditor(
      "<!-- hiermark:block=blk_1 -->\n# T\n\n- [ ] x <!-- hiermark:task=t1 -->",
    );
    expect(m.handle.getMarkdown()).not.toContain("hiermark:");
  });

  it("still parses HTML the schema understands", async () => {
    const m = await mountEditor("a <strong>bold</strong><br>b");
    expect(JSON.stringify(m.editor.getJSON())).toContain('"bold"');
    expect(JSON.stringify(m.editor.getJSON())).toContain('"hardBreak"');
  });
});

describe("soft line breaks (#143)", () => {
  it("joins hand-wrapped lines with a space and keeps hard breaks", async () => {
    const { doc, out } = await reparse(
      "line one\nline two\nline three  \nhard\n\n- item\n  wrapped",
    );
    const p = doc.content[0] as { content: { type: string; text?: string }[] };
    expect(p.content.map((n) => n.text ?? n.type)).toEqual([
      "line one line two line three",
      "hardBreak",
      "hard",
    ]);
    expect(textOf(doc.content[1])).toBe("item wrapped");
    expect(out).toContain("line one line two line three");
  });

  it("leaves newlines inside code alone", async () => {
    const { doc } = await reparse("```\na\nb\n```");
    expect(textOf(doc.content[0])).toBe("a\nb");
  });
});

describe("dollar amounts are not math (#125)", () => {
  it.each([
    "It costs $5 and then $10 more.",
    "From $20,000 to $30,000.",
    "Either $5 or $ 6 or 7$.",
    "A $5-$10 range.",
  ])("%j stays text and survives a reload", async (md) => {
    const { doc } = await reparse(md);
    expect(JSON.stringify(doc)).not.toContain("inlineMath");
    expect(textOf(doc.content[0])).toBe(md);
  });

  it("still parses real inline math, next to a price", async () => {
    const { doc, out } = await reparse("Pay $5 for $E=mc^2$ and $a^2 + b^2$.");
    const p = doc.content[0] as { content: { type: string; attrs?: { latex: string } }[] };
    expect(p.content.filter((n) => n.type === "inlineMath").map((n) => n.attrs!.latex)).toEqual([
      "E=mc^2",
      "a^2 + b^2",
    ]);
    expect(textOf(p)).toBe("Pay $5 for  and .");
    expect(out).toContain("$E=mc^2$");
  });
});
