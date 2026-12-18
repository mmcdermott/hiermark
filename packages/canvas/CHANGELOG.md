# @hiermark/canvas

## 0.7.0

### Minor Changes

- d963db4: Fixes from the December 2026 review, with the API a host needs to adopt them.

  **Fixes**

  - Scroll-to-reveal no longer moves the text under the caret: it runs only when the active surface or block actually changes (not when `branchEdges` changes identity), has no "first child" fallback, and never scrolls the shared vertical axis for a block change (#108).
  - The connector overlay is sized from the columns, not from the root's own scroll size, so the canvas no longer keeps a blank scrollable area after a tall layout (#109).
  - A failed save is retried with exponential backoff instead of being dropped; a saved surface is never re-sent on teardown or to a surface that was just deleted (#110, #111).
  - Child columns are never ordered by block-id string; with no editor snapshot they use the host-supplied block order, then `edge.order`, then `branchEdges` order (#112).
  - A caret move between blocks re-renders one surface instead of re-projecting and re-rendering the whole canvas and re-measuring every connector (#113).
  - Topology operations time out, and a pending operation no longer locks or dims the surface (#115).
  - Drag-reorder is applied optimistically instead of snapping back until the host answers (#116).
  - A parked focus request expires when focus moves elsewhere or another surface is activated (#117).
  - Reorder undo/redo drops history entries that are no longer a permutation of the sibling group; `reorderSiblings` refuses partial lists (#119).
  - `layout.activeColumnMode: "normal"` no longer renders the active surface as a read-only preview card; it only stops the column from widening (#120).
  - Card previews strip markdown syntax only, so "few-shot" and "MIMIC-IV" keep their hyphens (#121).
  - A newly created branch or sibling surface receives keyboard focus when its editor mounts (#122).

  **New API (all optional, backward compatible)**

  - `handlers.saveSurface` may resolve `false` to mean "not saved now": the surface stays dirty and is asked again, without an error report.
  - Canvas handle: `flush(surfaceId?, { force? }): Promise<boolean>`, `isDirty(surfaceId?): boolean`, `getSaveState(surfaceId): "saved" | "dirty" | "saving" | "failed"`.
  - Props: `onSaveStateChange({ surfaceId, state, attempt, error? })`, `onActiveSurfaceChange({ surfaceId, previousSurfaceId })`, `editorProps(surface)` (per-surface editor props over `editorDefaults`), `blockOrderBySurfaceId`.
  - `onActiveChange` payload gains `reason: "surface" | "block"`.
  - `behavior`: `focusCreatedSurface` (`"editor"` | `"none"`), `saveDebounceMs` (800), `saveRetryDelayMs` (1000, `0` disables retries), `saveRetryMaxDelayMs` (30000), `operationTimeoutMs` (60000, `0` disables).
  - `behavior.saveRemoteChanges` (default `false`): a change the editor reports with `origin: "remote"` no longer arms the autosave on every connected client (editor #129).
  - `onOperationError` events gain `timedOut?: boolean`.
  - Headless `useHiermarkCanvas` actions keep a stable identity; `branchFromBlock` / `addSibling` resolve with the created-and-activated surface id (or `null`) and `removeSurface` with a boolean.

  **Behaviour changes to be aware of**

  - `onOperationError` for `save-surface` fires once per failure streak (not once per attempt); follow `onSaveStateChange` for every attempt.
  - The default surface header's pending spinner is labelled "Working…" (it tracks topology operations, not saves).

## 0.6.0

### Minor Changes

- 2015ce7: `SurfaceHeader` slot: hosts keep collapse, reorder and the saving indicator.

  A host that supplied its own `slots.SurfaceHeader` silently lost sibling
  drag-reorder (the only dnd-kit activator lived in the default header), the
  collapse toggle and the pending spinner. `HiermarkSurfaceHeaderProps` now
  carries `collapsed` + `onToggleCollapsed`, `pending`, and `dragHandleProps`
  (spread onto whatever element should act as the drag handle; absent when the
  surface isn't sortable), so a custom header can render the same affordances
  next to its own controls.

## 0.5.0

### Minor Changes

- c664738: Annotations (and hosts) can now write back to the block they're anchored to (#90).

  Annotations were read-only: a render component got `{ hit, context, close }` with no
  way to mutate the block it recognized, so a task chip's "Done" toggle could only
  update sidecar state — which then lost to the canonical markdown on save. Writes now
  go through the editor as one transaction, so they sync via Yjs and survive save.

  **@hiermark/editor**

  - `HiermarkEditorHandle.updateBlock(blockId, edit)` — apply a surgical, identity-
    preserving edit to a block by id (`{ setAttrs }`), as one transaction. The way host
    UI (e.g. a tasks panel) mutates canonical block state. `dataBlockId` is protected,
    so branch edges and anchored annotations survive.
  - `HiermarkAnnotationRenderProps.update(edit)` — a write-back pre-scoped to the hit:
    `{ setAttrs }` targets the hit's block, `{ replaceText }` its inline range.
  - New `HiermarkBlockEdit` / `HiermarkAnnotationEdit` types.
  - The bundled example task annotation's chip now renders a working "Done" checkbox
    that flips the source `- [ ]` ⇄ `- [x]` via `update`.

  **@hiermark/canvas**

  - `HiermarkCanvasHandle.getSurfaceEditor(surfaceId)` — the live editor handle for a
    surface (null when it isn't mounted), so host UI outside the canvas can reach the
    active surface's editor to write back. Re-exports `HiermarkEditorHandle`.

  Deliberately not included: a declarative `apply` inverse of `recognize`, a dedicated
  checklist-toggle method, a raw `Editor` on the render props, and full-block markdown
  replacement — one scoped `setAttrs`/`replaceText` primitive covers the use cases
  without widening the surface or re-leaking Tiptap.

## 0.4.0

### Minor Changes

- 0f3f722: Pre-publish hardening for downstream consumers.

  **@hiermark/editor**

  - **`@tiptap/pm` and `yjs` are now `peerDependencies`** (were regular deps). Both
    must be single instances in a host app — duplicate ProseMirror breaks `instanceof`
    checks and duplicate Yjs breaks the CRDT (the editor accepts a host-supplied
    `Y.Doc`). Modern package managers (`pnpm`, `npm 7+`) auto-install peers; older
    setups must add `@tiptap/pm` and `yjs`.
  - Removed `y-prosemirror` from dependencies (it was never imported; supplied transitively).
  - Fixed a memory leak: an editor-created `Y.Doc` is now destroyed on unmount (a
    host-supplied doc is left untouched).
  - Fixed a teardown race in `flushAndDestroy` that could falsely report unflushed
    changes and stall unmount by 3s.
  - `HIERMARK_EDITOR_VERSION` is now injected from `package.json` at build time
    (previously a hardcoded, stale string).
  - `scrollBlockIntoView` now `CSS.escape`s the block id (custom/imported ids with
    special chars no longer throw).
  - Re-export the Tiptap `Editor` type (used by the SuggestPopover slot prop).
  - Added `LICENSE` and `engines.node` to the published package.

  **@hiermark/canvas**

  - Re-export `HiermarkEditorProps` and `HiermarkAnnotationRegistry` so the canvas
    public API (its `editorDefaults` / `annotationRegistry` props) is self-contained.
  - Tightened the `@hiermark/editor` peer range to `^0.3.0`.
  - `HIERMARK_CANVAS_VERSION` is now injected from `package.json` at build time.
  - Added `LICENSE` and `engines.node` to the published package.

### Patch Changes

- Updated dependencies [0f3f722]
  - @hiermark/editor@0.4.0

## 0.3.0

### Minor Changes

- 0b7ea74: API honesty: every declared prop now does what it says, and dead surface is
  gone (breaking for code that referenced it).

  `@hiermark/editor`:
  - `autofocus` implements its full contract — `"start"` / `"end"` map to
    Tiptap, and a block id places the caret inside that block after mount
    (unknown ids fail gracefully). Previously every non-boolean coerced to
    `false`.
  - `highlightedBlockIds` is implemented: listed blocks get the
    `hiermark-block-highlighted` class (themable via `--hiermark-highlight-bg`), updating
    in place on prop change.
  - `HiermarkCollaborationConfig` is now a discriminated union: pass
    `provider: "hocuspocus"` + `url`, or a custom `runtime` — no more fake
    transport fields to satisfy the type. (`createHocuspocusCollab` now takes
    `HiermarkCollaborationHocuspocusConfig`.)
  - Removed (never implemented): `onBlockEvents` + `HiermarkBlockEvent` types, the
    `EmptyState` / `BlockGutter` editor slots, `HiermarkBranchRequestEvent.nativeEvent`,
    and `HiermarkEditorSavePayload.revision`.

  `@hiermark/canvas`:
  - `handlers.createSurfaceFromBlock` is optional: a read-only / preview canvas
    mounts with no dummy handler; missing-handler branch requests dev-warn, and
    affordances are hidden unless the handler exists.
  - `editorDefaults` is now the curated `HiermarkCanvasEditorDefaults` (canvas-owned
    props like `value` / `onChange` / `onReady` are rejected at the type level
    instead of being silently overridden).
  - `HiermarkCanvasHandle.focusBlock` actually moves the caret into the requested
    block (parking the focus until the surface's editor mounts, if needed).
  - Removed (never implemented): `behavior.pendingOperationMode` and
    `HiermarkCreateSurfaceFromBlockEvent.insertAfterEdgeId`.

- a2ecb19: Canvas correctness batch — autosave can no longer lose edits, and behavior
  flags are enforced at the action layer:
  - **Autosave**: deactivating a surface (expanded → card) now flushes the
    pending debounce while the editor handle is still valid and drops the
    handle, fixing the deterministic edit-loss on quick deactivate/reactivate;
    an unmount during an in-flight save captures the latest payload and sends it
    as one trailing write (previously the final edits were silently dropped);
    and unmounting an untouched surface no longer fires a spurious save (the
    editor's initial block-id stamp and mount-time `setEditable` no longer emit
    `onChange`).
  - `enableSiblingBranchCreation: false` is now enforced in `addSibling` and the
    gutter add-sibling path (blocked attempts report through `onOperationError`).
  - `updateSurfaceSnapshot` rejections route to `onOperationError` (new
    `"update-snapshot"` operation type) instead of an unhandled rejection.
  - Pending operations are counted per surface, so overlapping ops can't clear
    the pending indicator early.
  - `addSibling` append uses the group's max order + 1 (orders are sparse after
    deletes; appending at `group.length` landed mid-group).
  - `reorderSiblings` resolves `true`/`false` for success/failure, and the
    reorder undo/redo stacks only commit their bookkeeping on success — a
    rejected handler no longer desynchronizes undo history.
  - `validateHiermarkTopology` reports a new `duplicate-sibling-order` issue;
    add-sibling inserters are keyed by visual gap (duplicate orders no longer
    drop an inserter); `revealBranchFromBlock`'s parameter is typed
    `HiermarkBlockId`.
  - The active block id is passed only to the active surface's editor (block
    ids are surface-scoped; a colliding id in another expanded surface no longer
    lights up as active).

- 9cb4527: Performance + keyboard-UX batch:
  - Branch-child summaries are computed in one pass per edge-set change and
    passed with stable identity, instead of a per-rendered-surface scan of every
    edge on every render — which also forced a gutter-decoration rebuild in
    every mounted editor whenever the canvas re-rendered (e.g. on hover). Chips
    now render sorted by edge order.
  - The connector overlay's ResizeObserver re-subscribes only when the anchor
    set changes (hover/active-path churn used to re-observe every anchor on each
    cursor move), and edges to display:none anchors (0×0 rects) are skipped
    instead of smearing degenerate beziers across the canvas.
  - Focus management: explicit activation affordances (Open, preview, outline)
    hand DOM focus into the activated surface's editor once it mounts; Alt+Arrow
    navigation focuses the activated treeitem (roving tabindex), and Enter on a
    focused treeitem enters its editor — keyboard "navigation" previously
    restyled the canvas while focus stayed stranded on <body>.
  - Editor popovers (math/link/image) restore focus to the editor when dismissed
    with Escape, and popover/bubble-toolbar surfaces use theme tokens instead of
    hardcoded white (they were white-on-dark in the shipped dark theme).

### Patch Changes

- baca4be: Compatibility: React 18.3+ is now an accepted peer (`^18.3.0 || ^19`) — the
  packages use no React-19-only APIs, and a dedicated CI leg builds and runs the
  full suite with React 18 installed. The published manifests no longer pin
  `engines.node` (the repo root keeps it for contributor tooling).

## 0.2.0

### Minor Changes

- d237582: Automated accessibility (axe) tests, plus the real fixes they surfaced: the
  editor's editable region now has an accessible name (`aria-label`, configurable
  via the new `ariaLabel` prop, + `aria-multiline`); canvas surfaces use a
  `treeitem` `<div>` (not `<section>`) and a plain `<div>` card header (not a
  `<header>` landmark); and `role="tree"` owns only its columns (status/empty
  regions are siblings; decorative connectors + the detached divider are
  `aria-hidden`).
- 3a3a504: Keyboard navigation: Alt+Right now follows the active block's first outgoing
  edge (instead of the active surface's first child, which could jump to an
  unrelated sibling group), and Alt+C toggles collapse of the active surface.
- c125dee: Surfaces now expose `aria-busy` and a visible header spinner while an async
  operation (save/branch/reorder/delete) is in flight, rather than only dimming.
- 683f977: Render orphan / detached surfaces. Surfaces with no edge path from the root
  were silently invisible; they now project into trailing `detached` columns
  (new optional `detached` flag on `HiermarkCanvasColumn`) behind a "Not linked to
  root" divider, so data is never lost from view.
- 656cb8d: Canvas-level undo/redo for sibling reorders. After a drag-reorder, Cmd/Ctrl+Z
  reverts it (Cmd/Ctrl+Shift+Z or Ctrl+Y redoes) when the canvas chrome is
  focused — re-applying the captured order through the existing reorder handler,
  no host "restore" capability needed. Exposes the pure `siblingEdgeOrder` helper.
- 6f24247: Toward v1.0: editor gains click-to-edit math, inline link editing, code-block
  soft-wrap, IME guards, an XSS sanitizer, source-mode id preservation, and
  collaboration retry/status callbacks; canvas gains a bubble-up branch policy,
  compact-card sizing, two-way hover connectors, scroll-to-reveal, SurfaceBody /
  EmptyCanvas slots, reduced-motion, and ARIA tree semantics. Both packages now
  ship dual ESM + CJS builds with `publishConfig`/provenance.

### Patch Changes

- 357328b: Packaging fixes: `@hiermark/editor`'s exports map no longer carries redundant
  top-level `types` keys that resolved ESM-flavored declarations under the
  `require` condition (CJS TypeScript consumers now get `index.d.cts`), and
  `@hiermark/canvas` declares its `@hiermark/editor` peer as an explicit `>=0.1.0 <1.0.0`
  range instead of `workspace:^` (which made changesets major-bump the canvas on
  every editor minor).
