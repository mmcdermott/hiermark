import type { Editor, JSONContent } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import type { Schema } from "@tiptap/pm/model";

import { stripStableIds } from "../markdown/stable-id";
import { RAW_HTML_BLOCK, RAW_HTML_INLINE } from "./raw-html";
import { fitToSchema } from "./schema-fit";

type MarkdownManager = NonNullable<Editor["markdown"]>;

/** The manager's private members this layer wraps (TypeScript-private only). */
interface ManagerInternals {
  encodeTextForMarkdown(text: string, node: JSONContent, parentNode?: JSONContent): string;
  parseHTMLToken(token: HtmlToken): JSONContent | JSONContent[] | null;
  getSchemaParseDomTags(): Set<string>;
}

interface HtmlToken {
  type?: string;
  raw?: string;
  text?: string;
  block?: boolean;
}

/** Serialize-time node: text emitted verbatim (no escaping, no marks). */
const VERBATIM = "hiermarkVerbatim";
/** Serialize-time flag on text nodes inside a table (`|` must be escaped there). */
const IN_TABLE = "hiermarkInTable";

type Flagged = JSONContent & { [IN_TABLE]?: boolean };

// ---------------------------------------------------------------------------
// Parse side
// ---------------------------------------------------------------------------

/**
 * A soft line break (a newline inside a paragraph's source) is a space, not a
 * break: hand-wrapped markdown (git-synced files, LLM output) must reflow to
 * the column it is shown in. The parser keeps the newline in the text and the
 * editor renders text `pre-wrap`, so without this every wrapped line breaks
 * where its author's editor happened to wrap. Hard breaks arrive as their own
 * `hardBreak` nodes and are untouched, as is anything inside code.
 */
function collapseSoftBreaks(schema: Schema, node: JSONContent, inCode = false): JSONContent {
  if (node.type === "text") {
    if (inCode || !node.text || !node.text.includes("\n")) return node;
    if ((node.marks ?? []).some((m) => schema.marks[m.type]?.spec.code)) return node;
    return { ...node, text: node.text.replace(/[ \t]*\r?\n[ \t]*/g, " ") };
  }
  if (!node.content) return node;
  const code = inCode || !!(node.type && schema.nodes[node.type]?.spec.code);
  return { ...node, content: node.content.map((child) => collapseSoftBreaks(schema, child, code)) };
}

/**
 * Decide what a raw HTML token becomes. HTML the schema can represent
 * (`<strong>`, `<br>`, `<img>`, …) goes through the stock schema-aware parse.
 * Anything else — `<sub>`, `<details>`, a comment — used to be parsed for its
 * text and the markup silently discarded, so one load + save deleted it from
 * the file. It is now kept verbatim in a raw-HTML node and written back as is.
 * Hiermark's own stable-id comments are serialization carriers, not content:
 * they are dropped here, as they always were.
 */
function parseHtmlToken(
  internals: ManagerInternals,
  stock: ManagerInternals["parseHTMLToken"],
  token: HtmlToken,
): JSONContent | JSONContent[] | null {
  const source = token.text || token.raw || "";
  const html = /hiermark:/.test(source) ? stripStableIds(source) : source;
  if (!html.trim()) return null;
  if (typeof window === "undefined" || typeof window.DOMParser === "undefined") {
    return stock({ ...token, text: html, raw: html });
  }
  const body = new window.DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;
  const known = internals.getSchemaParseDomTags();
  const walker = body.ownerDocument.createTreeWalker(body, 0x1 | 0x80 /* elements | comments */);
  let representable = true;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 8 || !known.has((n as Element).tagName.toLowerCase())) {
      representable = false;
      break;
    }
  }
  if (representable) return stock({ ...token, text: html, raw: html });
  return token.block
    ? { type: RAW_HTML_BLOCK, attrs: { html: html.trim() } }
    : { type: RAW_HTML_INLINE, attrs: { html } };
}

// ---------------------------------------------------------------------------
// Serialize side
// ---------------------------------------------------------------------------

