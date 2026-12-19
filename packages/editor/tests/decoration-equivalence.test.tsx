import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { cleanup, act, waitFor } from "@testing-library/react";
import { Editor as TiptapEditor, Extension, type Editor } from "@tiptap/core";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { Plugin, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import * as Y from "yjs";

import { annotationLayerKey } from "../src/annotations/plugin";
import { createExampleAnnotationRegistry } from "../src/annotations/recognizers";
import { blockFoldKey } from "../src/extensions/block-fold";
import { BlockGutter, blockGutterKey } from "../src/extensions/block-gutter";
import { hiermarkLowlight } from "../src/extensions/code-block";
import { createHiermarkEditorExtensions } from "../src/extensions/createHiermarkEditorExtensions";
import { diffDocs } from "../src/extensions/doc-diff";
import { isHiermarkBlockNode } from "../src/snapshot/blockTreePolicy";
import type { HiermarkAnnotationRegistry, HiermarkEditorProps } from "../src/types";
import { mountClient, Network, serverDoc } from "./collab-harness";
import { mountEditor, type Mounted } from "./helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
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
  "",
  "## Another section",
  "",
  "Body under it.",
  "",
  "1. first",
  "2. second",
].join("\n");

interface ProbeContext {
  words?: string[];
}

/**
 * The example recognizers, plus two that make the comparison strict:
 * `probe` puts everything a recognizer is handed about a block (its place in
 * the tree included) into a chip's key, so a block that should have been
 * recognized again and was not shows up as a difference; `word` depends on
 * the host's annotation data.
 */
function registry(): HiermarkAnnotationRegistry {
  const base = createExampleAnnotationRegistry() as unknown as HiermarkAnnotationRegistry;
  return {
    types: [
      ...base.types,
      {
        name: "probe",
        placement: "block-chip",
        recognize: ({ block, text }) => [
          {
            id: [
              "probe",
              block.id,
              block.type,
              block.parentId,
              block.order,
              block.depth,
              block.childIds.join("+"),
              block.isEmpty,
              block.textPreview,
              JSON.stringify(block.attrs ?? null),
              text,
            ].join("|"),
            type: "probe",
            blockId: block.id,
          },
        ],
      },
      {
        name: "word",
        placement: "inline",
        render: () => null,
        recognize: ({ block, text, context }) =>
          ((context as ProbeContext).words ?? []).flatMap((word) => {
            const at = text.indexOf(word);
            return at < 0
              ? []
              : [
                  {
                    id: `word:${block.id}:${word}`,
                    type: "word",
                    blockId: block.id,
                    from: at,
                    to: at + word.length,
                  },
                ];
          }),
      },
    ],
  } as HiermarkAnnotationRegistry;
}

const annotated = (extra: Partial<HiermarkEditorProps> = {}): Partial<HiermarkEditorProps> => ({
  annotations: registry(),
  annotationContext: { words: ["item"] },
  ...extra,
});

/** The syntax-highlighting plugin (it has no exported key). */
const lowlightOf = (state: EditorState) =>
  state.plugins.find((p) => (p as unknown as { key: string }).key.startsWith("lowlight$"))!;

/** A decoration set in a comparable form. */
function decorations(set: DecorationSet | undefined) {
  return (set ?? DecorationSet.empty)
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
}

/** Everything the decoration plugins hold for a state, in a comparable form. */
function stateOf(state: EditorState) {
  const list = decorations;
  const gutter = blockGutterKey.getState(state)!;
  const anno = annotationLayerKey.getState(state)!;
  return {
    code: list(lowlightOf(state).getState(state) as DecorationSet),
    fold: list(blockFoldKey.getState(state)),
    gutter: list(gutter.decoSet),
    gutterEntries: gutter.entries.map((e) => `${e.blockId}:${e.blockType}:${e.mode}`),
    annotations: list(anno.decoSet),
    hits: [...anno.hitsById.entries()]
      .map(([id, hit]) => `${id}@${hit.blockId}:${hit.from}-${hit.to}`)
      .sort(),
  };
}

/**
 * What rebuilding every plugin from scratch gives for the editor's current
 * document — computed on the side, so the editor keeps its incrementally
 * maintained state and any drift keeps accumulating across a sequence.
 */
function scratch(editor: Editor) {
  const rebuilt = stateOf(
    editor.state.apply(
      editor.state.tr
        .setMeta(blockFoldKey, true)
        .setMeta(blockGutterKey, true)
        .setMeta(annotationLayerKey, true),
    ),
  );
  // The highlighter has no rebuild switch, and "the same as a rebuild" is not
  // its contract anyway (the stock plugin leaves a code block edited away from
  // the caret unhighlighted). Its reference is the STOCK plugin, running
  // alongside in the same editor.
  const stock = stockHighlighter(editor);
  return { ...rebuilt, code: decorations(stock.getState(editor.state)) };
}

