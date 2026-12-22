import { Extension } from "@tiptap/core";
import { DOMSerializer, type DOMOutputSpec, type Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  Decoration,
  DecorationSet,
  type EditorView,
  type NodeView,
  type NodeViewConstructor,
} from "@tiptap/pm/view";

import {
  branchModeFromSet,
  computeBranchPointSet,
  isHiermarkBlockNode,
} from "../snapshot/blockTreePolicy";
import type {
  HiermarkBlockId,
  HiermarkBranchMode,
  HiermarkBranchPolicy,
  HiermarkSurfaceSnapshot,
} from "../types";
import { diffDocs } from "./doc-diff";

/** One block's gutter overlay; React renders the branch button + child chips into `container`. */
export interface GutterEntry {
  blockId: HiermarkBlockId;
  blockType: string;
  /** How this block branches right now — drives which affordance React renders. */
  mode: HiermarkBranchMode;
  container: HTMLElement;
}

export interface BlockGutterContext {
  branchPolicy: HiermarkBranchPolicy;
  activeBlockId: HiermarkBlockId | null;
  /** Blocks decorated with `hiermark-block-highlighted` (search hits, errors, …). */
  highlightedBlockIds?: ReadonlySet<HiermarkBlockId>;
  editable: boolean;
  /** Branch-edge count already anchored at each block (drives `add-sibling` mode). */
  branchChildCounts: Record<HiermarkBlockId, number>;
  /**
   * Project a snapshot from the current doc. Branchability is arity-aware (it
   * needs childIds/depth), which only the snapshot has — so the plugin resolves
   * each block's mode here rather than from the live PM node.
   */
  computeSnapshot: (doc: PMNode) => HiermarkSurfaceSnapshot;
  /** Receives the current gutter entries so React can portal affordances in. */
  onGutter: (entries: GutterEntry[], view: EditorView) => void;
}

export interface BlockGutterOptions {
  getContext: () => BlockGutterContext | null;
}

/** Plugin key — dispatch `tr.setMeta(blockGutterKey, true)` to force a rebuild. */
export const blockGutterKey = new PluginKey<GutterState>("hiermarkBlockGutter");

interface GutterState {
  decoSet: DecorationSet;
  entries: GutterEntry[];
}

/**
 * Block types whose `hiermark-block` class is set by a node view (see
 * `blockClassViews`) instead of a node decoration. A node decoration on every
 * top-level block is what made each keystroke cost grow with the document:
 * ProseMirror re-validates each one against the parent's child list whenever
 * the set is mapped, and re-scans all of them for every child it draws.
 * The other block types already have a node view of their own (code block,
 * task item, table) and keep the decoration; there are few of them at the top
 * level.
 */
const VIEW_CLASSED = ["paragraph", "heading", "blockquote", "listItem"];

const renderSpec = DOMSerializer.renderSpec as (
  doc: Document,
  spec: DOMOutputSpec,
  xmlNS: null,
  attrs: PMNode["attrs"],
) => ReturnType<typeof DOMSerializer.renderSpec>;

const idOf = (node: PMNode): string | null => (node.attrs?.dataBlockId as string | null) ?? null;

function containerFor(containers: Map<string, HTMLElement>, id: string, root = false) {
  // A stable overlay container per block (PM reuses it across rebuilds via the
  // decoration key), into which React portals the affordances.
  let el = containers.get(id);
  if (!el) {
    el = document.createElement("div");
    el.className = "hiermark-block-gutter" + (root ? " hiermark-root-gutter" : "");
    el.contentEditable = "false";
    // Distinct from the block node's own `data-block-id` so DOM queries for
    // block ids don't double-count the gutter overlay.
    el.setAttribute("data-hiermark-gutter-for", id);
    containers.set(id, el);
  }
  return el;
}

const widget = (pos: number, id: string, el: HTMLElement, root = false): Decoration =>
  Decoration.widget(pos, el, {
    side: -1,
    key: `gutter-${id}`,
    ignoreSelection: true,
    // Enter / Space on a focused affordance is that button's, not an edit of
    // the document (ProseMirror would otherwise split the block at the caret).
    stopEvent: (event: Event) => event.type.startsWith("key"),
    ...(root ? { root } : {}),
  });

