// What the December 2026 interaction simulations found, at the level jsdom can
// check: the logic behind each fix. Where the caret and the focus really land
// is checked in a browser (apps/docs/e2e/editor-interactions.spec.mjs).
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createExampleAnnotationRegistry } from "../src/annotations/recognizers";
import { foldedHeadingsHidingRange } from "../src/extensions/block-fold";
import { renderRemoteCaret } from "../src/extensions/createHiermarkEditorExtensions";
import { looksLikeMarkdownBlocks, normalizeChecklistHtml } from "../src/extensions/markdown-paste";
import type { HiermarkEditorProps } from "../src/types";
import { mountEditor, roundtrip } from "./helpers";

afterEach(() => cleanup());
beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});
beforeEach(() => window.localStorage.clear());

/** Type text the way the keyboard does, so input rules run. */
function type(editor: Editor, text: string) {
  for (const ch of text) {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp("handleTextInput", (f) =>
      f(editor.view, from, to, ch, () => editor.state.tr.insertText(ch, from, to)),
    );
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(ch, from, to));
  }
}

/**
 * Press a key as the keyboard does. (`commands.keyboardShortcut` replays only
 * the document steps of what the key did: a caret move is lost, and it always
 * reports true.)
 */
function press(
  editor: Editor,
  key: string,
  mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {},
) {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
    bubbles: true,
    cancelable: true,
  });
  return !!editor.view.someProp("handleKeyDown", (f) => f(editor.view, event));
}

/** Hand the editor a paste carrying `data` (MIME type → string). */
function paste(editor: Editor, data: Record<string, string>): boolean {
  const event = {
    clipboardData: { types: Object.keys(data), getData: (type: string) => data[type] ?? "" },
  } as unknown as ClipboardEvent;
  return !!editor.view.someProp("handlePaste", (f) => f(editor.view, event, Slice.empty));
}

const endOf = (editor: Editor, text: string): number => {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text!.includes(text)) {
      found = pos + node.text!.indexOf(text) + text.length;
    }
  });
  return found;
};

describe("typed markdown", () => {
  it("leaves spaced asterisks and underscores alone (#156)", async () => {
    const m = await mountEditor("");
    m.editor.commands.focus("end");
    type(m.editor, "Batch is 4 * 8 * 2 and 4 _ 8 _ 2 and ** x ** too.");
    expect(m.editor.state.doc.textContent).toBe(
      "Batch is 4 * 8 * 2 and 4 _ 8 _ 2 and ** x ** too.",
    );
    expect(JSON.stringify(m.editor.getJSON())).not.toMatch(/"italic"|"bold"/);
  });

  it("still converts flanking emphasis (#156)", async () => {
    const m = await mountEditor("");
    m.editor.commands.focus("end");
    type(m.editor, "A *really* and **strongly** and _quite_ and __very__ so.");
    expect(m.handle.getMarkdown().trim()).toBe(
      "A *really* and **strongly** and *quite* and **very** so.",
    );
  });

  it("turns a typed [text](url) into a link, and only a safe one (#158)", async () => {
    const m = await mountEditor("");
    m.editor.commands.focus("end");
    type(m.editor, "see [the docs](https://example.org/docs) now");
    expect(m.handle.getMarkdown().trim()).toBe("see [the docs](https://example.org/docs) now");
    type(m.editor, " [bad](javascript:alert(1))");
    expect(JSON.stringify(m.editor.getJSON()).match(/"link"/g)).toHaveLength(1);
    // An image is not a link.
    type(m.editor, " ![alt](https://example.org/x.png)");
    expect(JSON.stringify(m.editor.getJSON()).match(/"link"/g)).toHaveLength(1);
  });

  it("turns a typed header row and delimiter row into a table (#158)", async () => {
    const m = await mountEditor("Before\n");
    m.editor.commands.focus("end");
    press(m.editor, "Enter");
    type(m.editor, "| Name | Value |");
    press(m.editor, "Enter");
    type(m.editor, "| --- | :-: |");
    press(m.editor, "Enter");
    type(m.editor, "alpha");
    const md = m.handle.getMarkdown();
    expect(md).toMatch(/\| Name\s+\| Value\s+\|\n\| -+\s+\| -+\s+\|\n\| alpha/);
    expect(md).toMatch(/^Before\n+\| Name/);
  });

  it("does not make a table from rows that do not line up (#158)", async () => {
    const m = await mountEditor("");
    m.editor.commands.focus("end");
    type(m.editor, "| a | b | c |");
    press(m.editor, "Enter");
    type(m.editor, "| --- | --- |");
    press(m.editor, "Enter");
    expect(JSON.stringify(m.editor.getJSON())).not.toContain('"table"');
  });

  it("writes underline as <u> and reads both forms (#169)", async () => {
    const m = await mountEditor("plain word here\n");
    m.editor.commands.setTextSelection({ from: 7, to: 11 });
    m.editor.commands.toggleUnderline();
    expect(m.handle.getMarkdown().trim()).toBe("plain <u>word</u> here");
    expect((await roundtrip("plain <u>word</u> here\n")).trim()).toBe("plain <u>word</u> here");
    // Files written by earlier versions.
    expect((await roundtrip("plain ++word++ here\n")).trim()).toBe("plain <u>word</u> here");
  });
});

