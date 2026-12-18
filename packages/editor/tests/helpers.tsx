import { render, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";

import { HiermarkEditor } from "../src/HiermarkEditor";
import type { HiermarkEditorHandle, HiermarkEditorProps } from "../src/types";

export interface Mounted {
  handle: HiermarkEditorHandle;
  editor: Editor;
  container: HTMLElement;
  rerender: (props?: Partial<HiermarkEditorProps>) => void;
  unmount: () => void;
}

/** Mount a `HiermarkEditor` on `markdown` and wait for its handle. */
export async function mountEditor(
  markdown: string,
  props: Partial<HiermarkEditorProps> = {},
): Promise<Mounted> {
  let handle: HiermarkEditorHandle | null = null;
  const base: HiermarkEditorProps = {
    surfaceId: "s1",
    rootBlockId: "blk_root",
    value: { kind: "markdown", markdown },
    ...props,
    onReady: (h) => {
      handle = h;
      props.onReady?.(h);
    },
  };
  const utils = render(<HiermarkEditor {...base} />);
  await waitFor(() => {
    if (!handle) throw new Error("editor not ready");
  });
  return {
    handle: handle!,
    editor: handle!.getUnsafeTiptapEditor() as Editor,
    container: utils.container,
    rerender: (next = {}) => utils.rerender(<HiermarkEditor {...base} {...next} />),
    unmount: utils.unmount,
  };
}

/** Markdown → editor → markdown, in a fresh editor each time. */
export async function roundtrip(markdown: string): Promise<string> {
  const m = await mountEditor(markdown);
  const out = m.handle.getMarkdown();
  m.unmount();
  return out;
}

/** The doc as compact JSON without block ids, for structural comparison. */
export function structure(editor: Editor): unknown {
  const strip = (n: unknown): unknown => {
    if (Array.isArray(n)) return n.map(strip);
    if (n && typeof n === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(n as Record<string, unknown>)) {
        if (k === "dataBlockId") continue;
        const s = strip(v);
        if (k === "attrs" && s && typeof s === "object" && Object.keys(s).length === 0) continue;
        out[k] = s;
      }
      return out;
    }
    return n;
  };
  return strip(editor.getJSON());
}

/** Every id-bearing block in the live doc, in order. */
export function blockIds(editor: Editor): (string | null)[] {
  const ids: (string | null)[] = [];
  editor.state.doc.descendants((node) => {
    if ("dataBlockId" in node.attrs) ids.push(node.attrs.dataBlockId as string | null);
  });
  return ids;
}
