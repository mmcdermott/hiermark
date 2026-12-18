import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, act } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { DecorationSet } from "@tiptap/pm/view";

import { annotationLayerKey } from "../src/annotations/plugin";
import { createExampleAnnotationRegistry } from "../src/annotations/recognizers";
import { blockFoldKey } from "../src/extensions/block-fold";
import { blockGutterKey } from "../src/extensions/block-gutter";
import type { HiermarkAnnotationRegistry, HiermarkEditorProps } from "../src/types";
import { mountEditor } from "./helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const MIXED = [
  "# Title with @cite1",
  "",
  "Intro paragraph citing @alpha2020 and https://example.com/a_b.",
  "",
  "## Section",
  "",
  "- item one @beta2021",
  "  - nested item https://example.com/n",
  "- item two",
  "",
  "> quote line @gamma",
  ">",
  "> - quoted item",
  "",
  "- [ ] a task",
  "- [x] done task",
  "",
  "| a | b |",
  "| --- | --- |",
  "| c @delta | d |",
  "",
  "```js",
  "const x = 1; // @notacite",
  "```",
  "",
  "### Empty below",
  "",
  "Last paragraph.",
].join("\n");

const registry = () => createExampleAnnotationRegistry() as unknown as HiermarkAnnotationRegistry;
const annotated = (extra: Partial<HiermarkEditorProps> = {}): Partial<HiermarkEditorProps> => ({
  annotations: registry(),
  annotationContext: {},
  ...extra,
});

/** Everything the three decoration plugins currently hold, in a comparable form. */
function decorationState(editor: Editor) {
  const list = (set: DecorationSet | undefined) =>
    (set ?? DecorationSet.empty)
      .find()
      .map((d) => {
        const type = (d as unknown as { type: { attrs?: unknown; side?: number } }).type;
        return {
          from: d.from,
          to: d.to,
          key: (d.spec as { key?: string }).key ?? null,
          blockId: (d.spec as { blockId?: string }).blockId ?? null,
          attrs: type.attrs ?? null,
          side: type.side ?? null,
        };
      })
      .sort(
        (a, b) =>
          a.from - b.from || a.to - b.to || JSON.stringify(a).localeCompare(JSON.stringify(b)),
      );
  const gutter = blockGutterKey.getState(editor.state)!;
  const anno = annotationLayerKey.getState(editor.state)!;
  return {
    fold: list(blockFoldKey.getState(editor.state)),
    gutter: list(gutter.decoSet),
    gutterEntries: gutter.entries.map((e) => `${e.blockId}:${e.blockType}:${e.mode}`),
    annotations: list(anno.decoSet),
    hits: [...anno.hitsById.keys()].sort(),
  };
}

/** The same state after forcing every plugin to rebuild from scratch. */
function rebuiltState(editor: Editor) {
  act(() => {
    editor.view.dispatch(
      editor.state.tr
        .setMeta(blockFoldKey, true)
        .setMeta(blockGutterKey, true)
        .setMeta(annotationLayerKey, true),
    );
  });
  return decorationState(editor);
}

function textblocks(editor: Editor): { pos: number; size: number; type: string }[] {
  const out: { pos: number; size: number; type: string }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock) out.push({ pos: pos + 1, size: node.content.size, type: node.type.name });
  });
  return out;
}

