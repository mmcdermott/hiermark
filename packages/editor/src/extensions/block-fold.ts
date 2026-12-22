import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import type { HiermarkBlockId } from "../types";
import { diffDocs } from "./doc-diff";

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
  /** Open these folded headings (an edit or a selection is about to touch what they hide). */
  onReveal?: (blockIds: HiermarkBlockId[]) => void;
  /** The current text of a block, for the toggle's accessible name. */
  blockText?: (blockId: HiermarkBlockId) => string;
}

/**
 * The folded headings hiding any top-level node that `from..to` touches.
 * {@link foldedHeadingsHiding} answers for one position (the caret); a
 * selection that merely passes over a folded section holds its hidden blocks
 * too, and typing over it would delete them unseen.
 */
export function foldedHeadingsHidingRange(
  doc: PMNode,
  folded: ReadonlySet<HiermarkBlockId>,
  from: number,
  to: number,
): HiermarkBlockId[] {
  if (!folded.size || !doc.childCount) return [];
  const size = doc.content.size;
  const first = doc.resolve(Math.max(0, Math.min(from, size))).index(0);
  const $to = doc.resolve(Math.max(0, Math.min(to, size)));
  // A range ending exactly between two blocks does not touch the second.
  const last = Math.max(first, $to.depth === 0 && to > from ? $to.index(0) - 1 : $to.index(0));
  const stack: { level: number; id: HiermarkBlockId | null }[] = [];
  const hiding = new Set<HiermarkBlockId>();
  doc.forEach((node, _offset, index) => {
    if (index > last) return;
    const level = levelOf(node);
    if (level != null) {
      while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    }
    if (index >= first) {
      for (const f of stack) if (f.id && folded.has(f.id)) hiding.add(f.id);
    }
    if (level != null) stack.push({ level, id: idOf(node) });
  });
  return [...hiding];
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
  blockText: () => string,
): HTMLElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "hiermark-fold-toggle" + (collapsed ? " hiermark-fold-collapsed" : "");
  btn.textContent = collapsed ? "▸" : "▾";
  // Named after its heading, so a list of these controls tells them apart.
  // The widget outlives edits to the heading, so the name is refreshed when
  // the control is reached.
  const name = () => {
    const text = blockText().trim();
    const action = collapsed ? "Expand section" : "Collapse section";
    btn.setAttribute("aria-label", text ? `${action}: ${text}` : action);
  };
  name();
  btn.addEventListener("focus", name);
  btn.addEventListener("pointerenter", name);
  btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
  btn.setAttribute("data-hiermark-fold-for", blockId);
  btn.addEventListener("mousedown", (e) => e.preventDefault());
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    onToggle();
  });
  return btn;
}

const levelOf = (node: PMNode): number | null =>
  node.type.name === "heading" ? ((node.attrs?.level as number) ?? 1) : null;
const idOf = (node: PMNode | null | undefined): HiermarkBlockId | null =>
  (node?.attrs?.dataBlockId as string | null) ?? null;

const hiddenDeco = (pos: number, node: PMNode): Decoration =>
  Decoration.node(pos, pos + node.nodeSize, { class: "hiermark-folded" }, { hidden: true });

function toggleDeco(
  pos: number,
  blockId: HiermarkBlockId,
  collapsed: boolean,
  ctx: BlockFoldContext,
): Decoration {
  return Decoration.widget(
    pos + 1,
    () =>
      foldToggle(
        blockId,
        collapsed,
        () => ctx.onToggle(blockId),
        () => ctx.blockText?.(blockId) ?? "",
      ),
    {
      side: -1,
      key: `fold-${blockId}-${collapsed}`,
      ignoreSelection: true,
      // Enter / Space on the focused toggle is the toggle's, not an edit.
      stopEvent: (event: Event) => event.type.startsWith("key"),
    },
  );
}

function build(doc: PMNode, getContext: () => BlockFoldContext | null): DecorationSet {
  const ctx = getContext();
  if (!ctx) return DecorationSet.empty;

  // Collect top-level node metas (heading level + block id) in document order.
  const metas: FoldNodeMeta[] = [];
  const nodes: { pos: number; node: PMNode }[] = [];
  doc.forEach((node, pos) => {
    metas.push({ level: levelOf(node), id: idOf(node) });
    nodes.push({ pos, node });
  });

  const { hidden, toggleCollapsed } = computeFold(metas, ctx.folded);
  const decos: Decoration[] = [];
  metas.forEach((meta, i) => {
    const { pos, node } = nodes[i]!;
    if (hidden[i]) decos.push(hiddenDeco(pos, node));
    const collapsed = toggleCollapsed[i];
    if (collapsed != null && meta.id) decos.push(toggleDeco(pos, meta.id, collapsed, ctx));
  });

  return DecorationSet.create(doc, decos);
}

