import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

export const navigationKey = new PluginKey("hiermarkNavigation");

/** Move (or, with `extend`, stretch) the selection to one end of the document. */
function toDocumentEdge(view: EditorView, edge: "start" | "end", extend: boolean): boolean {
  const { state } = view;
  const target = edge === "start" ? Selection.atStart(state.doc) : Selection.atEnd(state.doc);
  const selection = extend
    ? TextSelection.between(state.selection.$anchor, target.$head, edge === "start" ? 1 : -1)
    : target;
  view.dispatch(state.tr.setSelection(selection).scrollIntoView());
  return true;
}

/** The closest focusable element around the editor (a host's card, panel, …). */
function focusableContainer(view: EditorView): HTMLElement | null {
  for (let el = view.dom.parentElement; el; el = el.parentElement) {
    // Keyboard-reachable only: a `tabindex="-1"` wrapper (a skip-link target,
    // a dialog body) is not somewhere a keyboard user can come back from.
    if (el.hasAttribute("tabindex") && el.tabIndex >= 0) return el;
  }
  return null;
}

export interface NavigationOptions {
  /** Whether one of the editor's popovers is open (Escape then belongs to it). */
  isPopoverOpen: () => boolean;
}

/**
 * Keyboard and focus behaviour the browser gets wrong (or does not have) in
 * this editor's DOM:
 *
 * - `Mod-Home` / `Mod-End` (and their Shift forms). Chromium's own Ctrl+Home
 *   does nothing when the first position of a contenteditable is a
 *   `contenteditable=false` element, which here is the first block's gutter.
 * - Keyboard focus. Tabbing into the editor focused it without a DOM
 *   selection for the same reason, so typing and arrow keys did nothing; the
 *   caret is put where the editor's selection is (the last caret, or the
 *   start of the document).
 * - `Escape` hands focus to the nearest focusable element around the editor,
 *   so a host that wraps the editor in a focusable card (the canvas does) has
 *   a keyboard way out — Tab indents inside a list. Without such a container
 *   Escape does nothing.
 * - A click on a task checkbox in an editor that does not have focus puts the
 *   caret in that item, not at the start of the document.
 */
export const Navigation = Extension.create<NavigationOptions>({
  name: "hiermarkNavigation",
  // After everything else bound to the same keys (suggestions, tables, lists).
  priority: 10,

  addOptions() {
    return { isPopoverOpen: () => false };
  },

  addKeyboardShortcuts() {
    const edge = (to: "start" | "end", extend: boolean) => () =>
      toDocumentEdge(this.editor.view, to, extend);
    return {
      "Mod-Home": edge("start", false),
      "Mod-End": edge("end", false),
      "Shift-Mod-Home": edge("start", true),
      "Shift-Mod-End": edge("end", true),
      Escape: () => {
        // An open popover takes Escape for itself (it closes).
        if (this.options.isPopoverOpen()) return false;
        const container = focusableContainer(this.editor.view);
        if (!container) return false;
        container.focus();
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    // Whether the pointer is down: a click sets its own selection.
    let pointerDown = false;
    return [
      new Plugin({
        key: navigationKey,
        view(view) {
          // In the capture phase: the task item's own listener (on the
          // checkbox) focuses the editor, which restores the editor's
          // selection — the document start, in an editor not yet clicked into.
          // Put the selection in the item first.
          const onChange = (event: Event) => {
            const target = event.target instanceof HTMLElement ? event.target : null;
            const item = target?.matches('input[type="checkbox"]')
              ? target.closest<HTMLElement>('ul[data-type="taskList"] > li')
              : null;
            if (!item || view.hasFocus() || !view.editable) return;
            try {
              // The end of the item's own line (its first textblock).
              const doc = view.state.doc;
              const first = Selection.findFrom(doc.resolve(view.posAtDOM(item, 0)), 1, true);
              if (!first) return;
              view.dispatch(
                view.state.tr.setSelection(TextSelection.create(doc, first.$head.end())),
              );
            } catch {
              // An item the view cannot place: leave the selection alone.
            }
          };
          view.dom.addEventListener("change", onChange, true);
          return { destroy: () => view.dom.removeEventListener("change", onChange, true) };
        },
        props: {
          handleDOMEvents: {
            mousedown() {
              pointerDown = true;
              const release = () => {
                pointerDown = false;
                window.removeEventListener("mouseup", release, true);
              };
              window.addEventListener("mouseup", release, true);

              return false;
            },
            focus(view) {
              if (pointerDown) return false;
              // Let the browser (and ProseMirror's own focus handling) settle,
              // then make sure there is a caret in the editor.
              setTimeout(() => {
                if (view.isDestroyed || !view.hasFocus() || pointerDown) return;
                const selection = view.dom.ownerDocument.getSelection();
                const inEditor =
                  !!selection &&
                  selection.rangeCount > 0 &&
                  view.dom.contains(selection.anchorNode);
                if (inEditor) return;
                view.dispatch(view.state.tr.setSelection(view.state.selection));
                view.focus();
              }, 30);
              return false;
            },
          },
        },
      }),
    ];
  },
});
