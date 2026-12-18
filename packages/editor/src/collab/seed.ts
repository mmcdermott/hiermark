import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import type { BlockIdOptions } from "../extensions/block-id";
import { fnv1a64Hex } from "../markdown/hash";
import { stripStableIds } from "../markdown/stable-id";

/** The Y.XmlFragment the Collaboration extension binds (its default `field`). */
export const HIERMARK_COLLAB_FIELD = "default";
/** A top-level Y.Map holding Hiermark's own bookkeeping for a shared document. */
export const HIERMARK_COLLAB_META = "hiermark";
/** Key in {@link HIERMARK_COLLAB_META}: set once the document has been seeded. */
export const HIERMARK_COLLAB_SEEDED = "seeded";

/** Bump when the shape of a seed changes, so old and new clients never share a seed identity. */
const SEED_FORMAT = "1";

/** Whether the shared document still needs its first content. */
export function sharedDocNeedsSeed(ydoc: Y.Doc, editor: Editor): boolean {
  if (ydoc.getMap(HIERMARK_COLLAB_META).get(HIERMARK_COLLAB_SEEDED)) return false;
  return editor.isEmpty;
}

/** Give every block a deterministic id, so two clients building the same seed agree. */
function stampSeedIds(doc: PMNode, types: ReadonlySet<string>, key: string): PMNode {
  const tr = new Transform(doc);
  let index = 0;
  doc.descendants((node, pos) => {
    if (!types.has(node.type.name)) return;
    const id = `blk_${fnv1a64Hex(`${key}\u0000${index}`)}`;
    index += 1;
    tr.setNodeAttribute(pos, "dataBlockId", id);
  });
  return tr.doc;
}

/**
 * Seed a never-opened shared document from `markdown`, **idempotently**.
 *
 * Two clients that open a new document at the same moment both see it empty
 * and both seed it. Inserting through the editor gives each client its own Yjs
 * structs, so the merge is the content twice. Instead the seed is built in a
 * scratch `Y.Doc` whose client id — and every block id inside it — is derived
 * from the seed itself, and applied as an update. Identical seeds are then
 * byte-identical updates, and Yjs integrates a struct it already has exactly
 * once: however many clients seed, the document holds one copy.
 *
 * Clients with *different* seed text (or a different editor version, which may
 * parse differently) derive different client ids, so they never claim the same
 * structs with different content.
 *
 * The update also sets a `seeded` flag in the document's `hiermark` map: a
 * document the users later emptied is not re-seeded on the next open.
 *
 * Returns whether a seed was applied. Call only after the first real sync.
 */
export function seedSharedDoc(
  editor: Editor,
  ydoc: Y.Doc,
  markdown: string,
  opts: { documentName: string; version: string },
): boolean {
  if (!editor.markdown || !sharedDocNeedsSeed(ydoc, editor)) return false;
  const source = stripStableIds(markdown).trim();
  if (!source) return false;

  const key = `hiermark-seed\u0000${SEED_FORMAT}\u0000${opts.version}\u0000${opts.documentName}\u0000${source}`;
  let doc = editor.schema.nodeFromJSON(editor.markdown.parse(source));
  // StarterKit's TrailingNode appends a paragraph after a final non-paragraph
  // block on every client; bake it into the seed so that is not a per-client write.
  const paragraph = editor.schema.nodes.paragraph;
  if (paragraph && doc.lastChild && doc.lastChild.type !== paragraph) {
    doc = doc.copy(doc.content.addToEnd(paragraph.create()));
  }
  const blockIds = editor.extensionManager.extensions.find((e) => e.name === "hiermarkBlockId");
  if (blockIds) {
    doc = stampSeedIds(doc, new Set((blockIds.options as BlockIdOptions).types), key);
  }

  const scratch = new Y.Doc();
  // A Yjs client id is a uint32; take it from the seed's hash.
  scratch.clientID = Number.parseInt(fnv1a64Hex(key).slice(0, 8), 16) >>> 0;
  prosemirrorToYXmlFragment(doc, scratch.getXmlFragment(HIERMARK_COLLAB_FIELD));
  scratch.getMap(HIERMARK_COLLAB_META).set(HIERMARK_COLLAB_SEEDED, true);
  const update = Y.encodeStateAsUpdate(scratch);
  scratch.destroy();

  ydoc.transact(() => {
    // An empty paragraph left behind by an older client is not content; clear
    // it (deletions of the same items converge) so the seed is not preceded by
    // a blank line.
    const fragment = ydoc.getXmlFragment(HIERMARK_COLLAB_FIELD);
    if (fragment.length) fragment.delete(0, fragment.length);
  }, "hiermark-seed");
  Y.applyUpdate(ydoc, update, "hiermark-seed");
  return true;
}
