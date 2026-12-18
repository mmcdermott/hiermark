import { Node } from "@tiptap/core";

export const RAW_HTML_INLINE = "hiermarkHtmlInline";
export const RAW_HTML_BLOCK = "hiermarkHtmlBlock";

const htmlAttr = (attribute: string) => ({
  html: {
    default: "",
    parseHTML: (el: HTMLElement) => el.getAttribute(attribute) ?? "",
    renderHTML: (attrs: { html?: string }) => ({ [attribute]: attrs.html ?? "" }),
  },
});

/**
 * Inline HTML the schema has no node or mark for (`<sub>`, `<kbd>`, a comment).
 * Kept verbatim as an atom and written back unchanged, so loading and saving a
 * document never deletes markup the editor does not model. The source is shown
 * as text — it is never injected as HTML, so it cannot execute.
 */
export const HiermarkHtmlInline = Node.create({
  name: RAW_HTML_INLINE,
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes: () => htmlAttr("data-hiermark-html"),

  parseHTML: () => [{ tag: "span[data-hiermark-html]" }],

  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      { ...HTMLAttributes, class: "hiermark-raw-html", title: "HTML kept as written" },
      node.attrs.html as string,
    ];
  },

  renderText: ({ node }) => node.attrs.html as string,

  renderMarkdown: (node) => (node.attrs?.html as string | undefined) ?? "",
});

/** Block-level counterpart of {@link HiermarkHtmlInline} (`<details>`, a comment line, …). */
export const HiermarkHtmlBlock = Node.create({
  name: RAW_HTML_BLOCK,
  group: "block",
  atom: true,
  selectable: true,
  defining: true,

  addAttributes: () => htmlAttr("data-hiermark-html-block"),

  parseHTML: () => [{ tag: "div[data-hiermark-html-block]" }],

  renderHTML({ node, HTMLAttributes }) {
    return [
      "div",
      { ...HTMLAttributes, class: "hiermark-raw-html-block", title: "HTML kept as written" },
      node.attrs.html as string,
    ];
  },

  renderText: ({ node }) => node.attrs.html as string,

  renderMarkdown: (node) => (node.attrs?.html as string | undefined) ?? "",
});