describe("markdown paste", () => {
  it("recognises block-level markdown and nothing less (#157)", () => {
    expect(looksLikeMarkdownBlocks("# Title\n\ntext")).toBe(true);
    expect(looksLikeMarkdownBlocks("- [ ] a\n- [ ] b")).toBe(true);
    expect(looksLikeMarkdownBlocks("1. one\n2. two")).toBe(true);
    expect(looksLikeMarkdownBlocks("> quoted")).toBe(true);
    expect(looksLikeMarkdownBlocks("```js\nx\n```")).toBe(true);
    expect(looksLikeMarkdownBlocks("| a | b |\n| --- | --- |\n| 1 | 2 |")).toBe(true);
    expect(looksLikeMarkdownBlocks("one line\nanother line")).toBe(false);
    expect(looksLikeMarkdownBlocks("just **bold** text")).toBe(false);
    expect(looksLikeMarkdownBlocks("a | b | c")).toBe(false);
    expect(looksLikeMarkdownBlocks("#hashtag and -dash")).toBe(false);
  });

  it("pastes plain-text markdown as blocks (#157)", async () => {
    const m = await mountEditor("Start\n");
    m.editor.commands.focus("end");
    press(m.editor, "Enter");
    const md = "# Plan\n\n- [ ] first\n- [x] second\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
    expect(paste(m.editor, { "text/plain": md })).toBe(true);
    const out = m.handle.getMarkdown();
    expect(out.startsWith("Start\n\n# Plan\n\n- [ ] first\n- [x] second")).toBe(true);
    expect(JSON.stringify(m.editor.getJSON())).toContain('"table"');
  });

  it("continues a checklist when task lines are pasted into an empty item (#157)", async () => {
    const m = await mountEditor("- [ ] existing\n");
    m.editor.commands.setTextSelection(endOf(m.editor, "existing"));
    press(m.editor, "Enter");
    const lines = Array.from({ length: 150 }, (_, i) => `- [ ] task ${i}`).join("\n");
    expect(paste(m.editor, { "text/plain": lines })).toBe(true);
    const lists = (m.editor.getJSON().content ?? []).filter((n) => n.type === "taskList");
    expect(lists).toHaveLength(1);
    expect(lists[0]!.content).toHaveLength(151);
  });

  it("leaves rich pastes, code blocks and plain prose to the default paste (#157)", async () => {
    const m = await mountEditor("Start\n\n```\ncode\n```\n");
    m.editor.commands.focus("start");
    expect(paste(m.editor, { "text/plain": "# x", "text/html": "<h1>x</h1>" })).toBe(false);
    expect(paste(m.editor, { "text/plain": "one line\nanother line" })).toBe(false);
    // VS Code sends highlighted HTML with the text: the text is what is meant.
    expect(
      paste(m.editor, {
        "text/plain": "# x",
        "text/html": "<div>x</div>",
        "vscode-editor-data": "{}",
      }),
    ).toBe(true);
    m.editor.commands.setTextSelection(endOf(m.editor, "code"));
    expect(paste(m.editor, { "text/plain": "# not a heading" })).toBe(false);
  });

  it("rewrites Google Docs and GitHub checklist HTML to task lists (#178)", () => {
    const docs = normalizeChecklistHtml(
      '<ul><li role="checkbox" aria-checked="false"><img aria-roledescription="checkbox" alt="unchecked"><p role="presentation"><span>Buy reagents</span></p></li><li role="checkbox" aria-checked="true"><img aria-roledescription="checkbox" alt="checked"><p role="presentation"><span>Book the room</span></p></li></ul>',
    );
    const box = document.createElement("div");
    box.innerHTML = docs;
    expect(box.querySelector("ul")!.getAttribute("data-type")).toBe("taskList");
    expect(
      [...box.querySelectorAll("li")].map((li) => [
        li.getAttribute("data-type"),
        li.getAttribute("data-checked"),
        li.textContent,
      ]),
    ).toEqual([
      ["taskItem", "false", "Buy reagents"],
      ["taskItem", "true", "Book the room"],
    ]);
    expect(box.querySelector("img")).toBeNull();

    const github = normalizeChecklistHtml(
      '<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" disabled checked> done</li><li class="task-list-item"><input type="checkbox" disabled> todo</li></ul>',
    );
    box.innerHTML = github;
    expect([...box.querySelectorAll("li")].map((li) => li.getAttribute("data-checked"))).toEqual([
      "true",
      "false",
    ]);
    expect(box.querySelector("input")).toBeNull();

    // A list that is only partly checkboxes, and ordinary HTML, are left as they are.
    const mixed = '<ul><li role="checkbox" aria-checked="true">a</li><li>b</li></ul>';
    expect(normalizeChecklistHtml(mixed)).toBe(mixed);
    expect(normalizeChecklistHtml("<p>plain</p>")).toBe("<p>plain</p>");
  });

  it("pastes a Google Docs checklist as task items (#178)", async () => {
    const m = await mountEditor("");
    m.editor.commands.focus("end");
    m.editor.view.pasteHTML(
      '<ul><li role="checkbox" aria-checked="false"><p>Buy reagents</p></li><li role="checkbox" aria-checked="true"><p>Book the room</p></li></ul>',
      { clipboardData: null } as unknown as ClipboardEvent,
    );
    expect(m.handle.getMarkdown().trim()).toBe("- [ ] Buy reagents\n- [x] Book the room");
  });
});

