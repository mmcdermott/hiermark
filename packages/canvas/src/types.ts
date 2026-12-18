import type {
  HiermarkAnnotationRegistry,
  HiermarkBlockId,
  HiermarkBlockSnapshot,
  HiermarkBranchEdgeId,
  HiermarkBranchPolicy,
  HiermarkBranchRequestEvent,
  HiermarkEditorContent,
  HiermarkEditorHandle,
  HiermarkEditorProps,
  HiermarkEditorSavePayload,
  HiermarkSurfaceId,
  HiermarkSurfaceSnapshot,
} from "@hiermark/editor";
import type { ComponentType, ReactNode } from "react";

export type {
  HiermarkSurfaceId,
  HiermarkBlockId,
  HiermarkBranchEdgeId,
  HiermarkSurfaceSnapshot,
  HiermarkBlockSnapshot,
  HiermarkBranchPolicy,
  HiermarkEditorContent,
  HiermarkEditorSavePayload,
  // Re-exported so the canvas public surface is self-contained: both are
  // referenced by canvas props (`editorDefaults` derives from HiermarkEditorProps,
  // `annotationRegistry` is a HiermarkAnnotationRegistry) — a consumer shouldn't
  // need a direct @hiermark/editor import to name them.
  HiermarkEditorProps,
  HiermarkAnnotationRegistry,
  // Surfaced by canvasHandle.getSurfaceEditor(), so the canvas API is self-contained.
  HiermarkEditorHandle,
};

// ---------------------------------------------------------------------------
// Surface + edge model (spec §2.1, §2.3)
// ---------------------------------------------------------------------------

/** An editable block tree displayed on the canvas. */
export interface HiermarkSurface<Meta = unknown> {
  id: HiermarkSurfaceId;
  rootBlockId: HiermarkBlockId;
  title?: string;
  meta?: Meta;
  content: HiermarkEditorContent;
  readonly?: boolean;
}

/** Connects a source block in one surface to a target surface (one column right). */
export interface HiermarkBranchEdge<Meta = unknown> {
  id: HiermarkBranchEdgeId;
  fromSurfaceId: HiermarkSurfaceId;
  fromBlockId: HiermarkBlockId;
  toSurfaceId: HiermarkSurfaceId;
  /** Sibling order among branches from the same source block. */
  order: number;
  meta?: Meta;
}

// ---------------------------------------------------------------------------
// Projection output (spec §2.4)
// ---------------------------------------------------------------------------

export type HiermarkPathState = "active" | "ancestor" | "descendant" | "sibling" | "unrelated";

export type HiermarkSurfaceDisplayMode = "expanded" | "card" | "outline" | "rail" | "hidden";

export interface HiermarkCanvasItem<SurfaceMeta = unknown, EdgeMeta = unknown> {
  surface: HiermarkSurface<SurfaceMeta>;
  incomingEdge?: HiermarkBranchEdge<EdgeMeta>;
  parentSurfaceId?: HiermarkSurfaceId;
  anchorBlockId?: HiermarkBlockId;
  pathState: HiermarkPathState;
  displayMode: HiermarkSurfaceDisplayMode;
}

export interface HiermarkCanvasColumn<SurfaceMeta = unknown, EdgeMeta = unknown> {
  depth: number;
  items: HiermarkCanvasItem<SurfaceMeta, EdgeMeta>[];
  /**
   * True for trailing columns holding surfaces with no edge path from the root
   * (orphans / detached subtrees). They are projected so the data is never
   * silently invisible; the canvas renders a divider before the first one.
   */
  detached?: boolean;
}

/** The branch-edge lineage from the root surface to the active surface (spec §2.6). */
export interface HiermarkActivePath {
  rootSurfaceId: HiermarkSurfaceId;
  activeSurfaceId: HiermarkSurfaceId;
  activeBlockId?: HiermarkBlockId | null;
  surfaceIds: HiermarkSurfaceId[];
  edgeIds: HiermarkBranchEdgeId[];
  anchorBlockIds: HiermarkBlockId[];
}

/**
 * Document-order block ids per surface, supplied by the host (see
 * {@link HiermarkCanvasProps.blockOrderBySurfaceId}).
 */
export type HiermarkBlockOrderBySurfaceId = Record<
  HiermarkSurfaceId,
  readonly HiermarkBlockId[] | undefined