/** The decorations of one block: its overlay widget and, if it needs one, a class decoration. */
function decorate(
  out: Decoration[],
  node: PMNode,
  pos: number,
  parent: PMNode | null,
  ctx: BlockGutterContext | null,
  containers: Map<string, HTMLElement>,
  viewClassed: ReadonlySet<string>,
): void {
  if (!isHiermarkBlockNode(node, parent)) return;
  const blockId = idOf(node);
  if (!blockId) return;
  const classes = viewClassed.has(node.type.name) ? [] : ["hiermark-block"];
  if (ctx && blockId === ctx.activeBlockId) classes.push("hiermark-block-active");
  if (ctx?.highlightedBlockIds?.has(blockId)) classes.push("hiermark-block-highlighted");
  // A block with branch children shows their chips in a strip of its own
  // under the text (see styles.css), so the chips never sit on the text.
  if (ctx && (ctx.branchChildCounts[blockId] ?? 0) > 0) classes.push("hiermark-block-branched");
  if (classes.length) {
    out.push(Decoration.node(pos, pos + node.nodeSize, { class: classes.join(" ") }));
  }
  out.push(widget(pos + 1, blockId, containerFor(containers, blockId)));
}

/**
 * The gutter entries React renders (one per block, with its branch mode) and
 * whether the document itself carries an affordance. Branch modes are a
 * whole-tree decision, so this visits every block; it runs when blocks were
 * added, removed or changed kind, when one became empty or stopped being
 * empty, and when the host's context changed — not while typing.
 */
function scan(
  doc: PMNode,
  ctx: BlockGutterContext | null,
  containers: Map<string, HTMLElement>,
): { entries: GutterEntry[]; root: Decoration | null } {
  const entries: GutterEntry[] = [];
  const live = new Set<string>();
  let root: Decoration | null = null;

  // Resolve branchability from the snapshot (it has arity/depth the live PM node
  // lacks).
  const snapshot = ctx && ctx.editable ? ctx.computeSnapshot(doc) : null;
  // Branch-point set computed once for the whole tree (bubble-up needs it).
  const branchesOff = ctx?.branchPolicy === "off";
  const branchPoints =
    snapshot && ctx && !branchesOff
      ? computeBranchPointSet(snapshot, ctx.branchPolicy)
      : new Set<HiermarkBlockId>();
  const modeOf = (blockId: string): HiermarkBranchMode => {
    const block = snapshot?.blocks[blockId];
    return ctx && block && !branchesOff
      ? branchModeFromSet(block, branchPoints, {
          existingChildCount: ctx.branchChildCounts[blockId] ?? 0,
        })
      : "none";
  };

  doc.descendants((node, _pos, parent) => {
    if (!isHiermarkBlockNode(node, parent)) return;
    const blockId = idOf(node);
    if (!blockId) return;
    live.add(blockId);
    entries.push({
      blockId,
      blockType: node.type.name,
      mode: modeOf(blockId),
      container: containerFor(containers, blockId),
    });
  });

  // Document-level affordance: the bubble-up policy can land the only branch
  // point on the whole document (the synthetic root), which has no block node —
  // so render it as a widget at the very top of the doc. Under every policy
  // the root's mode depends on the context alone, never on the content.
  if (snapshot) {
    const rootId = snapshot.rootBlockId;
    const mode = modeOf(rootId);
    if (mode !== "none") {
      const el = containerFor(containers, rootId, true);
      live.add(rootId);
      entries.push({ blockId: rootId, blockType: "root", mode, container: el });
      root = widget(0, rootId, el, true);
    }
  }

  for (const key of [...containers.keys()]) {
    if (!live.has(key)) containers.delete(key);
  }
  return { entries, root };
}