const stockHighlighters = new WeakMap<Editor, Plugin<DecorationSet>>();

/** The unmodified `@tiptap/extension-code-block-lowlight` plugin, registered next to ours. */
function stockHighlighter(editor: Editor): Plugin<DecorationSet> {
  let plugin = stockHighlighters.get(editor);
  if (!plugin) {
    const plugins = CodeBlockLowlight.config.addProseMirrorPlugins!.call({
      name: "codeBlock",
      options: { lowlight: hiermarkLowlight, defaultLanguage: null },
      parent: () => [],
    } as never);
    const stock = plugins.find((p) => p.spec.state)!;
    plugin = new Plugin<DecorationSet>({ state: stock.spec.state as never });
    stockHighlighters.set(editor, plugin);
    act(() => void editor.registerPlugin(plugin!));
  }
  return plugin;
}

/** The DOM carries `hiermark-block` on exactly the blocks, and one gutter overlay per entry. */
function expectDom(editor: Editor, label: string) {
  let blocks = 0;
  editor.state.doc.descendants((node, pos, parent) => {
    if (node.isText) return;
    const dom = editor.view.nodeDOM(pos);
    if (!(dom instanceof HTMLElement)) return;
    const expected = isHiermarkBlockNode(node, parent) && !!node.attrs.dataBlockId;
    if (expected) blocks += 1;
    if (dom.classList.contains("hiermark-block") !== expected) {
      throw new Error(`${label}: ${node.type.name} at ${pos} hiermark-block=${!expected}`);
    }
  });
  expect(editor.view.dom.querySelectorAll(".hiermark-block"), label).toHaveLength(blocks);
  const overlays = [...editor.view.dom.querySelectorAll("[data-hiermark-gutter-for]")]
    .map((el) => el.getAttribute("data-hiermark-gutter-for"))
    .sort();
  const entries = blockGutterKey
    .getState(editor.state)!
    .entries.map((e) => e.blockId)
    .sort();
  expect(overlays, label).toEqual(entries);
}

function check(editor: Editor, label: string) {
  expect(stateOf(editor.state), label).toEqual(scratch(editor));
  expectDom(editor, label);
}

function textblocks(editor: Editor): { pos: number; size: number; type: string }[] {
  const out: { pos: number; size: number; type: string }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock) out.push({ pos: pos + 1, size: node.content.size, type: node.type.name });
  });
  return out;
}

function idsOf(editor: Editor, type: string): string[] {
  const ids: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === type && node.attrs.dataBlockId) ids.push(node.attrs.dataBlockId);
  });
  return ids;
}

