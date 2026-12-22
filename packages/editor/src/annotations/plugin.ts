import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import {
  isHiermarkBlockNode,
  LIST_CONTAINER_TYPES,
  TEXT_AND_RECURSE_TYPES,
} from "../snapshot/blockTreePolicy";
import { blockTextOf, surfaceSnapshotFromDoc } from "../snapshot/getHiermarkSurfaceSnapshot";
import { previewOf } from "../snapshot/projectBlockTree";
import type {
  HiermarkAnnotationHit,
  HiermarkAnnotationRegistry,
  HiermarkBlockSnapshot,
  HiermarkSurfaceId,
  HiermarkSurfaceSnapshot,
} from "../types";
import { diffDocs } from "../extensions/doc-diff";
import { recognizeAnnotations } from "./recognize";

export interface AnnotationLayerContext<Ctx = unknown> {
  registry: HiermarkAnnotationRegistry<Ctx>;
  context: Ctx;
  surfaceId: HiermarkSurfaceId;
  rootBlockId: string;
  /**
   * Shared, per-doc-memoized snapshot projector (from HiermarkEditor). Lets the
   * annotation layer reuse the same projection the gutter/onUpdate already did
   * for this doc instead of walking it again. Falls back to a fresh projection.
   */
  computeSnapshot?: (doc: PMNode) => HiermarkSurfaceSnapshot;
  /**
   * Called when an annotation with a render component is opened: clicked, or
   * (`keyboard: true`) activated from the keyboard, in which case the popover
   * takes focus.
   */
  onOpen?: (
    hit: HiermarkAnnotationHit,
    element: HTMLElement,
    opts?: { keyboard?: boolean },
  ) => void;
}

interface AnnotationPluginValue {
  decoSet: DecorationSet;
  /** The hits that open a popover, by id (read from the decorations on demand). */
  readonly hitsById: Map<string, HiermarkAnnotationHit>;
  /** A recognizer emitted a hit for another block: updates must be full rebuilds. */
  crossBlock: boolean;
  /**
   * The block snapshots of the last full projection. Their STRUCTURE (parent,
   * children, order, depth) stays current across text edits, which is what
   * lets a text edit hand a recognizer its block without projecting the whole
   * document again; their text fields are refreshed from the node when used.
   */
  blocks: Record<string, HiermarkBlockSnapshot>;
}

/**
 * A plugin value. `hitsById` is derived from the decorations (each carries its
 * clickable hit in its spec) the first time it is read — on a click — so an
 * edit never copies a map with an entry per annotation in the document.
 */
function valueOf(
  decoSet: DecorationSet,
  crossBlock: boolean,
  blocks: Record<string, HiermarkBlockSnapshot>,
): AnnotationPluginValue {
  let hits: Map<string, HiermarkAnnotationHit> | undefined;
  return {
    decoSet,
    crossBlock,
    blocks,
    get hitsById() {
      if (!hits) {
        hits = new Map();
        for (const d of decoSet.find(undefined, undefined, (spec) => !!spec.hit)) {
          const hit = d.spec.hit as HiermarkAnnotationHit;
          hits.set(hit.id, hit);
        }
      }
      return hits;
    },
  };
}

export interface AnnotationLayerOptions {
  getContext: () => AnnotationLayerContext | null;
}

/** Plugin key — dispatch `tr.setMeta(annotationLayerKey, true)` to rebuild on ctx change. */
export const annotationLayerKey = new PluginKey<AnnotationPluginValue>("hiermarkAnnotations");

interface BlockTextIndex {
  /** The block's recognizable text (direct text only — nested lists excluded). */
  text: string;
  /** Absolute PM position of each character in `text` (length === text.length). */
  charToPos: number[];
  /** Absolute position of the block's end. */
  end: number;
}

/**
 * Build a char-index → absolute-PM-position map for a block's text. Walking the
 * inline content (rather than assuming `firstTextStart + offset`) keeps offsets
 * correct across inline atoms (math) and hard breaks, which occupy PM positions
 * but contribute no characters. For item/blockquote blocks, nested lists are
 * skipped so the indexed text matches the snapshot's direct-children text.
 */
function buildBlockTextIndex(node: PMNode, pos: number): BlockTextIndex {
  const stopAtLists = TEXT_AND_RECURSE_TYPES.has(node.type.name);
  let text = "";
  const charToPos: number[] = [];
  node.descendants((child, rel) => {
    if (stopAtLists && LIST_CONTAINER_TYPES.has(child.type.name)) return false;
    if (child.isText && child.text) {
      const base = pos + 1 + rel;
      for (let j = 0; j < child.text.length; j++) charToPos.push(base + j);
      text += child.text;
    }
    return undefined;
  });
  return { text, charToPos, end: pos + node.nodeSize };
}

