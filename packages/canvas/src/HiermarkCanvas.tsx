import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  HiermarkEditor,
  type HiermarkBranchChildSummary,
  type HiermarkEditorHandle,
  type HiermarkSurfaceSnapshot,
} from "@hiermark/editor";

import { resolveBehavior, resolveLayout } from "./defaults";
import { devWarn } from "./devWarn";
import { previewText } from "./previewText";
import { SaveController } from "./saveController";
import { buildIndices, collectDescendants } from "./topology/buildIndices";
import { useHiermarkCanvas, type HiermarkCanvasActions } from "./useHiermarkCanvas";
import { HiermarkConnectorsOverlay } from "./connectors/HiermarkConnectorsOverlay";
import type { HiermarkHoverTarget } from "./connectors/connectors";
import { siblingEdgeOrder } from "./topology/siblingOrder";
import type {
  HiermarkAddSiblingButtonProps,
  HiermarkBlockId,
  HiermarkBranchPolicy,
  HiermarkCanvasColumn,
  HiermarkCanvasItem,
  HiermarkCanvasProps,
  HiermarkCanvasSlots,
  HiermarkGroupHeaderProps,
  HiermarkSurfaceId,
} from "./types";

/**
 * Default add-sibling affordance — a quiet `+` in the gap between sibling
 * surfaces (and below the last). Mirrors the editor's branch button: same glyph,
 * `onMouseDown` preventDefault (so it doesn't steal focus), quiet-until-hover.
 */
function DefaultAddSiblingButton({ isAppend, onAddSibling }: HiermarkAddSiblingButtonProps) {
  const label = isAppend ? "Add a sibling branch" : "Insert a sibling branch here";
  return (
    <div className="hiermark-add-sibling-rail">
      <button
        type="button"
        className="hiermark-add-sibling"
        title={label}
        aria-label={label}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          onAddSibling();
        }}
      >
        +
      </button>
    </div>
  );
}

/** Branch policy used when `behavior.enableBranchCreation` is false — nothing
 * is branchable, so the editor renders no gutter affordances. Module-level so
 * its identity is stable across renders. */
const NO_BRANCH = "off" as const;

/** Smooth scroll, unless the user prefers reduced motion (then jump). */
function scrollBehavior(): ScrollBehavior {
  return typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
}

/** How much width each display mode wants, low → high. A column sizes to its
 * widest surface's mode (via the `data-col-mode` attribute + CSS). */
const DISPLAY_MODE_RANK: Record<HiermarkCanvasItem["displayMode"], number> = {
  hidden: 0,
  rail: 1,
  outline: 2,
  card: 3,
  expanded: 4,
};

/**
 * Default sibling-group provenance header — a breadcrumb naming the parent
 * surface (and anchor block, if known) a group of surfaces branches from.
 */
function DefaultGroupHeader({
  parentSurface,
  parentSurfaceId,
  anchorPreview,
  onActivateParent,
}: HiermarkGroupHeaderProps) {
  const parent = parentSurface?.title ?? parentSurfaceId;
  return (
    <button
      type="button"
      className="hiermark-group-header"
      onClick={onActivateParent}
      title={parent}
    >
      <span className="hiermark-group-header-arrow">↳</span>
      <span className="hiermark-group-header-parent">{parent}</span>
      {anchorPreview ? (
        <span className="hiermark-group-header-anchor"> · {anchorPreview}</span>
      ) : null}
    </button>
  );
}

/** Branch-child summaries for every surface, computed in ONE pass over the
 * edges (per change), instead of a per-rendered-surface scan of every edge on
 * every render — which also handed each editor a fresh `branchChildren`
 * object per render, forcing a gutter-decoration rebuild in every mounted
 * editor whenever the canvas re-rendered (e.g. on hover). */
function buildChildrenBySurface(
  props: HiermarkCanvasProps,
  activeSurfaceSet: Set<HiermarkSurfaceId>,
): Map<HiermarkSurfaceId, Record<string, HiermarkBranchChildSummary[]>> {
  const out = new Map<HiermarkSurfaceId, Record<string, HiermarkBranchChildSummary[]>>();
  for (const edge of props.branchEdges) {
    const summary: HiermarkBranchChildSummary = {
      edgeId: edge.id,
      surfaceId: edge.toSurfaceId,
      order: edge.order,
      ...(props.surfaces[edge.toSurfaceId]?.title
        ? { title: props.surfaces[edge.toSurfaceId]!.title }
        : {}),
      active: activeSurfaceSet.has(edge.toSurfaceId),
    };
    const bySurface = out.get(edge.fromSurfaceId) ?? {};
    (bySurface[edge.fromBlockId] ??= []).push(summary);
    out.set(edge.fromSurfaceId, bySurface);
  }
  for (const bySurface of out.values()) {
    for (const list of Object.values(bySurface)) list.sort((a, b) => a.order - b.order);
  }
  return out;
}

const NO_CHILDREN: Record<string, HiermarkBranchChildSummary[]> = {};

/** Whether `a` holds exactly the members of `b` (any order, no duplicates). */
function isPermutation(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && new Set(a).size === a.length && a.every((id) => b.includes(id));
}

// Module-level so the dnd-kit sensors (memoized on their options object) keep
// one identity: inline options rebuilt the sensors on every canvas render,
// which re-rendered every sortable surface through dnd-kit's context.
/** Where Alt+Arrow is word / line movement inside text (macOS): there the
 * surface shortcuts stay with the card and Escape is the way out of an editor. */
const altArrowsEditText = () =>
  typeof navigator !== "undefined" && /Mac|iP(hone|ad|od)/.test(navigator.platform ?? "");

/** Controls inside an inactive card that keep their own click. Everything else
 * — the title (even a host's title input), the header, the padding — opens the
 * surface. A host opts an element out with `data-hiermark-no-activate`. */
const CARD_CONTROLS =
  "button, a[href], select, summary, label, [role='button'], [contenteditable], input[type='checkbox'], input[type='radio'], [data-hiermark-no-activate]";

/** The editor's transient popovers (`hiermark-suggest-popover`,
 * `hiermark-link-popover`, …): while one is open, Escape belongs to it. */
const EDITOR_POPOVERS = "[class*='hiermark-'][class*='-popover']";

const DND_INSTRUCTIONS = {
  draggable:
    "To reorder this surface among its siblings, press Space or Enter, move it with the arrow keys, then press Space or Enter again to drop it, or Escape to cancel.",
};

const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 4 } };
const KEYBOARD_SENSOR_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates };

interface ItemProps {
  item: HiermarkCanvasItem;
  /** Stable canvas actions (see useHiermarkCanvas). */
  actions: HiermarkCanvasActions;
  collapsed: boolean;
  /** A topology operation on this surface is in flight. */
  pending: boolean;
  /** The active block — passed to the ACTIVE surface only (null elsewhere). */
  activeBlockId: HiermarkBlockId | null;
  /** This surface's editor snapshot — passed to non-editor display modes only. */
  snapshot: HiermarkSurfaceSnapshot | undefined;
  // Render-affecting pieces of the host's props, passed individually so an
  // unrelated prop change (or a re-created `slots`/`handlers` object holding
  // the same members) does not re-render every surface.
  Frame: HiermarkCanvasSlots["SurfaceFrame"];
  HeaderSlot: HiermarkCanvasSlots["SurfaceHeader"];
  PreviewSlot: HiermarkCanvasSlots["SurfacePreview"];
  BodySlot: HiermarkCanvasSlots["SurfaceBody"];
  /** Deletion is enabled and handled (the surface must also have a parent edge). */
  canDelete: boolean;
  /** Sibling creation is enabled and handled. */
  canAddSibling: boolean;
  branchPolicy: HiermarkBranchPolicy;
  editorDefaults: HiermarkCanvasProps["editorDefaults"];
  editorProps: HiermarkCanvasProps["editorProps"];
  annotationRegistry: HiermarkCanvasProps["annotationRegistry"];
  annotationContext: unknown;
  /** Report this surface's live editor handle to the canvas (null on teardown). */
  registerHandle: (surfaceId: HiermarkSurfaceId, handle: HiermarkEditorHandle | null) => void;
  /** The canvas's save controller (stable identity). */
  saves: SaveController;
  /** Delete a surface through the host (holds its saves while pending). */
  removeSurface: (surfaceId: HiermarkSurfaceId) => void;
  /** Precomputed branch-child summaries for THIS surface (stable identity). */
  branchChildren: Record<string, HiermarkBranchChildSummary[]>;
  /** Hand keyboard focus into a surface's editor (parks until it mounts). */
  focusEditor: (surfaceId: HiermarkSurfaceId, blockId: HiermarkBlockId | null) => void;
  /** Await a create action, then focus the surface it created (see `behavior.focusCreatedSurface`). */
  createAndFocus: (
    sourceSurfaceId: HiermarkSurfaceId,
    created: Promise<HiermarkSurfaceId | null>,
  ) => void;
  sortable: boolean;
  depth: number;
  /** 1-based position among this column's surfaces. */
  posinset: number;
  /** Total surfaces in this column. */
  setsize: number;
}