/** A small deterministic PRNG, so a failure names a reproducible seed and step. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One random edit of any kind a user, a host or a toolbar can make. Returns what it did. */
function randomEdit(
  editor: Editor,
  rnd: () => number,
  handle?: Mounted["handle"],
  options: { history?: boolean } = {},
): string {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const tbs = textblocks(editor);
  const tb = pick(tbs);
  const at = tb.pos + Math.floor(rnd() * (tb.size + 1));
  const caret = () => editor.chain().setTextSelection(at);
  const ops: [string, () => unknown][] = [
    [
      "type",
      () =>
        editor.view.dispatch(
          editor.state.tr.insertText(pick(["x", " item ", " @k9 ", " https://e.com/q ", " "]), at),
        ),
    ],
    [
      "delete within a block",
      () => {
        const to = Math.min(tb.pos + tb.size, at + 1 + Math.floor(rnd() * 6));
        if (to > at) editor.view.dispatch(editor.state.tr.delete(at, to));
      },
    ],
    ["empty a block", () => editor.view.dispatch(editor.state.tr.delete(tb.pos, tb.pos + tb.size))],
    ["Enter", () => caret().run() && editor.commands.keyboardShortcut("Enter")],
    ["split", () => editor.view.dispatch(editor.state.tr.split(at))],
    [
      "Backspace at a block start",
      () =>
        editor.chain().setTextSelection(tb.pos).run() &&
        editor.commands.keyboardShortcut("Backspace"),
    ],
    [
      "delete across blocks",
      () => {
        const other = pick(tbs);
        const b = other.pos + Math.floor(rnd() * (other.size + 1));
        if (b !== at) editor.commands.deleteRange({ from: Math.min(at, b), to: Math.max(at, b) });
      },
    ],
    [
      "toggle heading",
      () =>
        caret()
          .toggleHeading({ level: (1 + Math.floor(rnd() * 3)) as 1 | 2 | 3 })
          .run(),
    ],
    ["toggle bullet list", () => caret().toggleBulletList().run()],
    ["toggle ordered list", () => caret().toggleOrderedList().run()],
    ["toggle task list", () => caret().toggleTaskList().run()],
    ["toggle quote", () => caret().toggleBlockquote().run()],
    ["toggle code block", () => caret().toggleCodeBlock().run()],
    ["sink list item", () => caret().sinkListItem("listItem").run()],
    ["lift list item", () => caret().liftListItem("listItem").run()],
    [
      "bold a block",
      () =>
        editor
          .chain()
          .setTextSelection({ from: tb.pos, to: tb.pos + tb.size })
          .toggleBold()
          .run(),
    ],
    [
      "insert blocks",
      () =>
        editor.commands.insertContentAt(at, [
          { type: "paragraph", content: [{ type: "text", text: "pasted item @p1" }] },
          { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Pasted" }] },
          { type: "paragraph" },
        ]),
    ],
    [
      "check a task",
      () => {
        const tasks: number[] = [];
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "taskItem") tasks.push(pos);
        });
        if (tasks.length) {
          const pos = pick(tasks);
          const checked = !editor.state.doc.nodeAt(pos)!.attrs.checked;
          editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "checked", checked));
        }
      },
    ],
  ];
  // Changes made away from the caret (as a host or a collaborator makes them),
  // so a folded section they land in stays folded.
  const tops: { pos: number; size: number; heading: boolean }[] = [];
  editor.state.doc.forEach((node, pos) =>
    tops.push({ pos, size: node.nodeSize, heading: node.type.name === "heading" }),
  );
  const top = pick(tops);
  ops.push(
    [
      "insert a paragraph between blocks",
      () =>
        editor.view.dispatch(
          editor.state.tr.insert(
            rnd() < 0.5 ? top.pos : top.pos + top.size,
            editor.schema.nodes.paragraph!.create(null, editor.schema.text("inserted item")),
          ),
        ),
    ],
    [
      "delete a whole block",
      () => {
        if (tops.length > 2)
          editor.view.dispatch(editor.state.tr.delete(top.pos, top.pos + top.size));
      },
    ],
    [
      "split a block away from the caret",
      () =>
        editor.view.dispatch(
          editor.state.tr.split(top.pos + 1 + Math.floor(rnd() * (top.size - 1))),
        ),
    ],
  );
  if (options.history !== false) {
    ops.push(["undo", () => editor.commands.undo()], ["redo", () => editor.commands.redo()]);
  }
  if (handle) {
    ops.push([
      "fold or unfold a heading",
      () => {
        const headings = idsOf(editor, "heading");
        if (!headings.length) return;
        if (rnd() < 0.6) handle.collapseBlock(pick(headings));
        else handle.expandBlock(pick(headings));
      },
    ]);
  }
  const [label, run] = pick(ops);
  act(() => {
    try {
      run();
    } catch {
      // A random position can be invalid for a command (e.g. a split in a
      // table cell boundary); the next step picks another.
    }
  });
  return `${label} @${at} in ${tb.type}`;
}

