import type { Editor, JSONContent } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";

import { fitToSchema } from "./schema-fit";

type MarkdownManager = NonNullable<Editor["markdown"]>;

/**
 * Wrap the markdown manager's `parse` so every markdown entry point (mount,
 * `setContent`, source mode, the collaborative seed, `insertContent`) yields a
 * document the schema accepts.
 */
function installHiermarkMarkdown(manager: MarkdownManager, editor: Editor): void {
  const parse = manager.parse.bind(manager);
  manager.parse = (markdown: string): JSONContent =>
    fitToSchema(editor.schema, parse(markdown), markdown);
}

/**
 * The official Markdown extension with Hiermark's parse / serialize policy
 * layered on top. The stock extension parses the initial content inside its own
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
