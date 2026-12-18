# @hiermark/canvas

A 2D **canvas of linked markdown surfaces** for Hiermark — editable
[`@hiermark/editor`](https://www.npmjs.com/package/@hiermark/editor) surfaces laid out in
depth-banded columns and connected by per-block branch edges (levels left → right,
sections top → down).

```bash
pnpm add @hiermark/canvas @hiermark/editor react react-dom
```

> **ESM + CJS.** Ships dual builds. Peers: `@hiermark/editor`, `react`, and
> `react-dom` (18.3+ or 19). The editor in turn peers `@tiptap/pm` and `yjs`
> (auto-installed by `pnpm`/`npm 7+`) — see its README. Import **both**
> stylesheets, editor first.

```tsx
import { HiermarkCanvas } from "@hiermark/canvas";
import "@hiermark/editor/styles.css";
import "@hiermark/canvas/styles.css";

<HiermarkCanvas
  rootSurfaceId="s_root"
  surfaces={surfaces} // your data
  branchEdges={branchEdges} // your data
  handlers={handlers} // create/save/delete surfaces — you own persistence
/>;
```

## Highlights

- **The canvas owns layout; you own the data.** `surfaces` + `branchEdges` are
  the tree; `handlers` is how the canvas asks you to create / save / reorder /
  delete surfaces when a block is branched.
- **Display modes** — the active path expands to full editors; inactive columns
  condense to cards / outlines / rails / hidden, all configurable.
- **Connectors** — an SVG overlay draws each branch edge from its source block to
  its child surface, with hover and active-path emphasis.
- **Slots everywhere** — replace the surface frame, header, preview, body,
  connector, add-sibling button, group/column headers, and empty states.
- **Accessible** — ARIA tree semantics, a live status region, and reduced-motion
  support.

## Saving

The canvas calls `handlers.saveSurface(payload)` a short while after the user
stops typing (`behavior.saveDebounceMs`, default 800 ms), when an edited
surface's editor goes away, and when you call `flush()`. Saves for one surface
never overlap and the newest content always wins. Each surface has an explicit
dirty flag, so a surface that is already saved is never sent again.

What your handler returns decides what happens next:

| `saveSurface` outcome     | Meaning                                                | The canvas then…                                                                                                                                              |
| ------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| resolves (`void`, `true`) | saved                                                  | marks the surface `"saved"`                                                                                                                                   |
| rejects                   | the save failed                                        | keeps it dirty (`"failed"`), reports `onOperationError` once per failure streak, retries with backoff (`saveRetryDelayMs`, doubling to `saveRetryMaxDelayMs`) |
| resolves `false`          | you chose not to save now (e.g. collab not synced yet) | keeps it dirty (`"dirty"`), asks again with the same backoff, reports no error                                                                                |

```tsx
<HiermarkCanvas
  {...data}
  handlers={{
    async saveSurface(payload) {
      if (!isSynced(payload.surfaceId)) return false; // not now — stay dirty, ask me again
      await api.save(payload); // a rejection is retried with backoff
    },
  }}
  onReady={(handle) => (canvasRef.current = handle)}
  onSaveStateChange={({ surfaceId, state, attempt, error }) => {
    // state: "saved" | "dirty" | "saving" | "failed" — drive an honest indicator
    setSaveState((s) => ({ ...s, [surfaceId]: state }));
  }}
/>;

// Your collaboration layer reports "synced": save now instead of waiting for the retry.
void canvasRef.current.flush(surfaceId);

// Before reading server state that the save feeds:
const clean = await canvasRef.current.flush(); // true when nothing is left unsaved
```

On the handle: `flush(surfaceId?, { force? })` saves now and resolves `true` when
nothing is left unsaved (`false` if a save failed or was deferred; it never
rejects), `isDirty(surfaceId?)`, and `getSaveState(surfaceId)`.

## Activation, focus and scrolling

- `onActiveChange` fires on **every** activation, including caret moves between
  blocks of the active surface; its payload has `reason: "surface" | "block"`.
  `onActiveSurfaceChange({ surfaceId, previousSurfaceId })` fires for surface
  changes only.
- After a branch or sibling is created and activated, the caret moves into the
  new surface's editor as soon as it mounts (`behavior.focusCreatedSurface`,
  `"editor"` by default, `"none"` to opt out). The canvas yields to the host: if
  an input, textarea, select or contenteditable outside the source surface
  already has focus, or takes it before the editor mounts, focus is left alone.
- Auto-scroll (`layout.autoScroll`) brings a newly active surface to the left
  edge and reveals the selected block's branch horizontally. It never scrolls
  the document you are typing in vertically.
- Topology handlers are bounded by `behavior.operationTimeoutMs` (default
  60 s; `0` disables): on timeout the pending state clears and
  `onOperationError` receives `{ timedOut: true }`. A pending operation shows a
  spinner on the surface header; the surface stays interactive.

## Per-surface data the canvas cannot infer

- `editorProps={(surface) => ({ ... })}` returns editor props for one surface,
  layered over `editorDefaults`. Use it for anything that differs per surface,
  such as `collaboration.documentName` when several editors are mounted
  (`layout.inactiveColumnMode: "expanded"`). Pass a stable function.
- `blockOrderBySurfaceId={{ [surfaceId]: blockIdsInDocumentOrder }}` orders a
  surface's child column before that surface's editor has ever mounted (the
  canvas otherwise learns block order from a mounted editor). Without it,
  children fall back to `edge.order`, then `branchEdges` order.

The headless `useHiermarkCanvas` hook exposes the same orchestration if you want to
build your own renderer. See the [live docs](https://mmcdermott.github.io/hiermark/).
Released under the MIT license.