describe("links and keyboard", () => {
  const DOC =
    "First paragraph.\n\nSee [a link](https://example.org/one) here.\n\nLast paragraph.\n";
  const click = (editor: Editor, target: Element, pos: number) =>
    editor.view.someProp("handleClick", (f) =>
      f(editor.view, pos, { target } as unknown as MouseEvent),
    );

  it("opens the popover for the link that was clicked, wherever the caret was (#151)", async () => {
    const m = await mountEditor(DOC);
    // The caret is in the first paragraph; the click is on the link.
    m.editor.commands.setTextSelection(3);
    act(() => void click(m.editor, m.container.querySelector("a")!, endOf(m.editor, "a li")));
    const input = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>(".hiermark-link-input");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(input.value).toBe("https://example.org/one");
    // A click on a link shows the popover; it does not take the keyboard.
    expect(document.activeElement).not.toBe(input);
  });

  it("does not open a popover for a click outside any link, and closes an open one (#151)", async () => {
    const m = await mountEditor(DOC);
    act(() => void click(m.editor, m.container.querySelector("a")!, endOf(m.editor, "a li")));
    await waitFor(() => expect(document.querySelector(".hiermark-link-popover")).not.toBeNull());
    // The caret is now inside the link; click the last paragraph.
    m.editor.commands.setTextSelection(endOf(m.editor, "a li"));
    const last = [...m.container.querySelectorAll("p")].at(-1)!;
    act(() => void click(m.editor, last, endOf(m.editor, "Last")));
    await waitFor(() => expect(document.querySelector(".hiermark-link-popover")).toBeNull());
  });

  it("Mod-k with the caret in a link opens its popover with the field focused (#151)", async () => {
    const m = await mountEditor(DOC);
    m.editor.commands.setTextSelection(endOf(m.editor, "a li"));
    act(() => void press(m.editor, "k", { ctrl: true }));
    const input = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>(".hiermark-link-input");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(input.value).toBe("https://example.org/one");
    expect(document.activeElement).toBe(input);
  });

  it("Mod-Home and Mod-End move the caret to the ends of the document (#153)", async () => {
    const m = await mountEditor("## Heading first\n\nMiddle.\n\nLast.\n");
    m.editor.commands.setTextSelection(endOf(m.editor, "Mid"));
    press(m.editor, "Home", { ctrl: true });
    expect(m.editor.state.selection.from).toBe(1);
    press(m.editor, "End", { ctrl: true });
    expect(m.editor.state.selection.from).toBe(m.editor.state.doc.content.size - 1);
    press(m.editor, "Home", { ctrl: true, shift: true });
    expect(m.editor.state.selection.from).toBe(1);
    expect(m.editor.state.selection.to).toBe(m.editor.state.doc.content.size - 1);
  });

  it("Escape moves focus to a focusable container, and only when there is one (#179)", async () => {
    const m = await mountEditor("text\n");
    m.editor.commands.focus();
    expect(press(m.editor, "Escape")).toBe(false);
    const card = m.container;
    card.tabIndex = 0;
    expect(press(m.editor, "Escape")).toBe(true);
    expect(document.activeElement).toBe(card);
  });
});

