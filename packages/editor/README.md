# @hiermark/editor

One collaborative, block-centric **markdown surface** for Hiermark — a Tiptap 3 /
ProseMirror editor with stable block ids, tree snapshots, a generic annotation
layer, math, syntax-highlighted code, image upload, links, and a raw-markdown
source mode. Pairs with [`@hiermark/canvas`](https://www.npmjs.com/package/@hiermark/canvas).

```bash
pnpm add @hiermark/editor react react-dom
```

> **ESM + CJS.** Ships dual builds; React 18.3+ or 19 is a peer dependency.

```tsx
import { HiermarkEditor } from "@hiermark/editor";
import "@hiermark/editor/styles.css";

<HiermarkEditor
  surfaceId="s1"
  rootBlockId="blk_root"
  value={{ kind: "markdown", markdown: "# Hello\n\nStart writing…" }}
  onSnapshotChange={(snap) => console.log(snap.blockOrder)}
/>;
```

### Styling

`import "@hiermark/editor/styles.css"` is required for the editor, code blocks,
and math to render correctly. That stylesheet `@import`s `katex/dist/katex.min.css`
(and its fonts) by bare specifier, so import it through a bundler that resolves
CSS `@import`s from `node_modules` (Vite, webpack/css-loader, Next, etc.) — a
plain `<link>` won't resolve the KaTeX import.

### Peer dependencies

`react` and `react-dom` (18.3+ or 19) are peers. **`@tiptap/pm` (ProseMirror) and
`yjs` are also peers** so they stay single instances in your app — duplicate
copies break ProseMirror `instanceof` checks and Yjs's CRDT (the editor accepts a
host-supplied `Y.Doc`). Modern package managers (`pnpm`, `npm 7+`) auto-install
peers; if yours doesn't, add them:

```bash
pnpm add @hiermark/editor react react-dom @tiptap/pm yjs
```

## Highlights

- **Stable block ids** on every structural block; a tree-shaped `snapshot`
  (headings contain the blocks beneath them) drives branching and annotations.
- **Annotations** — a registry of recognizers emits typed hits (citations,
  mentions, URLs, tasks) rendered as inline pills / chips / a `@`-type-ahead,
  without ever changing the markdown.
- **Rich content** — inline + display KaTeX math (click to edit the LaTeX),
  highlighted code blocks (copy + language picker + soft-wrap), GFM tables, and
  images uploaded through a host `onImageUpload` handler.
- **Links** — click a link or press `Mod-k` to edit it; dangerous schemes are
  stripped (a built-in `Sanitize` extension).
- **Source mode** — `handle.setMode("source")` swaps to a raw-markdown textarea
  and re-parses, preserving block ids.
- **Collaboration** — opt-in Yjs/Hocuspocus binding with visible remote cursors,
  bounded reconnect, and lifecycle callbacks.
- **Theming** — every visual is a CSS variable you can override.

## Collaboration

```tsx
<HiermarkEditor
  surfaceId="s1"
  value={{ kind: "markdown", markdown }}
  onChange={(e) => {
    if (e.origin === "local") scheduleSave(); // not on every peer keystroke
  }}
  collaboration={{
    enabled: true,
    provider: "hocuspocus",
    url: "wss://collab.example.com",
    documentName: `doc-${id}`,
    token: () => fetchCollabToken(id), // string, or a (sync / async) resolver
    seed: false, // the server seeds the document
    initialSyncTimeoutMs: 8000,
    onStatusChange: setStatus,
    onUnsyncedChangesChange: setPending,
  }}
/>
```

**Status, for the whole session.** `onStatusChange` reports every transition
while the editor is mounted, not only the first connect:

| status           | meaning                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------- |
| `"connecting"`   | opening the transport (first connect, a retry, or a reconnect after a drop)              |
| `"connected"`    | the socket is open; the document has not synced yet                                      |
| `"synced"`       | the server's state has arrived; edits flow both ways                                     |
| `"disconnected"` | the transport dropped after it was up; the editor stays editable and merges on reconnect |
| `"closed"`       | the server closed this document while the socket stayed open (see below)                 |
| `"timedout"`     | no first sync within `initialSyncTimeoutMs`; `value` is shown read-only until it arrives |
| `"unauthorized"` | the server rejected the token (`onError` fires too)                                      |
| `"error"`        | connecting failed after `maxRetries` (default 3); the error state with Retry is shown    |

