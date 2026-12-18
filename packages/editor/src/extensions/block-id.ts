import { Extension, type Editor } from "@tiptap/core";
import type { Fragment, Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";

import { generateBlockId } from "../id";
import {
  DEFAULT_HIERMARK_BLOCK_TYPES,
  isHiermarkBlockNode,
  TEXT_AND_RECURSE_TYPES,
} from "../snapshot/blockTreePolicy";

export interface BlockIdOptions {
  /** Node types that receive a stable `dataBlockId`. Defaults to the Hiermark block types. */
  types: string[];
  /** Id generator; defaults to `blk_<nanoid>`. */
  generate: () => string;
  /**
   * Return true to hold back the mount-time stamp. Set under collaboration
   * while the shared document is still empty: stamping the editor's
   * placeholder paragraph would *create* that paragraph in the shared document
   * — a blank line per client that opened it, ahead of whatever content then
   * arrives. The stamp runs with the first local edit instead.
   */
  deferInitialStamp?: () => boolean;
}

interface BlockIdStorage {
  /** A deferred mount-time stamp is owed; the next local edit pays it. */
  pendingStamp: boolean;
}

/** Whether a transaction came in through the Yjs binding from somewhere else. */
function isRemoteTransaction(tr: Transaction): boolean {
  const meta = tr.getMeta("y-sync$") as { isChangeOrigin?: boolean } | undefined;
  return !!meta?.isChangeOrigin;
}

interface IdOccurrence {
  pos: number;
  node: PMNode;
  /** Whether the snapshot reports this node as a block (see `isHiermarkBlockNode`). */
  isBlock: boolean;
}

interface OldHolder {
  pos: number;
  text: string;
  type: string;
  isBlock: boolean;
  /** For a list item / quote: the id on its first paragraph (its text carrier). */
  firstChildId: string | null;
}

/**
 * Walk the whole doc assigning a fresh id to every allowlisted node that is
 * missing one, and resolve DUPLICATE ids in favor of the occurrence that most
 * plausibly *is* the block the id referred to before this transaction — host
 * persisted branch edges / annotations key on these ids, so picking the wrong
 * keeper silently re-anchors them:
 *
 *  1. the occurrence whose text equals the pre-transaction holder's text —
 *     identity follows content, so Enter at the START of a block keeps the id
 *     on the half that carries the block's text, not the empty half above it;
 *  2. tie-break by the old holder's position mapped through the transactions —
 *     identity stays put, so a copy pasted ABOVE the original can't steal the
 *     id merely by appearing first in document order;
 *  3. otherwise the first occurrence (initial stamp / both-new case).
 *
 * A block that merely changes KIND keeps its id. Typing `## `, `- `, `> ` or a
 * code fence at the start of a paragraph (and the matching toggle commands)
 * rebuilds or wraps the node, which drops or buries the attribute:
 *
 *  - retype (heading, code block): the id vanishes and an id-less block sits
 *    at the same position — it takes the id back;
 *  - wrap (list / task item, quote): the paragraph keeps the id but is now its
 *    new container's text, not a block — the container takes the id;
 *  - unwrap (lift out of a list / quote): the container's id vanishes and its
 *    paragraph becomes a block — the paragraph takes the container's id.
 *
 * Returns whether `tr` was modified. Shared by the initial pass (no `old`) and
 * every subsequent transaction so the invariant — every block has a unique,
 * stable id — holds.
 */
function assignBlockIds(
  doc: PMNode,
  tr: Transaction,
  types: Set<string>,
  generate: () => string,
  old?: { doc: PMNode; mapPos: (pos: number) => number },
): boolean {
  const byId = new Map<string, IdOccurrence[]>();
  const missing: IdOccurrence[] = [];
  doc.descendants((node, pos, parent) => {
    if (!types.has(node.type.name)) return;
    const id = node.attrs.dataBlockId as string | null;
    const occ = { pos, node, isBlock: isHiermarkBlockNode(node, parent) };
    if (!id) {
      missing.push(occ);
    } else {
      const list = byId.get(id);
      if (list) list.push(occ);
      else byId.set(id, [occ]);
    }
  });

  // Old holders, built lazily — only a transaction that actually produced a
  // duplicate or a candidate id swap pays for the old-doc walk.
  let oldByIdCache: Map<string, OldHolder> | undefined;
  const getOldById = (): Map<string, OldHolder> | undefined => {
    if (!old) return undefined;
    if (!oldByIdCache) {
      const map = new Map<string, OldHolder>();
      old.doc.descendants((node, pos, parent) => {
        if (!types.has(node.type.name)) return;
        const oid = node.attrs.dataBlockId as string | null;
        if (oid && !map.has(oid)) {
          map.set(oid, {
            pos,
            text: node.textContent,
            type: node.type.name,
            isBlock: isHiermarkBlockNode(node, parent),
            firstChildId: (node.firstChild?.attrs?.dataBlockId as string | null) ?? null,
          });
        }
      });
      oldByIdCache = map;
    }
    return oldByIdCache;
  };

  let modified = false;

  // Carry ids across a change of block kind (see the doc comment).
  const carried = new Map<number, string>();
  if (old) {
    const oldById = getOldById()!;
    const taken = new Set<string>();
    for (const [id, holder] of oldById) {
      if (!holder.isBlock || byId.has(id)) continue; // not a block, or still present
      // Unwrap: the container is gone and its paragraph is now a block.
      if (TEXT_AND_RECURSE_TYPES.has(holder.type) && holder.firstChildId) {
        const inner = byId.get(holder.firstChildId);
        const wasBlock = oldById.get(holder.firstChildId)?.isBlock;
        if (inner?.length === 1 && inner[0]!.isBlock && wasBlock === false) {
          tr.setNodeAttribute(inner[0]!.pos, "dataBlockId", id);
          taken.add(id);
          modified = true;
          continue;
        }
      }
      // Retype: exactly one id-less block now sits where the holder was.
      const at = old.mapPos(holder.pos);
      const here = missing.filter((m) => m.isBlock && m.pos === at && !carried.has(m.pos));
      if (here.length === 1) {
        carried.set(here[0]!.pos, id);
        taken.add(id);
      }
    }
    // Wrap: an id-less container whose first paragraph holds a (former) block's id.
    for (const m of missing) {
      if (carried.has(m.pos) || !TEXT_AND_RECURSE_TYPES.has(m.node.type.name)) continue;
      const first = m.node.firstChild;
      const innerId = (first?.attrs?.dataBlockId as string | null) ?? null;
      if (!first || first.type.name !== "paragraph" || !innerId || taken.has(innerId)) continue;
      if (byId.get(innerId)?.length !== 1 || !oldById.get(innerId)?.isBlock) continue;
      carried.set(m.pos, innerId);
      taken.add(innerId);
      tr.setNodeAttribute(m.pos + 1, "dataBlockId", generate());
    }
  }

  for (const m of missing) {
    const carriedId = carried.get(m.pos);
    if (carriedId) {
      tr.setNodeAttribute(m.pos, "dataBlockId", carriedId);
      modified = true;
      continue;
    }
    // Split-at-start detection (the splitListItem shape): the id stayed on the
    // now-EMPTY first half while the id-less second half carries all of the
    // block's text. Identity follows content — swap, so host-persisted branch
    // edges / annotations keep pointing at the text they were anchored to.
    let swapped = false;
    if (old && m.node.textContent !== "") {
      const $m = doc.resolve(m.pos);
      const index = $m.index();
      if (index > 0) {
        const prev = $m.parent.child(index - 1);
        const prevId = prev.attrs?.dataBlockId as string | null;
        if (prevId && prev.type === m.node.type && prev.textContent === "") {
          const holder = getOldById()?.get(prevId);
          if (holder && holder.text === m.node.textContent) {
            tr.setNodeAttribute(m.pos, "dataBlockId", prevId);
            tr.setNodeAttribute(m.pos - prev.nodeSize, "dataBlockId", generate());
            modified = true;
            swapped = true;
          }
        }
      }
    }
    if (!swapped) {
      tr.setNodeAttribute(m.pos, "dataBlockId", generate());
      modified = true;
    }
  }

  for (const [id, occurrences] of byId) {
    if (occurrences.length < 2) continue;
    const holder = getOldById()?.get(id);
    let keeperIndex = 0;
    if (holder && old) {
      const contentMatches = occurrences
        .map((occ, index) => ({ occ, index }))
        .filter(({ occ }) => occ.node.textContent === holder.text);
      if (contentMatches.length === 1) {
        keeperIndex = contentMatches[0]!.index;
      } else {
        const target = old.mapPos(holder.pos);
        const pool = contentMatches.length
          ? contentMatches
          : occurrences.map((occ, index) => ({ occ, index }));
        keeperIndex = pool.reduce((best, cur) =>
          Math.abs(cur.occ.pos - target) < Math.abs(best.occ.pos - target) ? cur : best,
        ).index;
      }
    }
    occurrences.forEach((occ, index) => {
      if (index === keeperIndex) return;
      tr.setNodeAttribute(occ.pos, "dataBlockId", generate());
      modified = true;
    });
  }
  return modified;
}

/** Whether a fragment contains a node of an id-bearing type (recursively). */
function fragmentHasBlock(frag: Fragment, types: Set<string>): boolean {
  let found = false;
  frag.forEach((node) => {
    if (found) return;
    if (types.has(node.type.name)) found = true;
    else if (node.content.size) found = fragmentHasBlock(node.content, types);
  });
  return found;
}

/**
 * Whether a step could introduce a missing or duplicate block id — i.e. it
 * inserts block-level content (ReplaceStep/ReplaceAroundStep carry a `slice`;
 * paste/drop/split/undo bake the original ids in) or directly sets a
 * `dataBlockId` attribute. Plain text/mark edits do neither, so they skip the
 * O(n) dedup walk.
 */
function stepMayAffectIds(step: unknown, types: Set<string>): boolean {
  const s = step as { slice?: { content: Fragment }; attr?: string; gapFrom?: number };
  if (s.attr === "dataBlockId") return true;
  // A ReplaceAroundStep restructures around kept content: wrap, lift, retype.
  // A lift carries an EMPTY slice yet turns a list item's paragraph into a
  // block, so the slice alone cannot tell. Typing never produces one.
  if (typeof s.gapFrom === "number") return true;
  return !!s.slice && fragmentHasBlock(s.slice.content, types);
}

/**
 * Stamp an id on every block that lacks one (and repair duplicates), now, as
 * one transaction outside the undo history. The extension runs this from
 * `onCreate`, but Tiptap emits `create` a tick after mount — so anything that
 * hands the editor to a host earlier (the `onReady` handle) calls it first, or
 * the host's first snapshot would carry throwaway fallback ids. Returns whether
 * anything was stamped. No-op once every block has an id.
 */
export function ensureBlockIds(editor: Editor): boolean {
  const ext = editor.extensionManager.extensions.find((e) => e.name === "hiermarkBlockId");
  if (!ext) return false;
  const options = ext.options as BlockIdOptions;
  const storage = ext.storage as BlockIdStorage;
  if (options.deferInitialStamp?.()) {
    storage.pendingStamp = true;
    return false;
  }
  storage.pendingStamp = false;
  const tr = editor.state.tr;
  if (!assignBlockIds(editor.state.doc, tr, new Set(options.types), options.generate)) return false;
  tr.setMeta("addToHistory", false);
  // Mark the initial stamp so the host's onChange isn't fired for mount
  // mechanics (it still refreshes snapshots — ids matter to consumers).
  tr.setMeta("hiermarkInitialBlockIdStamp", true);
  editor.view.dispatch(tr);
  return true;
}

/**
 * Assigns a stable, unique `dataBlockId` to every structural block node and
 * repairs duplicates introduced by paste/import/split.
 *
 * Invariants (spec §5.9), all battle-tested in the reference implementation:
 *  - `keepOnSplit: false` clears the id on the split-off fragment, so pressing
 *    Enter mid-block gives the new fragment a *fresh* id rather than duplicating;
 *  - the `appendTransaction` pass runs only on doc changes (never selection),
 *    walks the whole tree (so nested list/task items get ids too), and assigns a
 *    fresh id whenever one is missing *or already seen* — the paste-dedup case;
 *  - `onCreate` runs the same pass so the *initial* content is id-stamped before
 *    the first snapshot/branch;
 *  - ids are immutable and never remapped after the host persists them.
 */
export const BlockId = Extension.create<BlockIdOptions, BlockIdStorage>({
  name: "hiermarkBlockId",

  addOptions() {
    return {
      types: [...DEFAULT_HIERMARK_BLOCK_TYPES],
      generate: generateBlockId,
    };
  },

  addStorage() {
    return { pendingStamp: false };
  },

  onCreate() {
    ensureBlockIds(this.editor);
  },

  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          dataBlockId: {
            default: null,
            parseHTML: (el: HTMLElement) => el.getAttribute("data-block-id"),
            renderHTML: (attrs: { dataBlockId?: string | null }) =>
              attrs.dataBlockId ? { "data-block-id": attrs.dataBlockId } : {},
            keepOnSplit: false,
          },
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    const types = new Set(this.options.types);
    const generate = this.options.generate;
    const storage = this.storage;
    const deferInitialStamp = this.options.deferInitialStamp;
    return [
      new Plugin({
        key: new PluginKey("hiermarkBlockId"),
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((t) => t.docChanged)) return null;
          const local = transactions.some((t) => t.docChanged && !isRemoteTransaction(t));
          // The binding rendering an EMPTY shared document produces the
          // editor's placeholder paragraph; stamping it would write it back.
          if (!local && deferInitialStamp?.()) {
            storage.pendingStamp = true;
            return null;
          }
          // A deferred mount-time stamp rides along with the first local edit.
          if (storage.pendingStamp && local) {
            storage.pendingStamp = false;
            const tr = newState.tr;
            return assignBlockIds(newState.doc, tr, types, generate) ? tr : null;
          }
          // The full-doc dedup walk is only needed when a transaction inserted
          // block-level content — a split, paste, drop, or undo can create a
          // missing or duplicate id. Plain text edits never do, so we skip the
          // O(n) walk on the typing hot path (the common case).
          if (!transactions.some((t) => t.steps.some((s) => stepMayAffectIds(s, types)))) {
            return null;
          }
          const tr = newState.tr;
          // Map an old-doc position through every transaction in this batch so
          // duplicate resolution can find where the pre-edit holder ended up.
          const mapPos = (pos: number) => {
            let p = pos;
            for (const t of transactions) p = t.mapping.map(p);
            return p;
          };
          const modified = assignBlockIds(newState.doc, tr, types, generate, {
            doc: _oldState.doc,
            mapPos,
          });
          return modified ? tr : null;
        },
      }),
    ];
  },
});
