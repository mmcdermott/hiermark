import type { Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { AddMarkStep, RemoveMarkStep, ReplaceStep } from "@tiptap/pm/transform";

/** One textblock an inline edit touched. */
export interface InlineEditTouch {
  /** A position inside the textblock, in the transaction's FINAL document. */
  pos: number;
  /** The textblock as it was before the step that touched it. */
  before: PMNode;
}

/**
 * Classify a transaction as an **inline edit** — typing, deleting or
 * (un)marking text inside textblocks, with no change to the block structure —
 * and report which textblocks it touched. Returns null for anything else
 * (a split, join, paste of blocks, retype, attribute change, …).
 *
 * This is what lets the decoration plugins keep their work on the typing hot
 * path proportional to the edit instead of the document: an inline edit cannot
 * add, remove, reorder or retype a block, so block-level decorations only need
 * mapping, and text-derived ones only need recomputing for the touched blocks.
 *
 * Deliberately conservative: a step is inline only if it is a mark step, or a
 * `ReplaceStep` that stays inside one textblock and inserts only inline
 * content with no open sides.
 */
export function inlineEditTouches(tr: Transaction): InlineEditTouch[] | null {
  const touches: InlineEditTouch[] = [];
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i]!;
    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) continue;
    if (!(step instanceof ReplaceStep)) return null;
    const { slice } = step;
    if (slice.openStart !== 0 || slice.openEnd !== 0) return null;
    for (let c = 0; c < slice.content.childCount; c++) {
      if (!slice.content.child(c).isInline) return null;
    }
    const before = tr.docs[i]!;
    const $from = before.resolve(step.from);
    if (!$from.parent.isTextblock) return null;
    if (step.to !== step.from && !$from.sameParent(before.resolve(step.to))) return null;
    // Carry the position through the remaining steps to the final document.
    let pos = step.from;
    for (let j = i; j < tr.steps.length; j++) pos = tr.mapping.maps[j]!.map(pos, -1);
    touches.push({ pos, before: $from.parent });
  }
  return touches;
}

/** Whether a textblock's emptiness (by either of the snapshot's two measures) changed. */
export function emptinessChanged(before: PMNode, after: PMNode): boolean {
  return (
    (before.content.size === 0) !== (after.content.size === 0) ||
    (before.textContent.trim() === "") !== (after.textContent.trim() === "")
  );
}