"Saved" is honestly `status === "synced"` **and** the last `onUnsyncedChangesChange`
count at `0` — the count stays above zero while disconnected or reconnecting.

**A document the server closes.** Hocuspocus `closeConnections(documentName)`
(a reset, or the document was deleted) closes one document and leaves the
socket open. The editor reports `"closed"` as soon as the server says so, and
stays mounted with its content; nothing typed reaches the server while closed.
By default it re-opens the document about half a second later, with a freshly
resolved token: `"connecting"`, then `"synced"` — or `"unauthorized"` (and
`onError`) if the server no longer serves it, which is where it stays. Set
`reattachOnServerClose: false` to stay on `"closed"` and decide yourself
(remove the surface, or remount the editor to reconnect). The editor also
stays on `"closed"` after `maxRetries` closes in a row with no sync in between.
A custom `runtime` provider takes part by emitting `close` while its transport
is up, and may implement `reattach()`; without it the editor re-opens the
document through `runtime.connect()`.

**`token`** is a string or a resolver. A resolver runs on every connect and
reconnect, so a short-lived JWT is never presented stale.

**Nothing is written before the first sync.** The editor binds to the shared
`Y.Doc` only once the provider has really synced. Until then it shows the
loading state, or — after `initialSyncTimeoutMs` — `value`, read-only, with no
handle and no change events.

**Seeding.** A never-opened document needs its first content from somewhere:

- `seed: false` — the server seeds it (e.g. in Hocuspocus `onLoadDocument`,
  into the `"default"` XML fragment, exported as `HIERMARK_COLLAB_FIELD`). The
  client only renders what the server sends.
- `seed: true` (default) — the client seeds from a markdown `value` after the
  first sync, if the document is empty and was never seeded. The seed is
  idempotent: clients that open the same new document at the same moment with
  the same `value` end up with one copy, not one each. It records itself in the
  document's `hiermark` map (`HIERMARK_COLLAB_META`), so a document its users
  later emptied is not re-seeded.

**`onChange` carries its origin.** `event.origin` is `"local"` (this user or
this host) or `"remote"` (a collaborator, through the shared document). The
initial render of a shared document, its seed and the block-id stamp are mount
mechanics and do not fire `onChange` at all.

A custom transport plugs in as `collaboration.runtime`; see
`HiermarkCollaborationProvider` for the events the editor listens to.

## Markdown fidelity

What the editor writes is what it reads back — the test suite re-parses its own
output. Worth knowing:

- A soft line break (a newline inside a paragraph) is a space; only a hard
  break (`two spaces + newline`, `\`) breaks the line.
- HTML the schema has no node for (`<sub>`, `<details>`, comments) is kept
  verbatim and shown as its source; it is never rendered as HTML. Hiermark's
  own `<!-- hiermark:… -->` id comments are dropped on load.
- `$…$` is math by the pandoc rule (no space just inside the delimiters, no
  digit after the closing `$`), so `$5 and $10` is two prices. A literal `$` is
  written as `\$` when a block holds more than one.
- Markdown that does not fit the schema (an image alone on a line, a heading
  inside a list item) is repaired on load rather than applied as is.

## Server-side markdown helpers (`@hiermark/editor/markdown`)

The grammar that powers stable ids, containment, checklists, citations, and
resource links is **pure** — no React, no Tiptap, no DOM. A host app's server
(a save-time reconciler, a collab worker, a git-sync CLI) usually needs the
_exact same_ implementation the client editor uses; sharing one source is the
only way to avoid definition drift, which is a silent data-loss bug.

Import those helpers from the dedicated subpath and the browser stack never
enters your module graph:

```ts
// Runs in a plain Node process / Route Handler — no react-dom required.
import {
  stripStableIds,
  inferContainmentFromMarkdown,
  parseChecklist,
  extractResourceLinks,
  fnv1a64Hex,
} from "@hiermark/editor/markdown";
```

The same symbols remain available from the package root (`@hiermark/editor`) for the
client; the root simply re-exports this module.

See the [live docs](https://mmcdermott.github.io/hiermark/) for runnable examples and
the full API. Released under the MIT license.