>;

export interface HiermarkProjectionInput<SurfaceMeta = unknown, EdgeMeta = unknown> {
  rootSurfaceId: HiermarkSurfaceId;
  surfaces: Record<HiermarkSurfaceId, HiermarkSurface<SurfaceMeta>>;
  branchEdges: HiermarkBranchEdge<EdgeMeta>[];
  snapshotsBySurfaceId: Record<HiermarkSurfaceId, HiermarkSurfaceSnapshot | undefined>;
  /** See {@link HiermarkCanvasProps.blockOrderBySurfaceId}. */
  blockOrderBySurfaceId?: HiermarkBlockOrderBySurfaceId | undefined;
  activeSurfaceId: HiermarkSurfaceId;
  activeBlockId?: HiermarkBlockId | null;
  collapsedSurfaceIds?: Set<HiermarkSurfaceId>;
  layout?: HiermarkCanvasLayoutConfig;
}

// ---------------------------------------------------------------------------
// Layout + behavior config (spec §6.4, §6.5)
// ---------------------------------------------------------------------------

export interface HiermarkCanvasLayoutConfig {
  orientation: "left-to-right";
  columnWidth: number;
  expandedColumnWidth: number;
  railColumnWidth: number;
  minSurfaceHeight: number;
  maxSurfaceHeight?: number;
  columnGap: number;
  surfaceGap: number;
  padding: number;
  /**
   * Width of the column holding the active surface: `"expanded"` (default)
   * widens it to `expandedColumnWidth` and lets it grow into free space;
   * `"normal"` keeps it at `columnWidth`. Either way the active surface mounts
   * a full editor — the mode never makes it a preview card.
   */
  activeColumnMode: "expanded" | "normal";
  /**
   * How surfaces that aren't the active one are shown. `"expanded"` keeps every
   * surface as a full editor (nothing collapses when you branch) — good on a
   * wide screen; the others compact inactive surfaces.
   */
  inactiveColumnMode: "card" | "outline" | "rail" | "hidden" | "expanded";
  /**
   * Visual treatment of the surfaces. `"card"` (default) renders each surface as
   * a separate bordered, shadowed card. `"flat"` drops the per-surface chrome and
   * tightens gaps so a column reads as one holistic editor with hairline
   * dividers. `"plain"` removes all chrome (no borders, shadows, or backgrounds).
   */
  appearance: "card" | "flat" | "plain";
  /**
   * Whether to draw connector lines from a source block to its child surfaces
   * across columns. `"off"` draws none; `"active"` (default) only the active
   * lineage; `"all"` every edge; `"hover"` only edges incident to the hovered
   * surface (plus the active lineage).
   */
  showConnectors: "off" | "all" | "active" | "hover";
  /** Curvature of connector paths, 0 (straight) … 1 (deeply curved). Default 0.5. */
  connectorCurvature: number;
  autoScroll: boolean;
  /**
   * Give each column its own vertical scroll region (instead of one shared page
   * scroll). With a bounded canvas height this lets you scroll deep into one
   * column without moving the others — and makes "descend into a surface's
   * children" (auto-scroll on activation) feel crisp. Default false.
   */
  columnScroll: boolean;
  /**
   * Render a small provenance header above each sibling group naming the parent
   * surface / anchor block the group branches from. Default false. Customize via
   * {@link HiermarkCanvasSlots.GroupHeader}.
   */
  showGroupHeaders: boolean;
}

export type HiermarkDeleteSurfacePolicy =
  | "prevent-if-has-children"
  | "delete-subtree"
  | "detach-children";