/**
 * One surface card. Memoized: every prop is either stable or specific to this
 * surface, so moving the caret between blocks (which changes only the active
 * surface's `activeBlockId`) re-renders one surface, not the whole canvas.
 */
const SurfaceItem = memo(function SurfaceItem({
  item,
  actions,
  collapsed,
  pending,
  activeBlockId,
  snapshot,
  Frame,
  HeaderSlot,
  PreviewSlot,
  BodySlot,
  canDelete: deletionEnabled,
  canAddSibling,
  branchPolicy,
  editorDefaults,
  editorProps,
  annotationRegistry,
  annotationContext,
  registerHandle,
  saves,
  removeSurface,
  branchChildren,
  focusEditor,
  createAndFocus,
  sortable,
  depth,
  posinset,
  setsize,
}: ItemProps) {
  const surface = item.surface;
  const hasChildren = Object.keys(branchChildren).length > 0;
  /** Set on mouse-down when the click it starts should open this card. */
  const openOnClick = useRef(false);
  const edgeId = item.incomingEdge?.id ?? surface.id;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: edgeId,
    disabled: !sortable,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };
  // Per-surface editor props (collaboration room, placeholder…), resolved once
  // per surface object / resolver identity and layered over `editorDefaults`.
  const surfaceEditorProps = useMemo(() => editorProps?.(surface), [editorProps, surface]);

  // Persistence is owned by the canvas-level SaveController (dirty flag,
  // debounce, retry, flush). This component only reports the editor's
  // lifecycle to it: mounted (attach), edited (markEdited), going away (detach).
  const isExpanded = item.displayMode === "expanded";
  useEffect(() => {
    if (!isExpanded) return;
    return () => {
      // The inner editor is about to unmount (de-expand or full unmount):
      // hand unsaved edits to the controller while the handle can still serve
      // them, then drop the handle so nothing reads a destroyed editor.
      saves.detach(surface.id);
      registerHandle(surface.id, null);
    };
  }, [isExpanded, saves, registerHandle, surface.id]);

  const frameClass = [
    "hiermark-surface",
    `hiermark-surface-${item.pathState}`,
    `hiermark-surface-mode-${item.displayMode}`,
    pending ? "hiermark-surface-pending" : "",
  ]
    .filter(Boolean)
    .join(" ");

  // Slots (spec §6.11): the canvas keeps the outer card <div> (ref/role/aria/dnd)
  // and lets a slot own the chrome inside. Omitted slots fall back to defaults.
  // Explicit activation affordances (Open, preview, outline) unmount on
  // success — without a focus hand-off a keyboard user lands on <body> and
  // re-tabs from the top of the page. The editor receives focus once mounted.
  const onActivate = () => {
    actions.activate(surface.id, null);
    focusEditor(surface.id, null);
  };
  // Affordances honor the behavior flags, not just handler presence.
  const canDelete = !!item.incomingEdge && deletionEnabled;
  const canAddSiblingFromHeader = !!item.incomingEdge && canAddSibling;

  const previewNode = PreviewSlot ? (
    <PreviewSlot item={item} onActivate={onActivate} />
  ) : (
    <button type="button" className="hiermark-surface-preview" onClick={onActivate}>
      {previewText(surface.content) || (
        <span className="hiermark-surface-preview-empty">Empty</span>
      )}
    </button>
  );

  const defaultHeader = (
    // A plain div (not <header>) — a card header is not a page `banner` landmark.
    <div className="hiermark-surface-header">
      <button
        type="button"
        className="hiermark-surface-collapse"
        aria-label={collapsed ? "Expand surface" : "Collapse surface"}
        aria-expanded={collapsed ? "false" : "true"}
        onClick={() => actions.toggleCollapsed(surface.id)}
      >
        {collapsed ? "▸" : "▾"}
      </button>
      {sortable && (
        <button
          type="button"
          className="hiermark-surface-drag"
          aria-label="Reorder surface"
          {...attributes}
          {...listeners}
        >
          ⠿
        </button>
      )}
      <span className="hiermark-surface-title">{surface.title ?? "Untitled"}</span>
      <span className="hiermark-surface-spacer" />
      {pending && (
        <span
          className="hiermark-surface-spinner"
          role="status"
          aria-label="Working…"
          title="Working…"
        />
      )}
      {item.pathState !== "active" && (
        <button type="button" className="hiermark-surface-open" onClick={onActivate}>
          Open
        </button>
      )}
      {canDelete && (
        <button
          type="button"
          className="hiermark-surface-delete"
          aria-label="Delete surface"
          onClick={() => removeSurface(surface.id)}
        >
          ×
        </button>
      )}
    </div>
  );

  const header = HeaderSlot ? (
    <HeaderSlot
      item={item}
      onActivate={onActivate}
      collapsed={collapsed}
      onToggleCollapsed={() => actions.toggleCollapsed(surface.id)}
      pending={pending}
      {...(sortable ? { dragHandleProps: { ...attributes, ...listeners } } : {})}
      {...(canDelete ? { onDelete: () => removeSurface(surface.id) } : {})}
      {...(canAddSiblingFromHeader
        ? {
            onAddSibling: () =>
              createAndFocus(
                item.incomingEdge!.fromSurfaceId,
                actions.addSibling(
                  item.incomingEdge!.fromSurfaceId,
                  item.incomingEdge!.fromBlockId,
                ),
              ),
          }
        : {})}
    />
  ) : (
    defaultHeader
  );

  const bodyContent: ReactNode =
    item.displayMode === "expanded" ? (
      <HiermarkEditor
        // Host-provided editor props flow through first (canvas-wide defaults,
        // then the per-surface resolver); the canvas-owned wiring below
        // (content, branch handlers, snapshot) always wins.
        {...editorDefaults}
        {...surfaceEditorProps}
        surfaceId={surface.id}
        rootBlockId={surface.rootBlockId}
        value={surface.content}
        {...(surface.title !== undefined ? { title: surface.title } : {})}
        editable={!surface.readonly}
        // Block ids are surface-scoped: the active block id belongs to the
        // active surface only (the canvas passes null to every other one).
        // Broadcasting it to every mounted editor let a colliding id in
        // another surface light up as active.
        activeBlockId={activeBlockId}
        branchChildren={branchChildren}
        // No create handler or disabled branch creation hides every gutter
        // affordance (the action is guarded too); otherwise use the policy.
        branchPolicy={branchPolicy}
        {...(annotationRegistry ? { annotations: annotationRegistry } : {})}
        {...(annotationContext !== undefined ? { annotationContext } : {})}
        onReady={(handle) => {
          saves.attach(surface.id, handle);
          registerHandle(surface.id, handle);
          // Seed the snapshot cache immediately so this surface's child
          // column orders by document preorder before any edit.
          actions.updateSnapshot(surface.id, handle.getSnapshot());
        }}
        onChange={(event) => saves.markEdited(surface.id, event)}
        onBranchRequest={(event) => createAndFocus(event.surfaceId, actions.branchFromBlock(event))}
        onSnapshotChange={(next) => actions.updateSnapshot(surface.id, next)}
        onActiveBlockChange={(blockId) => actions.activate(surface.id, blockId)}
        // Following a chip is an explicit "go there": the caret follows too
        // (without it, focus stayed in an editor that is about to condense
        // to a card and fell to <body>).
        onOpenBranchChild={(e) => {
          actions.activate(e.childSurfaceId, null);
          focusEditor(e.childSurfaceId, null);
        }}
      />
    ) : (
      // Inactive cards (outline / card / rail). A SurfaceBody slot can replace
      // this without touching the editor mount above.
      (() => {
        const defaultBody: ReactNode =
          item.displayMode === "outline" ? (
            <OutlineBody
              surfaceId={surface.id}
              snapshot={snapshot}
              fallbackPreview={previewNode}
              onActivate={onActivate}
            />
          ) : item.displayMode === "rail" ? null : (
            previewNode
          );
        return BodySlot ? (
          <BodySlot
            item={item}
            mode={item.displayMode}
            {...(snapshot ? { snapshot } : {})}
            onActivate={onActivate}
            defaultBody={defaultBody}
          />
        ) : (
          defaultBody
        );
      })()
    );

  // Rail surfaces collapse to just their header — no body wrapper at all, so the
  // card is header-height (not the editor's min-surface-height).
  const body =
    bodyContent === null ? null : (
      <div
        className="hiermark-surface-body"
        // Activate a surface when the user interacts with its body. In expanded
        // mode several editors are mounted at once, and clicking back into one
        // at its existing cursor position won't fire onActiveBlockChange (the
        // block id is unchanged), so focus-based activation is what keeps the
        // active surface correct. No-op when this surface is already active.
        // Only for a mounted editor: a compact card is opened by a click (see
        // the frame below) or its own buttons, never by focus passing through
        // — activating on focus unmounted the preview button a keyboard user
        // had just tabbed to and dropped them on <body>.
        onMouseDownCapture={() => {
          if (isExpanded && item.pathState !== "active") actions.activate(surface.id, null);
        }}
        onFocusCapture={() => {
          if (isExpanded && item.pathState !== "active") actions.activate(surface.id, null);
        }}
      >
        {bodyContent}
      </div>
    );

  const inner: ReactNode = (
    <>
      {header}
      {body}
    </>
  );

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={frameClass}
      data-surface-id={surface.id}
      data-path-state={item.pathState}
      // A labelled group, not a `treeitem`: a card holds an editor and
      // buttons, which a tree item may not, and a tree may only own tree
      // items (the columns also hold group headers and "+" buttons). The
      // active card is marked with `aria-current`; its place in the hierarchy
      // is exposed as data attributes for hosts and styling.
      role="group"
      // Roving tabindex: only the active surface's card is tabbable; the
      // others are reachable through Alt+Arrow navigation (which focuses them).
      tabIndex={item.pathState === "active" ? 0 : -1}
      data-depth={depth}
      data-position={posinset}
      data-set-size={setsize}
      data-collapsed={hasChildren ? (collapsed ? "true" : "false") : undefined}
      aria-label={surface.title ?? "Untitled surface"}
      aria-current={item.pathState === "active" ? "true" : undefined}
      aria-busy={pending || undefined}
      // A click anywhere on an inactive card that is not one of its controls
      // opens it. Decided on mouse-down (the card may re-render before the
      // click), where a text field — a host's title input — is also kept from
      // taking focus: renaming is a second, deliberate click on the open card.
      onMouseDownCapture={(event) => {
        const target = event.target as HTMLElement;
        openOnClick.current =
          item.pathState !== "active" && !isExpanded && !target.closest(CARD_CONTROLS);
        if (openOnClick.current && target.closest("input, textarea")) event.preventDefault();
      }}
      onClick={() => {
        if (!openOnClick.current) return;
        openOnClick.current = false;
        onActivate();
      }}
    >
      {Frame ? (
        <Frame item={item} mode={item.displayMode}>
          {inner}
        </Frame>
      ) : (
        inner
      )}
    </div>
  );
});

