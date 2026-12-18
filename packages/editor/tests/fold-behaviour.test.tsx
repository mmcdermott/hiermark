import { describe, it, expect, afterEach } from "vitest";
import { cleanup, act, waitFor } from "@testing-library/react";

import { mountEditor } from "./helpers";

afterEach(() => cleanup());

const json = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1, dataBlockId: "blk_h1" },
      content: [{ type: "text", text: "One" }],
    },
    {
      type: "paragraph",
      attrs: { dataBlockId: "blk_body" },
      content: [{ type: "text", text: "body" }],
    },
    {
      type: "heading",
      attrs: { level: 1, dataBlockId: "blk_h2" },
      content: [{ type: "text", text: "Two" }],
    },
    {
      type: "paragraph",
      attrs: { dataBlockId: "blk_body2" },
      content: [{ type: "text", text: "second body" }],
    },
  ],
};
const value = { kind: "tiptap-json" as const, json };

const folded = (container: HTMLElement) =>
  [...container.querySelectorAll(".hiermark-folded")].map((el) => el.getAttribute("data-block-id"));

describe("a folded section opens when the caret enters it (#135)", () => {
  it("Enter at the end of a folded heading does not type into a hidden paragraph", async () => {
    const m = await mountEditor("", { value, collapsedBlockIds: ["blk_h1"] });
    await waitFor(() => expect(folded(m.container)).toEqual(["blk_body"]));
    act(() => {
      m.editor.commands.setTextSelection(4); // end of "One"
      m.editor.commands.enter();
    });
    // The caret is in the new paragraph; nothing the caret is in may be hidden.
    await waitFor(() => expect(folded(m.container)).toEqual([]));
    const dom = m.editor.view.domAtPos(m.editor.state.selection.from).node as HTMLElement;
    const el = dom.nodeType === 1 ? dom : dom.parentElement!;
    expect(el.closest(".hiermark-folded")).toBeNull();
    // The other section is untouched.
    act(() => m.handle.collapseBlock("blk_h2"));
    await waitFor(() => expect(folded(m.container)).toEqual(["blk_body2"]));
  });

  it("moving the caret into a folded section opens just that section", async () => {
    const m = await mountEditor("", { value, collapsedBlockIds: ["blk_h1", "blk_h2"] });
    await waitFor(() => expect(folded(m.container)).toEqual(["blk_body", "blk_body2"]));
    let bodyPos = 0;
    m.editor.state.doc.descendants((node, pos) => {
      if (node.attrs.dataBlockId === "blk_body") bodyPos = pos + 1;
    });
    act(() => void m.editor.commands.setTextSelection(bodyPos));
    await waitFor(() => expect(folded(m.container)).toEqual(["blk_body2"]));
  });
});

describe("collapsedBlockIds is live (#140)", () => {
  it("folds and unfolds when the prop changes after mount", async () => {
    const m = await mountEditor("", { value });
    expect(folded(m.container)).toEqual([]);
    m.rerender({ collapsedBlockIds: ["blk_h1"] });
    await waitFor(() => expect(folded(m.container)).toEqual(["blk_body"]));
    m.rerender({ collapsedBlockIds: new Set(["blk_h2"]) });
    await waitFor(() => expect(folded(m.container)).toEqual(["blk_body2"]));
    m.rerender({ collapsedBlockIds: [] });
    await waitFor(() => expect(folded(m.container)).toEqual([]));
  });

  it("a fresh array with the same ids does not undo a user's toggle", async () => {
    const m = await mountEditor("", { value, collapsedBlockIds: ["blk_h1"] });
    await waitFor(() => expect(folded(m.container)).toEqual(["blk_body"]));
    act(() => m.handle.expandBlock("blk_h1"));
    await waitFor(() => expect(folded(m.container)).toEqual([]));
    m.rerender({ collapsedBlockIds: ["blk_h1"] }); // same content, new identity
    await new Promise((r) => setTimeout(r, 20));
    expect(folded(m.container)).toEqual([]);
  });
});