export interface HiermarkCanvasBehaviorConfig {
  enableSurfaceReorder: boolean;
  enableBranchCreation: boolean;
  enableSiblingBranchCreation: boolean;
  enableSurfaceDeletion: boolean;
  enableKeyboardNavigation: boolean;
  branchPolicy: HiermarkBranchPolicy;
  deleteSurfacePolicy: HiermarkDeleteSurfacePolicy;
  /**
   * Where keyboard focus goes after the canvas activates a surface the host
   * just created (a branch or a sibling). `"editor"` (default) moves the caret
   * into the new surface's editor as soon as it mounts, so the user can type
   * immediately. `"none"` leaves focus where it is.
   *
   * Even with `"editor"`, the canvas yields to the host: if a text input,
   * textarea, select or contenteditable outside the source surface has focus
   * when the create handler resolves, or takes focus before the new editor
   * mounts (e.g. a title input the host focuses itself), the canvas does not
   * move focus.
   */
  focusCreatedSurface: "editor" | "none";
  /** Quiet time after the last edit before `handlers.saveSurface` is called. Default 800. */
  saveDebounceMs: number;
  /**
   * Delay before the first retry of a save that failed (or that the host
   * deferred by resolving `false`); doubles on each further attempt up to
   * `saveRetryMaxDelayMs`. `0` disables automatic retries (the surface stays
   * dirty until the next edit or an explicit `flush`). Default 1000.
   */
  saveRetryDelayMs: number;
  /** Upper bound of the retry backoff. Default 30000. */
  saveRetryMaxDelayMs: number;
  /**
   * Whether a change that arrived from a collaborator (an editor change event
   * with `origin: "remote"`, `@hiermark/editor` >= 0.6) marks the surface dirty
   * and schedules a save. Off by default: the client that typed the change
   * saves it, so every other connected client would only repeat that save on
   * each peer keystroke. Editors that do not report an origin are always
   * treated as local. Default false.
   */
  saveRemoteChanges: boolean;
  /**
   * How long the canvas waits for a topology handler (create branch / sibling,
   * reorder, delete) before giving up: it clears the pending state, reports
   * `{ timedOut: true }` through `onOperationError`, and ignores whatever the
   * handler does afterwards (a surface it creates late still shows up through
   * your props, it is just not activated). `0` waits indefinitely. Default
   * 60000.
   */
  operationTimeoutMs: number;
}

// ---------------------------------------------------------------------------
// Handlers + operation events (spec §6.6–6.9)
// ---------------------------------------------------------------------------

export interface HiermarkCreateSurfaceFromBlockEvent {
  sourceSurfaceId: HiermarkSurfaceId;
  sourceBlockId: HiermarkBlockId;
  sourceBlockSnapshot: HiermarkBlockSnapshot;
  sourceSurfaceSnapshot: HiermarkSurfaceSnapshot;
  suggestedTitle?: string;
  saveSourceSurface: () => Promise<HiermarkEditorSavePayload>;
}

export interface HiermarkCreateSiblingSurfaceEvent {
  fromSurfaceId: HiermarkSurfaceId;
  fromBlockId: HiermarkBlockId;
  insertAfterEdgeId?: HiermarkBranchEdgeId;
  /**
   * The 0-based order the canvas computed for the new edge. The host SHOULD
   * assign this to the new branch edge and shift existing siblings up (see
   * {@link HiermarkCreateSiblingSurfaceEvent.shiftedSiblingOrders}). If omitted
   * (legacy hosts), append at the end.
   */
  order?: number;
  /**
   * Pre-computed new orders for the existing siblings displaced by the insert,
   * keyed by edge id — so the host persists the renumber without re-deriving it.
   */
  shiftedSiblingOrders?: Record<HiermarkBranchEdgeId, number>;
  suggestedTitle?: string;
}

export interface HiermarkCreateSurfaceResult<SurfaceMeta = unknown, EdgeMeta = unknown> {
  surface: HiermarkSurface<SurfaceMeta>;
  edge: HiermarkBranchEdge<EdgeMeta>;
  activate?: boolean;
}

export interface HiermarkReorderBranchSiblingsEvent {
  fromSurfaceId: HiermarkSurfaceId;
  fromBlockId: HiermarkBlockId;
  orderedEdgeIds: HiermarkBranchEdgeId[];
  orderedSurfaceIds: HiermarkSurfaceId[];
}

export interface HiermarkDeleteSurfaceEvent {
  surfaceId: HiermarkSurfaceId;
  incomingEdgeId?: HiermarkBranchEdgeId;
  descendantSurfaceIds: HiermarkSurfaceId[];
  policy: HiermarkDeleteSurfacePolicy;
}