describe("incremental decorations equal a from-scratch rebuild (#138)", () => {
  it.each([
    ["bubble-up", {}, 1],
    ["any-nonempty-block", { branchPolicy: "any-nonempty-block" }, 2],
    ["smart", { branchPolicy: "smart" }, 3],
    [
      "a policy function",
      { branchPolicy: (b: { textPreview: string }) => b.textPreview.includes("x") },
      4,
    ],
    ["read-only chrome", { branchPolicy: "off" }, 5],
  ] as [string, Partial<HiermarkEditorProps>, number][])(
    "after every step of a random edit sequence (%s)",
    async (_name, extra, seed) => {
      const m = await mountEditor(MIXED, annotated(extra));
      await new Promise((r) => setTimeout(r, 20));
      check(m.editor, "mount");
      expect(stateOf(m.editor.state).annotations.length).toBeGreaterThan(10);
      const rnd = prng(seed);
      for (let step = 0; step < 150; step++) {
        const label = randomEdit(m.editor, rnd, m.handle);
        check(m.editor, `seed ${seed} step ${step}: ${label}`);
      }
    },
    120_000,
  );

  it("setContent, and edits and undo after it", async () => {
    const m = await mountEditor(MIXED, annotated());
    act(() =>
      m.handle.setContent({ kind: "markdown", markdown: "# New\n\nitem @a\n\n- one\n- two" }),
    );
    check(m.editor, "setContent");
    const rnd = prng(11);
    for (let step = 0; step < 30; step++) {
      check(m.editor, `after setContent, step ${step}: ${randomEdit(m.editor, rnd, m.handle)}`);
    }
    act(() => m.handle.setContent({ kind: "markdown", markdown: MIXED }));
    check(m.editor, "setContent back");
    act(() => void m.editor.commands.undo());
    check(m.editor, "undo of setContent");
    act(() => void m.editor.commands.redo());
    check(m.editor, "redo of setContent");
  }, 60_000);

  it("a change to the annotation data, the registry or the gutter context", async () => {
    const m = await mountEditor(MIXED, annotated());
    const rnd = prng(21);
    const words = () => stateOf(m.editor.state).hits.filter((h) => h.startsWith("word:")).length;
    const before = words();
    expect(before).toBeGreaterThan(0);
    const edit = (label: string) => {
      for (let i = 0; i < 6; i++) check(m.editor, `${label}: ${randomEdit(m.editor, rnd)}`);
    };
    edit("initial");

    // Annotation data changed from outside: other words are annotated now.
    m.rerender({ annotationContext: { words: ["paragraph", "Section"] } });
    await new Promise((r) => setTimeout(r, 10));
    check(m.editor, "new annotation data");
    expect(stateOf(m.editor.state).hits.some((h) => h.includes(":paragraph@"))).toBe(true);
    expect(stateOf(m.editor.state).hits.some((h) => h.includes(":item@"))).toBe(false);
    edit("after new annotation data");

    const ids: string[] = [];
    m.editor.state.doc.forEach((node) => {
      if (node.type.name === "paragraph") ids.push(node.attrs.dataBlockId as string);
    });
    m.rerender({ activeBlockId: ids[0]!, highlightedBlockIds: [ids[1]!, ids[0]!] });
    await new Promise((r) => setTimeout(r, 10));
    check(m.editor, "active + highlighted");
    expect(m.container.querySelectorAll(".hiermark-block-active")).toHaveLength(1);
    expect(m.container.querySelectorAll(".hiermark-block-highlighted")).toHaveLength(2);
    edit("with an active block");
    m.rerender({ activeBlockId: null, highlightedBlockIds: [] });
    await new Promise((r) => setTimeout(r, 10));
    check(m.editor, "active cleared");
    expect(m.container.querySelectorAll(".hiermark-block-active")).toHaveLength(0);

    m.rerender({ branchPolicy: "any-nonempty-block", branchChildren: { [ids[0]!]: [] } });
    await new Promise((r) => setTimeout(r, 10));
    check(m.editor, "policy changed");
    edit("after a policy change");

    m.rerender({ editable: false });
    await new Promise((r) => setTimeout(r, 10));
    check(m.editor, "read-only");
    m.rerender({ editable: true, annotations: undefined });
    await new Promise((r) => setTimeout(r, 10));
    check(m.editor, "annotations off");
    expect(stateOf(m.editor.state).annotations).toHaveLength(0);
    edit("annotations off");
    m.rerender({ annotations: registry(), annotationContext: { words: ["item"] } });
    await new Promise((r) => setTimeout(r, 10));
    check(m.editor, "annotations back");
    edit("annotations back");
  }, 60_000);

  it("remote edits arriving through the collaboration binding", async () => {
    const net = new Network();
    const state = await serverDoc(MIXED);
    const aDoc = net.join(new Y.Doc());
    const bDoc = net.join(new Y.Doc());
    Y.applyUpdate(aDoc, state, net);
    Y.applyUpdate(bDoc, state, net);
    const a = mountClient("", { ydoc: aDoc, surfaceId: "a", props: annotated() });
    const b = mountClient("", { ydoc: bDoc, surfaceId: "b", props: annotated() });
    await a.ready();
    await b.ready();
    await new Promise((r) => setTimeout(r, 30));
    check(a.editor(), "a mounted");
    check(b.editor(), "b mounted");

    const rnd = prng(31);
    for (let step = 0; step < 80; step++) {
      // Alternate who edits; sometimes both edit before anything is delivered.
      const who = rnd() < 0.5 ? a : b;
      const label = randomEdit(who.editor(), rnd, undefined, { history: false });
      if (rnd() < 0.3) randomEdit((who === a ? b : a).editor(), rnd, undefined, { history: false });
      check(who.editor(), `step ${step} local: ${label}`);
      act(() => net.flush());
      check(a.editor(), `step ${step} a after delivery: ${label}`);
      check(b.editor(), `step ${step} b after delivery: ${label}`);
    }
    await waitFor(() =>
      expect(b.handle()!.getMarkdown().trim()).toBe(a.handle()!.getMarkdown().trim()),
    );
  }, 120_000);
});

