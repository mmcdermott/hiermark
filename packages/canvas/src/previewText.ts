/** Recursively collect text from a Tiptap/ProseMirror JSON document so a card
 * preview isn't blank when a surface was persisted as `tiptap-json`. */
function tiptapText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const n = node as { text?: unknown; content?: unknown };
  if (typeof n.text === "string") return n.text;
  if (Array.isArray(n.content)) return n.content.map(tiptapText).join(" ");
  return "";
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 240);

/**
 * Markdown → one line of plain text for a card preview. Removes markdown
 * SYNTAX only — leading block markers and paired inline markers — and leaves
 * every character that belongs to the words: a blanket strip of `- _ * # >`
 * turned "few-shot" into "fewshot" and "MIMIC-IV" into "MIMICIV".
 */
function markdownToText(markdown: string): string {
  const lines = markdown
    // HTML comments (the editor's `<!-- hiermark:block=… -->` id markers).
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((raw) => {
      let line = raw;
      // Fence lines and thematic breaks carry no text.
      if (/^\s*(```|~~~)/.test(line) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return "";
      // Leading block markers, possibly nested ("> - [ ] ## x"): blockquote,
      // bullet, ordered item, task box, ATX heading.
      let previous: string;
      do {
        previous = line;
        line = line
          .replace(/^\s*>\s?/, "")
          .replace(/^\s*[-*+]\s+/, "")
          .replace(/^\s*\d+[.)]\s+/, "")
          .replace(/^\s*\[[ xX]\]\s+/, "")
          .replace(/^\s*#{1,6}\s+/, "");
      } while (line !== previous);
      return line;
    });
  return (
    lines
      .join(" ")
      // Paired inline markers around non-space text. Underscore emphasis must
      // sit at word boundaries, so snake_case identifiers survive.
      .replace(/`([^`]+)`/g, "$1")
      .replace(/(\*\*\*|\*\*|\*)(?=\S)([^*]*?\S)\1/g, "$2")
      .replace(/(?<![A-Za-z0-9_])(___|__|_)(?=\S)([^_]*?\S)\1(?![A-Za-z0-9_])/g, "$2")
      .replace(/~~(?=\S)([^~]*?\S)~~/g, "$1")
  );
}

/** One line of plain text (≤ 240 chars) describing a surface's content. */
export function previewText(content: { kind: string; markdown?: string; json?: unknown }): string {
  if (content.kind === "markdown" && content.markdown) {
    return squash(markdownToText(content.markdown));
  }
  // Tiptap JSON is already plain text: nothing to strip.
  if (content.kind === "tiptap-json" && content.json !== undefined) {
    return squash(tiptapText(content.json));
  }
  return "";
}