export interface HiermarkCanvasHandlers<SurfaceMeta = unknown, EdgeMeta = unknown> {
  /**
   * Create a new surface branched from a block. Optional so read-only /
   * preview canvases need no dummy handler — without it (or with
   * `behavior.enableBranchCreation: false`) branch affordances are hidden.
   */
  createSurfaceFromBlock?(
    event: HiermarkCreateSurfaceFromBlockEvent,
  ): Promise<HiermarkCreateSurfaceResult<SurfaceMeta, EdgeMeta>>;
  createSiblingSurface?(
    event: HiermarkCreateSiblingSurfaceEvent,
  ): Promise<HiermarkCreateSurfaceResult<SurfaceMeta, EdgeMeta>>;
  reorderBranchSiblings?(
    event: HiermarkReorderBranchSiblingsEvent,
  ): Promise<HiermarkBranchEdge<EdgeMeta>[]>;
  deleteSurface?(event: HiermarkDeleteSurfaceEvent): Promise<void>;
  /**
   * Persist a surface's content. The canvas calls it a short while after the
   * user stops typing (`behavior.saveDebounceMs`), when an edited surface's
   * editor goes away, and on {@link HiermarkCanvasHandle.flush}. Calls for one
   * surface never overlap, and the newest content always wins.
   *
   * - **Resolve** (with nothing, or `true`) when the content is saved.
   * - **Reject** when the save failed: the surface stays dirty, the canvas
   *   reports it through `onOperationError` (once per failure streak) and
   *   retries with exponential backoff (`behavior.saveRetryDelayMs`).
   * - **Resolve `false`** when you chose not to save right now (for example
   *   "the collaboration layer has not synced yet"): the surface stays dirty
   *   and is asked again with the same backoff, without an error report. Call
   *   `flush(surfaceId)` on the canvas handle to be asked immediately.
   */
  saveSurface?(event: HiermarkEditorSavePayload): Promise<void | boolean>;
  updateSurfaceSnapshot?(event: {
    surfaceId: HiermarkSurfaceId;
    snapshot: HiermarkSurfaceSnapshot;
  }): void | Promise<void>;
}

// ---------------------------------------------------------------------------
// Slots (spec §6.11)
// ---------------------------------------------------------------------------

export interface HiermarkSurfaceFrameProps<SurfaceMeta = unknown, EdgeMeta = unknown> {
  item: HiermarkCanvasItem<SurfaceMeta, EdgeMeta>;
  mode: HiermarkSurfaceDisplayMode;
  children: ReactNode;
}

export interface HiermarkSurfaceHeaderProps<SurfaceMeta = unknown, EdgeMeta = unknown> {
  item: HiermarkCanvasItem<SurfaceMeta, EdgeMeta>;
  onActivate: () => void;
  onDelete?: () => void;
  onAddSibling?: () => void;
  /** Whether the surface is collapsed to its header (see `onToggleCollapsed`). */
  collapsed: boolean;
  /** Collapse / expand this surface — the default header's ▾/▸ toggle. */
  onToggleCollapsed: () => void;
  /**
   * A topology operation (create / reorder / delete) started from this surface
   * is in flight — the default header shows a spinner. The surface itself
   * stays fully interactive: show progress on your affordance, do not lock
   * the surface.
   */
  pending: boolean;
  /**
   * Spread onto the element that should act as the drag handle for sibling
   * reorder (dnd-kit attributes + listeners). Absent when the surface is not
   * sortable (no sibling group, or reorder disabled) — hide the handle then.
   * A host header that omits this loses drag-reorder for its surfaces.
   */
  dragHandleProps?: Record<string, unknown>;
}

export interface HiermarkSurfacePreviewProps<SurfaceMeta = unknown, EdgeMeta = unknown> {
  item: HiermarkCanvasItem<SurfaceMeta, EdgeMeta>;
  onActivate: () => void;
}

/**
 * Replaces the body of an *inactive* surface card (outline / card / rail) — e.g.
 * a richer summary, charts, or status badges — without re-implementing the
 * editor mount or activation wiring. The expanded (active) surface always keeps
 * its editor. `defaultBody` is what the canvas would otherwise render, so a slot
 * can wrap or fall back to it.
 */
export interface HiermarkSurfaceBodyProps<SurfaceMeta = unknown, EdgeMeta = unknown> {
  item: HiermarkCanvasItem<SurfaceMeta, EdgeMeta>;
  mode: HiermarkSurfaceDisplayMode;
  snapshot?: HiermarkSurfaceSnapshot;
  onActivate: () => void;
  defaultBody: ReactNode;
}

export interface HiermarkColumnHeaderProps {
  depth: number;
  count: number;
}

