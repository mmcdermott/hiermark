import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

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
import { emptinessChanged, inlineEditTouches } from "./inline-edit";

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
  onGutter: (entries: GutterEntry[]) => void;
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

function build(
  doc: PMNode,
  getContext: () => BlockGutterContext | null,
  containers: Map<string, HTMLElement>,
): GutterState {
  const ctx = getContext();
  const decos: Decoration[] = [];
  const entries: GutterEntry[] = [];
  const live = new Set<string>();

  // Resolve branchability from the snapshot (it has arity/depth the live PM node
  // lacks). Built once per rebuild; rebuilds only run on doc change / meta.
  const snapshot = ctx && ctx.editable ? ctx.computeSnapshot(doc) : null;
  // Branch-point set computed once for the whole tree (bubble-up needs it).
  const branchesOff = ctx?.branchPolicy === "off";
  const branchPoints =
    snapshot && ctx && !branchesOff
      ? computeBranchPointSet(snapshot, ctx.branchPolicy)
      : new Set<HiermarkBlockId>();

  doc.descendants((node, pos, parent) => {
    if (!isHiermarkBlockNode(node, parent)) return;
    const blockId = (node.attrs?.dataBlockId as string | null) ?? null;
    if (!blockId) return;

    const classes = ["hiermark-block"];
    if (ctx && blockId === ctx.activeBlockId) classes.push("hiermark-block-active");
    if (ctx?.highlightedBlockIds?.has(blockId)) classes.push("hiermark-block-highlighted");
    decos.push(Decoration.node(pos, pos + node.nodeSize, { class: classes.join(" ") }));

    // A stable overlay container per block (PM reuses it across rebuilds via the
    // decoration key), into which React portals the affordances.
    let el = containers.get(blockId);
    if (!el) {
      el = document.createElement("div");
      el.className = "hiermark-block-gutter";
      el.contentEditable = "false";
      // Distinct from the block node's own `data-block-id` so DOM queries for
      // block ids don't double-count the gutter overlay.
      el.setAttribute("data-hiermark-gutter-for", blockId);
      containers.set(blockId, el);
    }
    live.add(blockId);

    const block = snapshot?.blocks[blockId];
    const mode: HiermarkBranchMode =
      ctx && snapshot && block && !branchesOff
        ? branchModeFromSet(block, branchPoints, {
            existingChildCount: ctx.branchChildCounts[blockId] ?? 0,
          })
        : "none";
    entries.push({ blockId, blockType: node.type.name, mode, container: el });
    decos.push(
      Decoration.widget(pos + 1, el, {
        side: -1,
        key: `gutter-${blockId}`,
        ignoreSelection: true,
      }),
    );
  });

  // Document-level affordance: the bubble-up policy can land the only branch
  // point on the whole document (the synthetic root), which has no block node —
  // so render it as a widget at the very top of the doc.
  if (snapshot && ctx && !branchesOff && ctx.editable) {
    const rootId = snapshot.rootBlockId;
    const rootBlock = snapshot.blocks[rootId];
    const rootMode = rootBlock
      ? branchModeFromSet(rootBlock, branchPoints, {
          existingChildCount: ctx.branchChildCounts[rootId] ?? 0,
        })
      : "none";
    if (rootMode !== "none") {
      let el = containers.get(rootId);
      if (!el) {
        el = document.createElement("div");
        el.className = "hiermark-block-gutter hiermark-root-gutter";
        el.contentEditable = "false";
        el.setAttribute("data-hiermark-gutter-for", rootId);
        containers.set(rootId, el);
      }
      live.add(rootId);
      entries.push({ blockId: rootId, blockType: "root", mode: rootMode, container: el });
      decos.push(
        Decoration.widget(0, el, { side: -1, key: `gutter-${rootId}`, ignoreSelection: true }),
      );
    }
  }

  for (const key of [...containers.keys()]) {
    if (!live.has(key)) containers.delete(key);
  }

  return { decoSet: DecorationSet.create(doc, decos), entries };
}

/**
 * Hosts a per-block gutter overlay (`.hiermark-block-gutter`) and a `.hiermark-block`
 * node decoration. The overlay containers are stable across rebuilds; React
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
    let lastSig: string | null = null;

    return [
      new Plugin<GutterState>({
        key: blockGutterKey,
        state: {
          init: (_config, state) => build(state.doc, getContext, containers),
          apply(tr, value, _oldState, newState) {
            if (tr.getMeta(blockGutterKey)) return build(newState.doc, getContext, containers);
            if (!tr.docChanged) return value;
            const touches = inlineEditTouches(tr);
            if (!touches) return build(newState.doc, getContext, containers);
            // An inline edit leaves the block set, order and ids alone, so
            // every decoration only moves. Branch modes (and with them the
            // document-level affordance) can still change — for the built-in
            // policies only when a block becomes empty or stops being empty;
            // a host policy FUNCTION may read the text. Both rebuild in full.
            const ctx = getContext();
            const modesMayChange =
              typeof ctx?.branchPolicy === "function" ||
              touches.some((t) => emptinessChanged(t.before, newState.doc.resolve(t.pos).parent));
            if (modesMayChange) return build(newState.doc, getContext, containers);
            return { decoSet: value.decoSet.map(tr.mapping, tr.doc), entries: value.entries };
          },
        },
        props: {
          decorations(state) {
            return blockGutterKey.getState(state)?.decoSet ?? DecorationSet.empty;
          },
        },
        view: () => ({
          update(view) {
            const st = blockGutterKey.getState(view.state);
            if (!st) return;
            const sig = st.entries.map((e) => `${e.blockId}:${e.mode}`).join(",");
            if (sig !== lastSig) {
              lastSig = sig;
              getContext()?.onGutter(st.entries);
            }
          },
        }),
      }),
    ];
  },
});