/**
 * Resolve an annotation hit's block-relative inline range (`from`..`to`, in
 * chars) to absolute ProseMirror positions — the same mapping the decoration
 * builder uses, so a write hits exactly the decorated span. Returns null for
 * block-level hits (no range) or offsets outside the block's text.
 */
export function resolveHitDocRange(
  doc: PMNode,
  hit: HiermarkAnnotationHit,
): { from: number; to: number } | null {
  if (hit.from == null || hit.to == null || hit.to <= hit.from) return null;
  let range: { from: number; to: number } | null = null;
  doc.descendants((node, pos, parent) => {
    if (range) return false;
    if (!isHiermarkBlockNode(node, parent)) return undefined;
    if ((node.attrs?.dataBlockId as string | null) !== hit.blockId) return undefined;
    const index = buildBlockTextIndex(node, pos);
    const from = index.charToPos[hit.from!];
    const lastChar = index.charToPos[hit.to! - 1];
    if (from != null && lastChar != null) range = { from, to: lastChar + 1 };
    return false;
  });
  return range;
}

/**
 * A block chip. One that opens a popover is a real `<button>` — focusable,
 * activated by Enter / Space, announced with a name — so it is reachable
 * without a pointer; a chip that only labels its block stays a `<span>`.
 */
function chipEl(hit: HiermarkAnnotationHit, clickable: boolean): HTMLElement {
  const el = document.createElement(clickable ? "button" : "span");
  el.className = `hiermark-annotation-chip hiermark-annotation-chip-${hit.type}`;
  el.contentEditable = "false";
  el.setAttribute("data-annotation-id", hit.id);
  el.setAttribute("data-annotation-type", hit.type);
  el.textContent = hit.label ?? hit.type;
  if (clickable) {
    (el as HTMLButtonElement).type = "button";
    el.setAttribute("aria-haspopup", "dialog");
    el.setAttribute("aria-label", hit.label ? `${hit.type}: ${hit.label}` : hit.type);
    // Keep the editor's selection where it is when the chip is pressed.
    el.addEventListener("mousedown", (e) => e.preventDefault());
  }
  return el;
}

/**
 * The annotation to open from the keyboard at the caret: an inline one the
 * caret is in or touching, else the chip of the caret's block.
 */
function hitAtCaret(
  value: AnnotationPluginValue,
  doc: PMNode,
  pos: number,
): HiermarkAnnotationHit | null {
  const clickable = (spec: { hit?: HiermarkAnnotationHit }) => !!spec.hit;
  const inline = value.decoSet.find(pos, pos, clickable).find((d) => d.from < d.to);
  if (inline) return inline.spec.hit as HiermarkAnnotationHit;
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (!isHiermarkBlockNode(node, $pos.node(depth - 1))) continue;
    const id = node.attrs?.dataBlockId as string | null;
    const start = $pos.before(depth);
    const chip = value.decoSet
      .find(start, start + node.nodeSize, clickable)
      .find((d) => d.from === d.to && d.spec.blockId === id);
    if (chip) return chip.spec.hit as HiermarkAnnotationHit;
  }
  return null;
}

const EMPTY = valueOf(DecorationSet.empty, false, {});

/**
 * Recognize over `blocks` and turn the accepted hits into decorations. Shared
 * by the full build (every block) and the incremental update (the blocks a
 * change can affect), so both produce exactly the same decorations for a
 * given block. Each decoration's spec carries its `blockId`, which is how the
 * incremental path finds a block's stale decorations, and its `hit` when the
 * hit is clickable.
 *
 * `crossBlock` reports a recognizer that emitted a hit for a block other than
 * the one it was given: such a registry cannot be updated block by block.
 */