/** Compact outline of a surface's top-level blocks (or a preview fallback). */
function OutlineBody({
  surfaceId,
  snapshot,
  fallbackPreview,
  onActivate,
}: {
  surfaceId: string;
  snapshot: HiermarkSurfaceSnapshot | undefined;
  /** Rendered when the snapshot isn't available yet (honors a SurfacePreview slot). */
  fallbackPreview: ReactNode;
  onActivate: () => void;
}) {
  if (!snapshot) return <>{fallbackPreview}</>;
  const top = snapshot.blocks[snapshot.rootBlockId]?.childIds ?? [];
  return (
    <ul className="hiermark-surface-outline" aria-label={`Outline of ${surfaceId}`}>
      {top.map((id) => {
        const block = snapshot.blocks[id];
        if (!block) return null;
        return (
          <li key={id} className={`hiermark-outline-item hiermark-outline-${block.type}`}>
            <button type="button" className="hiermark-outline-link" onClick={onActivate}>
              {block.textPreview || "(empty)"}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

interface ColumnGroup {
  key: string;
  items: HiermarkCanvasItem[];
  /** The dnd-kit ids of `items`, in order (stable identity per projection). */
  sortableIds: string[];
}

/** Group a column's items by their (parentSurface, anchorBlock) so each sibling set is a sortable context. */
function groupColumn(column: HiermarkCanvasColumn): ColumnGroup[] {
  const groups = new Map<string, HiermarkCanvasItem[]>();
  for (const item of column.items) {
    const key = item.incomingEdge
      ? `${item.incomingEdge.fromSurfaceId}::${item.incomingEdge.fromBlockId}`
      : `__root__::${item.surface.id}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(item);
  }
  return [...groups.entries()].map(([key, items]) => ({
    key,
    items,
    sortableIds: items.map((i) => i.incomingEdge?.id ?? i.surface.id),
  }));
}

/** A sibling order shown ahead of the host's props (see `optimistic` below). */
interface OptimisticOrder {
  seq: number;
  fromSurfaceId: HiermarkSurfaceId;
  fromBlockId: string;
  /** Edge ids of the whole sibling group, in the order to display. */
  order: string[];
  /** The `branchEdges` array current when the host handler resolved. */
  settledEdges?: readonly unknown[];
}

/** Re-sequence one sibling group's items inside its column, in place of the
 * slots the group already occupies. Returns the input when nothing applies. */
function applyOptimisticOrder(
  columns: HiermarkCanvasColumn[],
  optimistic: OptimisticOrder | null,
): HiermarkCanvasColumn[] {
  if (!optimistic) return columns;
  const rank = new Map(optimistic.order.map((id, i) => [id, i]));
  const inGroup = (item: HiermarkCanvasItem) =>
    item.incomingEdge?.fromSurfaceId === optimistic.fromSurfaceId &&
    item.incomingEdge.fromBlockId === optimistic.fromBlockId &&
    rank.has(item.incomingEdge.id);
  return columns.map((column) => {
    const slots: number[] = [];
    column.items.forEach((item, i) => {
      if (inGroup(item)) slots.push(i);
    });
    if (slots.length < 2) return column;
    const sorted = slots
      .map((i) => column.items[i]!)
      .sort((a, b) => rank.get(a.incomingEdge!.id)! - rank.get(b.incomingEdge!.id)!);
    if (sorted.every((item, n) => item === column.items[slots[n]!])) return column;
    const items = [...column.items];
    slots.forEach((slot, n) => {
      items[slot] = sorted[n]!;
    });
    return { ...column, items };
  });
}

/**
 * Renders a 2D canvas of editable surfaces linked by branch edges. The active
 * surface mounts a full {@link HiermarkEditor}; others render compact previews.
 * Same-anchor siblings can be reordered with dnd-kit; branch/add-sibling/delete
 * flow through the host handlers.
 */
export function HiermarkCanvas<SurfaceMeta = unknown, EdgeMeta = unknown>(
  props: HiermarkCanvasProps<SurfaceMeta, EdgeMeta>,
) {
  const canvas = useHiermarkCanvas(props);
  const helpId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  // Keyed on the path's CONTENT: the active path object is rebuilt on every
  // block change, and a new Set here would hand every surface with children a
  // new `branchChildren` object (re-rendering it and rebuilding its gutter).
  const activeSurfaceKey = canvas.activePath.surfaceIds.join("\0");
  const activeSurfaceSet = useMemo(() => new Set(activeSurfaceKey.split("\0")), [activeSurfaceKey]);
  const childrenBySurface = useMemo(
    () => buildChildrenBySurface(props as HiermarkCanvasProps, activeSurfaceSet),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the inputs the builder reads
    [props.branchEdges, props.surfaces, activeSurfaceSet],
  );
  const layout = useMemo(() => resolveLayout(props.layout), [props.layout]);
  const behavior = useMemo(() => resolveBehavior(props.behavior), [props.behavior]);

  // Latest props/behavior for callbacks that must not change identity.
  const liveProps = useRef({ props, behavior });
  liveProps.current = { props, behavior };

  // One save controller per canvas (see saveController.ts). Everything it
  // needs from the host is read at call time through `liveProps`.
  const savesRef = useRef<SaveController | null>(null);
  if (!savesRef.current) {
    savesRef.current = new SaveController({
      getSave: () => liveProps.current.props.handlers.saveSurface,
      getConfig: () => ({
        debounceMs: liveProps.current.behavior.saveDebounceMs,
        retryDelayMs: liveProps.current.behavior.saveRetryDelayMs,
        retryMaxDelayMs: liveProps.current.behavior.saveRetryMaxDelayMs,
        saveRemoteChanges: liveProps.current.behavior.saveRemoteChanges,
      }),
      surfaceExists: (id) => !!liveProps.current.props.surfaces[id],
      onStateChange: (event) => liveProps.current.props.onSaveStateChange?.(event),
      onError: (surfaceId, error) =>
        liveProps.current.props.onOperationError?.({ type: "save-surface", surfaceId, error }),
    });
  }
  const saves = savesRef.current;
  useEffect(() => {
    saves.resume();
    return () => saves.dispose();
  }, [saves]);

  // Deleting a surface holds its (and its subtree's) saves while the host
  // works: a write racing the delete is wasted at best. They are dropped when
  // the delete succeeds and resumed if it fails.
  const removeSurfaceAction = canvas.actions.removeSurface;
  const removeSurface = useCallback(
    (surfaceId: HiermarkSurfaceId) => {
      const { childEdgesBySurface } = buildIndices(liveProps.current.props.branchEdges);
      const ids = [surfaceId, ...collectDescendants(surfaceId, childEdgesBySurface)];
      saves.suspend(ids);
      void removeSurfaceAction(surfaceId).then((deleted) => {
        if (deleted) saves.discard(ids);
        else saves.unsuspend(ids);
      });
    },
    [saves, removeSurfaceAction],
  );

  // Optimistic sibling order. A reorder is applied to what is RENDERED the
  // moment the card is dropped and held until the host's props show it (or the
  // operation fails) — otherwise the card snaps back to its old slot for the
  // whole request + refetch and then jumps again.
  const [optimistic, setOptimistic] = useState<OptimisticOrder | null>(null);
  const optimisticSeq = useRef(0);
  useEffect(() => {
    if (!optimistic) return;
    const current = siblingEdgeOrder(
      props.branchEdges,
      optimistic.fromSurfaceId,
      optimistic.fromBlockId,
    );
    const sameSet =
      current.length === optimistic.order.length &&
      optimistic.order.every((id) => current.includes(id));
    const caughtUp = sameSet && current.every((id, i) => id === optimistic.order[i]);
    // Drop it when the props agree, when the sibling set changed under it, or
    // when the host has answered and then handed over new edges (whatever they
    // say is now the truth).
    if (
      caughtUp ||
      !sameSet ||
      (optimistic.settledEdges && optimistic.settledEdges !== props.branchEdges)
    ) {
      setOptimistic(null);
    }
  }, [optimistic, props.branchEdges]);
  const columns = useMemo(
    () => applyOptimisticOrder(canvas.columns as HiermarkCanvasColumn[], optimistic),
    [canvas.columns, optimistic],
  );

  // Hover target for connector "hover" mode, tracked via delegation on the root
  // so it costs nothing in the other modes.
  const [hovered, setHovered] = useState<HiermarkHoverTarget | null>(null);
  // True while a surface is being dragged (fades connectors — see root class).
  const [dragging, setDragging] = useState(false);
  const onPointerOver = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (layout.showConnectors !== "hover") return;
    const target = event.target as HTMLElement;
    const surfaceEl = target.closest<HTMLElement>("[data-surface-id]");
    if (!surfaceEl) return;
    const surfaceId = surfaceEl.getAttribute("data-surface-id")!;
    const blockId =
      target.closest<HTMLElement>("[data-block-id]")?.getAttribute("data-block-id") ?? null;
    setHovered((prev) =>
      prev && prev.surfaceId === surfaceId && prev.blockId === blockId
        ? prev
        : { surfaceId, blockId },
    );
  };
  // Drop a stale hover target if its surface leaves the projection (collapsed,
  // hidden, or deleted) while the pointer is still inside the canvas — otherwise
  // `hover` connectors would keep referencing a gone surface.
  useEffect(() => {
    if (!hovered) return;
    const present = columns.some((c) => c.items.some((i) => i.surface.id === hovered.surfaceId));
    if (!present) setHovered(null);
  }, [columns, hovered]);

  // A compact signature of the projected layout — connectors re-measure whenever
  // columns reshape, the active path moves, or edges change.
  // Geometry key: changes only when the set/position of DOM anchors changes
  // (columns, display modes, which surfaces connect). Drives the connector
  // ResizeObserver re-subscription — NOT the active path, so moving the cursor
  // doesn't re-observe every anchor.
  const geometryKey = useMemo(
    () =>
      columns
        .map((c) => c.items.map((i) => `${i.surface.id}:${i.displayMode}`).join(","))
        .join("|") +
      `#${props.branchEdges.map((e) => `${e.id}:${e.fromSurfaceId}>${e.toSurfaceId}`).join(",")}`,
    [columns, props.branchEdges],
  );
  // Full reshape key: geometry + the active SURFACE (which changes which edges
  // show and their state coloring) — drives the connector re-measure. The
  // active block is not part of it: a caret move re-measures only when it
  // changes the set of visible edges (the overlay tracks that itself), instead
  // of re-querying every block element in the canvas on each move.
  const reshapeKey = useMemo(
    () => `${geometryKey}#${canvas.activeSurfaceId}`,
    [geometryKey, canvas.activeSurfaceId],
  );

  // What a screen reader hears during a keyboard reorder: the surfaces' titles
  // and positions, not dnd-kit's default "Draggable item <edge id>…".
  const announcements = useMemo<Announcements>(() => {
    type Item = { id: string | number; data: { current?: unknown } };
    const title = (item: Item) => {
      const { surfaces, branchEdges } = liveProps.current.props;
      const edge = branchEdges.find((e) => e.id === item.id);
      return surfaces[edge?.toSurfaceId ?? String(item.id)]?.title ?? "Untitled surface";
    };
    const slot = (item: Item) =>
      (
        item.data.current as
          | { sortable?: { index: number; items: unknown[]; containerId: unknown } }
          | undefined
      )?.sortable;
    const position = (item: Item) => {
      const s = slot(item);
      return s ? `position ${s.index + 1} of ${s.items.length}` : "";
    };
    const back = (active: Item) => `${title(active)} was put back.`;
    const pickedUp = (active: Item) => `Picked up ${title(active)}, ${position(active)}.`;
    return {
      onDragStart: ({ active }) => pickedUp(active),
      onDragOver: ({ active, over }) =>
        // (dnd-kit reports "over itself" right after the pick-up.)
        !over || slot(over)?.containerId !== slot(active)?.containerId
          ? `${title(active)} cannot be dropped here.`
          : over.id === active.id
            ? pickedUp(active)
            : `${title(active)} is at ${position(over)}.`,
      onDragEnd: ({ active, over }) => {
        const from = slot(active);
        const to = over ? slot(over) : undefined;
        if (!over || !from || !to || over.id === active.id || from.containerId !== to.containerId) {
          return back(active);
        }
        return `Moved ${title(active)} ${from.index < to.index ? "after" : "before"} ${title(over)}, ${position(over)}.`;
      },
      onDragCancel: ({ active }) => `Reordering cancelled. ${back(active)}`,
    };
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, POINTER_SENSOR_OPTIONS),
    useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS),
  );

  // Canvas-level undo/redo for sibling reorders — the one topology op that's
  // losslessly reversible through the existing handler (re-apply the prior
  // order), with no host "restore" capability required. Branch-create / delete
  // undo would need a host re-create seam, so they're out of scope here.
  type ReorderHistory = { fromSurfaceId: HiermarkSurfaceId; fromBlockId: string; order: string[] };
  const undoStack = useRef<ReorderHistory[]>([]);
  const redoStack = useRef<ReorderHistory[]>([]);

  // Run a reorder: show it at once (optimistic), ask the host, and resolve
  // with whether it committed.
  const runReorder = (
    fromSurfaceId: HiermarkSurfaceId,
    fromBlockId: string,
    order: string[],
  ): Promise<boolean> => {
    const seq = ++optimisticSeq.current;
    setOptimistic({ seq, fromSurfaceId, fromBlockId, order });
    return canvas.actions.reorderSiblings(fromSurfaceId, fromBlockId, order).then((ok) => {
      if (!ok) {
        // Rejected (or timed out): fall back to what the props say.
        setOptimistic((prev) => (prev?.seq === seq ? null : prev));
        return false;
      }
      // Committed. Keep showing the order until the props catch up (a host
      // may apply the result a render after its handler resolves); if they
      // never do, stop claiming an order the host does not hold.
      setOptimistic((prev) =>
        prev?.seq === seq ? { ...prev, settledEdges: liveProps.current.props.branchEdges } : prev,
      );
      setTimeout(() => setOptimistic((prev) => (prev?.seq === seq ? null : prev)), 1000);
      return true;
    });
  };
  /** The order a sibling group is currently DISPLAYED in. */
  const displayedOrder = (fromSurfaceId: HiermarkSurfaceId, fromBlockId: string): string[] => {
    const current = siblingEdgeOrder(props.branchEdges, fromSurfaceId, fromBlockId);
    if (
      optimistic &&
      optimistic.fromSurfaceId === fromSurfaceId &&
      optimistic.fromBlockId === fromBlockId &&
      isPermutation(optimistic.order, current)
    ) {
      return optimistic.order;
    }
    return current;
  };

  const applyHistory = (from: "undo" | "redo") => {
    const src = from === "undo" ? undoStack : redoStack;
    const dst = from === "undo" ? redoStack : undoStack;
    // An entry is only replayable while it is an exact permutation of its
    // sibling group: after a sibling was added or removed, replaying it would
    // send the host a partial (or dangling) list. Such entries are dropped.
    let entry = src.current.pop();
    while (
      entry &&
      !isPermutation(
        entry.order,
        siblingEdgeOrder(props.branchEdges, entry.fromSurfaceId, entry.fromBlockId),
      )
    ) {
      entry = src.current.pop();
    }
    if (!entry) return false;
    const replay = entry;
    const inverse: ReorderHistory = {
      fromSurfaceId: replay.fromSurfaceId,
      fromBlockId: replay.fromBlockId,
      order: displayedOrder(replay.fromSurfaceId, replay.fromBlockId),
    };
    // Commit the stack bookkeeping only when the host handler succeeds — a
    // rejected reorder must leave both stacks exactly as they were (the entry
    // goes back, no inverse is recorded), so undo/redo can't desynchronize
    // from the actual topology.
    void runReorder(replay.fromSurfaceId, replay.fromBlockId, replay.order).then((ok) => {
      if (ok) dst.current.push(inverse);
      else src.current.push(replay);
    });
    return true;
  };

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const edges = props.branchEdges;
    const activeEdge = edges.find((e) => e.id === active.id);
    const overEdge = edges.find((e) => e.id === over.id);
    if (!activeEdge || !overEdge) return;
    // Same-anchor only (spec §8.3).
    if (
      activeEdge.fromSurfaceId !== overEdge.fromSurfaceId ||
      activeEdge.fromBlockId !== overEdge.fromBlockId
    ) {
      return;
    }
    // Start from what the user SEES (an earlier reorder may still be pending).
    const group = displayedOrder(activeEdge.fromSurfaceId, activeEdge.fromBlockId);
    const from = group.indexOf(String(active.id));
    const to = group.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const ordered = arrayMove(group, from, to);
    void runReorder(activeEdge.fromSurfaceId, activeEdge.fromBlockId, ordered).then((ok) => {
      // Record undo only for a reorder that actually committed; a fresh user
      // action invalidates redo.
      if (!ok) return;
      undoStack.current.push({
        fromSurfaceId: activeEdge.fromSurfaceId,
        fromBlockId: activeEdge.fromBlockId,
        order: group,
      });
      redoStack.current = [];
    });
  };

  // Find a surface card by id without interpolating the id into a selector
  // (surface ids may contain CSS-special characters that would throw).
  const surfaceEl = useCallback((surfaceId: HiermarkSurfaceId): HTMLElement | undefined => {
    const root = rootRef.current;
    if (!root) return undefined;
    return [...root.querySelectorAll<HTMLElement>("[data-surface-id]")].find(
      (e) => e.getAttribute("data-surface-id") === surfaceId,
    );
  }, []);

  const scrollSurfaceIntoView = useCallback(
    (surfaceId: HiermarkSurfaceId) => {
      // Bring the activated surface to the START (left) of the canvas, so its
      // subtree to the right comes into view — clicking an editor pulls it to the
      // window start rather than leaving it mid-scroll.
      surfaceEl(surfaceId)?.scrollIntoView({
        behavior: scrollBehavior(),
        inline: "start",
        block: "nearest",
      });
    },
    [surfaceEl],
  );

  // "Descend into depth": bring a surface's child surfaces into view in the next
  // column (the first child by order). With columnScroll the child group rises
  // to the top of its column; otherwise it's nudged into view minimally.
  const columnScroll = layout.columnScroll;
  const revealChildren = useCallback(
    (surfaceId: HiermarkSurfaceId) => {
      const first = props.branchEdges
        .filter((e) => e.fromSurfaceId === surfaceId)
        .sort((a, b) => a.order - b.order)[0];
      if (!first) return;
      surfaceEl(first.toSurfaceId)?.scrollIntoView({
        behavior: scrollBehavior(),
        block: columnScroll ? "start" : "nearest",
        inline: "nearest",
      });
    },
    [props.branchEdges, surfaceEl, columnScroll],
  );

  // Live snapshots / edges read via refs so the reveal below can walk the block
  // tree and the edges without re-running when either changes identity — a host
  // that refetches after every save hands the canvas a new `branchEdges` array,
  // and re-running the scroll for that yanked the view away from the caret.
  const snapshotsRef = useRef(canvas.snapshotsBySurfaceId);
  snapshotsRef.current = canvas.snapshotsBySurfaceId;
  const edgesRef = useRef(props.branchEdges);
  edgesRef.current = props.branchEdges;

  // Bring an element into view HORIZONTALLY only, by scrolling the canvas root
  // (its own horizontal scroller). Never touches a vertical scroll position:
  // `scrollIntoView` scrolls every scrollable ancestor on both axes, which is
  // what moved the text under the caret.
  // `lead` (the surface's parent) is kept in view with it when both fit: the
  // pair is then what is aligned to the start, not the surface alone.
  const scrollRootHorizontally = useCallback(
    (el: HTMLElement, align: "start" | "nearest", lead?: HTMLElement) => {
      const root = rootRef.current;
      if (!root) return;
      const rootRect = root.getBoundingClientRect();
      let rect: { left: number; right: number; width: number } = el.getBoundingClientRect();
      const style = typeof getComputedStyle === "function" ? getComputedStyle(root) : null;
      const padLeft = style ? parseFloat(style.paddingLeft) || 0 : 0;
      const padRight = style ? parseFloat(style.paddingRight) || 0 : 0;
      const viewLeft = rootRect.left + padLeft;
      const viewRight = rootRect.left + root.clientWidth - padRight;
      const leadLeft = lead?.getBoundingClientRect().left;
      if (
        leadLeft !== undefined &&
        leadLeft < rect.left &&
        rect.right - leadLeft <= viewRight - viewLeft
      ) {
        rect = { left: leadLeft, right: rect.right, width: rect.right - leadLeft };
      }
      let delta = 0;
      if (align === "start") delta = rect.left - viewLeft;
      else if (rect.left < viewLeft || rect.width > viewRight - viewLeft)
        delta = rect.left - viewLeft;
      else if (rect.right > viewRight) delta = rect.right - viewRight;
      if (Math.abs(delta) < 1) return;
      const left = root.scrollLeft + delta;
      if (typeof root.scrollTo === "function") {
        root.scrollTo({ left, behavior: scrollBehavior() });
      } else root.scrollLeft = left;
    },
    [],
  );

  // Reveal the branch anchored at the *selected block* — or, if that block has no
  // branch of its own, the nearest ancestor block in its document that does (so
  // selecting a paragraph under a branched heading brings that heading's child
  // surface into view). A block with no branch in its ancestry reveals nothing:
  // there is deliberately no "first child of the surface" fallback.
  //
  // The reveal never scrolls the shared vertical axis. With `columnScroll` the
  // child's own column scrolls to it; otherwise only the horizontal position of
  // the canvas changes.
  const revealBranchFromBlock = useCallback(
    (surfaceId: HiermarkSurfaceId, blockId: HiermarkBlockId) => {
      const fromEdges = edgesRef.current.filter((e) => e.fromSurfaceId === surfaceId);
      if (!fromEdges.length) return;
      const snap = snapshotsRef.current[surfaceId];
      let bid: string | null = blockId;
      let target: (typeof fromEdges)[number] | undefined;
      const seen = new Set<string>();
      while (bid && !seen.has(bid)) {
        seen.add(bid);
        const current: string = bid;
        target = fromEdges
          .filter((e) => e.fromBlockId === current)
          .sort((a, b) => a.order - b.order)[0];
        if (target) break;
        bid = snap?.blocks[current]?.parentId ?? null;
      }
      if (!target) return;
      const el = surfaceEl(target.toSurfaceId);
      if (!el) return;
      if (columnScroll) {
        const column = el.closest<HTMLElement>(".hiermark-column");
        if (column) {
          const top =
            column.scrollTop + el.getBoundingClientRect().top - column.getBoundingClientRect().top;
          if (typeof column.scrollTo === "function") {
            column.scrollTo({ top, behavior: scrollBehavior() });
          } else column.scrollTop = top;
        }
      }
      scrollRootHorizontally(el, "nearest");
    },
    [surfaceEl, columnScroll, scrollRootHorizontally],
  );

  // Auto-scroll on activation. What runs depends on WHAT changed, tracked in a
  // ref — not on the identity of the callbacks or of `branchEdges`:
  //  - the active SURFACE changed: bring it to the start (left) of the canvas.
  //    A surface that is already on screen vertically only moves horizontally
  //    (the user usually just clicked into it); one that is entirely off screen
  //    is scrolled into view on both axes.
  //  - the active BLOCK changed: reveal that block's branch (see above). The
  //    vertical position of the surface being edited is never touched.
  // A surface activated before it is rendered (a just-created branch whose
  // props have not landed) is retried once it appears, via `activeRendered`.
  /** Stops the post-activation re-alignment (see the effect below). */
  const settleRef = useRef<(() => void) | null>(null);
  useEffect(() => () => settleRef.current?.(), []);
  const livePath = useRef(canvas.activePath.surfaceIds);
  livePath.current = canvas.activePath.surfaceIds;
  const revealedRef = useRef<{ surfaceId: HiermarkSurfaceId | null; blockId: string | null }>({
    surfaceId: null,
    blockId: null,
  });
  const activeRendered = columns.some((c) =>
    c.items.some((i) => i.surface.id === canvas.activeSurfaceId),
  );
  useEffect(() => {
    if (!layout.autoScroll || !activeRendered) return;
    const prev = revealedRef.current;
    const surfaceId = canvas.activeSurfaceId;
    const blockId = canvas.activeBlockId ?? null;
    const surfaceChanged = prev.surfaceId !== surfaceId;
    const blockChanged = surfaceChanged || prev.blockId !== blockId;
    if (!blockChanged) return;
    revealedRef.current = { surfaceId, blockId };
    if (surfaceChanged) {
      const el = surfaceEl(surfaceId);
      const parentEl = () => {
        const parentId = livePath.current.at(-2);
        return parentId ? surfaceEl(parentId) : undefined;
      };
      if (el) {
        const rect = el.getBoundingClientRect();
        const rootRect = rootRef.current?.getBoundingClientRect();
        const viewTop = Math.max(rootRect?.top ?? 0, 0);
        const viewBottom = Math.min(
          rootRect?.bottom ?? Number.POSITIVE_INFINITY,
          typeof window !== "undefined" ? window.innerHeight : Number.POSITIVE_INFINITY,
        );
        const onScreen = rect.bottom > viewTop && rect.top < viewBottom;
        settleRef.current?.();
        if (onScreen) {
          const align = () => scrollRootHorizontally(el, "start", parentEl());
          align();
          // The scroll target is clamped to the layout of THIS moment, but the
          // layout is still moving: the surface widens when its editor mounts
          // and its parent narrows to a card. Aligning once left a new branch
          // mostly off-screen on a narrow canvas. Re-align while the two
          // surfaces settle, and stop as soon as the user scrolls or a second
          // has passed.
          const root = rootRef.current;
          if (root && typeof ResizeObserver !== "undefined") {
            const observer = new ResizeObserver(align);
            observer.observe(el);
            const parent = parentEl();
            if (parent) observer.observe(parent);
            const events = ["wheel", "touchstart", "pointerdown"] as const;
            const stop = () => {
              observer.disconnect();
              clearTimeout(timer);
              for (const type of events) root.removeEventListener(type, stop);
              settleRef.current = null;
            };
            const timer = setTimeout(stop, 1000);
            for (const type of events) root.addEventListener(type, stop, { passive: true });
            settleRef.current = stop;
          }
        } else scrollSurfaceIntoView(surfaceId);
      }
    }
    if (blockId) revealBranchFromBlock(surfaceId, blockId);
  }, [
    canvas.activeSurfaceId,
    canvas.activeBlockId,
    activeRendered,
    layout.autoScroll,
    surfaceEl,
    scrollSurfaceIntoView,
    scrollRootHorizontally,
    revealBranchFromBlock,
  ]);

  // Live editor handles by surface, so the canvas can hand focus INTO an
  // editor (a specific block, or just the caret). Activating a card may mount
  // its editor asynchronously — a focus requested before the editor exists
  // parks here and lands on registration.
  const editorHandlesRef = useRef(new Map<HiermarkSurfaceId, HiermarkEditorHandle>());
  const pendingFocusRef = useRef<{
    surfaceId: HiermarkSurfaceId;
    blockId: HiermarkBlockId | null;
  } | null>(null);
  const focusHandle = useCallback(
    (handle: HiermarkEditorHandle, blockId: HiermarkBlockId | null) => {
      if (blockId) {
        handle.focusBlock(blockId, { scroll: true });
        return;
      }
      const ed = handle.getUnsafeTiptapEditor() as {
        commands?: { focus?: () => void };
      } | null;
      ed?.commands?.focus?.();
    },
    [],
  );
  const focusEditor = useCallback(
    (surfaceId: HiermarkSurfaceId, blockId: HiermarkBlockId | null) => {
      const handle = editorHandlesRef.current.get(surfaceId);
      if (handle) {
        pendingFocusRef.current = null;
        focusHandle(handle, blockId);
      } else pendingFocusRef.current = { surfaceId, blockId };
    },
    [focusHandle],
  );
  // A parked focus request is a promise to move focus "when that editor
  // mounts" — it must not outlive the user's intent. It expires when:
  //  - focus moves anywhere else in the meantime (the user clicked a title
  //    input while the editor was still connecting; a host focused its own
  //    control), or
  //  - a different surface becomes active.
  // Otherwise a late-mounting editor yanked focus out of whatever the user was
  // typing into.
  useEffect(() => {
    const doc = rootRef.current?.ownerDocument;
    if (!doc) return;
    const onFocusIn = () => {
      pendingFocusRef.current = null;
    };
    doc.addEventListener("focusin", onFocusIn);
    return () => doc.removeEventListener("focusin", onFocusIn);
  }, []);
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (pending && pending.surfaceId !== canvas.activeSurfaceId) pendingFocusRef.current = null;
  }, [canvas.activeSurfaceId]);

  // After a create action activates a new surface, put the caret in it (parked
  // until its editor mounts) so the user can type straight away — unless the
  // host opted out or has already put focus in a control of its own.
  const focusCreatedRef = useRef(behavior.focusCreatedSurface);
  focusCreatedRef.current = behavior.focusCreatedSurface;
  const createAndFocus = useCallback(
    (sourceSurfaceId: HiermarkSurfaceId, created: Promise<HiermarkSurfaceId | null>) => {
      void created.then((surfaceId) => {
        if (!surfaceId || focusCreatedRef.current !== "editor") return;
        const doc = rootRef.current?.ownerDocument;
        const focused = doc?.activeElement as HTMLElement | null | undefined;
        if (
          focused &&
          focused !== doc?.body &&
          focused.matches?.(
            "input, textarea, select, [contenteditable]:not([contenteditable='false'])",
          ) &&
          !surfaceEl(sourceSurfaceId)?.contains(focused)
        ) {
          return; // the host (or the user) already put focus somewhere deliberate
        }
        focusEditor(surfaceId, null);
      });
    },
    [focusEditor, surfaceEl],
  );
  const registerHandle = useCallback(
    (surfaceId: HiermarkSurfaceId, handle: HiermarkEditorHandle | null) => {
      if (handle) {
        editorHandlesRef.current.set(surfaceId, handle);
        const pending = pendingFocusRef.current;
        if (pending && pending.surfaceId === surfaceId) {
          pendingFocusRef.current = null;
          focusHandle(handle, pending.blockId);
        }
      } else {
        editorHandlesRef.current.delete(surfaceId);
      }
    },
    [focusHandle],
  );

  // Publish the imperative canvas handle once (live data via a ref).
  const liveRef = useRef({ canvas, scrollSurfaceIntoView, revealChildren });
  liveRef.current = { canvas, scrollSurfaceIntoView, revealChildren };
  const handlePublished = useRef(false);
  const onReady = props.onReady;
  useEffect(() => {
    if (handlePublished.current || !onReady) return;
    handlePublished.current = true;
    onReady({
      focusSurface: (id) => {
        liveRef.current.canvas.actions.activate(id, null);
        liveRef.current.scrollSurfaceIntoView(id);
      },
      focusBlock: (id, blockId) => {
        liveRef.current.canvas.actions.activate(id, blockId);
        liveRef.current.scrollSurfaceIntoView(id);
        focusEditor(id, blockId);
      },
      scrollSurfaceIntoView: (id) => liveRef.current.scrollSurfaceIntoView(id),
      revealChildren: (id) => liveRef.current.revealChildren(id),
      getActivePath: () => liveRef.current.canvas.activePath,
      getColumns: () => liveRef.current.canvas.columns,
      // Surface the per-surface editor handle the canvas already tracks (used
      // internally for focusBlock). Null when that surface isn't mounted.
      getSurfaceEditor: (id) => editorHandlesRef.current.get(id) ?? null,
      flush: (id, options) => saves.flush(id, options),
      isDirty: (id) => saves.isDirty(id),
      getSaveState: (id) => saves.getState(id),
    });
  }, [onReady, focusEditor, saves]);

  // Sibling groups per column, computed once per projection: dnd-kit's
  // SortableContext re-renders every sortable inside it when its `items` array
  // changes identity, so a fresh array per render would defeat the memoized
  // surfaces.
  const groupsByColumn = useMemo(() => new Map(columns.map((c) => [c, groupColumn(c)])), [columns]);
  const slots = props.slots as HiermarkCanvasSlots | undefined;
  const canDelete = behavior.enableSurfaceDeletion && !!props.handlers.deleteSurface;
  const branchPolicy: HiermarkBranchPolicy =
    behavior.enableBranchCreation && props.handlers.createSurfaceFromBlock
      ? behavior.branchPolicy
      : NO_BRANCH;
  const reorderEnabled = behavior.enableSurfaceReorder && !!props.handlers.reorderBranchSiblings;
  const canAddSibling =
    behavior.enableSiblingBranchCreation && !!props.handlers.createSiblingSurface;
  const AddSib = props.slots?.AddSiblingButton ?? DefaultAddSiblingButton;
  const ColumnHeader = props.slots?.ColumnHeader;
  const EmptyColumn = props.slots?.EmptyColumn;
  const EmptyCanvas = props.slots?.EmptyCanvas;
  const hasSurfaces = columns.some((c) => c.items.length > 0);
  const firstDetachedDepth = columns.find((c) => c.detached)?.depth ?? null;
  const pendingCount = canvas.pendingSurfaceIds.size;
  if (!props.surfaces[props.rootSurfaceId]) {
    devWarn(
      "root-missing",
      `rootSurfaceId "${props.rootSurfaceId}" is not in \`surfaces\` — the canvas will render empty.`,
    );
  }
  if (behavior.enableBranchCreation && !props.handlers.createSurfaceFromBlock) {
    devWarn(
      "create-handler-missing",
      "behavior.enableBranchCreation is on but handlers.createSurfaceFromBlock is not set — branch affordances are hidden. Provide the handler, or set enableBranchCreation: false for a read-only canvas.",
    );
  }
  const GroupHeader = layout.showGroupHeaders
    ? (props.slots?.GroupHeader ?? DefaultGroupHeader)
    : undefined;

  // Keyboard navigation across surfaces/columns (spec §9.1). Alt+Arrows move
  // along the path and among same-column siblings.
  const navigate = (dir: "left" | "right" | "up" | "down") => {
    const cols = columns;
    const active = canvas.activeSurfaceId;
    let colIdx = -1;
    let itemIdx = -1;
    cols.forEach((c, ci) =>
      c.items.forEach((it, ii) => {
        if (it.surface.id === active) {
          colIdx = ci;
          itemIdx = ii;
        }
      }),
    );
    if (colIdx < 0) return;
    // Activating also moves DOM focus to the new card — Alt+Arrow
    // navigation used to restyle the canvas while focus stayed put, so the
    // "navigation" was unreachable for keyboard users.
    const activateAndFocus = (id: HiermarkSurfaceId) => {
      canvas.actions.activate(id, null);
      surfaceEl(id)?.focus();
    };
    if (dir === "left") {
      const parent = canvas.activePath.surfaceIds.at(-2);
      if (parent) activateAndFocus(parent);
    } else if (dir === "right") {
      // Descend along the *active block's* first outgoing edge when a block is
      // focused (items in the next column are already in sortOutgoing order, so
      // the first match is that edge's child); otherwise fall back to the first
      // child of the active surface. Avoids jumping to an unrelated sibling group.
      const next = cols[colIdx + 1]?.items ?? [];
      const activeBlock = canvas.activeBlockId;
      const child =
        (activeBlock
          ? next.find((it) => it.parentSurfaceId === active && it.anchorBlockId === activeBlock)
          : undefined) ?? next.find((it) => it.parentSurfaceId === active);
      if (child) activateAndFocus(child.surface.id);
    } else if (dir === "down") {
      const next = cols[colIdx]?.items[itemIdx + 1];
      if (next) activateAndFocus(next.surface.id);
    } else if (dir === "up") {
      const prev = cols[colIdx]?.items[itemIdx - 1];
      if (prev) activateAndFocus(prev.surface.id);
    }
  };

  // Escape leaves an editor: focus moves to the editor's card (Enter goes back
  // in, Alt+Arrow moves on, Tab leaves the canvas). Taken in the CAPTURE phase,
  // before the editor sees the key — ProseMirror binds Escape to "select the
  // parent node", which would leave a whole-block selection behind for the
  // next keystroke to replace. An open editor popover (type-ahead, link, math…)
  // gets its Escape first.
  const onKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (
      event.key !== "Escape" ||
      !behavior.enableKeyboardNavigation ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      !(target.isContentEditable || target.closest("[contenteditable='true']")) ||
      target.ownerDocument.querySelector(EDITOR_POPOVERS)
    ) {
      return;
    }
    const card = target.closest<HTMLElement>(".hiermark-surface");
    if (!card) return;
    event.preventDefault();
    event.stopPropagation();
    card.focus();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!behavior.enableKeyboardNavigation) return;
    // Don't steal keys (Alt+Arrow word-nav, Cmd+Z editor-undo) from a focused
    // editor / input — those own their own undo + navigation.
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select")) return;
    if (target.isContentEditable || target.closest(".hiermark-editor, [contenteditable='true']")) {
      // …except Alt+Arrow, which moves between surfaces from inside an editor
      // too where it is not text movement, and only when the editor did not
      // use the key itself. (Escape, the other way out, is `onKeyDownCapture`.)
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        altArrowsEditText() ||
        !event.altKey ||
        !event.key.startsWith("Arrow")
      ) {
        return;
      }
    }
    // Cmd/Ctrl+Z undo / Cmd/Ctrl+Shift+Z (or Ctrl+Y) redo for sibling reorders,
    // when the focus is on the canvas chrome (not an editor, handled above).
    if (reorderEnabled && (event.metaKey || event.ctrlKey) && !event.altKey) {
      const k = event.key.toLowerCase();
      if (k === "z" && !event.shiftKey) {
        if (applyHistory("undo")) event.preventDefault();
        return;
      }
      if ((k === "z" && event.shiftKey) || k === "y") {
        if (applyHistory("redo")) event.preventDefault();
        return;
      }
    }
    // Enter on a focused card hands focus into that surface's editor —
    // the standard tree "activate/enter" gesture.
    if (event.key === "Enter") {
      const t = event.target as HTMLElement;
      const sid = t.getAttribute?.("data-surface-id");
      if (sid && t.classList.contains("hiermark-surface")) {
        event.preventDefault();
        canvas.actions.activate(sid, null);
        focusEditor(sid, null);
        return;
      }
    }
    if (!event.altKey) return;
    const dir = (
      {
        ArrowLeft: "left",
        ArrowRight: "right",
        ArrowUp: "up",
        ArrowDown: "down",
      } as const
    )[event.key];
    if (dir) {
      event.preventDefault();
      navigate(dir);
      return;
    }
    // Alt+C collapses/expands the active surface (non-destructive, reversible).
    if (event.code === "KeyC" && canvas.activeSurfaceId) {
      event.preventDefault();
      canvas.actions.toggleCollapsed(canvas.activeSurfaceId);
    }
  };

  return (
    <DndContext
      sensors={sensors}
      accessibility={{ announcements, screenReaderInstructions: DND_INSTRUCTIONS }}
      collisionDetection={closestCenter}
      onDragStart={() => setDragging(true)}
      onDragEnd={(e) => {
        setDragging(false);
        onDragEnd(e);
      }}
      onDragCancel={() => setDragging(false)}
    >
      {/* Announce async create/delete/save activity. */}
      <div className="hiermark-sr-only" aria-live="polite" role="status">
        {pendingCount > 0
          ? `${pendingCount} operation${pendingCount > 1 ? "s" : ""} in progress`
          : ""}
      </div>
      {!hasSurfaces &&
        (EmptyCanvas ? (
          <EmptyCanvas rootSurfaceId={props.rootSurfaceId} />
        ) : (
          <div className="hiermark-canvas-empty" role="note">
            No surfaces to show.
          </div>
        ))}
      <div id={helpId} hidden>
        Press Enter on a surface to edit it, and Escape to leave its editor. Alt plus the arrow keys
        move between surfaces.
      </div>
      <div
        ref={rootRef}
        className={[
          "hiermark-canvas",
          `hiermark-appearance-${layout.appearance}`,
          layout.columnScroll ? "hiermark-columns-scroll" : "",
          // While a surface is dragged, connectors can't track it live, so fade
          // them to signal they're momentarily stale (re-snap on drop).
          dragging ? "hiermark-dragging" : "",
          props.className,
        ]
          .filter(Boolean)
          .join(" ")}
        style={
          {
            "--hiermark-column-gap": `${layout.columnGap}px`,
            "--hiermark-surface-gap": `${layout.surfaceGap}px`,
            "--hiermark-column-width": `${layout.columnWidth}px`,
            "--hiermark-expanded-column-width": `${layout.expandedColumnWidth}px`,
            "--hiermark-rail-column-width": `${layout.railColumnWidth}px`,
            "--hiermark-min-surface-height": `${layout.minSurfaceHeight}px`,
            ...(layout.maxSurfaceHeight != null
              ? { "--hiermark-max-surface-height": `${layout.maxSurfaceHeight}px` }
              : {}),
            padding: layout.padding,
          } as CSSProperties
        }
        tabIndex={0}
        // A labelled group of column groups of surface groups (see the card's
        // role above). The empty placeholder is rendered as a sibling above.
        role={hasSurfaces ? "group" : undefined}
        aria-label={hasSurfaces ? "Canvas of linked surfaces" : undefined}
        aria-describedby={hasSurfaces ? helpId : undefined}
        onKeyDown={onKeyDown}
        onKeyDownCapture={onKeyDownCapture}
        onMouseOver={onPointerOver}
        onMouseLeave={() => hovered && setHovered(null)}
      >
        {columns.map((column) => {
          // The active column widens to expandedColumnWidth when activeColumnMode
          // is "expanded" (so the focused level gets more room).
          const isActiveColumn =
            layout.activeColumnMode === "expanded" &&
            column.items.some((i) => i.surface.id === canvas.activeSurfaceId);
          // A column is only as wide as its widest surface needs — so rail/outline
          // columns become a narrow sidebar instead of full-width empty boxes.
          const colMode = column.items.reduce<HiermarkCanvasItem["displayMode"]>(
            (m, i) => (DISPLAY_MODE_RANK[i.displayMode] > DISPLAY_MODE_RANK[m] ? i.displayMode : m),
            "hidden",
          );
          const columnEl = (
            <div
              className={
                "hiermark-column" +
                (isActiveColumn ? " hiermark-column-active" : "") +
                (column.detached ? " hiermark-column-detached" : "")
              }
              key={column.depth}
              data-depth={column.depth}
              data-col-mode={colMode}
              {...(column.detached ? { "data-detached": "true" } : {})}
              role="group"
              aria-label={
                column.detached
                  ? "Detached surfaces (not linked to root)"
                  : `Column ${column.depth + 1}`
              }
            >
              {ColumnHeader && <ColumnHeader depth={column.depth} count={column.items.length} />}
              {column.items.length === 0 && EmptyColumn ? (
                <EmptyColumn depth={column.depth} />
              ) : (
                (groupsByColumn.get(column) ?? []).map((group) => {
                  const sortable = reorderEnabled && group.items.length > 1;
                  const anchor = group.items[0]?.incomingEdge;
                  // A rail of insert points renders only for real sibling groups
                  // (anchored to a parent block) when sibling creation is enabled.
                  const showInserters = canAddSibling && !!anchor;
                  const inserter = (
                    afterEdgeId: string | undefined,
                    insertOrder: number,
                    isAppend: boolean,
                    // Visual gap index — used for the React key, because raw
                    // edge orders can repeat (duplicate sibling orders) and a
                    // duplicate key would drop an inserter.
                    gapIndex: number,
                  ) => (
                    <AddSib
                      key={`add-${group.key}-${gapIndex}`}
                      fromSurfaceId={anchor!.fromSurfaceId}
                      fromBlockId={anchor!.fromBlockId}
                      {...(afterEdgeId ? { afterEdgeId } : {})}
                      insertOrder={insertOrder}
                      siblingCount={group.items.length}
                      isAppend={isAppend}
                      onAddSibling={() =>
                        createAndFocus(
                          anchor!.fromSurfaceId,
                          canvas.actions.addSibling(anchor!.fromSurfaceId, anchor!.fromBlockId, {
                            insertOrder,
                            ...(afterEdgeId ? { afterEdgeId } : {}),
                          }),
                        )
                      }
                    />
                  );
                  return (
                    <SortableContext
                      key={group.key}
                      items={group.sortableIds}
                      strategy={verticalListSortingStrategy}
                    >
                      {GroupHeader && anchor && (
                        <GroupHeader
                          parentSurfaceId={anchor.fromSurfaceId}
                          {...(props.surfaces[anchor.fromSurfaceId]
                            ? { parentSurface: props.surfaces[anchor.fromSurfaceId]! }
                            : {})}
                          anchorBlockId={anchor.fromBlockId}
                          {...(canvas.snapshotsBySurfaceId[anchor.fromSurfaceId]?.blocks[
                            anchor.fromBlockId
                          ]?.textPreview
                            ? {
                                anchorPreview:
                                  canvas.snapshotsBySurfaceId[anchor.fromSurfaceId]!.blocks[
                                    anchor.fromBlockId
                                  ]!.textPreview,
                              }
                            : {})}
                          count={group.items.length}
                          onActivateParent={() =>
                            canvas.actions.activate(anchor.fromSurfaceId, anchor.fromBlockId)
                          }
                        />
                      )}
                      {showInserters && inserter(undefined, 0, false, 0)}
                      {group.items.map((item, i) => (
                        <Fragment key={item.surface.id}>
                          <SurfaceItem
                            item={item as HiermarkCanvasItem}
                            actions={canvas.actions}
                            collapsed={canvas.collapsedSurfaceIds.has(item.surface.id)}
                            pending={canvas.pendingSurfaceIds.has(item.surface.id)}
                            activeBlockId={
                              item.surface.id === canvas.activeSurfaceId
                                ? canvas.activeBlockId
                                : null
                            }
                            snapshot={
                              item.displayMode === "expanded"
                                ? undefined
                                : canvas.snapshotsBySurfaceId[item.surface.id]
                            }
                            Frame={slots?.SurfaceFrame}
                            HeaderSlot={slots?.SurfaceHeader}
                            PreviewSlot={slots?.SurfacePreview}
                            BodySlot={slots?.SurfaceBody}
                            canDelete={canDelete}
                            canAddSibling={canAddSibling}
                            branchPolicy={branchPolicy}
                            editorDefaults={props.editorDefaults}
                            editorProps={props.editorProps as HiermarkCanvasProps["editorProps"]}
                            annotationRegistry={props.annotationRegistry}
                            annotationContext={props.annotationContext}
                            registerHandle={registerHandle}
                            saves={saves}
                            removeSurface={removeSurface}
                            branchChildren={childrenBySurface.get(item.surface.id) ?? NO_CHILDREN}
                            focusEditor={focusEditor}
                            createAndFocus={createAndFocus}
                            sortable={sortable}
                            depth={column.depth}
                            posinset={
                              column.items.findIndex((it) => it.surface.id === item.surface.id) + 1
                            }
                            setsize={column.items.length}
                          />
                          {showInserters &&
                            inserter(
                              item.incomingEdge!.id,
                              item.incomingEdge!.order + 1,
                              i === group.items.length - 1,
                              i + 1,
                            )}
                        </Fragment>
                      ))}
                    </SortableContext>
                  );
                })
              )}
            </div>
          );
          // Mark the boundary between the reachable tree and detached orphans.
          if (column.detached && column.depth === firstDetachedDepth) {
            return (
              <Fragment key={`detached-${column.depth}`}>
                <div className="hiermark-detached-divider" aria-hidden="true">
                  <span>Not linked to root</span>
                </div>
                {columnEl}
              </Fragment>
            );
          }
          return columnEl;
        })}
        {/* Purely decorative cross-column lines — hide from the a11y tree. */}
        <div aria-hidden="true" style={{ display: "contents" }}>
          <HiermarkConnectorsOverlay
            rootRef={rootRef}
            edges={props.branchEdges}
            activePath={canvas.activePath}
            layout={layout}
            hovered={hovered}
            reshapeKey={reshapeKey}
            geometryKey={geometryKey}
            slots={props.slots}
          />
        </div>
      </div>
    </DndContext>
  );
}