/** Provenance header above a sibling group: where this set of surfaces branches from. */
export interface HiermarkGroupHeaderProps<SurfaceMeta = unknown> {
  /** Surface that owns the anchor block this group branches from. */
  parentSurfaceId: HiermarkSurfaceId;
  /** The parent surface, if it's in the current projection. */
  parentSurface?: HiermarkSurface<SurfaceMeta>;
  /** The anchor block id in the parent surface. */
  anchorBlockId: HiermarkBlockId;
  /** A short text preview of the anchor block, if a snapshot is available. */
  anchorPreview?: string;
  /** Number of sibling surfaces in the group. */
  count: number;
  /** Activate the parent surface (focused on the anchor block). */
  onActivateParent: () => void;
}

/** How prominently a connector is drawn, derived from the active path. */
export type HiermarkConnectorState = "active" | "ancestor" | "muted";

export interface HiermarkConnectorRenderProps<EdgeMeta = unknown> {
  edge: HiermarkBranchEdge<EdgeMeta>;
  /** Cubic-bezier path string in canvas-content coordinates. */
  path: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  state: HiermarkConnectorState;
}

/** Props passed to a custom add-sibling affordance (spec §6.5, §6.11). */
export interface HiermarkAddSiblingButtonProps {
  /** Surface that owns the anchor block the new branch attaches to. */
  fromSurfaceId: HiermarkSurfaceId;
  /** Anchor block the new sibling branches from. */
  fromBlockId: HiermarkBlockId;
  /** Existing sibling edge this insertion lands after (undefined = prepend). */
  afterEdgeId?: HiermarkBranchEdgeId;
  /** Resolved order the new sibling will occupy among its siblings. */
  insertOrder: number;
  /** Number of existing siblings in the group (for "insert" vs "append" affordances). */
  siblingCount: number;
  /** Whether this is the trailing (append) inserter rather than a between-gap one. */
  isAppend: boolean;
  /** Create the sibling at this position. */
  onAddSibling: () => void;
}

export interface HiermarkCanvasSlots<SurfaceMeta = unknown, EdgeMeta = unknown> {
  SurfaceFrame?: ComponentType<HiermarkSurfaceFrameProps<SurfaceMeta, EdgeMeta>>;
  SurfaceHeader?: ComponentType<HiermarkSurfaceHeaderProps<SurfaceMeta, EdgeMeta>>;
  SurfacePreview?: ComponentType<HiermarkSurfacePreviewProps<SurfaceMeta, EdgeMeta>>;
  /** Replace the body of an inactive surface card (see {@link HiermarkSurfaceBodyProps}). */
  SurfaceBody?: ComponentType<HiermarkSurfaceBodyProps<SurfaceMeta, EdgeMeta>>;
  ColumnHeader?: ComponentType<HiermarkColumnHeaderProps>;
  EmptyColumn?: ComponentType<{ depth: number }>;
  /** Rendered when the canvas has no surfaces to show (e.g. a missing root). */
  EmptyCanvas?: ComponentType<{ rootSurfaceId: HiermarkSurfaceId }>;
  /** Provenance header above each sibling group (when `layout.showGroupHeaders`). */
  GroupHeader?: ComponentType<HiermarkGroupHeaderProps<SurfaceMeta>>;
  /** Override per-edge connector rendering (must return an SVG element). */
  Connector?: ComponentType<HiermarkConnectorRenderProps<EdgeMeta>>;
  /** Override the positioned add-sibling affordance in a column's sibling rail. */
  AddSiblingButton?: ComponentType<HiermarkAddSiblingButtonProps>;
}

// ---------------------------------------------------------------------------
// Component props + handle (spec §6.3, §6.12)
// ---------------------------------------------------------------------------

/**
 * Where a surface's content stands relative to the host's storage:
 * - `"saved"` — nothing unsaved (also the state of a surface never edited).
 * - `"dirty"` — edited, not yet saved: waiting out the debounce, or the host
 *   deferred the save (resolved `false`) and a retry is scheduled.
 * - `"saving"` — `handlers.saveSurface` is in flight.
 * - `"failed"` — the last attempt was rejected; still unsaved, retry scheduled.
 */
export type HiermarkSurfaceSaveState = "saved" | "dirty" | "saving" | "failed";

