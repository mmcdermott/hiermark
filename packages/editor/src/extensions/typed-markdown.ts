import { Extension, InputRule, markInputRule, markPasteRule, type Extensions } from "@tiptap/core";
import { Bold } from "@tiptap/extension-bold";
import { Italic } from "@tiptap/extension-italic";
import { Underline } from "@tiptap/extension-underline";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";

import { isSafeUri } from "./sanitize";

/**
 * Emphasis delimiters as CommonMark reads them: the opening one is followed by
 * a non-space character and the closing one preceded by one. The stock rules
 * accept any run without the delimiter in it, so `4 * 8 * 2` lost its
 * asterisks and gained an italic 8.
 */
const emphasis = (delimiter: string, flags = ""): RegExp => {
  const d = delimiter.replace(/\*/g, "\\*");
  const c = delimiter[0] === "*" ? "*" : "_";
  return new RegExp(
    `(?:^|\\s)(${d}([^\\s${c}](?:[^${c}]*[^\\s${c}])?)${d})${flags ? "" : "$"}`,
    flags,
  );
};

const StrictItalic = Italic.extend({
  addInputRules() {
    return ["*", "_"].map((d) => markInputRule({ find: emphasis(d), type: this.type }));
  },
  addPasteRules() {
    return ["*", "_"].map((d) => markPasteRule({ find: emphasis(d, "g"), type: this.type }));
  },
});

const StrictBold = Bold.extend({
  addInputRules() {
    return ["**", "__"].map((d) => markInputRule({ find: emphasis(d), type: this.type }));
  },
  addPasteRules() {
    return ["**", "__"].map((d) => markPasteRule({ find: emphasis(d, "g"), type: this.type }));
  },
});

/**
 * Underline has no markdown syntax. The stock extension writes `++text++`,
 * which nothing else renders; inline HTML `<u>` is what other tools show as
 * underline. `++text++` is still read (files written by earlier versions).
 */
const HtmlUnderline = Underline.extend({
  renderMarkdown(node, helpers) {
    return `<u>${helpers.renderChildren(node)}</u>`;
  },
});

export interface TypedMarkdownOptions {
  /** The link policy a typed `[text](url)` must pass (the editor's own). */
  isAllowedLinkHref: (href: string) => boolean;
}

/** `[text](url)` or `[text](url "title")`, ending where the caret is. Not an image. */
const TYPED_LINK = /(?<!!)\[([^[\]]+)\]\((\S+?)(?:\s+"([^"]*)")?\)$/;

/** Split a typed table row into its cells, or null if it is not one. */
function rowCells(text: string): string[] | null {
  const row = text.trim();
  if (!row.startsWith("|") || !row.endsWith("|") || row.length < 3) return null;
  const cells = row
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));
  return cells.length ? cells : null;
}

const isDelimiterRow = (cells: string[]): boolean => cells.every((c) => /^:?-+:?$/.test(c));

function tableFrom(schema: Schema, header: string[]): PMNode | null {
  const { table, tableRow, tableHeader, tableCell, paragraph } = schema.nodes;
  if (!table || !tableRow || !tableHeader || !tableCell || !paragraph) return null;
  const cell = (type: typeof tableCell, text: string) =>
    type.createAndFill(null, paragraph.create(null, text ? schema.text(text) : null));
  const head = header.map((text) => cell(tableHeader, text));
  const body = header.map(() => cell(tableCell, ""));
  if (head.some((c) => !c) || body.some((c) => !c)) return null;
  return table.create(null, [
    tableRow.create(null, head as PMNode[]),
    tableRow.create(null, body as PMNode[]),
  ]);
}

/**
 * Markdown a writer types that the stock input rules do not turn into
 * structure:
 *
 * - `[text](url)` becomes a link as its closing parenthesis is typed (when the
 *   target passes the editor's link policy; anything else stays as typed).
 * - A header row followed by a delimiter row (`| a | b |`, Enter,
 *   `| --- | --- |`, Enter) becomes a table with the caret in its first cell.
 */
const TypedMarkdownRules = Extension.create<TypedMarkdownOptions>({
  name: "hiermarkTypedMarkdown",

  addOptions() {
    return { isAllowedLinkHref: isSafeUri };
  },

  addInputRules() {
    return [
      new InputRule({
        find: TYPED_LINK,
        handler: ({ state, range, match }) => {
          const linkType = state.schema.marks.link;
          const [, text, href, title] = match;
          if (!linkType || !text || !href || !this.options.isAllowedLinkHref(href)) return null;
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.spec.code || !$from.parent.type.allowsMarkType(linkType)) {
            return null;
          }
          const around = $from.marks().filter((m) => m.type !== linkType);
          const link = linkType.create({ href, ...(title ? { title } : {}) });
          state.tr
            .replaceWith(range.from, range.to, state.schema.text(text, [...around, link]))
            // What is typed next is not part of the link.
            .setStoredMarks(around);
          return undefined;
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state, view } = this.editor;
        const { $head, empty } = state.selection;
        if (!empty || $head.depth !== 1 || $head.parent.type.name !== "paragraph") return false;
        if ($head.parentOffset !== $head.parent.content.size) return false;
        const delimiter = rowCells($head.parent.textContent);
        if (!delimiter || !isDelimiterRow(delimiter)) return false;
        const index = $head.index(0);
        const above = index > 0 ? state.doc.child(index - 1) : null;
        if (!above || above.type.name !== "paragraph") return false;
        const header = rowCells(above.textContent);
        if (!header || header.length !== delimiter.length) return false;
        const table = tableFrom(state.schema, header);
        if (!table) return false;
        const from = $head.before(1) - above.nodeSize;
        const tr = state.tr.replaceWith(from, $head.after(1), table);
        // The first body cell: past the table, the header row and into row 2.
        const firstBody = from + 1 + table.child(0).nodeSize + 1;
        tr.setSelection(TextSelection.near(tr.doc.resolve(firstBody + 1)));
        view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
});

/** StarterKit's bold / italic / underline replacements plus the typed-markdown rules. */
export function typedMarkdownExtensions(options: Partial<TypedMarkdownOptions> = {}): Extensions {
  return [StrictBold, StrictItalic, HtmlUnderline, TypedMarkdownRules.configure(options)];
}