function annotate(
  ctx: AnnotationLayerContext,
  blocks: HiermarkBlockSnapshot[],
  indexByBlockId: Map<string, BlockTextIndex>,
): { decos: Decoration[]; crossBlock: boolean } {
  let crossBlock = false;
  const registry: AnnotationLayerContext["registry"] = {
    types: ctx.registry.types.map((type) => ({
      ...type,
      recognize: (args) => {
        const out = type.recognize(args);
        if (out.some((h) => h.blockId && h.blockId !== args.block.id)) crossBlock = true;
        return out;
      },
    })),
  };
  const textByBlockId: Record<string, string> = {};
  for (const block of blocks) {
    const index = indexByBlockId.get(block.id);
    if (index) textByBlockId[block.id] = index.text;
  }

  const hits = recognizeAnnotations({
    registry,
    surfaceId: ctx.surfaceId,
    blocks,
    textByBlockId,
    context: ctx.context,
  });

  const placementOf = new Map(ctx.registry.types.map((t) => [t.name, t]));
  const decos: Decoration[] = [];

  for (const hit of hits) {
    const type = placementOf.get(hit.type);
    const placement = type?.placement ?? "inline";
    const index = indexByBlockId.get(hit.blockId);
    if (!index) continue;
    // A hit with a render component is clickable: it opens a popover.
    const spec = { blockId: hit.blockId, ...(type?.render ? { hit } : {}) };

    if (
      (placement === "inline" || placement === "decoration" || placement === "popover") &&
      hit.from != null &&
      hit.to != null &&
      hit.to > hit.from
    ) {
      const from = index.charToPos[hit.from];
      const lastChar = index.charToPos[hit.to - 1];
      if (from == null || lastChar == null) continue; // offset out of range
      const to = lastChar + 1;
      const classes = ["hiermark-annotation", `hiermark-annotation-${hit.type}`];
      const extra = type?.inlineClass?.(hit, ctx.context);
      if (extra) classes.push(extra);
      decos.push(
        Decoration.inline(
          from,
          to,
          {
            class: classes.join(" "),
            "data-annotation-type": hit.type,
            "data-annotation-id": hit.id,
            // An inline annotation is editable text, so it cannot be a button
            // element; one that opens a popover says so and names its key.
            ...(type?.render
              ? { "aria-haspopup": "dialog", "aria-keyshortcuts": "Alt+Enter" }
              : {}),
          },
          spec,
        ),
      );
    } else if (placement === "block-chip" || placement === "gutter") {
      const at = Math.max(index.charToPos[0] ?? index.end - 1, index.end - 1);
      decos.push(
        Decoration.widget(at, () => chipEl(hit, !!type?.render), {
          side: 1,
          key: `anno-${hit.id}`,
          ignoreSelection: true,
          // Enter / Space on the focused chip presses it; it is not an edit.
          stopEvent: (event: Event) => event.type.startsWith("key"),
          ...spec,
        }),
      );
    }
  }

  return { decos, crossBlock };
}

function snapshotOf(doc: PMNode, ctx: AnnotationLayerContext): HiermarkSurfaceSnapshot {
  return ctx.computeSnapshot
    ? ctx.computeSnapshot(doc)
    : surfaceSnapshotFromDoc(doc, { surfaceId: ctx.surfaceId, rootBlockId: ctx.rootBlockId });
}

function indexBlock(
  index: Map<string, BlockTextIndex>,
  node: PMNode,
  pos: number,
  parent: PMNode | null,
) {
  const id =
    (isHiermarkBlockNode(node, parent) && (node.attrs?.dataBlockId as string | null)) || null;
  if (id) index.set(id, buildBlockTextIndex(node, pos));
  return id;
}

function build(doc: PMNode, ctx: AnnotationLayerContext | null): AnnotationPluginValue {
  if (!ctx) return EMPTY;
  const snapshot = snapshotOf(doc, ctx);

  const indexByBlockId = new Map<string, BlockTextIndex>();
  doc.descendants((node, pos, parent) => {
    indexBlock(indexByBlockId, node, pos, parent);
  });

  const blocks: HiermarkBlockSnapshot[] = snapshot.blockOrder
    .map((id) => snapshot.blocks[id]!)
    .filter((b) => b.id !== snapshot.rootBlockId);

  const { decos, crossBlock } = annotate(ctx, blocks, indexByBlockId);
  return valueOf(DecorationSet.create(doc, decos), crossBlock, snapshot.blocks);
}

/** Whether two snapshots of one block place it identically in the tree. */
function sameStructure(a: HiermarkBlockSnapshot, b: HiermarkBlockSnapshot): boolean {
  return (
    a.parentId === b.parentId &&
    a.order === b.order &&
    a.depth === b.depth &&
    a.childIds.length === b.childIds.length &&
    a.childIds.every((id, i) => id === b.childIds[i])
  );
}

/**
 * Update after a document change, recognizing again only where the result can
 * differ (see {@link diffDocs}); every other block's decorations are mapped.
 * A block is recognized again when
 *
 *  - it is in the changed range, or contains it (a list item, quote or table
 *    around the edited paragraph: the paragraph is part of its text), or
 *  - the change moved it in the block tree — a recognizer is handed the
 *    block's snapshot, whose parent, children, order and depth it may read. An
 *    inserted block renumbers the siblings after it, for example. A text edit
 *    moves nothing, so this (and the projection it needs) is skipped for it.
 *
 * Returns null when a full rebuild is the better or the only correct answer.
 */
