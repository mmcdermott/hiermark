import { Extension, getMarkRange } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

/** What a link interaction reports so the host can open an edit popover. */
export interface LinkEditTarget {
  /** Document range the link covers (or the selection, for a fresh link). */
  from: number;
  to: number;
  /** Current href, or "" when creating a link over a selection. */
  href: string;
  /** A DOM element to anchor the popover to (the `<a>` or the selection node). */
  element: HTMLElement;
  /**
   * Move focus to the URL field when the popover opens. True for `Mod-k` (the
   * user asked to edit the link). A click on a link only shows the popover:
   * the caret stays in the text, so what is typed next goes into the document
   * and not into the URL.
   */
  focus?: boolean;
}

export interface LinkEditorContext {
  onEdit: (target: LinkEditTarget) => void;
  /** A click landed somewhere that is not a link: close an open link popover. */
  onDismiss?: () => void;
}

export interface LinkEditorOptions {
  getContext: () => LinkEditorContext | null;
}

export const linkEditorKey = new PluginKey("hiermarkLinkEditor");

/**
 * Wires link editing UX: clicking a link opens the host's edit popover anchored
 * to it, and `Mod-k` over a selection opens it to create/edit a link. The actual
 * popover + `setLink`/`unsetLink` live in `HiermarkEditor`; this extension only
 * detects the interaction and resolves the link's range + DOM anchor.
 */
export const LinkEditor = Extension.create<LinkEditorOptions>({
  name: "hiermarkLinkEditor",

  addOptions() {
    return { getContext: () => null };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-k": () => {
        const ctx = this.options.getContext();
        const { state, view } = this.editor;
        const linkType = state.schema.marks.link;
        let { from, to } = state.selection;
        if (!ctx || !linkType) return false;
        if (state.selection.empty) {
          // The keyboard way to a link's editor: caret in the link, Mod-k.
          const range = getMarkRange(state.selection.$from, linkType);
          if (!range) return false;
          ({ from, to } = range);
        }
        // The first link in the range (the selection may start just before it).
        let href = "";
        state.doc.nodesBetween(from, to, (n) => {
          const mark = href ? undefined : n.marks.find((m) => m.type === linkType);
          if (mark) href = (mark.attrs.href as string) ?? "";
        });
        const node = view.domAtPos(from).node;
        const element = (node instanceof HTMLElement ? node : node.parentElement) ?? view.dom;
        ctx.onEdit({ from, to, href, element, focus: true });
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const getContext = this.options.getContext;
    return [
      new Plugin({
        key: linkEditorKey,
        props: {
          // `handleClick` gives the CLICKED position. This used to read the
          // selection, which at this point is still the one from before the
          // click: a click anywhere after the caret had been in a link opened
          // that link's popover (anchored to whatever was clicked), and the
          // first click on a link in an unfocused editor opened nothing.
          handleClick(view, pos, event) {
            const ctx = getContext();
            const linkType = view.state.schema.marks.link;
            if (!ctx || !linkType) return false;
            const target = event.target instanceof Element ? event.target : null;
            const anchor = target?.closest("a");
            if (!anchor || !view.dom.contains(anchor)) {
              ctx.onDismiss?.();
              return false;
            }
            const doc = view.state.doc;
            let range = getMarkRange(doc.resolve(pos), linkType);
            if (!range) {
              // The click resolved just outside the link's text (its padding,
              // a line edge): take the position from the element itself.
              try {
                const inside = view.posAtDOM(anchor, 0);
                range = getMarkRange(doc.resolve(inside + 1), linkType);
              } catch {
                range = undefined;
              }
            }
            if (!range) {
              ctx.onDismiss?.();
              return false;
            }
            const mark = doc.nodeAt(range.from)?.marks.find((m) => m.type === linkType);
            ctx.onEdit({
              from: range.from,
              to: range.to,
              href: (mark?.attrs.href as string) ?? "",
              element: anchor as HTMLElement,
              focus: false,
            });
            return false; // don't swallow the click (selection still updates)
          },
        },
      }),
    ];
  },
});
