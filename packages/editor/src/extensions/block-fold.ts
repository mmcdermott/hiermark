import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import type { HiermarkBlockId } from "../types";
import { inlineEditTouches } from "./inline-edit";

export interface FoldNodeMeta {
  /** Heading level 1–6, or null for a body block. */
  level: number | null;
  id: HiermarkBlockId | null;
}

export interface FoldResult {
  /** Whether each node is hidden by a folded ancestor heading. */
  hidden: boolean[];
  /** For a foldable heading: its collapsed state; null if it has no section. */
  toggleCollapsed: (boolean | null)[];
}

/**
 * Pure heading-section fold resolver (view-only). A heading owns the blocks that
 * follow it until an equal-or-higher heading; folding a heading hides its
 * section. A heading is hidden only by a *folded ancestor*, never by its own
 * fold (its toggle must stay visible). Reused almost verbatim from the reference.
 */
export function computeFold(nodes: FoldNodeMeta[], folded: Set<HiermarkBlockId>): FoldResult {
  const hidden = new Array<boolean>(nodes.length).fill(false);
  const toggleCollapsed = new Array<boolean | null>(nodes.length).fill(null);
  const stack: { level: number; hidden: boolean }[] = [];
  nodes.forEach((n, i) => {
    if (n.level != null) {
      while (stack.length && stack[stack.length - 1]!.level >= n.level) stack.pop();
      const hiddenByAncestor = stack.some((f) => f.hidden);
      if (hiddenByAncestor) hidden[i] = true;
      const next = nodes[i + 1];
      const hasSection = !!next && (next.level == null || next.level > n.level);
      if (n.id && hasSection) toggleCollapsed[i] = folded.has(n.id);
      stack.push({
        level: n.level,
        hidden: hiddenByAncestor || (!!n.id && folded.has(n.id)),
      });
    } else if (stack.some((f) => f.hidden)) {
      hidden[i] = true;
    }
  });
  return { hidden, toggleCollapsed };
}

/**
 * The folded headings whose section hides the top-level node containing `pos`.
 * Empty when that node is visible. Used to open a section the caret has
 * entered: content hidden with `display: none` cannot show a caret, so typing
 * there would be typing blind.
 */
export function foldedHeadingsHiding(
  doc: PMNode,
  folded: ReadonlySet<HiermarkBlockId>,
  pos: number,
): HiermarkBlockId[] {
  if (!folded.size || !doc.childCount) return [];
  const target = doc.resolve(Math.max(0, Math.min(pos, doc.content.size))).index(0);
  const stack: { level: number; id: HiermarkBlockId | null }[] = [];
  let hiding: HiermarkBlockId[] = [];
  doc.forEach((node, _offset, index) => {
    if (index > target) return;
    const level = node.type.name === "heading" ? ((node.attrs?.level as number) ?? 1) : null;
    if (level != null) {
      while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    }
    if (index === target) {
      // A heading is hidden by folded ANCESTORS only; a body block by any folded heading above.
      hiding = stack.filter((f) => f.id && folded.has(f.id)).map((f) => f.id!);
    }
    if (level != null)
      stack.push({ level, id: (node.attrs?.dataBlockId as string | null) ?? null });
  });
  return hiding;
}

export interface BlockFoldContext {
  folded: Set<HiermarkBlockId>;
  editable: boolean;
  onToggle: (blockId: HiermarkBlockId) => void;
}

export interface BlockFoldOptions {
  getContext: () => BlockFoldContext | null;
}

/** Plugin key — dispatch `tr.setMeta(blockFoldKey, true)` to rebuild on fold change. */
export const blockFoldKey = new PluginKey<DecorationSet>("hiermarkBlockFold");

function foldToggle(
  blockId: HiermarkBlockId,
  collapsed: boolean,
  onToggle: () => void,
): HTMLElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "hiermark-fold-toggle" + (collapsed ? " hiermark-fold-collapsed" : "");
  btn.textContent = collapsed ? "▸" : "▾";
  btn.setAttribute("aria-label", collapsed ? "Expand section" : "Collapse section");
  btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
  btn.setAttribute("data-hiermark-fold-for", blockId);
  btn.addEventListener("mousedown", (e) => e.preventDefault());
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    onToggle();
  });
  return btn;
}

function build(doc: PMNode, getContext: () => BlockFoldContext | null): DecorationSet {
  const ctx = getContext();
  if (!ctx) return DecorationSet.empty;

  // Collect top-level node metas (heading level + block id) in document order.
  const metas: FoldNodeMeta[] = [];
  const positions: { pos: number; size: number }[] = [];
  doc.forEach((node, pos) => {
    const level = node.type.name === "heading" ? ((node.attrs?.level as number) ?? 1) : null;
    metas.push({ level, id: (node.attrs?.dataBlockId as string | null) ?? null });
    positions.push({ pos, size: node.nodeSize });
  });

  const { hidden, toggleCollapsed } = computeFold(metas, ctx.folded);
  const decos: Decoration[] = [];
  metas.forEach((meta, i) => {
    const { pos, size } = positions[i]!;
    if (hidden[i]) {
      decos.push(Decoration.node(pos, pos + size, { class: "hiermark-folded" }));
    }
    const collapsed = toggleCollapsed[i];
    if (collapsed != null && meta.id) {
      const blockId = meta.id;
      decos.push(
        Decoration.widget(
          pos + 1,
          () => foldToggle(blockId, collapsed, () => ctx.onToggle(blockId)),
          {
            side: -1,
            key: `fold-${blockId}-${collapsed}`,
            ignoreSelection: true,
          },
        ),
      );
    }
  });

  return DecorationSet.create(doc, decos);
}

/**
 * View-only heading-section fold: hides a folded heading's section (CSS
 * `display:none`, never deletes) and renders a disclosure toggle on foldable
 * headings. Fold state is supplied by the host through `getContext`.
 */
export const BlockFold = Extension.create<BlockFoldOptions>({
  name: "hiermarkBlockFold",

  addOptions() {
    return { getContext: () => null };
  },

  addProseMirrorPlugins() {
    const getContext = this.options.getContext;
    return [
      new Plugin<DecorationSet>({
        key: blockFoldKey,
        state: {
          init: (_config, state) => build(state.doc, getContext),
          apply(tr, value, _oldState, newState) {
            if (tr.getMeta(blockFoldKey)) return build(newState.doc, getContext);
            if (!tr.docChanged) return value;
            // Folding is a function of the top-level blocks' kind, level and
            // id. An inline edit changes none of those, so the decorations
            // only move: map them instead of rebuilding every one.
            if (inlineEditTouches(tr)) return value.map(tr.mapping, tr.doc);
            return build(newState.doc, getContext);
          },
        },
        props: {
          decorations(state) {
            return blockFoldKey.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