const BARE_URL = /^https?:\/\/[^\s<>]*[A-Za-z0-9/#=+-]$/;
const ANGLE_URL = /^[a-z][a-z0-9+.-]{1,31}:[^\s<>]*$/i;

function balancedParens(url: string): boolean {
  let depth = 0;
  for (const ch of url) {
    if (ch === "(") depth += 1;
    else if (ch === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

/**
 * A link whose text is its own URL is an autolink: write it back as one. The
 * generic path renders `[text](href)` with the text markdown-escaped, which
 * turns `a_b` into `a\_b` — and that text then stays escaped for good.
 */
function autolinkFor(
  node: JSONContent,
  prev: JSONContent | undefined,
  next: JSONContent | undefined,
): string | null {
  if (node.type !== "text" || !node.text || node.marks?.length !== 1) return null;
  const mark = node.marks[0]!;
  if (mark.type !== "link" || mark.attrs?.href !== node.text || mark.attrs?.title) return null;
  const url = node.text;
  const spaceBefore = !prev || (prev.type === "text" && /\s$/.test(prev.text ?? ""));
  const spaceAfter = !next || (next.type === "text" && /^\s/.test(next.text ?? ""));
  if (BARE_URL.test(url) && spaceBefore && spaceAfter && balancedParens(url)) return url;
  return ANGLE_URL.test(url) ? `<${url}>` : null;
}

/** Clone the tree for serialization, marking what the text encoder cannot see. */
function prepareForSerialize(node: JSONContent, inTable = false): JSONContent {
  if (!node.content) return node;
  const table = inTable || node.type === "table";
  const content = node.content.map((child, i): JSONContent => {
    const auto = autolinkFor(child, node.content![i - 1], node.content![i + 1]);
    if (auto != null) return { type: VERBATIM, text: auto };
    if (child.type === "text") return table ? ({ ...child, [IN_TABLE]: true } as Flagged) : child;
    return prepareForSerialize(child, table);
  });
  return { ...node, content };
}

/**
 * Escape what would start a block if this paragraph's text were read back: a
 * paragraph that says `# x`, `2024. x`, `- x` or `---` must stay a paragraph.
 * Only block markers the inline renderer cannot have produced on purpose are
 * touched, each line on its own (a hard break starts a new source line).
 */
function escapeBlockMarkers(markdown: string): string {
  return markdown
    .split("\n")
    .map((line) =>
      line
        .replace(/^( {0,3})(#{1,6})(?=\s|$)/, "$1\\$2")
        .replace(/^( {0,3})(\d{1,9})([.)])(?=\s|$)/, "$1$2\\$3")
        .replace(/^( {0,3})([-+])(?=\s|$)/, "$1\\$2")
        .replace(/^( {0,3})([-=])(?=[-= ]*$)/, "$1\\$2"),
    )
    .join("\n");
}

/** `$` characters in a textblock's literal (non-code) text, and whether it holds math. */
function dollarStats(schema: Schema, parent: JSONContent): { dollars: number; math: boolean } {
  let dollars = 0;
  let math = false;
  for (const child of parent.content ?? []) {
    if (child.type === "inlineMath") math = true;
    else if (child.type === "text" && child.text) {
      if ((child.marks ?? []).some((m) => schema.marks[m.type]?.spec.code)) continue;
      for (const ch of child.text) if (ch === "$") dollars += 1;
    }
  }
  return { dollars, math };
}

function installHiermarkMarkdown(manager: MarkdownManager, editor: Editor): void {
  const internals = manager as unknown as ManagerInternals;

  const parse = manager.parse.bind(manager);
  manager.parse = (markdown: string): JSONContent =>
    fitToSchema(editor.schema, collapseSoftBreaks(editor.schema, parse(markdown)), markdown);

  const stockHtml = internals.parseHTMLToken.bind(internals);
  internals.parseHTMLToken = (token) => parseHtmlToken(internals, stockHtml, token);

  const serialize = manager.serialize.bind(manager);
  manager.serialize = (doc: JSONContent): string =>
    serialize(doc && typeof doc === "object" ? prepareForSerialize(doc) : doc);

  const dollarCache = new WeakMap<JSONContent, { dollars: number; math: boolean }>();
  const encodeText = internals.encodeTextForMarkdown.bind(internals);
  internals.encodeTextForMarkdown = (text, node, parentNode) => {
    let out = encodeText(text, node, parentNode);
    const schema = editor.schema;
    const inCode =
      !!(parentNode?.type && schema.nodes[parentNode.type]?.spec.code) ||
      (node.marks ?? []).some((m) => schema.marks[m.type]?.spec.code);
    if (!inCode && parentNode && out.includes("$")) {
      // One lone `$` cannot open math, so it is left as typed; as soon as a
      // second `$` (or a math node) shares the block, every literal one is
      // escaped so no pair can be read back as `$…$`.
      let stats = dollarCache.get(parentNode);
      if (!stats) dollarCache.set(parentNode, (stats = dollarStats(schema, parentNode)));
      if (stats.dollars > 1 || stats.math) out = out.replace(/\$/g, "\\$");
    }
    // A GFM table row splits on every unescaped `|`, inside code spans too.
    if ((node as Flagged)[IN_TABLE]) out = out.replace(/\|/g, "\\|");
    return out;
  };

  const renderNode = manager.renderNodeToMarkdown.bind(manager);
  manager.renderNodeToMarkdown = (node, parentNode, index, level, meta) => {
    if (node.type === VERBATIM) return node.text ?? "";
    const out = renderNode(node, parentNode, index, level, meta);
    return node.type === "paragraph" ? escapeBlockMarkers(out) : out;
  };
}

/**
 * The official Markdown extension with Hiermark's parse / serialize policy
 * layered on top, so that what the editor writes is what it reads back:
 *
 * - parse: soft breaks collapse to spaces, unrepresentable HTML is kept
 *   verbatim, and the result is fitted to the schema before use;
 * - serialize: table-cell pipes, block markers at the start of a paragraph and
 *   literal `$` are escaped, and a URL linked to itself is written as an
 *   autolink.
 *
 * The stock extension parses the initial content inside its own
 * `onBeforeCreate`, before anything can wrap the manager — so the initial parse
 * is deferred until the manager is patched, then run through the same path as
 * every later parse.
 */
export const HiermarkMarkdown = Markdown.extend({
  onBeforeCreate(event) {
    const editor = this.editor;
    const contentType = editor.options.contentType;
    const initial = editor.options.content;
    editor.options.contentType = undefined as unknown as typeof contentType;
    try {
      this.parent?.(event);
    } finally {
      editor.options.contentType = contentType;
    }
    const manager = editor.markdown;
    if (!manager) return;
    installHiermarkMarkdown(manager, editor);
    if (contentType === "markdown" && typeof initial === "string") {
      const json = manager.parse(initial);
      // An empty parse leaves the (empty string) content alone so ProseMirror
      // fills in the required first block itself.
      if (json.content?.length) editor.options.content = json;
    }
  },
});