describe("accessible names and roles", () => {
  const props: Partial<HiermarkEditorProps> = {
    branchPolicy: "any-nonempty-block",
    annotations: createExampleAnnotationRegistry() as HiermarkEditorProps["annotations"],
    annotationContext: { references: { vaswani2017: { title: "Attention" } } },
  };

  it("names a heading by its text, and keeps the name current (#160)", async () => {
    const m = await mountEditor("## Weekly sync\n\nNotes.\n", props);
    const heading = m.container.querySelector("h2")!;
    expect(heading.getAttribute("aria-label")).toBe("Weekly sync");
    m.editor.commands.setTextSelection(endOf(m.editor, "Weekly sync"));
    type(m.editor, " notes");
    expect(m.container.querySelector("h2")).toBe(heading); // not redrawn
    expect(heading.getAttribute("aria-label")).toBe("Weekly sync notes");
  });

  it("names each branch button and fold toggle after its block (#165)", async () => {
    const m = await mountEditor("## Weekly sync\n\nNotes under it.\n", props);
    await waitFor(() =>
      expect(m.container.querySelectorAll(".hiermark-branch-button").length).toBeGreaterThan(1),
    );
    const names = [...m.container.querySelectorAll(".hiermark-branch-button")].map((b) =>
      b.getAttribute("aria-label"),
    );
    expect(names).toContain("Branch from: Weekly sync");
    expect(names).toContain("Branch from: Notes under it.");
    expect(new Set(names).size).toBe(names.length);
    const toggle = m.container.querySelector(".hiermark-fold-toggle")!;
    expect(toggle.getAttribute("aria-label")).toBe("Collapse section: Weekly sync");
    // The names follow the text once the control is reached.
    m.editor.commands.setTextSelection(endOf(m.editor, "Weekly sync"));
    type(m.editor, "!");
    const button = m.container.querySelector<HTMLElement>("h2 .hiermark-branch-button")!;
    fireEvent.focus(button);
    fireEvent.focus(toggle);
    expect(button.getAttribute("aria-label")).toBe("Branch from: Weekly sync!");
    expect(toggle.getAttribute("aria-label")).toBe("Collapse section: Weekly sync!");
  });

  it("renders a chip that opens a popover as a named button, and opens it from the keyboard (#162)", async () => {
    const m = await mountEditor("Cite @vaswani2017 here.\n\n- [ ] Write the draft\n", props);
    const chip = m.container.querySelector<HTMLElement>(".hiermark-annotation-chip-task")!;
    expect(chip.tagName).toBe("BUTTON");
    expect(chip.getAttribute("aria-label")).toBe("task: Write the draft");
    expect(chip.getAttribute("aria-haspopup")).toBe("dialog");
    act(() => chip.click()); // Enter / Space on a button is a click with detail 0
    await waitFor(() =>
      expect(document.querySelector(".hiermark-annotation-popover")).not.toBeNull(),
    );
    await waitFor(() =>
      expect(document.querySelector(".hiermark-annotation-popover input")).toBe(
        document.activeElement,
      ),
    );

    // The inline pill says it opens something, and Alt+Enter opens it.
    const pill = m.container.querySelector(".hiermark-annotation-citation")!;
    expect(pill.getAttribute("aria-haspopup")).toBe("dialog");
    expect(pill.getAttribute("aria-keyshortcuts")).toBe("Alt+Enter");
    act(() => void m.editor.commands.setTextSelection(endOf(m.editor, "@vas")));
    act(() => void press(m.editor, "Enter", { alt: true }));
    await waitFor(() =>
      expect(document.querySelector(".hiermark-annotation-popover")?.textContent).toContain(
        "vaswani2017",
      ),
    );
  });

  it("names a task checkbox by its own line only (#162)", async () => {
    const m = await mountEditor("- [ ] Parent task\n  - [ ] Child task\n");
    const labels = [...m.container.querySelectorAll('input[type="checkbox"]')].map((c) =>
      c.getAttribute("aria-label"),
    );
    expect(labels).toEqual(["Parent task", "Child task"]);
  });

  it("hides a remote caret and its name label from assistive technology (#163)", () => {
    const caret = renderRemoteCaret({ name: "Ada", color: "#f00" });
    expect(caret.getAttribute("aria-hidden")).toBe("true");
    const label = caret.querySelector(".collaboration-carets__label")!;
    expect(label.getAttribute("aria-hidden")).toBe("true");
    expect(label.textContent).toBe("Ada");
  });

  it("labels the code block's wrap control, and the toggle sticks (#175)", async () => {
    const m = await mountEditor("```js\nconst x = 1;\n```\n");
    const wrap = m.container.querySelector<HTMLButtonElement>(".hiermark-code-wrap")!;
    expect(wrap.textContent).toBe("Wrap");
    expect(wrap.getAttribute("aria-label")).toBe("Wrap long lines");
    act(() => wrap.click());
    await new Promise((r) => setTimeout(r, 20)); // let the mutation observer run
    const after = m.container.querySelector<HTMLButtonElement>(".hiermark-code-wrap")!;
    expect(after).toBe(wrap);
    expect(after.getAttribute("aria-pressed")).toBe("true");
  });

  it("gives text blocks dir=auto (#170)", async () => {
    const m = await mountEditor("## Heading\n\nParagraph.\n");
    expect(m.container.querySelector("h2")!.getAttribute("dir")).toBe("auto");
    expect(m.container.querySelector("p")!.getAttribute("dir")).toBe("auto");
    // Presentation only: nothing about direction is saved.
    expect(JSON.stringify(m.editor.getJSON())).not.toContain('"dir"');
  });

  it("marks an image that failed to load with a labelled placeholder (#171)", async () => {
    const m = await mountEditor("![A chart](https://example.invalid/x.png)\n");
    const img = m.container.querySelector<HTMLImageElement>("img[alt='A chart']")!;
    fireEvent.error(img);
    const holder = m.container.querySelector<HTMLElement>(".hiermark-image-broken")!;
    expect(holder.getAttribute("data-hiermark-broken-label")).toBe("Image not available: A chart");
    expect(holder.title).toBe("https://example.invalid/x.png");
    expect(holder.style.visibility).toBe("");
    fireEvent.load(img);
    expect(m.container.querySelector(".hiermark-image-broken")).toBeNull();
  });
});