describe("folded sections and the document-level affordance stay right without a rebuild", () => {
  const DOC = "# A\n\na one\n\n## B\n\nb one\n\nb two\n\n# C\n\n# D\n\nd one";

  it("blocks added to, split in and removed from a folded section", async () => {
    const m = await mountEditor(DOC);
    const { editor } = m;
    const heading = (text: string) => {
      let found = { id: "", pos: 0, end: 0 };
      editor.state.doc.forEach((node, pos) => {
        if (node.type.name === "heading" && node.textContent === text) {
          found = { id: node.attrs.dataBlockId, pos, end: pos + node.nodeSize };
        }
      });
      return found;
    };
    // The text of the block an element belongs to (the DOM text would
    // include the gutter's own buttons).
    const blockText = (el: Element) =>
      editor.state.doc.resolve(editor.view.posAtDOM(el, 0)).parent.textContent;
    const folded = () => [...m.container.querySelectorAll(".hiermark-folded")].map(blockText);
    const toggles = () =>
      [...m.container.querySelectorAll(".hiermark-fold-toggle")].map(
        (el) => `${blockText(el.parentElement!)}:${el.getAttribute("aria-expanded")}`,
      );
    const para = (text: string) =>
      editor.schema.nodes.paragraph!.create(null, editor.schema.text(text));
    const step = (label: string, f: () => void) => {
      act(f);
      check(editor, label);
    };

    act(() => m.handle.collapseBlock(heading("B").id));
    await new Promise((r) => setTimeout(r, 10));
    check(editor, "folded B");
    expect(folded()).toEqual(["b one", "b two"]);
    expect(toggles()).toEqual(["A:true", "B:false", "D:true"]);

    // The caret stays at the top of the document throughout.
    step("insert right after the folded heading", () =>
      editor.view.dispatch(editor.state.tr.insert(heading("B").end, para("b zero"))),
    );
    expect(folded()).toEqual(["b zero", "b one", "b two"]);
    step("split a hidden paragraph", () =>
      editor.view.dispatch(editor.state.tr.split(heading("B").end + 3)),
    );
    expect(folded()).toEqual(["b ", "zero", "b one", "b two"]);
    step("type in a hidden paragraph", () =>
      editor.view.dispatch(editor.state.tr.insertText("!", heading("B").end + 1)),
    );
    expect(folded()).toEqual(["!b ", "zero", "b one", "b two"]);
    step("insert before the folded heading", () =>
      editor.view.dispatch(editor.state.tr.insert(heading("B").pos, para("a two"))),
    );
    expect(folded()).toEqual(["!b ", "zero", "b one", "b two"]);
    step("delete the whole hidden section", () =>
      editor.view.dispatch(editor.state.tr.delete(heading("B").end, heading("C").pos)),
    );
    // B has no section any more: no hidden blocks, and no toggle.
    expect(folded()).toEqual([]);
    expect(toggles()).toEqual(["A:true", "D:true"]);
    step("give it a section again", () =>
      editor.view.dispatch(editor.state.tr.insert(heading("B").end, para("b again"))),
    );
    // Still folded, so the new block is hidden and the toggle is back.
    expect(folded()).toEqual(["b again"]);
    expect(toggles()).toEqual(["A:true", "B:false", "D:true"]);
    step("a section for C, which had none", () =>
      editor.view.dispatch(editor.state.tr.insert(heading("C").end, para("c one"))),
    );
    expect(toggles()).toEqual(["A:true", "B:false", "C:true", "D:true"]);
    step("append at the very end", () =>
      editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, para("d two"))),
    );
    step("delete the last block", () => {
      const last = editor.state.doc.lastChild!;
      const end = editor.state.doc.content.size;
      editor.view.dispatch(editor.state.tr.delete(end - last.nodeSize, end));
    });
    step("insert at the very top", () =>
      editor.view.dispatch(editor.state.tr.insert(0, para("top"))),
    );

    // Folding an ancestor hides the folded child's heading and section too.
    act(() => m.handle.collapseBlock(heading("A").id));
    await new Promise((r) => setTimeout(r, 10));
    step("insert under a heading hidden by its ancestor", () =>
      editor.view.dispatch(editor.state.tr.insert(heading("B").end, para("deep"))),
    );
    expect(folded()).toContain("deep");
    // A heading change moves section boundaries: still right (by a rebuild).
    step("a hidden heading becomes a top-level section", () =>
      editor.view.dispatch(editor.state.tr.setNodeAttribute(heading("B").pos, "level", 1)),
    );
    expect(folded()).not.toContain("B");
  });

  it.each(["bubble-up", "root-only", "smart", "off"] as const)(
    "the document-level affordance survives every kind of edit at the top of the document (%s)",
    async (branchPolicy) => {
      const m = await mountEditor("", { branchPolicy });
      const { editor } = m;
      // Whether the document carries an affordance is the policy's decision,
      // not the content's: it must be the same after every edit.
      const root = m.container.querySelectorAll(".hiermark-root-gutter").length;
      expect(root).toBe(branchPolicy === "bubble-up" || branchPolicy === "root-only" ? 1 : 0);
      const step = (label: string, f: () => void) => {
        act(f);
        check(editor, label);
        expect(m.container.querySelectorAll(".hiermark-root-gutter"), label).toHaveLength(root);
      };
      step("type", () => editor.view.dispatch(editor.state.tr.insertText("a", 1)));
      step("type more", () => editor.view.dispatch(editor.state.tr.insertText("b", 2)));
      step("Enter", () => editor.view.dispatch(editor.state.tr.split(2)));
      step("a heading", () =>
        editor.view.dispatch(
          editor.state.tr.setBlockType(1, 1, editor.schema.nodes.heading!, { level: 1 }),
        ),
      );
      step("insert at the top", () =>
        editor.view.dispatch(editor.state.tr.insert(0, editor.schema.nodes.paragraph!.create())),
      );
      step("delete the first block", () => editor.view.dispatch(editor.state.tr.delete(0, 2)));
      step("join", () =>
        editor.view.dispatch(
          editor.state.tr.setBlockType(1, 1, editor.schema.nodes.paragraph!).join(3),
        ),
      );
      step("empty it", () =>
        editor.view.dispatch(editor.state.tr.delete(1, editor.state.doc.content.size - 1)),
      );
      step("type again", () => editor.view.dispatch(editor.state.tr.insertText("c", 1)));
      step("replace everything", () =>
        m.handle.setContent({ kind: "markdown", markdown: "# New\n\nbody" }),
      );
    },
  );
});