function build(
  doc: PMNode,
  getContext: () => BlockGutterContext | null,
  containers: Map<string, HTMLElement>,
  viewClassed: ReadonlySet<string>,
): GutterState {
  const ctx = getContext();
  const { entries, root } = scan(doc, ctx, containers);
  const decos: Decoration[] = root ? [root] : [];
  doc.descendants((node, pos, parent) =>
    decorate(decos, node, pos, parent, ctx, containers, viewClassed),
  );
  return { decoSet: DecorationSet.create(doc, decos), entries };
}

/** Whether a textblock's emptiness (by either of the snapshot's two measures) changed. */
function emptinessChanged(before: PMNode, after: PMNode): boolean {
  return (
    (before.content.size === 0) !== (after.content.size === 0) ||
    (before.textContent.trim() === "") !== (after.textContent.trim() === "")
  );
}

/**
 * Update after a document change, decorating only the changed range again
 * (see {@link diffDocs}): every other block's decorations are mapped.
 */
function update(
  value: GutterState,
  before: PMNode,
  doc: PMNode,
  getContext: () => BlockGutterContext | null,
  containers: Map<string, HTMLElement>,
  viewClassed: ReadonlySet<string>,
): GutterState {
  const diff = diffDocs(before, doc);
  if (!diff) return value;
  const ctx = getContext();
  let decoSet = value.decoSet.map(diff.mapping, doc);
  if (diff.text) {
    // Typing leaves the block set, order and ids alone. Branch modes can still
    // change — for the built-in policies only when a block becomes empty or
    // stops being empty; a host policy FUNCTION may read the text.
    const modesMayChange =
      typeof ctx?.branchPolicy === "function" ||
      emptinessChanged(diff.text.before, diff.text.after);
    if (!modesMayChange) return { decoSet, entries: value.entries };
  } else {
    const decos: Decoration[] = [];
    doc.nodesBetween(diff.from, diff.newTo, (node, pos, parent) => {
      if (pos >= diff.from) decorate(decos, node, pos, parent, ctx, containers, viewClassed);
    });
    decoSet = decoSet.add(doc, decos);
  }
  // The document-level widget sits at position 0 and is mapped like the rest:
  // whether there is one is the policy's and the host's decision (see `scan`),
  // so no document change adds or removes it.
  return { decoSet, entries: scan(doc, ctx, containers).entries };
}

/**
 * A heading's fold toggle and branch affordances are widgets INSIDE the
 * heading element (they are positioned against it), so its accessible name —
 * computed from its content — began with their labels: "Collapse section,
 * Branch this block into a new surface, Weekly sync". The heading is named by
 * its own text instead (`aria-label`), kept current as the text changes; the
 * controls stay where they are, reachable and separately named.
 */
function headingView(node: PMNode, element: Node, contentDOM: HTMLElement): NodeView {
  const dom = element as HTMLElement;
  let current = node;
  const name = () => {
    const text = current.textContent.trim();
    if (text) dom.setAttribute("aria-label", text);
    else dom.removeAttribute("aria-label");
  };
  name();
  return {
    dom,
    contentDOM,
    // Same node, new content: keep the element and refresh the name. Anything
    // else (attributes, type) is redrawn, as it is without a view.
    update(next) {
      if (!next.sameMarkup(current)) return false;
      current = next;
      name();
      return true;
    },
    // The name is ours; ProseMirror must not read it as a document change.
    ignoreMutation: (mutation) =>
      mutation.type === "attributes" &&
      mutation.target === dom &&
      mutation.attributeName === "aria-label",
  };
}

/**
 * Node views that render a block exactly as its schema does and add the
 * `hiermark-block` class, for {@link VIEW_CLASSED}. They define nothing else,
 * so ProseMirror treats the node as it would without a view (it is redrawn
 * when its attributes change, which is also when its id can change).
 */
