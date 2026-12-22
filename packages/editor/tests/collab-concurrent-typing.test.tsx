// Two people typing in one paragraph (#177). `@tiptap/y-tiptap` 3.3.2 put the
// local caret back at its OLD offset whenever the paragraph's text changed
// under it, so with a collaborator inserting earlier in the paragraph every
// typed character landed before the previous one ("1234" became "4321").
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";

import { mountClient, Network, serverDoc } from "./collab-harness";
import * as Y from "yjs";

afterEach(() => cleanup());
beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

async function twoClients(markdown: string) {
  const state = await serverDoc(markdown);
  const net = new Network();
  const docs = [new Y.Doc(), new Y.Doc()];
  for (const doc of docs) Y.applyUpdate(doc, state);
  const [a, b] = docs.map((ydoc, i) =>
    mountClient(markdown, { ydoc: net.join(ydoc), surfaceId: `client-${i}` }),
  );
  await a!.ready();
  await b!.ready();
  const ea = a!.editor();
  const eb = b!.editor();
  await waitFor(() => {
    expect(ea.state.doc.textContent).not.toBe("");
    expect(eb.state.doc.textContent).toBe(ea.state.doc.textContent);
  });
  return { net, a: ea, b: eb };
}

/** The position just before (`at: "start"`) or after the first occurrence of `text`. */
function posOf(editor: Editor, text: string, at: "start" | "end"): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text!.includes(text)) {
      found = pos + node.text!.indexOf(text) + (at === "end" ? text.length : 0);
    }
  });
  if (found < 0) throw new Error(`"${text}" not in the document`);
  return found;
}

/** Type like a keyboard does: one character per transaction at the caret. */
function type(editor: Editor, ch: string) {
  const { from, to } = editor.state.selection;
  editor.view.dispatch(editor.state.tr.insertText(ch, from, to));
}

describe("two people typing in one paragraph", () => {
  it("keeps each person's characters in order when the other types earlier in it", async () => {
    const { net, a, b } = await twoClients("alpha beta gamma\n\nsecond paragraph\n");
    a.commands.focus();
    a.commands.setTextSelection(posOf(a, "gamma", "end"));
    b.commands.setTextSelection(posOf(b, "alpha", "start"));

    // Interleave: every keystroke of A arrives at B (and the reverse) before
    // the next one is typed, which is what made A's caret "recover" each time.
    const fromA = "1234";
    const fromB = "wxyz";
    for (let i = 0; i < fromA.length; i++) {
      type(b, fromB[i]!);
      net.flush();
      type(a, fromA[i]!);
      net.flush();
    }

    const text = a.state.doc.firstChild!.textContent;
    expect(text).toBe("wxyzalpha beta gamma1234");
    expect(b.state.doc.firstChild!.textContent).toBe(text);
    // A's caret is still after what A typed.
    expect(a.state.selection.from).toBe(posOf(a, "1234", "end"));
  });

  it("keeps order when both type at the same position", async () => {
    const { net, a, b } = await twoClients("QQQ\n");
    a.commands.focus();
    a.commands.setTextSelection(posOf(a, "QQQ", "end"));
    b.commands.setTextSelection(posOf(b, "QQQ", "end"));
    for (const [x, y] of [
      ["a", "1"],
      ["b", "2"],
      ["c", "3"],
    ] as const) {
      type(a, x);
      net.flush();
      type(b, y);
      net.flush();
    }
    const text = a.state.doc.textContent;
    expect(b.state.doc.textContent).toBe(text);
    // Each person's own run reads forwards, wherever the two runs interleave.
    expect(text.replace(/[^abc]/g, "")).toBe("abc");
    expect(text.replace(/[^123]/g, "")).toBe("123");
  });

  it("keeps a typist's text together when the other person deletes the paragraph", async () => {
    const { net, a, b } = await twoClients("keep one\n\ndoomed paragraph\n\nkeep two\n");
    b.commands.focus();
    b.commands.setTextSelection(posOf(b, "doomed paragraph", "end"));
    type(b, "X");
    net.flush();

    // A deletes the whole paragraph B is typing in.
    let range: { from: number; to: number } | null = null;
    a.state.doc.forEach((node, pos) => {
      if (node.textContent.startsWith("doomed")) range = { from: pos, to: pos + node.nodeSize };
    });
    a.view.dispatch(a.state.tr.delete(range!.from, range!.to));
    net.flush();

    for (const ch of "YZ") {
      type(b, ch);
      net.flush();
    }

    expect(b.state.doc.textContent).toBe(a.state.doc.textContent);
    // What B typed after the delete is in ONE place, in order.
    expect(a.state.doc.textContent).toContain("YZ");
    expect(a.state.doc.textContent).toContain("keep one");
    expect(a.state.doc.textContent).toContain("keep two");
  });
});
