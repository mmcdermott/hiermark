import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import {
  isHiermarkBlockNode,
  LIST_CONTAINER_TYPES,
  TEXT_AND_RECURSE_TYPES,
} from "../snapshot/blockTreePolicy";
import { surfaceSnapshotFromDoc } from "../snapshot/getHiermarkSurfaceSnapshot";
import type {
  HiermarkAnnotationHit,
  HiermarkAnnotationRegistry,
  HiermarkBlockSnapshot,
  HiermarkSurfaceId,
  HiermarkSurfaceSnapshot,
} from "../types";
import { inlineEditTouches, type InlineEditTouch } from "../extensions/inline-edit";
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
  /** Called when an annotation with a render component is clicked. */
  onOpen?: (hit: HiermarkAnnotationHit, element: HTMLElement) => void;
}

interface AnnotationPluginValue {
  decoSet: DecorationSet;
  hitsById: Map<string, HiermarkAnnotationHit>;
  /** A recognizer emitted a hit for another block: updates must be full rebuilds. */
  crossBlock: boolean;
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

function chipEl(hit: HiermarkAnnotationHit): HTMLElement {
  const span = document.createElement("span");
  span.className = `hiermark-annotation-chip hiermark-annotation-chip-${hit.type}`;
  span.contentEditable = "false";
  span.setAttribute("data-annotation-id", hit.id);
  span.setAttribute("data-annotation-type", hit.type);
  span.textContent = hit.label ?? hit.type;
  return span;
}

const EMPTY: AnnotationPluginValue = {
  decoSet: DecorationSet.empty,
  hitsById: new Map(),
  crossBlock: false,
};

/**
 * Recognize over `blocks` and turn the accepted hits into decorations. Shared
 * by the full build (every block) and the incremental update (the blocks an
 * inline edit touched), so both produce exactly the same decorations for a
 * given block. Each decoration's spec carries its `blockId`, which is how the
 * incremental path finds a block's stale decorations.
 *
 * `crossBlock` reports a recognizer that emitted a hit for a block other than
 * the one it was given: such a registry cannot be updated block by block.
 */
function annotate(
  ctx: AnnotationLayerContext,
  blocks: HiermarkBlockSnapshot[],
  indexByBlockId: Map<string, BlockTextIndex>,
): { decos: Decoration[]; clickable: HiermarkAnnotationHit[]; crossBlock: boolean } {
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
  const clickable: HiermarkAnnotationHit[] = [];

  for (const hit of hits) {
    const type = placementOf.get(hit.type);
    const placement = type?.placement ?? "inline";
    const index = indexByBlockId.get(hit.blockId);
    if (!index) continue;
    if (type?.render) clickable.push(hit); // clickable → opens a popover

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
          },
          { blockId: hit.blockId },
        ),
      );
    } else if (placement === "block-chip" || placement === "gutter") {
      const at = Math.max(index.charToPos[0] ?? index.end - 1, index.end - 1);
      decos.push(
        Decoration.widget(at, () => chipEl(hit), {
          side: 1,
          key: `anno-${hit.id}`,
          ignoreSelection: true,
          blockId: hit.blockId,
        }),
      );
    }
  }

  return { decos, clickable, crossBlock };
}

function snapshotOf(doc: PMNode, ctx: AnnotationLayerContext): HiermarkSurfaceSnapshot {
  return ctx.computeSnapshot
    ? ctx.computeSnapshot(doc)
    : surfaceSnapshotFromDoc(doc, { surfaceId: ctx.surfaceId, rootBlockId: ctx.rootBlockId });
}

function build(doc: PMNode, ctx: AnnotationLayerContext | null): AnnotationPluginValue {
  if (!ctx) return EMPTY;
  const snapshot = snapshotOf(doc, ctx);

  const indexByBlockId = new Map<string, BlockTextIndex>();
  doc.descendants((node, pos, parent) => {
    if (!isHiermarkBlockNode(node, parent)) return;
    const id = (node.attrs?.dataBlockId as string | null) ?? null;
    if (!id) return;
    indexByBlockId.set(id, buildBlockTextIndex(node, pos));
  });

  const blocks: HiermarkBlockSnapshot[] = snapshot.blockOrder
    .map((id) => snapshot.blocks[id]!)
    .filter((b) => b.id !== snapshot.rootBlockId);

  const { decos, clickable, crossBlock } = annotate(ctx, blocks, indexByBlockId);
  return {
    decoSet: DecorationSet.create(doc, decos),
    hitsById: new Map(clickable.map((hit) => [hit.id, hit])),
    crossBlock,
  };
}

/**
 * Update after an inline edit (see {@link inlineEditTouches}): the block
 * structure is unchanged, so every other block's decorations only move, and
 * recognition re-runs for just the blocks whose text the edit is part of — the
 * touched textblock's enclosing blocks. Returns null when that cannot be done
 * safely (the caller then rebuilds in full).
 */
function update(
  tr: Transaction,
  value: AnnotationPluginValue,
  ctx: AnnotationLayerContext,
  touches: InlineEditTouch[],
): AnnotationPluginValue | null {
  if (value.crossBlock) return null;
  const doc = tr.doc;
  const mapped = value.decoSet.map(tr.mapping, doc);
  if (!touches.length) return { ...value, decoSet: mapped }; // marks only: text unchanged

  // Every block whose text includes a touched textblock: its ancestors that
  // are blocks (a paragraph in a list item in a quote affects item and quote).
  const indexByBlockId = new Map<string, BlockTextIndex>();
  const ranges: { from: number; to: number }[] = [];
  for (const touch of touches) {
    const $pos = doc.resolve(touch.pos);
    for (let depth = $pos.depth; depth > 0; depth--) {
      const node = $pos.node(depth);
      if (!isHiermarkBlockNode(node, $pos.node(depth - 1))) continue;
      const id = (node.attrs?.dataBlockId as string | null) ?? null;
      if (!id || indexByBlockId.has(id)) continue;
      const pos = $pos.before(depth);
      indexByBlockId.set(id, buildBlockTextIndex(node, pos));
      ranges.push({ from: pos, to: pos + node.nodeSize });
    }
  }
  if (!indexByBlockId.size) return { ...value, decoSet: mapped };

  const snapshot = snapshotOf(doc, ctx);
  const blocks = [...indexByBlockId.keys()]
    .map((id) => snapshot.blocks[id])
    .filter((b): b is HiermarkBlockSnapshot => !!b);
  const { decos, clickable, crossBlock } = annotate(ctx, blocks, indexByBlockId);
  if (crossBlock) return null;

  const stale = ranges.flatMap(({ from, to }) =>
    mapped.find(from, to, (spec) => indexByBlockId.has(spec.blockId as string)),
  );
  const hitsById = new Map(value.hitsById);
  for (const [id, hit] of value.hitsById) if (indexByBlockId.has(hit.blockId)) hitsById.delete(id);
  for (const hit of clickable) hitsById.set(hit.id, hit);
  return { decoSet: mapped.remove(stale).add(doc, decos), hitsById, crossBlock: false };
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
            const touches = inlineEditTouches(tr);
            return (touches && update(tr, value, ctx, touches)) ?? build(newState.doc, ctx);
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
                ctx.onOpen(hit, el);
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
