import { describe, it, expect, afterEach } from "vitest";
import { cleanup, act } from "@testing-library/react";
import type { Editor } from "@tiptap/core";

import { blockIds, mountEditor, type Mounted } from "./helpers";

afterEach(() => cleanup());

/** Type `text` at the selection the way the view does, so input rules run. */
function type(editor: Editor, text: string) {
  for (const ch of text) {
    act(() => {
      const { from, to } = editor.state.selection;
      const handled = editor.view.someProp("handleTextInput", (f) =>
        f(editor.view, from, to, ch, () => editor.state.tr.insertText(ch, from, to)),
      );
      if (!handled) editor.view.dispatch(editor.state.tr.insertText(ch, from, to));
    });
  }
}

/** The snapshot block whose text is `text`. */
function blockWithText(m: Mounted, text: string) {
  const snap = m.handle.getSnapshot();
  return Object.values(snap.blocks).find(
    (b) => b.textPreview === text && b.id !== snap.rootBlockId,
  );
}

function caretAtStartOf(editor: Editor, text: string) {
  let at = 0;
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent === text) at = pos + 1;
  });
  act(() => void editor.commands.setTextSelection(at));
}

const DOC = "first\n\nsecond block\n\nthird";

describe("markdown shortcuts keep the block's id (#130)", () => {
  it.each([
    ["## ", "heading"],
    ["- ", "listItem"],
    ["1. ", "listItem"],
    ["> ", "blockquote"],
    ["[ ] ", "taskItem"],
    ["``` ", "codeBlock"],
  ])("typing %j at the start of a paragraph", async (shortcut, type_) => {
    const m = await mountEditor(DOC);
    const before = blockWithText(m, "second block")!;
    expect(before.type).toBe("paragraph");
    caretAtStartOf(m.editor, "second block");
    type(m.editor, shortcut);
    const after = blockWithText(m, "second block")!;
    expect(after.type).toBe(type_);
    expect(after.id).toBe(before.id);
    // Still unique, still complete.
    const ids = blockIds(m.editor);
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each([
    ["toggleBulletList", "listItem"],
    ["toggleOrderedList", "listItem"],
    ["toggleBlockquote", "blockquote"],
    ["toggleTaskList", "taskItem"],
  ] as const)("%s keeps the id, and so does toggling back", async (command, type_) => {
    const m = await mountEditor(DOC);
    const before = blockWithText(m, "second block")!;
    caretAtStartOf(m.editor, "second block");
    act(() => void m.editor.commands[command]());
    const wrapped = blockWithText(m, "second block")!;
    expect(wrapped.type).toBe(type_);
    expect(wrapped.id).toBe(before.id);
    act(() => void m.editor.commands[command]());
    const back = blockWithText(m, "second block")!;
    expect(back.type).toBe("paragraph");
    expect(back.id).toBe(before.id);
    const ids = blockIds(m.editor);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("the neighbours keep their ids too", async () => {
    const m = await mountEditor(DOC);
    const first = blockWithText(m, "first")!.id;
    const third = blockWithText(m, "third")!.id;
    caretAtStartOf(m.editor, "second block");
    type(m.editor, "- ");
    expect(blockWithText(m, "first")!.id).toBe(first);
    expect(blockWithText(m, "third")!.id).toBe(third);
  });
});