describe("syntax highlighting decides exactly as the stock plugin does", () => {
  it("highlights again whenever the stock plugin would, and only then", async () => {
    const m = await mountEditor(
      "first\n\n```js\nconst a = 1;\n```\n\nmiddle\n\n```js\nconst b = 2;\n```\n\nlast",
    );
    const { editor } = m;
    const code = () => {
      const found: { pos: number; end: number }[] = [];
      editor.state.doc.forEach((node, pos) => {
        if (node.type.name === "codeBlock") found.push({ pos, end: pos + node.nodeSize });
      });
      return found;
    };
    const highlights = () => stateOf(editor.state).code.length;
    const step = (label: string, f: () => void) => {
      act(f);
      check(editor, label);
    };
    check(editor, "mount");
    const initial = highlights();
    expect(initial).toBeGreaterThan(0);

    // The caret is in "first". An edit to a code block made from elsewhere is
    // one the stock plugin does not highlight (its decorations only move).
    act(() => void editor.commands.setTextSelection(2));
    step("a code block edited away from the caret", () =>
      editor.view.dispatch(editor.state.tr.insertText(" // note", code()[0]!.end - 1)),
    );
    expect(highlights()).toBe(initial);
    // Typing in a paragraph while the caret is elsewhere leaves that as it is…
    step("typing in a paragraph", () =>
      editor.view.dispatch(editor.state.tr.insertText("x", editor.state.doc.content.size - 1)),
    );
    expect(highlights()).toBe(initial);
    // …but with the caret IN a code block the stock plugin highlights every
    // block again on any change, which picks the comment up.
    act(() => void editor.commands.setTextSelection(code()[1]!.pos + 2));
    step("typing in a paragraph, caret in a code block", () =>
      editor.view.dispatch(editor.state.tr.insertText("x", editor.state.doc.content.size - 1)),
    );
    expect(highlights()).toBeGreaterThan(initial);
    const refreshed = highlights();

    // Stale again, then a code block is removed: also a full highlight.
    act(() => void editor.commands.setTextSelection(2));
    step("the first code block edited away from the caret again", () =>
      editor.view.dispatch(editor.state.tr.insertText(" /* more */", code()[0]!.end - 1)),
    );
    expect(highlights()).toBe(refreshed);
    step("the other code block deleted", () =>
      editor.view.dispatch(editor.state.tr.delete(code()[1]!.pos, code()[1]!.end)),
    );
    step("and a paragraph turned into a code block", () =>
      editor.view.dispatch(
        editor.state.tr.setBlockType(2, 2, editor.schema.nodes.codeBlock!, { language: "js" }),
      ),
    );
  });
});