function update(
  value: AnnotationPluginValue,
  before: PMNode,
  doc: PMNode,
  ctx: AnnotationLayerContext,
): AnnotationPluginValue | null {
  const diff = diffDocs(before, doc);
  if (!diff) return value;
  if (value.crossBlock) return null;

  const indexByBlockId = new Map<string, BlockTextIndex>();
  const nodes = new Map<string, PMNode>();
  // Blocks to recognize again that lie outside the range: their decorations
  // were not dropped by the mapping and are removed by block id.
  const outside: { id: string; from: number; to: number }[] = [];
  const visit = (node: PMNode, pos: number, parent: PMNode | null, only?: Set<string>) => {
    const id = (node.attrs?.dataBlockId as string | null) ?? null;
    if (only && !(id && only.has(id))) return;
    if (!indexBlock(indexByBlockId, node, pos, parent)) return;
    nodes.set(id!, node);
    if (pos < diff.from || only) outside.push({ id: id!, from: pos, to: pos + node.nodeSize });
  };
  doc.nodesBetween(diff.from, diff.newTo, (node, pos, parent) => visit(node, pos, parent));

  let blocks = value.blocks;
  const again: HiermarkBlockSnapshot[] = [];
  if (diff.text) {
    for (const [id, node] of nodes) {
      const base = blocks[id];
      if (!base) return null;
      const { text, isEmpty } = blockTextOf(node);
      again.push({ ...base, textPreview: previewOf(text), isEmpty });
    }
  } else {
    blocks = snapshotOf(doc, ctx).blocks;
    const moved = new Set<string>();
    for (const id in blocks) {
      const was = value.blocks[id];
      if (!nodes.has(id) && was && !sameStructure(was, blocks[id]!)) moved.add(id);
    }
    // Most of the document moved (a flat document renumbers every later
    // sibling): one rebuild is cheaper than that many removals and additions.
    if ((moved.size + nodes.size) * 2 > Object.keys(blocks).length) return null;
    if (moved.size) doc.descendants((node, pos, parent) => visit(node, pos, parent, moved));
    for (const id of nodes.keys()) {
      const block = blocks[id];
      if (block) again.push(block);
    }
  }

  const { decos, crossBlock } = annotate(ctx, again, indexByBlockId);
  if (crossBlock) return null;
  const mapped = value.decoSet.map(diff.mapping, doc);
  const stale = outside.flatMap(({ id, from, to }) =>
    mapped.find(from, to, (spec) => spec.blockId === id),
  );
  return valueOf(mapped.remove(stale).add(doc, decos), false, blocks);
}

/**
 * Recognizes structured annotations (tasks, citations, URLs, mentions, …) over
 * the live document and renders them as ProseMirror decorations: inline
 * highlights for in-text matches and chips for block-level annotations. Pure
 * recognition is delegated to {@link recognizeAnnotations}; this plugin only
 * derives block text/positions and builds decorations.
 */
export const AnnotationLayer = Extension.create<AnnotationLayerOptions>({
  name: "hiermarkAnnotationLayer",

  addOptions() {
    return { getContext: () => null };
  },

  addKeyboardShortcuts() {
    return {
      // The keyboard way into an annotation's popover: with the caret in an
      // inline annotation (a citation, a mention) or in a block that has a
      // chip. Chips are also plain buttons, reachable with Tab.
      "Alt-Enter": () => {
        const ctx = this.options.getContext();
        const { state, view } = this.editor;
        const value = annotationLayerKey.getState(state);
        if (!ctx?.onOpen || !value) return false;
        const hit = hitAtCaret(value, state.doc, state.selection.head);
        if (!hit) return false;
        const el = view.dom.querySelector<HTMLElement>(
          `[data-annotation-id="${CSS.escape(hit.id)}"]`,
        );
        if (!el) return false;
        ctx.onOpen(hit, el, { keyboard: true });
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const getContext = this.options.getContext;
    return [
      new Plugin<AnnotationPluginValue>({
        key: annotationLayerKey,
        state: {
          init: (_config, state) => build(state.doc, getContext()),
          apply(tr, value, _oldState, newState) {
            if (tr.getMeta(annotationLayerKey)) return build(newState.doc, getContext());
            if (!tr.docChanged) return value;
            const ctx = getContext();
            if (!ctx) return EMPTY;
            return update(value, tr.before, newState.doc, ctx) ?? build(newState.doc, ctx);
          },
        },
        props: {
          decorations(state) {
            return annotationLayerKey.getState(state)?.decoSet ?? DecorationSet.empty;
          },
          // A raw DOM click handler (not handleClick, which needs layout coords
          // jsdom lacks) so clicking an annotation opens its popover.
          handleDOMEvents: {
            click(view, event) {
              const target = event.target as HTMLElement | null;
              const el = target?.closest<HTMLElement>("[data-annotation-id]");
              if (!el) return false;
              const id = el.getAttribute("data-annotation-id");
              if (!id) return false;
              const value = annotationLayerKey.getState(view.state);
              const hit = value?.hitsById.get(id);
              const ctx = getContext();
              if (hit && ctx?.onOpen) {
                // `detail === 0` is a click made with Enter / Space on a chip.
                ctx.onOpen(hit, el, { keyboard: event.detail === 0 });
                return true;
              }
              return false;
            },
          },
        },
      }),
    ];
  },
});
