import type { Node as PMNode } from "@tiptap/pm/model";
import { Mapping, StepMap } from "@tiptap/pm/transform";

/** The smallest range that differs between two documents (see {@link diffDocs}). */
export interface DocDiff {
  /** Start of the changed range; everything before it is the same in both documents. */
  from: number;
  /** End of the range in the old document. */
  oldTo: number;
  /** End of the range in the new document; everything after it only moved. */
  newTo: number;
  /** How deeply the range's parent is nested (0: the range is top-level nodes). */
  depth: number;
  /**
   * Set when the change is confined to the CONTENT of one textblock whose type
   * and attributes are unchanged — typing, deleting, marking — so no block was
   * added, removed, moved or retyped. The range is then that content.
   */
  text: { before: PMNode; after: PMNode } | null;
  /** Maps old positions to new ones; positions inside the range count as deleted. */
  mapping: Mapping;
}

let last: { a: PMNode; b: PMNode; diff: DocDiff | null } | null = null;

/**
 * Compare two versions of a document by NODE IDENTITY and report the one range
 * that changed. ProseMirror documents are persistent: a transaction (local,
 * remote through the Yjs binding, undo, `setContent`, …) rebuilds only the
 * nodes on the path to what it changed and reuses every other node object, so
 * the unchanged prefix and suffix of each child list are found by reference
 * comparison, without reading any content. The search descends while exactly
 * one child differs and it kept its type and attributes, and stops at a
 * textblock (see {@link DocDiff.text}).
 *
 * This is what keeps the decoration plugins' work proportional to the edit:
 * a node that is the same object has the same decorations, only moved, so
 * they are mapped; only the range is decorated again. Unlike a classification
 * of the transaction's steps it also holds for a remote edit, which arrives as
 * one step replacing the whole document.
 *
 * Returns null when nothing differs. The last result is memoized, since every
 * plugin asks about the same pair of documents.
 */
export function diffDocs(a: PMNode, b: PMNode): DocDiff | null {
  if (last && last.a === a && last.b === b) return last.diff;
  let diff: DocDiff | null = null;
  let pos = 0;
  for (let o = a, n = b, depth = 0; ; depth++) {
    let i = 0;
    let eo = o.childCount;
    let en = n.childCount;
    while (i < eo && i < en && o.child(i) === n.child(i)) pos += o.child(i++).nodeSize;
    while (eo > i && en > i && o.child(eo - 1) === n.child(en - 1)) {
      eo--;
      en--;
    }
    if (eo === i && en === i) break;
    // Exactly one child differs and it is the same kind of node: look inside it.
    const co = eo - i === 1 && en - i === 1 ? o.child(i) : null;
    const cn = co && n.child(i);
    const inside = co && cn && co.sameMarkup(cn) && !co.isLeaf;
    if (inside && !co.isTextblock) {
      o = co;
      n = cn;
      pos++;
      continue;
    }
    let oldTo = pos;
    let newTo = pos;
    let text: DocDiff["text"] = null;
    if (inside) {
      text = { before: co, after: cn };
      oldTo = ++pos + co.content.size;
      newTo = pos + cn.content.size;
    } else {
      for (let k = i; k < eo; k++) oldTo += o.child(k).nodeSize;
      for (let k = i; k < en; k++) newTo += n.child(k).nodeSize;
    }
    const mapping = new Mapping([new StepMap([pos, oldTo - pos, newTo - pos])]);
    diff = { from: pos, oldTo, newTo, depth, text, mapping };
    break;
  }
  last = { a, b, diff };
  return diff;
}
