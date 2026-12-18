import type { JSONContent } from "@tiptap/core";
import {
  Fragment,
  type Mark,
  type Node as PMNode,
  type NodeType,
  type Schema,
} from "@tiptap/pm/model";

/**
 * Make a parsed document fit the schema.
 *
 * The markdown parser is token-driven and never consults the schema, so some
 * perfectly ordinary markdown yields a tree ProseMirror rejects: an image alone
 * on a line arrives as a top-level inline node, `- # heading` as a heading
 * where a list item needs a paragraph, raw inline HTML as a block inside a
 * paragraph. Applying such a tree unvalidated leaves the editor holding an
 * invalid document — the next transaction throws.
 *
 * The fast path only validates (`nodeFromJSON` + `check`) and returns the input
 * untouched. Otherwise the tree is rebuilt bottom-up, keeping every piece of
 * content and making the smallest structural change that fits:
 *
 *  - inline runs where blocks are required are wrapped in a paragraph;
 *  - blocks where inline content is required are replaced by their inline content;
 *  - a textblock where a paragraph is required (a heading in a list item)
 *    becomes that paragraph;
 *  - required leading / trailing nodes are filled in;
 *  - anything still unplaceable is lifted (replaced by its children);
 *  - unknown node types are replaced by their children, unknown marks dropped.
 *
 * If even that fails, the result is the raw markdown as plain paragraphs — the
 * text survives and the editor stays usable.
 */
export function fitToSchema(schema: Schema, json: JSONContent, rawMarkdown = ""): JSONContent {
  try {
    schema.nodeFromJSON(json).check();
    return json;
  } catch {
    // fall through to the repair
  }
  try {
    const doc = buildDoc(schema, json);
    doc.check();
    return doc.toJSON() as JSONContent;
  } catch {
    return plainTextDoc(rawMarkdown);
  }
}

function plainTextDoc(markdown: string): JSONContent {
  const paragraphs = markdown
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }));
  return { type: "doc", content: paragraphs.length ? paragraphs : [{ type: "paragraph" }] };
}

function buildDoc(schema: Schema, json: JSONContent): PMNode {
  const docType = schema.topNodeType;
  const children = (json.content ?? []).flatMap((child) => buildNode(schema, child));
  return docType.create(null, arrange(schema, docType, children));
}

function buildMarks(schema: Schema, marks: JSONContent["marks"]): Mark[] {
  const out: Mark[] = [];
  for (const m of marks ?? []) {
    const type = schema.marks[m.type];
    if (!type) continue;
    try {
      out.push(type.create(m.attrs ?? null));
    } catch {
      // a mark with missing required attrs is dropped; its text is kept
    }
  }
  return out;
}

/** Build the node(s) a JSON node becomes: usually one, none or several after a repair. */
function buildNode(schema: Schema, json: JSONContent): PMNode[] {
  if (json.type === "text") {
    return json.text ? [schema.text(json.text, buildMarks(schema, json.marks))] : [];
  }
  const type = json.type ? schema.nodes[json.type] : undefined;
  const children = (json.content ?? []).flatMap((child) => buildNode(schema, child));
  if (!type || type === schema.topNodeType) return children; // unknown wrapper: keep its content
  try {
    const marks = buildMarks(schema, json.marks);
    return [type.create(json.attrs ?? null, arrange(schema, type, children), marks)];
  } catch {
    return children; // e.g. a missing required attribute
  }
}

/** The inline content a node contributes when it lands where only inline content fits. */
function inlineContentOf(node: PMNode): PMNode[] {
  if (node.isInline) return [node];
  if (node.inlineContent) {
    const out: PMNode[] = [];
    node.forEach((child) => out.push(child));
    return out;
  }
  const out: PMNode[] = [];
  node.forEach((child) => out.push(...inlineContentOf(child)));
  return out;
}

/** Arrange `children` into content `parent` accepts, changing as little as possible. */
function arrange(schema: Schema, parent: NodeType, children: PMNode[]): Fragment {
  if (parent.isLeaf) return Fragment.empty;
  const direct = Fragment.fromArray(children);
  if (parent.validContent(direct)) return direct;

  if (parent.inlineContent) {
    const inline = children.flatMap(inlineContentOf);
    const kept = Fragment.fromArray(inline);
    if (parent.validContent(kept)) return kept;
    // Marks or inline nodes this textblock forbids (a code block takes plain text only).
    const allowed = inline.filter((n) => parent.contentMatch.matchType(n.type));
    const unmarked = Fragment.fromArray(
      allowed.map((n) => (n.isText ? schema.text(n.text!, parent.allowedMarks(n.marks)) : n)),
    );
    if (parent.validContent(unmarked)) return unmarked;
    const text = inline.map((n) => n.textContent).join("");
    return text ? Fragment.from(schema.text(text)) : Fragment.empty;
  }

  const paragraph = schema.nodes.paragraph;
  // Wrap each run of inline nodes in a paragraph.
  const blocks: PMNode[] = [];
  let run: PMNode[] = [];
  const flush = () => {
    if (run.length && paragraph) blocks.push(paragraph.create(null, Fragment.fromArray(run)));
    run = [];
  };
  for (const child of children) {
    if (child.isInline) run.push(child);
    else {
      flush();
      blocks.push(child);
    }
  }
  flush();

  const out: PMNode[] = [];
  let match = parent.contentMatch;
  const place = (node: PMNode, depth: number): void => {
    const direct = match.matchType(node.type);
    if (direct) {
      out.push(node);
      match = direct;
      return;
    }
    // A textblock where a paragraph is wanted keeps its text as that paragraph.
    if (paragraph && node.isTextblock) {
      const asParagraph = match.matchType(paragraph);
      if (asParagraph) {
        out.push(paragraph.create(null, arrange(schema, paragraph, inlineContentOf(node))));
        match = asParagraph;
        return;
      }
    }
    // Something required comes first (a list item needs a paragraph before a list).
    const fill = match.fillBefore(Fragment.from(node));
    if (fill) {
      const after = match.matchFragment(fill)?.matchType(node.type);
      if (after) {
        fill.forEach((n) => out.push(n));
        out.push(node);
        match = after;
        return;
      }
    }
    // Lift: the node cannot live here, its children might.
    if (depth < 32 && node.childCount) {
      const lifted: PMNode[] = [];
      let inlineRun: PMNode[] = [];
      const flushRun = () => {
        if (inlineRun.length && paragraph) {
          lifted.push(paragraph.create(null, Fragment.fromArray(inlineRun)));
        }
        inlineRun = [];
      };
      node.forEach((child) => {
        if (child.isInline) inlineRun.push(child);
        else {
          flushRun();
          lifted.push(child);
        }
      });
      flushRun();
      for (const child of lifted) place(child, depth + 1);
    }
  };
  for (const block of blocks) place(block, 0);

  const tail = match.fillBefore(Fragment.empty, true);
  if (tail) tail.forEach((n) => out.push(n));
  return Fragment.fromArray(out);
}
