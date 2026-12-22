import { Extension } from "@tiptap/core";
import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";

export const markdownPasteKey = new PluginKey("hiermarkMarkdownPaste");

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_DELIMITER = /^\s*\|\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|\s*$/;

/**
 * Whether plain text is block-level markdown: at least one line that starts a
 * heading, list, checklist, quote, fence, table or display math. Prose with
 * line breaks in it is not (it keeps the default "one paragraph per line"
 * paste), and neither is a single line with inline marks.
 */
export function looksLikeMarkdownBlocks(text: string): boolean {
  const lines = text.split(/\r?\n/);
  let table = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^ {0,3}(#{1,6}\s+\S|[-*+]\s+\S|\d{1,9}[.)]\s+\S|>\s?\S|(```|~~~)|\$\$)/.test(line)) {
      return true;
    }
    if (TABLE_ROW.test(line) && TABLE_DELIMITER.test(lines[i + 1] ?? "")) table = true;
  }
  return table;
}

/**
 * Rewrite checklist HTML other apps put on the clipboard into the editor's
 * task-list markup, so it pastes as task items:
 *
 * - Google Docs: `<li role="checkbox" aria-checked="…">` with a leading
 *   checkbox `<img>`;
 * - rendered GitHub-flavoured markdown: `<li>` starting with a disabled
 *   `<input type="checkbox">`.
 *
 * A list is converted only when every item in it is a checkbox item.
 */
export function normalizeChecklistHtml(html: string): string {
  if (!/role=["']?checkbox|type=["']?checkbox/i.test(html)) return html;
  if (typeof window === "undefined" || typeof window.DOMParser === "undefined") return html;
  const doc = new window.DOMParser().parseFromString(html, "text/html");
  let changed = false;
  for (const list of Array.from(doc.body.querySelectorAll("ul, ol"))) {
    const items = Array.from(list.children).filter((el) => el.tagName === "LI");
    if (!items.length) continue;
    const states = items.map((li) => {
      if (li.getAttribute("role") === "checkbox") {
        return li.getAttribute("aria-checked") === "true";
      }
      const first = li.querySelector('input[type="checkbox"]');
      if (!first || first.closest("li") !== li) return null;
      return (first as HTMLInputElement).checked || first.hasAttribute("checked");
    });
    if (states.some((s) => s == null)) continue;
    changed = true;
    const taskList = doc.createElement("ul");
    taskList.setAttribute("data-type", "taskList");
    items.forEach((li, i) => {
      li.removeAttribute("role");
      li.removeAttribute("aria-checked");
      li.setAttribute("data-type", "taskItem");
      li.setAttribute("data-checked", states[i] ? "true" : "false");
      // The checkbox itself is drawn by the task item; drop the source's.
      for (const box of Array.from(
        li.querySelectorAll('img[aria-roledescription="checkbox"], input[type="checkbox"]'),
      )) {
        if (box.closest("li") === li) box.remove();
      }
      taskList.append(li);
    });
    list.replaceWith(taskList);
  }
  return changed ? doc.body.innerHTML : html;
}

/**
 * The list item the caret is in when that item is empty (one empty textblock
 * and nothing else), with the list holding it.
 */
function emptyItemAround($from: ResolvedPos): { from: number; to: number; list: PMNode } | null {
  if (!$from.parent.isTextblock || $from.parent.content.size || $from.depth < 3) return null;
  const item = $from.node($from.depth - 1);
  const list = $from.node($from.depth - 2);
  if (item.childCount !== 1 || !/item$/i.test(item.type.name)) return null;
  return { from: $from.before($from.depth - 1), to: $from.after($from.depth - 1), list };
}

/** Whether `nodes` can stand where the selection's top-level block is. */
const allBlocks = (nodes: PMNode[]): boolean => nodes.length > 0 && nodes.every((n) => n.isBlock);

/**
 * Markdown-aware paste.
 *
 * Plain text that is block-level markdown (headings, lists, `- [ ]` tasks,
 * tables, fences, `$$` blocks) is parsed with the same parser as the editor's
 * `value` and inserted as blocks; it used to arrive as one literal paragraph
 * per line, so a pasted task list made no tasks. Shift+paste (the browser's
 * "paste as plain text") keeps the text literal, as does pasting into a code
 * block. VS Code puts syntax-highlighted HTML next to the text it copies; for
 * that clipboard the text is what the author means.
 *
 * Checklist HTML from Google Docs and rendered GitHub markdown is rewritten to
 * task-list markup first (see {@link normalizeChecklistHtml}).
 */
export const MarkdownPaste = Extension.create({
  name: "hiermarkMarkdownPaste",

  addProseMirrorPlugins() {
    const editor = this.editor;
    let shift = false;
    return [
      new Plugin({
        key: markdownPasteKey,
        props: {
          transformPastedHTML: (html) => normalizeChecklistHtml(html),
          handleKeyDown(_view, event) {
            shift = event.shiftKey;
            return false;
          },
          handleDOMEvents: {
            keyup(_view, event) {
              shift = event.shiftKey;
              return false;
            },
          },
          handlePaste(view, event) {
            const data = event.clipboardData;
            const manager = editor.markdown;
            if (!data || !manager || shift) return false;
            const types = Array.from(data.types ?? []);
            if (types.includes("Files")) return false;
            const fromCodeEditor = types.includes("vscode-editor-data");
            if (data.getData("text/html") && !fromCodeEditor) return false;
            const text = data.getData("text/plain");
            if (!text || !looksLikeMarkdownBlocks(text)) return false;
            const { $from } = view.state.selection;
            if ($from.parent.type.spec.code) return false;

            let nodes: PMNode[];
            try {
              const parsed = view.state.schema.nodeFromJSON(manager.parse(text));
              nodes = [];
              parsed.forEach((node) => nodes.push(node));
            } catch {
              return false;
            }
            if (!allBlocks(nodes)) return false;
            const tr = view.state.tr;
            const item = emptyItemAround(view.state.selection.$from);
            const only = nodes.length === 1 ? nodes[0]! : null;
            if (item && only && only.type === item.list.type) {
              // A list pasted into an empty item of the same kind of list
              // continues that list: its items take the empty item's place.
              tr.replaceWith(item.from, item.to, only.content);
            } else {
              // Anything else lands as blocks where the caret is (an empty
              // paragraph is replaced, a non-empty one is split around them).
              tr.replaceSelection(new Slice(Fragment.from(nodes), 0, 0));
            }
            view.dispatch(tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
            return true;
          },
        },
      }),
    ];
  },
});