/** Payload of {@link HiermarkCanvasProps.onSaveStateChange}. */
export interface HiermarkSaveStateEvent {
  surfaceId: HiermarkSurfaceId;
  state: HiermarkSurfaceSaveState;
  /** Consecutive unsuccessful attempts so far (0 once saved). */
  attempt: number;
  /** The rejection, when `state` is `"failed"`. */
  error?: unknown;
}

export interface HiermarkCanvasHandle {
  /** Activate a surface (and scroll it into view). */
  focusSurface(surfaceId: HiermarkSurfaceId): void;
  /**
   * Activate a surface, scroll it into view, and move the caret INTO the
   * given block (once that surface's editor has mounted).
   */
  focusBlock(surfaceId: HiermarkSurfaceId, blockId: HiermarkBlockId): void;
  scrollSurfaceIntoView(surfaceId: HiermarkSurfaceId): void;
  /** Scroll a surface's child surfaces into view in the next column. */
  revealChildren(surfaceId: HiermarkSurfaceId): void;
  getActivePath(): HiermarkActivePath;
  getColumns(): HiermarkCanvasColumn[];
  /**
   * The live editor handle for a surface — the way host UI *outside* the canvas
   * (e.g. a tasks panel) reaches a surface's editor to write back (see
   * {@link HiermarkEditorHandle.updateBlock}). Returns null when the surface has
   * no mounted editor: only active-path surfaces render a full editor, so a
   * collapsed surface has no live transaction — mutate those through your data
   * layer instead.
   */
  getSurfaceEditor(surfaceId: HiermarkSurfaceId): HiermarkEditorHandle | null;
  /**
   * Save unsaved edits **now** — skipping the debounce and any retry backoff —
   * for one surface, or for every surface when `surfaceId` is omitted. The
   * promise resolves once those saves have settled: `true` when nothing is
   * left unsaved, `false` when a save was rejected or deferred (the surface is
   * still dirty and the canvas keeps retrying). It never rejects.
   *
   * `{ force: true }` also saves a surface with no unsaved edits, provided its
   * editor is mounted.
   *
   * Await it before reading state the save feeds (a server projection), and
   * call it when a precondition you deferred on (resolving `false` from
   * `saveSurface`) becomes true.
   */
  flush(surfaceId?: HiermarkSurfaceId, options?: { force?: boolean }): Promise<boolean>;
  /**
   * Whether a surface (or, with no argument, any surface) has edits that have
   * not reached the host yet — including a save currently in flight.
   */
  isDirty(surfaceId?: HiermarkSurfaceId): boolean;
  /** The current save state of a surface (`"saved"` if it was never edited). */
  getSaveState(surfaceId: HiermarkSurfaceId): HiermarkSurfaceSaveState;
}

export type HiermarkCanvasOperationType =
  | "create-branch"
  | "create-sibling"
  | "reorder-siblings"
  | "delete-surface"
  | "save-surface"
  | "update-snapshot";

/** A failed (or package-blocked) canvas operation, surfaced via `onOperationError`. */
export interface HiermarkCanvasOperationError {
  type: HiermarkCanvasOperationType;
  surfaceId?: HiermarkSurfaceId;
  /** The rejection from the host handler, if any. */
  error?: unknown;
  /**
   * Set when the package itself refused the operation before calling the host
   * (e.g. `deleteSurfacePolicy: "prevent-if-has-children"` with descendants).
   */
  blocked?: boolean;
  /** Human-readable reason when `blocked`. */
  reason?: string;
  /**
   * Set when the host handler did not settle within
   * `behavior.operationTimeoutMs`; `error` then describes the timeout.
   */
  timedOut?: boolean;
}

/**
 * Editor props a host may default for every canvas-mounted editor. This is
 * {@link HiermarkEditorProps} minus the canvas-OWNED wiring (content, identity,
 * branch/save/snapshot callbacks…): those were silently overridden before,
 * which read as the host's callbacks being dropped. Extend the Omit list when
 * the canvas takes ownership of a new editor prop.
 */
export type HiermarkCanvasEditorDefaults = Partial<
  Omit<
    HiermarkEditorProps,
    | "surfaceId"
    | "rootBlockId"
    | "value"
    | "title"
    | "editable"
    | "activeBlockId"
    | "branchChildren"
    | "branchPolicy"
    | "annotations"
    | "annotationContext"
    | "revision"
    | "onReady"
    | "onChange"
    | "onSnapshotChange"
    | "onBranchRequest"
    | "onOpenBranchChild"
    | "onActiveBlockChange"
  >
