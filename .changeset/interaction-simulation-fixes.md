---
"@hiermark/editor": minor
---

Fixes and improvements from the December 2026 interaction simulations.

Fixed:

- **Collaboration:** two people typing in one paragraph no longer scramble each other's text. `@tiptap/y-tiptap` is now `^3.3.3`; 3.3.2 put the local caret back at its old offset whenever a collaborator typed earlier in the same paragraph, so each character landed before the previous one (#177).
- **Links:** the link popover is resolved from the clicked position instead of the selection from before the click. Clicking away from a link closes its popover, a click that is not on a link never opens one, and the first click on a link in an unfocused editor opens it. Opening a popover closes any other (#151).
- Tabbing into the editor gives it a caret (#152); `Mod-Home` / `Mod-End` reach the ends of the document (#153).
- Branch-child chips sit in a strip of their own under the block instead of over its text (#154).
- `4 * 8 * 2` keeps its asterisks: emphasis input rules follow CommonMark flanking (#156).
- A heading's accessible name is its text (#160); block chips that open a popover are focusable buttons, `Alt-Enter` opens the annotation at the caret, and the popover stays anchored when its annotation is redrawn (#162); a task checkbox is named by its own line (#162); remote carets are `aria-hidden` (#163).
- Branch buttons rest at 3:1 contrast (fully opaque on touch devices) and are named after their block (#165).
- A selection extended across a folded heading, and Delete / Backspace at the edge of a folded section, open the section instead of deleting or joining hidden text (#167, #168).
- Underline is written as `<u>text</u>`; `++text++` is still read (#169).
- Text blocks render with `dir="auto"` (#170); an image that fails to load shows a placeholder with its alt text (#171).
- Clicking a task checkbox in an editor that never had focus no longer sends the next keystroke to the document start (#174).
- The code block's wrap control is labelled "Wrap", and the toggle now holds (#175); the caret keeps a scroll margin (#176).
- Under React StrictMode a discarded editor could empty the live editor's gutters.

Added:

- Pasted plain-text markdown is inserted as blocks (headings, lists, checklists, tables, fences); Shift+paste keeps it literal (#157). Checklist HTML from Google Docs and rendered GitHub markdown pastes as task items (#178).
- Typed `[text](url)` becomes a link; a typed header row + delimiter row becomes a table (#158).
- `foldPersistenceKey` (remember folds in `localStorage`) and `onCollapsedChange` (#166).
- `HiermarkBlockSlotProps.getBlockText()` for custom branch buttons.
- `Escape` moves focus from the editor to the nearest focusable element around it (#179).
- CSS variables `--hiermark-branch-rest-opacity` and `--hiermark-editor-padding-bottom`.

Behaviour changes to check in a host:

- Clicking a link shows its popover without focusing the URL field (so typing continues in the document); `Mod-k` focuses it.
- Accessible names changed: branch buttons are "Branch from: <text>" / "Add a sibling branch from: <text>" (the document-level button is unchanged), fold toggles are "Collapse section: <text>" / "Expand section: <text>", task checkboxes are the item's own text.
- A block chip whose annotation type has a `render` is a `<button>` (same classes and `data-annotation-*` attributes); inline annotations with a `render` gain `aria-haspopup` / `aria-keyshortcuts`.
- A block with branch children has the class `hiermark-block-branched` and reserves a strip under its text for the chips.
- The editor has `1.25em` of bottom padding (`--hiermark-editor-padding-bottom`).
