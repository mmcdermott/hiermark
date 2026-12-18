---
"@hiermark/canvas": minor
---

Fixes from the December 2026 review, with the API a host needs to adopt them.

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