>;

/** Payload of {@link HiermarkCanvasProps.onActiveChange}. */
export interface HiermarkActiveChangeEvent {
  surfaceId: HiermarkSurfaceId;
  blockId?: HiermarkBlockId | null;
  /** `"surface"`: the active surface changed. `"block"`: same surface, different block. */
  reason: "surface" | "block";
}

export interface HiermarkCanvasProps<SurfaceMeta = unknown, EdgeMeta = unknown> {
  rootSurfaceId: HiermarkSurfaceId;
  surfaces: Record<HiermarkSurfaceId, HiermarkSurface<SurfaceMeta>>;
  branchEdges: HiermarkBranchEdge<EdgeMeta>[];

  /**
   * The ids of each surface's blocks in document order, for surfaces whose
   * editor has not mounted yet. A child column is ordered by where its anchor
   * blocks sit in the parent document; the canvas learns that from a mounted
   * editor's snapshot, which only exists for surfaces opened this session.
   * Supply the order you already know (e.g. from your block table) and child
   * columns are in document order from the first paint, instead of
   * reshuffling when the parent is first opened. Ids of blocks that anchor no
   * branch may be omitted. A live editor snapshot takes precedence; with
   * neither, anchors fall back to `edge.order` and then `branchEdges` order.
   *
   * Keep the object referentially stable between renders (memoize it).
   */
  blockOrderBySurfaceId?: HiermarkBlockOrderBySurfaceId;

  activeSurfaceId?: HiermarkSurfaceId;
  activeBlockId?: HiermarkBlockId | null;

  layout?: Partial<HiermarkCanvasLayoutConfig>;
  behavior?: Partial<HiermarkCanvasBehaviorConfig>;
  slots?: HiermarkCanvasSlots<SurfaceMeta, EdgeMeta>;

  /** Editor props applied to **every** canvas-mounted editor. */
  editorDefaults?: HiermarkCanvasEditorDefaults;
  /**
   * Editor props for **one** surface, layered over `editorDefaults` (a shallow
   * merge, per prop). Use it for anything that must differ per surface — most
   * importantly `collaboration`: with several editors mounted at once
   * (`layout.inactiveColumnMode: "expanded"`) a single `editorDefaults` object
   * would bind them all to the same `documentName`.
   *
   * Called once per surface object and resolver identity (so pass a stable
   * function — `useCallback` — or every surface re-resolves on each render).
   * Return `undefined` to add nothing.
   */
  editorProps?: (surface: HiermarkSurface<SurfaceMeta>) => HiermarkCanvasEditorDefaults | undefined;
  annotationRegistry?: HiermarkAnnotationRegistry;
  annotationContext?: unknown;

  handlers: HiermarkCanvasHandlers<SurfaceMeta, EdgeMeta>;
  className?: string;

  onReady?: (handle: HiermarkCanvasHandle) => void;
  /**
   * Called on **every** activation: when another surface becomes active and
   * also each time the caret moves to a different block inside the active
   * surface. `reason` says which: `"surface"` when the active surface changed,
   * `"block"` when only the block did. To react to surface changes only (e.g.
   * to reset per-surface UI), check `reason` or use
   * {@link HiermarkCanvasProps.onActiveSurfaceChange}.
   */
  onActiveChange?: (active: HiermarkActiveChangeEvent) => void;
  /**
   * Called only when the active **surface** changes — never for caret moves
   * between blocks of the same surface.
   */
  onActiveSurfaceChange?: (event: {
    surfaceId: HiermarkSurfaceId;
    previousSurfaceId: HiermarkSurfaceId;
  }) => void;
  /**
   * Called whenever a surface's save state changes (see
   * {@link HiermarkSurfaceSaveState}) — the signal for an honest
   * saved / saving / unsaved / failed indicator. A repeated failure fires
   * again with a higher `attempt`.
   */
  onSaveStateChange?: (event: HiermarkSaveStateEvent) => void;
  /**
   * Called when a topology/save operation is rejected by a host handler, or
   * refused package-side (e.g. a delete blocked by `deleteSurfacePolicy`).
   * Without it, handler rejections are swallowed.
   */
  onOperationError?: (error: HiermarkCanvasOperationError) => void;
}

export type { HiermarkBranchRequestEvent };