describe("decorations are updated incrementally and stay identical to a rebuild (#138)", () => {
  it.each([
    ["bubble-up", {}],
    ["any-nonempty-block", { branchPolicy: "any-nonempty-block" }],
    [
      "a policy function",
      { branchPolicy: (b: { textPreview: string }) => b.textPreview.includes("x") },
    ],
    ["read-only", { editable: false }],
  ] as [string, Partial<HiermarkEditorProps>][])(
    "every kind of inline edit, in every kind of block (%s)",
    async (_name, extra) => {
      const m = await mountEditor(MIXED, annotated(extra));
      const { editor } = m;
      const check = (label: string) => {
        const incremental = decorationState(editor);
        expect(incremental.annotations.length, label).toBeGreaterThan(0);
        expect(rebuiltState(editor), label).toEqual(incremental);
      };
      check("mount");

      // Type at the start, middle and end of every textblock.
      for (let i = 0; i < textblocks(editor).length; i++) {
        for (const where of ["start", "middle", "end"] as const) {
          const tb = textblocks(editor)[i]!;
          const at = tb.pos + (where === "start" ? 0 : where === "end" ? tb.size : tb.size >> 1);
          act(() => editor.view.dispatch(editor.state.tr.insertText(" x@k9 ", at)));
          check(`insert ${where} of ${tb.type} #${i}`);
        }
      }
      // Delete a few characters from each.
      for (let i = 0; i < textblocks(editor).length; i++) {
        const tb = textblocks(editor)[i]!;
        if (tb.size < 4) continue;
        act(() => editor.view.dispatch(editor.state.tr.delete(tb.pos + 1, tb.pos + 3)));
        check(`delete in ${tb.type} #${i}`);
      }
      // Empty a paragraph completely, then type into it again (emptiness flips).
      const last = textblocks(editor)
        .filter((t) => t.type === "paragraph" && t.size > 0)
        .at(-1)!;
      act(() => editor.view.dispatch(editor.state.tr.delete(last.pos, last.pos + last.size)));
      check("emptied a paragraph");
      act(() => editor.view.dispatch(editor.state.tr.insertText("back @again", last.pos)));
      check("typed into the empty paragraph");
      // Marks only.
      const first = textblocks(editor)[1]!;
      act(() =>
        editor.view.dispatch(
          editor.state.tr.addMark(first.pos, first.pos + 5, editor.schema.marks.bold!.create()),
        ),
      );
      check("added a mark");
      // Several inline steps in one transaction, in different blocks.
      const tbs = textblocks(editor);
      act(() => {
        const tr = editor.state.tr;
        tr.insertText("@multi1 ", tbs[0]!.pos);
        tr.insertText("@multi2 ", tr.mapping.map(tbs[2]!.pos));
        editor.view.dispatch(tr);
      });
      check("two blocks in one transaction");
      // Structural edits still take the full path and still agree.
      act(() => {
        editor.view.dispatch(editor.state.tr.split(textblocks(editor)[1]!.pos + 3));
      });
      check("split a block");
      act(() => {
        editor.view.dispatch(editor.state.tr.setNodeAttribute(0, "level", 3));
      });
      check("changed a heading level");
    },
    30_000,
  );

  it("folded sections stay folded and correctly placed while typing", async () => {
    const m = await mountEditor("# A\n\nbody a\n\n# B\n\nbody b\n\n# C\n\nbody c");
    const ids: string[] = [];
    m.editor.state.doc.forEach((n) => {
      if (n.type.name === "heading") ids.push(n.attrs.dataBlockId as string);
    });
    act(() => m.handle.collapseBlock(ids[1]!));
    await new Promise((r) => setTimeout(r, 10));
    act(() => m.editor.view.dispatch(m.editor.state.tr.insertText("typed ", 1)));
    const incremental = decorationState(m.editor);
    expect(incremental.fold.some((d) => JSON.stringify(d.attrs).includes("hiermark-folded"))).toBe(
      true,
    );
    expect(rebuiltState(m.editor)).toEqual(incremental);
    expect(m.container.querySelectorAll(".hiermark-folded")).toHaveLength(1);
    expect(m.container.querySelector(".hiermark-folded")!.textContent).toBe("body b");
  });

  it("a recognizer that annotates OTHER blocks falls back to full rebuilds", async () => {
    const cross: HiermarkAnnotationRegistry = {
      types: [
        {
          name: "echo",
          placement: "block-chip",
          // Every block containing "!" puts a chip on the FIRST block of the document.
          recognize: ({ block, text }) =>
            text.includes("!")
              ? [{ id: `echo:${block.id}`, type: "echo", blockId: "blk_first" }]
              : [],
        },
      ],
    };
    const para = (id: string, text: string) => ({
      type: "paragraph",
      attrs: { dataBlockId: id },
      content: [{ type: "text", text }],
    });
    const m = await mountEditor("", {
      annotations: cross,
      annotationContext: {},
      value: {
        kind: "tiptap-json",
        json: { type: "doc", content: [para("blk_first", "first"), para("blk_second", "second")] },
      },
    });
    expect(decorationState(m.editor).annotations).toHaveLength(0);
    // Typing "!" into the SECOND block must put the chip on the first.
    act(() =>
      m.editor.view.dispatch(
        m.editor.state.tr.insertText("!", m.editor.state.doc.content.size - 1),
      ),
    );
    const state = decorationState(m.editor);
    expect(state.annotations).toHaveLength(1);
    expect(state.annotations[0]!.blockId).toBe("blk_first");
    expect(rebuiltState(m.editor)).toEqual(state);
    // And removing it removes the chip.
    act(() => {
      const end = m.editor.state.doc.content.size - 1;
      m.editor.view.dispatch(m.editor.state.tr.delete(end - 1, end));
    });
    expect(decorationState(m.editor).annotations).toHaveLength(0);
  });
});

describe("the work a keystroke causes does not grow with the document (#138)", () => {
  const big = (sections: number) =>
    Array.from(
      { length: sections },
      (_, i) => `## Section ${i}\n\nBody ${i} cites @key${i} and https://example.com/${i}.`,
    ).join("\n\n");

  /** Type `keys` characters at the end of the doc; count the work the plugins did. */
  async function measure(sections: number, keys = 10) {
    let recognized = 0;
    const base = registry();
    const counting: HiermarkAnnotationRegistry = {
      types: base.types.map((t) => ({
        ...t,
        recognize: (args) => {
          recognized += 1;
          return t.recognize(args);
        },
      })),
    };
    const m = await mountEditor(big(sections), { annotations: counting, annotationContext: {} });
    await new Promise((r) => setTimeout(r, 30));
    act(() => void m.editor.commands.focus("end"));
    recognized = 0;
    // Count sets built for the whole document (one decoration per block or
    // more); other extensions build small ones (the placeholder, …).
    const sizes: number[] = [];
    const original = DecorationSet.create.bind(DecorationSet);
    const create = vi.spyOn(DecorationSet, "create").mockImplementation((doc, decorations) => {
      sizes.push(decorations.length);
      return original(doc, decorations);
    });
    for (let i = 0; i < keys; i++) {
      act(() => m.editor.view.dispatch(m.editor.state.tr.insertText("x")));
    }
    const rebuilt = sizes.filter((n) => n >= sections).length;
    const result = { recognized, rebuilt, types: base.types.length };
    create.mockRestore();
    const incremental = decorationState(m.editor);
    expect(rebuiltState(m.editor)).toEqual(incremental);
    m.unmount();
    return result;
  }

  it("typing rebuilds no decoration set and re-recognizes only the edited block", async () => {
    const small = await measure(50);
    const large = await measure(400);
    // No full rebuild on the typing path, at either size.
    expect(small.rebuilt).toBe(0);
    expect(large.rebuilt).toBe(0);
    // One block re-recognized per keystroke (once per annotation type): the
    // same amount of work for a document eight times the size.
    expect(small.recognized).toBe(10 * small.types);
    expect(large.recognized).toBe(small.recognized);
  }, 60_000);
});
