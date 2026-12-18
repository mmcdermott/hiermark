import { describe, it, expect, afterEach } from "vitest";
import { cleanup, act, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";

import { mountEditor } from "./helpers";

afterEach(() => cleanup());

function idOfType(editor: Editor, type: string): string {
  let id: string | null = null;
  editor.state.doc.descendants((node) => {
    if (!id && node.type.name === type) id = node.attrs.dataBlockId as string;
  });
  return id!;
}

// What a keystroke does: insert text at the selection.
const typeX = (editor: Editor) => act(() => editor.view.dispatch(editor.state.tr.insertText("X")));

describe("focusBlock puts the caret in the block's text (#131)", () => {
  // Each target follows an intro paragraph: Tiptap clamps a selection to the
  // document's first text position, which hides the bug for a first block.
  it("list item: typing extends the item's text", async () => {
    const m = await mountEditor("intro\n\n- one\n- two");
    act(() => m.handle.focusBlock(idOfType(m.editor, "listItem")));
    expect(m.editor.state.selection.$from.parent.isTextblock).toBe(true);
    typeX(m.editor);
    const item = m.editor.state.doc.child(1).firstChild!;
    expect(item.childCount).toBe(1); // still one paragraph
    expect(item.textContent).toBe("Xone");
    expect(m.handle.getMarkdown()).toContain("- Xone");
  });

  it("table: typing goes into the first cell, not a new header row", async () => {
    const m = await mountEditor("intro\n\n| a | b |\n| --- | --- |\n| c | d |");
    const table = () => m.editor.state.doc.child(1);
    const before = table().childCount;
    act(() => m.handle.focusBlock(idOfType(m.editor, "table")));
    typeX(m.editor);
    expect(table().childCount).toBe(before);
    expect(table().firstChild!.firstChild!.textContent).toBe("Xa");
  });

  it("blockquote: typing extends the quote", async () => {
    const m = await mountEditor("intro\n\n> quote");
    act(() => m.handle.focusBlock(idOfType(m.editor, "blockquote")));
    typeX(m.editor);
    const quote = m.editor.state.doc.child(1);
    expect(quote.childCount).toBe(1);
    expect(quote.textContent).toBe("Xquote");
  });

  it("block-id autofocus lands in the item's text too", async () => {
    const m = await mountEditor("", {
      autofocus: "blk_li",
      value: {
        kind: "tiptap-json",
        json: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "intro" }] },
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  attrs: { dataBlockId: "blk_li" },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }],
                },
              ],
            },
          ],
        },
      },
    });
    await waitFor(() => expect(m.editor.state.selection.$from.parent.textContent).toBe("one"));
    typeX(m.editor);
    expect(m.editor.state.doc.child(1).firstChild!.childCount).toBe(1);
    expect(m.editor.state.doc.child(1).textContent).toBe("Xone");
  });
});

describe("onActiveBlockChange reports snapshot block ids (#132)", () => {
  it.each([
    ["a list item", "- one\n- two", "listItem"],
    ["a task item", "- [ ] one", "taskItem"],
    ["a blockquote", "> quote", "blockquote"],
    ["a table cell", "| a | b |\n| --- | --- |\n| c | d |", "table"],
    ["a nested list item", "- one\n  - inner", "listItem"],
  ])("inside %s", async (_n, md, type) => {
    const seen: (string | null)[] = [];
    const m = await mountEditor(md, { onActiveBlockChange: (id) => seen.push(id) });
    // Put the caret in the last textblock that has text (StarterKit's
    // TrailingNode appends an empty paragraph after a final list / table).
    let last = 0;
    m.editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.content.size) last = pos + node.nodeSize - 1;
    });
    act(() => void m.editor.commands.setTextSelection(last));
    const id = seen.at(-1)!;
    const snap = m.handle.getSnapshot();
    expect(id).toBeTruthy();
    expect(snap.blocks[id]).toBeDefined();
    expect(snap.blocks[id]!.type).toBe(type);
  });
});
