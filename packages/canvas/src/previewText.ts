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

// Characters that markdown syntax must not see — a backslash-escaped character,
// or the contents of a code span / fence — are parked in the private-use area
// while the markers are stripped, and restored at the end.
const PUNCT = /[!-/:-@[-`{-~]/g;
const PARK = 0xe000;
const park = (s: string) => s.replace(PUNCT, (c) => String.fromCharCode(PARK + c.charCodeAt(0)));
const unpark = (s: string) =>
  s.replace(/[\ue021-\ue07e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - PARK));

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
/** Decode the character references a markdown serializer emits (`&amp;`, `&#36;`, `&#x24;`). */
const decodeReferences = (s: string) =>
  s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-z]+));/g, (all, dec, hex, name) => {
    if (name) return NAMED[name] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/**
 * Markdown → one line of plain text for a card preview, as a reader would see
 * it in the editor. Removes markdown SYNTAX only — leading block markers,
 * paired inline markers, link / image wrappers, math delimiters, backslash
 * escapes, character references — and leaves every character that belongs to
 * the words: a blanket strip of `- _ * # >` turned "few-shot" into "fewshot"
 * and "MIMIC-IV" into "MIMICIV".
 */
function markdownToText(markdown: string): string {
  let fenced = false;
  const lines = markdown
    // HTML comments (the editor's `<!-- hiermark:block=… -->` id markers).
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((raw) => {
      let line = raw;
      // Fence lines carry no text; the lines between them are literal.
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return "";
      }
      if (fenced) return park(line);
      // Thematic breaks carry no text.
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return "";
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
  return unpark(
    decodeReferences(
      lines
        .join(" ")
        // Code spans are literal (a backslash inside one is a backslash).
        .replace(/`([^`]+)`/g, (_, code: string) => park(code))
        // `\$5`, `snake\_case`, `\[not a link\]`: the escaped character, verbatim.
        .replace(/\\([!-/:-@[-`{-~])/g, (_, c: string) => park(c))
        // Images and links read as their text; an autolink as its address.
        .replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/g, "$1")
        .replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/g, (_, url: string) => park(url))
        // Inline HTML tags (`<u>`, `<br>`) carry no text.
        .replace(/<\/?[A-Za-z][^<>]*>/g, "")
        // Math reads as its source without the `$` / `$$` delimiters.
        .replace(/(\$\$?)(?=\S)([^$]*?\S)\1(?!\d)/g, (_, _d, math: string) => park(math))
        // Paired inline markers around non-space text. Underscore emphasis must
        // sit at word boundaries, so snake_case identifiers survive.
        .replace(/(\*\*\*|\*\*|\*)(?=\S)([^*]*?\S)\1/g, "$2")
        .replace(/(?<![A-Za-z0-9_])(___|__|_)(?=\S)([^_]*?\S)\1(?![A-Za-z0-9_])/g, "$2")
        .replace(/~~(?=\S)([^~]*?\S)~~/g, "$1"),
    ),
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