function blockClassViews(): Record<string, NodeViewConstructor> {
  // A paragraph is a block only at the top level. Views are created in
  // document order, so a cursor over the top-level nodes answers that without
  // resolving each position from the start of the document.
  let at: { doc: PMNode; index: number; pos: number } | null = null;
  const topLevel = (doc: PMNode, pos: number | undefined): boolean => {
    if (pos == null) return false;
    if (!at || at.doc !== doc || at.pos > pos) at = { doc, index: 0, pos: 0 };
    while (at.index < doc.childCount && at.pos < pos) at.pos += doc.child(at.index++).nodeSize;
    return at.pos === pos && at.index < doc.childCount;
  };
  const view: NodeViewConstructor = (node, editorView, getPos) => {
    // The same call ProseMirror makes for a node without a view (the attrs
    // argument is its guard against attribute values posing as DOM specs).
    const { dom, contentDOM } = renderSpec(document, node.type.spec.toDOM!(node), null, node.attrs);
    if (
      idOf(node) &&
      (node.type.name !== "paragraph" || topLevel(editorView.state.doc, getPos()))
    ) {
      (dom as HTMLElement).classList.add("hiermark-block");
    }
    // Each text block takes its direction from its own text, so a
    // right-to-left paragraph in a left-to-right document reads correctly.
    // (Set here and not through the schema: it is presentation, and must not
    // appear in the saved document.)
    if (node.isTextblock || node.type.name === "listItem") {
      (dom as HTMLElement).setAttribute("dir", "auto");
    }
    if (node.type.name === "heading" && contentDOM) return headingView(node, dom, contentDOM);
    return contentDOM ? { dom, contentDOM } : { dom };
  };
  return Object.fromEntries(VIEW_CLASSED.map((type) => [type, view]));
}

/**
 * Hosts a per-block gutter overlay (`.hiermark-block-gutter`) and puts the
 * `hiermark-block` class on every block (through a node view where it can,
 * a node decoration otherwise). The overlay containers are stable across rebuilds; React
 * (in `HiermarkEditor`) portals the branch button and child chips into them, so the
 * affordances are fully customizable via `HiermarkEditorSlots`. Entries are pushed to
 * the host through `getContext().onGutter` only when the block set / branchable
 * state changes (a `view().update` signature gate), keeping typing cheap.
 */
export const BlockGutter = Extension.create<BlockGutterOptions>({
  name: "hiermarkBlockGutter",

  addOptions() {
    return { getContext: () => null };
  },

  addProseMirrorPlugins() {
    const getContext = this.options.getContext;
    const containers = new Map<string, HTMLElement>();
    const nodeViews = blockClassViews();
    // The types whose class really does come from our node view. Another
    // extension's node view for one of them takes precedence over a plugin's;
    // such a type goes back to the class decoration (checked once the view exists).
    const viewClassed = new Set(VIEW_CLASSED);
    let lastEntries: GutterEntry[] | null = null;
    let lastSig: string | null = null;

    return [
      new Plugin<GutterState>({
        key: blockGutterKey,
        state: {
          init: (_config, state) => build(state.doc, getContext, containers, viewClassed),
          apply(tr, value, _oldState, newState) {
            if (tr.getMeta(blockGutterKey)) {
              return build(newState.doc, getContext, containers, viewClassed);
            }
            if (!tr.docChanged) return value;
            return update(value, tr.before, newState.doc, getContext, containers, viewClassed);
          },
        },
        props: {
          nodeViews,
          decorations(state) {
            return blockGutterKey.getState(state)?.decoSet ?? DecorationSet.empty;
          },
        },
        view: (editorView) => {
          const lost = VIEW_CLASSED.filter(
            (type) => editorView.someProp("nodeViews", (v) => v[type]) !== nodeViews[type],
          );
          lost.forEach((type) => viewClassed.delete(type));
          if (lost.length) {
            queueMicrotask(() => {
              if (!editorView.isDestroyed) {
                editorView.dispatch(editorView.state.tr.setMeta(blockGutterKey, true));
              }
            });
          }
          return {
            update(view) {
              const st = blockGutterKey.getState(view.state);
              if (!st || st.entries === lastEntries) return;
              lastEntries = st.entries;
              const sig = st.entries.map((e) => `${e.blockId}:${e.mode}`).join(",");
              if (sig !== lastSig) {
                lastSig = sig;
                getContext()?.onGutter(st.entries, view);
              }
            },
          };
        },
      }),
    ];
  },
});
