# @hiermark/editor

## 0.7.0

### Minor Changes

- 2e190d7: A document the server closes on an open socket is now reported and re-opened (#146).

  Hocuspocus `closeConnections(documentName)` closes one document with a protocol
  message and leaves the WebSocket open, so no `status` event follows. The editor
  stayed on `"synced"` and nothing re-opened the document: later edits were
  queued by the server and never applied.

  - New status `"closed"`: the server closed this document while the transport
    stayed up. Reported as soon as the server says so; the editor stays mounted.
  - By default the editor then re-opens the document (about 500 ms later, with a
    freshly resolved token): `"connecting"` → `"synced"`, or `"unauthorized"` +
    `onError` if the server now rejects it.
  - New option `collaboration.reattachOnServerClose?: boolean` (default `true`).
    `false` leaves the session on `"closed"` for the host to handle.
  - `maxRetries` also bounds consecutive re-opens with no sync in between; past
    it the session stays on `"closed"`.
  - `HiermarkCollaborationProvider`: the editor now listens to `close` (acted on
    only while the transport is up), and calls the new optional `reattach()`.
    The built-in Hocuspocus transport implements it; a custom provider without
    it is re-opened through `runtime.connect()`.

  Hosts that switch exhaustively over `HiermarkCollaborationStatus` need a
  `"closed"` case.

### Patch Changes

- 2e13273: A document change now decorates only what changed, instead of every block (#138).

  The gutter, fold and annotation plugins find the one range that differs between the old and the new document by node identity, move every other decoration along with the text, and decorate only that range again. This covers typing, Enter, paste, undo and redo, `setContent` and a collaborator's edit arriving through Yjs — a remote edit used to rebuild everything, because it arrives as a single step replacing the whole document. In jsdom a keystroke in a 1,000-block document went from about 4.4 ms to 0.9 ms, in a 5,000-block one from about 95 ms to 14 ms, and Enter from 760 ms to about 180 ms; what is left is ProseMirror's own view update, not the editor's plugins.

  Nothing changes in what is rendered or in the API. Three things are done differently underneath:

  - The `hiermark-block` class on paragraphs, headings, quotes and list items is set by a node view that renders the node exactly as its schema does, not by a node decoration per block. A node view of your own for one of those node types still takes precedence; the editor notices and decorates that type as before.
  - A recognizer is run again for a block when its text changed or when the edit moved it in the block tree (its `parentId`, `childIds`, `order` or `depth`), no longer for every block on every structural edit.
  - The syntax highlighter no longer walks the whole document twice per transaction when no code block is involved.

  `pnpm -F @hiermark/editor bench` measures the per-keystroke cost against document size.

## 0.6.0

### Minor Changes

- 0ffe366: Fixes from the December 2026 review, plus the collaboration API they needed.

  **New API (all backward compatible)**

  - `collaboration.onStatusChange` now reports the whole session, with two new
    statuses: `"disconnected"` (the transport dropped after it was up) and
    `"unauthorized"` (the server rejected the token; `onError` fires too).
    `"connected"` is reported only once the socket is open, and an unreachable
    server now reaches the retry / error state.
  - `collaboration.token` accepts `string | (() => string | Promise<string>)`; a
    resolver runs on every connect and reconnect.
  - `collaboration.seed?: boolean` (default `true`). `false` turns client-side
    seeding off for hosts that seed the `Y.Doc` on the server. When on, the seed
    is idempotent: clients that open a new document at the same time no longer
    duplicate it, and an emptied document is not re-seeded.
  - `onChange` events carry `origin: "local" | "remote"`. Mount mechanics (the
    initial render of a shared document, its seed, the block-id stamp) no longer
    fire `onChange`.
  - `HiermarkCollaborationProvider.unsyncedChanges?`, and the provider events the
    editor follows are documented on the type.
  - New exports: `seedSharedDoc`, `sharedDocNeedsSeed`, `HIERMARK_COLLAB_FIELD`,
    `HIERMARK_COLLAB_META`, `HIERMARK_COLLAB_SEEDED`, `ensureBlockIds`,
    `HiermarkMarkdown`, `HiermarkHtmlInline`, `HiermarkHtmlBlock`, `fitToSchema`.

  **Collaboration fixes**

  - Nothing is written to the shared document before the first sync. After
    `initialSyncTimeoutMs` the editor shows `value` read-only instead of mounting
    blank, editable and bound.
  - Under React StrictMode a reconnect no longer destroys the editor's own `Y.Doc`.
  - `@tiptap/y-tiptap` is now a declared dependency.

  **Markdown fixes**

  - Markdown that does not fit the schema (an image alone on a line, an inline
    HTML comment, `- # heading`) is repaired on load instead of crashing the
    block-id stamp.
  - The serializer's output re-parses to the same document: table-cell pipes,
    code fences containing backticks, paragraphs that start with a block marker
    and bare URLs containing `_` all survive a reload.
  - HTML the schema has no node for (`<sub>`, `<details>`, comments) is kept
    verbatim in new raw-HTML atom nodes (`hiermarkHtmlInline`,
    `hiermarkHtmlBlock`) instead of being stripped. These are new schema nodes:
    upgrade all collaborating clients together.
  - Two dollar amounts in a sentence are no longer inline math (pandoc delimiter
    rule); literal `$` is escaped on serialize when a block holds more than one.
  - Soft line breaks collapse to a space on load; hard breaks are unchanged.

  **Editor fixes**

  - Markdown shortcuts and list / quote toggles keep the block's id.
  - `focusBlock` and block-id `autofocus` put the caret in the block's text.
  - `onActiveBlockChange` reports ids that exist in the snapshot.
  - Pasting text that comes with a picture of it (Word, Excel) pastes the text;
    an upload is inserted where it was pasted even if the document changed.
  - A folded section opens when the caret enters it; `collapsedBlockIds` is live.
  - `handle.setContent` keeps block ids and updates the source textarea.
  - `onReady` fires once per editor, after block ids are stamped.
  - The link popover stores `example.com` as `https://example.com`.
  - Typing no longer rebuilds every decoration (about 2.5× faster per keystroke
    on large documents).

## 0.5.3

### Patch Changes

- 79d828b: `branchPolicy: "root-only"` now puts its one affordance on the document root —
  `+` while the surface has no children, `⊕` (add a sibling) after — instead of
  showing nothing until a child already existed. The document-level button is
  labelled for the document ("Branch this document…") and rests visible rather
  than at the per-block ghost opacity.

## 0.5.2

### Patch Changes

- 776365e: The active-block marker is now a 2px accent rule at the outer edge of the left
  gutter instead of a box-shadow flush against the block, so it reads as a
  margin marker rather than part of the text's left edge, and it no longer
  touches the fold toggle on headings.

## 0.5.1

### Patch Changes

- 002be16: The annotation type-ahead (`@`-search) opens only when the user types into the
  token. It used to open whenever the caret sat right after a trigger match, so a
  click on an existing citation pill, an arrow-key move, a remote peer's edit, a
  `setContent`, or the initial collaboration sync (which parks the caret at the
  end of a document that ends in `@key`) all popped the search unbidden. Once
  open it still follows the caret within the token; it now also closes on blur.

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

- b82be24: URI sanitizer hardening: the link/image policy is now a normalization-first
  ALLOWLIST instead of a scheme denylist. Hrefs allow http/https/mailto plus
  relative URLs; image srcs (not a navigation context) block the script-capable
  set — javascript:/vbscript:/file: and non-image `data:` payloads — while
  custom inert schemes (e.g. an upload handler's `stored://`) stay allowed. URLs are normalized the way browsers do (tab/CR/LF stripped
  anywhere, control chars trimmed) before scheme detection, closing the
  `java\tscript:` obfuscation bypass for content that arrives without
  browser-side validation (tiptap-json seeds, collab updates). New
  `isAllowedLinkHref` prop (symmetric to `isAllowedImageSrc`) lets hosts widen
  or tighten the policy, and the link popover's "Open" affordance respects it.
- 8bdd71b: Source mode is no longer an invisible draft buffer. While the raw-markdown
  textarea is active: typing emits `onChange` with `{ kind: "markdown" }`
  content, and every handle read (`save()`, `getMarkdown()`, `getJSON()`,
  `getSnapshot()`, and a branch event's `save`) first commits the edited source
  into the editor — preserving block ids — so the text the user sees is always
  the text that saves. Previously, source-mode edits were silently dropped if
  the surface saved or unmounted (e.g. canvas autosave/flush) before switching
  back to rich mode.

### Patch Changes

- 1d402ea: Block ids now stay anchored to the block they identified when duplicates or
  splits occur. Previously: a copy of a block pasted ABOVE its original silently
  stole the original's id (re-anchoring host-persisted branch edges and
  annotations onto the copy), and pressing Enter at the START of a block or list
  item left the id on the new empty block above instead of the one carrying the
  content. Duplicate ids now resolve to the occurrence matching the
  pre-transaction holder's content (tie-broken by mapped position), and
  split-at-start swaps the id onto the content-bearing half.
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

- baca4be: Compatibility: React 18.3+ is now an accepted peer (`^18.3.0 || ^19`) — the
  packages use no React-19-only APIs, and a dedicated CI leg builds and runs the
  full suite with React 18 installed. The published manifests no longer pin
  `engines.node` (the repo root keeps it for contributor tooling).
- 826ef1c: Editor correctness batch: the bubble toolbar's text-selection check no longer
  relies on `constructor.name` (minifiers rename classes, which silently
  disabled the toolbar in every production bundle — now `isTextSelection`);
  math/link/image popovers close on any document change so a concurrent edit
  (remote collab, upload resolving, host `setContent`) can't make them commit at
  stale positions; the snapshot cache is evicted when
  surfaceId/rootBlockId/title change; a `revision` swap while source mode is
  open resyncs the textarea (previously the stale text silently overwrote the
  new revision on save); and an already-synced collaboration provider no longer
  schedules the initial-sync timeout (which delivered a spurious "timedout"
  status after "synced").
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

## 0.2.0

### Minor Changes

- d237582: Automated accessibility (axe) tests, plus the real fixes they surfaced: the
  editor's editable region now has an accessible name (`aria-label`, configurable
  via the new `ariaLabel` prop, + `aria-multiline`); canvas surfaces use a
  `treeitem` `<div>` (not `<section>`) and a plain `<div>` card header (not a
  `<header>` landmark); and `role="tree"` owns only its columns (status/empty
  regions are siblings; decorative connectors + the detached divider are
  `aria-hidden`).
- 195f854: Add a selection bubble toolbar (`BubbleToolbar`): a floating bold / italic /
  strikethrough / inline-code toolbar over a non-empty text selection. On by
  default; opt out per editor with `bubbleMenu={false}`. Hidden in code blocks,
  source mode, and when the editor is not editable.
- f9b27db: Enable image resize handles. A selected image can be drag-resized; width/height
  persist as schema attrs (kept in JSON / collaboration; markdown export stays
  size-agnostic). The node view keeps a real `<img>`, so click-to-edit alt and
  the block gutter still resolve the image.
- d76bcf7: Add an image alt-text / title editor. Clicking any image opens a popover
  (`ImageEditor` extension + `ImagePopover`) to edit its alt text
  (accessibility-critical) and title, written back to the node attrs and to
  `![alt](src "title")` markdown. Wired by default in `HiermarkEditor`.
- 6f24247: Toward v1.0: editor gains click-to-edit math, inline link editing, code-block
  soft-wrap, IME guards, an XSS sanitizer, source-mode id preservation, and
  collaboration retry/status callbacks; canvas gains a bubble-up branch policy,
  compact-card sizing, two-way hover connectors, scroll-to-reveal, SurfaceBody /
  EmptyCanvas slots, reduced-motion, and ARIA tree semantics. Both packages now
  ship dual ESM + CJS builds with `publishConfig`/provenance.
- b96afc4: Add a pure `@hiermark/editor/markdown` subpath export for server-side consumers
  (issue #50). The markdown grammar helpers — `stripStableIds`, `readStableId`,
  `injectInlineId`, `inferContainmentFromMarkdown`, `parseChecklist`,
  `extractCitationKeys`, `extractResourceLinks`, `fnv1a64Hex`, and friends — are
  import-pure (no React, Tiptap, or DOM), so a host app's save-time reconciler,
  collab worker, or git-sync CLI can now `import { parseChecklist } from
"@hiermark/editor/markdown"` without dragging the browser editor into its module
  graph. The package root (`@hiermark/editor`) re-exports the same module, so the
  client editor and the server share one grammar implementation — avoiding the
  definition drift that would otherwise be a silent data-loss bug. No runtime or
  API change to existing root-barrel imports.

### Patch Changes

- 357328b: Packaging fixes: `@hiermark/editor`'s exports map no longer carries redundant
  top-level `types` keys that resolved ESM-flavored declarations under the
  `require` condition (CJS TypeScript consumers now get `index.d.cts`), and
  `@hiermark/canvas` declares its `@hiermark/editor` peer as an explicit `>=0.1.0 <1.0.0`
  range instead of `workspace:^` (which made changesets major-bump the canvas on
  every editor minor).