describe("folding", () => {
  const json = (blocks: [string, string, string, number?][]) => ({
    kind: "tiptap-json" as const,
    json: {
      type: "doc",
      content: blocks.map(([type, id, text, level]) => ({
        type,
        attrs: { dataBlockId: id, ...(level ? { level } : {}) },
        content: [{ type: "text", text }],
      })),
    },
  });
  const DOC = json([
    ["paragraph", "p0", "Intro."],
    ["heading", "h1", "Section", 2],
    ["paragraph", "p1", "Hidden one."],
    ["paragraph", "p2", "Hidden two."],
    ["heading", "h2", "Next", 2],
    ["paragraph", "p3", "Tail."],
  ]);
  const folded = (container: HTMLElement) =>
    [...container.querySelectorAll(".hiermark-folded")].map((el) =>
      el.getAttribute("data-block-id"),
    );

  it("finds the folded headings a range passes over (#167)", async () => {
    const m = await mountEditor("", { value: DOC });
    const doc = m.editor.state.doc;
    const set = new Set(["h1"]);
    const at = (text: string) => endOf(m.editor, text);
    expect(foldedHeadingsHidingRange(doc, set, at("Intro."), at("Section"))).toEqual([]);
    expect(foldedHeadingsHidingRange(doc, set, at("Intro."), at("Next"))).toEqual(["h1"]);
    expect(foldedHeadingsHidingRange(doc, set, at("Next"), at("Tail."))).toEqual([]);
    expect(foldedHeadingsHidingRange(doc, set, 0, doc.content.size)).toEqual(["h1"]);
    expect(foldedHeadingsHidingRange(doc, new Set(), 0, doc.content.size)).toEqual([]);
  });

  it("opens a folded section when a selection is extended across it (#167)", async () => {
    const m = await mountEditor("", { value: DOC, collapsedBlockIds: ["h1"] });
    await waitFor(() => expect(folded(m.container)).toEqual(["p1", "p2"]));
    act(
      () =>
        void m.editor.commands.setTextSelection({
          from: endOf(m.editor, "Intro."),
          to: endOf(m.editor, "Next"),
        }),
    );
    await waitFor(() => expect(folded(m.container)).toEqual([]));
  });

  it("Delete / Backspace at the edge of a folded section open it instead of joining (#168)", async () => {
    const m = await mountEditor("", { value: DOC, collapsedBlockIds: ["h1"] });
    await waitFor(() => expect(folded(m.container)).toEqual(["p1", "p2"]));
    const before = m.handle.getMarkdown();
    act(() => void m.editor.commands.setTextSelection(endOf(m.editor, "Section")));
    let handled = false;
    act(() => void (handled = press(m.editor, "Delete")));
    expect(handled).toBe(true);
    await waitFor(() => expect(folded(m.container)).toEqual([]));
    expect(m.handle.getMarkdown()).toBe(before);

    act(() => m.handle.collapseBlock("h1"));
    await waitFor(() => expect(folded(m.container)).toEqual(["p1", "p2"]));
    act(() => void m.editor.commands.setTextSelection(endOf(m.editor, "Next") - 4));
    act(() => void (handled = press(m.editor, "Backspace")));
    expect(handled).toBe(true);
    await waitFor(() => expect(folded(m.container)).toEqual([]));
    expect(m.handle.getMarkdown()).toBe(before);
  });

  it("remembers folds under foldPersistenceKey and reports them (#166)", async () => {
    const reported: string[][] = [];
    const first = await mountEditor("", {
      value: DOC,
      foldPersistenceKey: "doc-1",
      onCollapsedChange: (ids) => reported.push(ids),
    });
    expect(reported).toEqual([]); // nothing at mount
    act(() => first.handle.collapseBlock("h1"));
    await waitFor(() => expect(folded(first.container)).toEqual(["p1", "p2"]));
    expect(reported).toEqual([["h1"]]);
    expect(window.localStorage.getItem("hiermark:folds:doc-1")).toBe('["h1"]');
    first.unmount();

    // A reload: the stored fold wins over the host's initial `collapsedBlockIds`.
    const second = await mountEditor("", {
      value: DOC,
      foldPersistenceKey: "doc-1",
      collapsedBlockIds: ["h2"],
    });
    await waitFor(() => expect(folded(second.container)).toEqual(["p1", "p2"]));
    act(() => second.handle.expandBlock("h1"));
    await waitFor(() => expect(folded(second.container)).toEqual([]));
    expect(window.localStorage.getItem("hiermark:folds:doc-1")).toBeNull();
    second.unmount();

    // Another document's key is its own.
    const other = await mountEditor("", { value: DOC, foldPersistenceKey: "doc-2" });
    expect(folded(other.container)).toEqual([]);
  });
});