/** Whether any top-level node in `from..to` is a heading. */
function hasHeading(doc: PMNode, from: number, to: number): boolean {
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (node.type.name === "heading") found = true;
    return false; // top level only
  });
  return found;
}

/**
 * Update after a document change without visiting the whole document.
 *
 * Folding is a function of the top-level blocks' kind, heading level and id,
 * so a change inside one top-level block (typing included) only moves the
 * decorations. A change to the top-level blocks themselves that involves no
 * heading (Enter in a paragraph, a pasted or deleted run of paragraphs, a
 * remote insert) leaves every section boundary where it was: the new blocks
 * are hidden exactly when the block before them is hidden or is a folded
 * heading, and only that block's toggle can change (it may have gained or
 * lost its section). Anything that adds, removes or changes a top-level
 * heading moves section boundaries for the rest of the document and rebuilds.
 */
function update(
  value: DecorationSet,
  before: PMNode,
  doc: PMNode,
  getContext: () => BlockFoldContext | null,
): DecorationSet {
  const ctx = getContext();
  const diff = diffDocs(before, doc);
  if (!ctx || !diff) return ctx ? value : DecorationSet.empty;
  const mapped = value.map(diff.mapping, doc);
  if (diff.text || diff.depth) return mapped;
  const { from, oldTo, newTo } = diff;
  if (hasHeading(before, from, oldTo) || hasHeading(doc, from, newTo)) {
    return build(doc, getContext);
  }

  const add: Decoration[] = [];
  const remove: Decoration[] = [];
  const prev = doc.resolve(from).nodeBefore;
  if (prev) {
    const prevPos = from - prev.nodeSize;
    const id = idOf(prev);
    const level = levelOf(prev);
    const around = mapped.find(prevPos, prevPos + 1);
    const prevHidden = around.some((d) => d.from === prevPos && d.spec.hidden);
    if (prevHidden || (level != null && !!id && ctx.folded.has(id))) {
      doc.nodesBetween(from, newTo, (node, pos) => {
        add.push(hiddenDeco(pos, node));
        return false;
      });
    }
    if (level != null && id) {
      // The heading's section is whatever follows it: it may have changed.
      const next = doc.nodeAt(from);
      const nextLevel = next && levelOf(next);
      const key =
        next && (nextLevel == null || nextLevel > level)
          ? `fold-${id}-${ctx.folded.has(id)}`
          : null;
      const toggle = around.find((d) => (d.spec.key as string | undefined)?.startsWith("fold-"));
      if ((toggle?.spec.key ?? null) !== key) {
        if (toggle) remove.push(toggle);
        if (key) add.push(toggleDeco(prevPos, id, ctx.folded.has(id), ctx));
      }
    }
  }
  return mapped.remove(remove).add(doc, add);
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

  addKeyboardShortcuts() {
    // A join across the edge of a folded section would pull hidden text into
    // a visible block (Delete at the end of a folded heading) or push visible
    // text into a hidden one (Backspace just after the section). Open the
    // section instead; the key press is spent on that.
    const guard = (direction: "forward" | "backward") => () => {
      const ctx = this.options.getContext();
      const { state } = this.editor;
      const { $head, empty } = state.selection;
      if (!ctx?.onReveal || !ctx.folded.size || !empty || !$head.depth) return false;
      const atEdge =
        direction === "forward"
          ? $head.pos === $head.end(1) - ($head.depth - 1)
          : $head.pos === $head.start(1) + ($head.depth - 1);
      if (!atEdge) return false;
      const neighbour = direction === "forward" ? $head.after(1) : $head.before(1) - 1;
      if (neighbour < 0 || neighbour >= state.doc.content.size) return false;
      const hiding = foldedHeadingsHiding(state.doc, ctx.folded, neighbour);
      if (!hiding.length) return false;
      ctx.onReveal(hiding);
      return true;
    };
    return {
      Delete: guard("forward"),
      "Mod-Delete": guard("forward"),
      Backspace: guard("backward"),
      "Mod-Backspace": guard("backward"),
    };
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
            return update(value, tr.before, newState.doc, getContext);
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