describe("the hiermark-block class with someone else's node view", () => {
  it("falls back to a decoration for a block type another node view renders", async () => {
    // A plugin ahead of the gutter's supplies its own paragraph view, so the
    // gutter's never runs for paragraphs.
    const Custom = Extension.create({
      name: "customParagraphView",
      priority: 1000,
      addProseMirrorPlugins() {
        return [
          new Plugin({
            props: {
              nodeViews: {
                paragraph: () => {
                  const dom = document.createElement("p");
                  dom.className = "custom";
                  return { dom, contentDOM: dom };
                },
              },
            },
          }),
        ];
      },
    });
    const editor = new TiptapEditor({
      element: document.createElement("div"),
      extensions: [...createHiermarkEditorExtensions(), BlockGutter, Custom],
      content: "<h1>Title</h1><p>one</p><ul><li><p>item</p></li></ul><p>two</p>",
    });
    await waitFor(() => {
      const dom = editor.view.dom;
      expect(dom.querySelectorAll("p.custom")).toHaveLength(3);
      // Top-level paragraphs are classed (by decoration); the item's is not.
      expect(dom.querySelectorAll(":scope > p.custom.hiermark-block")).toHaveLength(2);
      expect(dom.querySelectorAll("li p.hiermark-block")).toHaveLength(0);
      // The types the gutter's own view still renders are classed by it.
      expect(dom.querySelectorAll("h1.hiermark-block, li.hiermark-block")).toHaveLength(2);
    });
    // And it stays right through edits.
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.keyboardShortcut("Enter");
    editor.commands.insertContent("three");
    expect(editor.view.dom.querySelectorAll(":scope > p.custom.hiermark-block")).toHaveLength(3);
    expectDom(editor, "custom paragraph view");
    editor.destroy();
  });
});

describe("diffDocs finds the changed range by node identity", () => {
  it("reports typing as a text change and everything else as a node range", async () => {
    const m = await mountEditor("# A\n\nfirst\n\n- one\n- two\n\nlast");
    const { editor } = m;
    const edit = (f: () => void) => {
      const before = editor.state.doc;
      act(f);
      return diffDocs(before, editor.state.doc);
    };
    expect(diffDocs(editor.state.doc, editor.state.doc)).toBeNull();

    // Typing in the top-level paragraph "first" (the heading "A" is 3 wide).
    const typed = edit(() => editor.view.dispatch(editor.state.tr.insertText("xy", 5)))!;
    expect(typed.text?.after.textContent).toBe("fxyirst");
    expect(typed).toMatchObject({ from: 4, oldTo: 9, newTo: 11 });
    expect(typed.mapping.map(20)).toBe(22);

    // Typing inside a list item: still a text change, found three levels down.
    const item = textblocks(editor).find((t) => t.type === "paragraph" && t.pos > 12)!;
    const nested = edit(() => editor.view.dispatch(editor.state.tr.insertText("z", item.pos)))!;
    expect(nested.text?.after.textContent).toBe("zone");
    expect(nested.from).toBe(item.pos);

    // A split is a range of whole nodes at the top level.
    const split = edit(() => editor.view.dispatch(editor.state.tr.split(6)))!;
    expect(split.text).toBeNull();
    expect(split.depth).toBe(0);
    expect(split.from).toBe(3);
    expect(split.newTo - split.from).toBeGreaterThan(split.oldTo - split.from);

    // An attribute change has no step range at all; identity still finds it.
    const level = edit(() =>
      editor.view.dispatch(editor.state.tr.setNodeAttribute(0, "level", 2)),
    )!;
    expect(level).toMatchObject({ from: 0, oldTo: 3, newTo: 3, text: null });
  });
});

