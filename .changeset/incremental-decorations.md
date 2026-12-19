---
"@hiermark/editor": patch
---

A document change now decorates only what changed, instead of every block (#138).

The gutter, fold and annotation plugins find the one range that differs between the old and the new document by node identity, move every other decoration along with the text, and decorate only that range again. This covers typing, Enter, paste, undo and redo, `setContent` and a collaborator's edit arriving through Yjs — a remote edit used to rebuild everything, because it arrives as a single step replacing the whole document. In jsdom a keystroke in a 1,000-block document went from about 4.4 ms to 0.9 ms, in a 5,000-block one from about 95 ms to 14 ms, and Enter from 760 ms to about 180 ms; what is left is ProseMirror's own view update, not the editor's plugins.

Nothing changes in what is rendered or in the API. Three things are done differently underneath:

- The `hiermark-block` class on paragraphs, headings, quotes and list items is set by a node view that renders the node exactly as its schema does, not by a node decoration per block. A node view of your own for one of those node types still takes precedence; the editor notices and decorates that type as before.
- A recognizer is run again for a block when its text changed or when the edit moved it in the block tree (its `parentId`, `childIds`, `order` or `depth`), no longer for every block on every structural edit.
- The syntax highlighter no longer walks the whole document twice per transaction when no code block is involved.

`pnpm -F @hiermark/editor bench` measures the per-keystroke cost against document size.