describe("the work an edit causes does not grow with the document (#138)", () => {
  const big = (blocks: number) =>
    Array.from(
      { length: blocks >> 1 },
      (_, i) =>
        `${i % 10 === 0 ? "#" : "##"} Section ${i}\n\nBody ${i} cites @key${i} and https://example.com/${i}.`,
    ).join("\n\n");

  /** Counts decoration constructions and recognizer calls while `f` runs. */
  function counting() {
    const counts = { decorations: 0, recognized: 0, rebuilt: 0, blocks: 0 };
    const base = createExampleAnnotationRegistry() as unknown as HiermarkAnnotationRegistry;
    const annotations: HiermarkAnnotationRegistry = {
      types: base.types.map((t) => ({
        ...t,
        recognize: (args) => {
          counts.recognized += 1;
          return t.recognize(args);
        },
      })),
    };
    const start = () => {
      counts.decorations = counts.recognized = counts.rebuilt = 0;
      for (const kind of ["node", "widget", "inline"] as const) {
        const original = Decoration[kind].bind(Decoration) as (...args: unknown[]) => Decoration;
        vi.spyOn(Decoration, kind).mockImplementation(((...args: unknown[]) => {
          counts.decorations += 1;
          return original(...args);
        }) as never);
      }
      const create = DecorationSet.create.bind(DecorationSet);
      vi.spyOn(DecorationSet, "create").mockImplementation((doc, decorations) => {
        if (decorations.length >= counts.blocks / 4) counts.rebuilt += 1;
        return create(doc, decorations);
      });
    };
    const stop = () => {
      vi.restoreAllMocks();
      return { ...counts, types: base.types.length };
    };
    return { annotations, counts, start, stop };
  }

  /** The work of each of several edits in the MIDDLE of a document of `blocks` blocks. */
  async function measure(blocks: number) {
    const c = counting();
    c.counts.blocks = blocks;
    const m = await mountEditor(big(blocks), { annotations: c.annotations, annotationContext: {} });
    await new Promise((r) => setTimeout(r, 30));
    const { editor } = m;
    const middle = () => {
      const tbs = textblocks(editor).filter((t) => t.type === "paragraph");
      return tbs[tbs.length >> 1]!;
    };
    const run = (f: () => void) => {
      c.start();
      act(f);
      const result = c.stop();
      check(editor, "after a measured edit");
      return result;
    };

    const at = middle().pos + 3;
    act(() => void editor.commands.setTextSelection(at));
    const typing = run(() => {
      for (let i = 0; i < 10; i++) editor.view.dispatch(editor.state.tr.insertText("x"));
    });
    const deleting = run(() => {
      for (let i = 0; i < 10; i++) {
        const { from } = editor.state.selection;
        editor.view.dispatch(editor.state.tr.delete(from - 1, from));
      }
    });
    const enter = run(() => void editor.commands.keyboardShortcut("Enter"));
    const paste = run(
      () =>
        void editor.commands.insertContentAt(middle().pos + 2, [
          { type: "paragraph", content: [{ type: "text", text: "pasted @p1" }] },
          { type: "paragraph", content: [{ type: "text", text: "pasted @p2" }] },
        ]),
    );
    const undo = run(() => void editor.commands.undo());
    m.unmount();
    return { typing, deleting, enter, paste, undo };
  }

  it("typing, deleting, Enter, paste and undo in a 2,000-block document cost what they do in a 200-block one", async () => {
    const small = await measure(200);
    const large = await measure(2000);

    for (const edit of ["typing", "deleting", "enter", "paste", "undo"] as const) {
      // No decoration set is rebuilt for the document, at either size…
      expect(small[edit].rebuilt, edit).toBe(0);
      expect(large[edit].rebuilt, edit).toBe(0);
      // …and the decorations built and blocks recognized are the SAME number
      // for a document ten times the size.
      expect(large[edit].decorations, edit).toBe(small[edit].decorations);
      expect(large[edit].recognized, edit).toBe(small[edit].recognized);
    }
    // Ten keystrokes recognize one block each (once per annotation type).
    expect(large.typing.recognized).toBe(10 * large.typing.types);
    // A keystroke builds the edited block's two annotations again, and
    // ProseMirror's placeholder check; nothing per block of the document.
    expect(large.typing.decorations).toBeLessThanOrEqual(10 * 4);
    // Enter adds one block: its own decorations, and a second look at the
    // blocks the new one renumbered (its later siblings in the section).
    expect(large.enter.recognized).toBeLessThanOrEqual(20 * large.enter.types);
    expect(large.enter.decorations).toBeLessThanOrEqual(80);
  }, 120_000);

  it("a collaborator's keystroke costs the receiving editor one block, not the document", async () => {
    async function remote(blocks: number) {
      const c = counting();
      c.counts.blocks = blocks;
      const net = new Network();
      const state = await serverDoc(big(blocks));
      const aDoc = net.join(new Y.Doc());
      const bDoc = net.join(new Y.Doc());
      Y.applyUpdate(aDoc, state, net);
      Y.applyUpdate(bDoc, state, net);
      const props = { annotations: c.annotations, annotationContext: {} };
      const a = mountClient("", { ydoc: aDoc, surfaceId: "a", props });
      const b = mountClient("", { ydoc: bDoc, surfaceId: "b", props });
      await a.ready();
      await b.ready();
      await new Promise((r) => setTimeout(r, 30));
      const tbs = textblocks(a.editor()).filter((t) => t.type === "paragraph");
      const at = tbs[tbs.length >> 1]!.pos + 2;
      act(() => {
        for (let i = 0; i < 5; i++)
          a.editor().view.dispatch(a.editor().state.tr.insertText("y", at));
      });
      c.start();
      act(() => net.flush());
      const result = c.stop();
      check(b.editor(), "b after remote typing");
      expect(b.editor().state.doc.textContent).toContain("yyyyy");
      a.unmount();
      b.unmount();
      return result;
    }
    const small = await remote(100);
    const large = await remote(1000);
    expect(large.rebuilt).toBe(0);
    expect(large.recognized).toBe(small.recognized);
    expect(large.decorations).toBe(small.decorations);
    expect(large.recognized).toBeLessThanOrEqual(5 * large.types);
  }, 120_000);
});
