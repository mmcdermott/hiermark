import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, act, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";

import { mountEditor } from "./helpers";
import type { HiermarkUploadedImage } from "../src/types";

afterEach(() => cleanup());

const png = () => new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });

/** Fire a paste carrying `data` (by MIME type) and `files` at the editor. */
function paste(editor: Editor, data: Record<string, string>, files: File[]) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      files,
      items: [],
      types: Object.keys(data),
      getData: (type: string) => data[type] ?? "",
    },
  });
  act(() => void editor.view.dom.dispatchEvent(event));
}

const hasImage = (editor: Editor) => JSON.stringify(editor.getJSON()).includes('"image"');

describe("image paste (#134)", () => {
  it("a clipboard with text and a picture of it (Word, Excel) pastes the text", async () => {
    const upload = vi.fn(async () => ({ src: "https://cdn.example/x.png" }));
    const m = await mountEditor("", { onImageUpload: upload });
    act(() => void m.editor.commands.focus("end"));
    paste(
      m.editor,
      { "text/html": "<p>Quarterly <b>results</b></p>", "text/plain": "Quarterly results" },
      [png()],
    );
    expect(m.editor.state.doc.textContent).toBe("Quarterly results");
    expect(upload).not.toHaveBeenCalled();
    expect(hasImage(m.editor)).toBe(false);
  });

  it("an image-only clipboard still uploads (an <img> wrapper is not text)", async () => {
    const upload = vi.fn(async () => ({ src: "https://cdn.example/x.png" }));
    const m = await mountEditor("", { onImageUpload: upload });
    paste(m.editor, { "text/html": '<meta charset="utf-8"><img src="https://x/y.png">' }, [png()]);
    await waitFor(() => expect(hasImage(m.editor)).toBe(true));
    expect(upload).toHaveBeenCalledOnce();
  });

  it("inserts where the paste happened even if the document changed during the upload", async () => {
    let finish!: (img: HiermarkUploadedImage) => void;
    const upload = vi.fn(() => new Promise<HiermarkUploadedImage>((resolve) => (finish = resolve)));
    const m = await mountEditor("alpha\n\nbeta", { onImageUpload: upload });
    // Caret at the end of "beta"; paste an image there.
    act(() => void m.editor.commands.focus("end"));
    paste(m.editor, {}, [png()]);
    await waitFor(() => expect(upload).toHaveBeenCalledOnce());
    // While it uploads, a long paragraph lands ABOVE (a collaborator, or the user).
    act(() => {
      m.editor.view.dispatch(m.editor.state.tr.insertText("0123456789 0123456789 ", 1));
    });
    await act(async () => {
      finish({ src: "https://cdn.example/x.png" });
      await Promise.resolve();
    });
    await waitFor(() => expect(hasImage(m.editor)).toBe(true));
    const [first, second] = [m.editor.state.doc.child(0), m.editor.state.doc.child(1)];
    expect(first.textContent).toBe("0123456789 0123456789 alpha");
    // The image follows "beta", in beta's paragraph — not somewhere inside the first one.
    expect(second.textContent).toBe("beta");
    expect(second.lastChild!.type.name).toBe("image");
    expect(JSON.stringify(first.toJSON())).not.toContain('"image"');
  });

  it("several images keep their order", async () => {
    const upload = vi.fn(async (file: File) => ({ src: `https://cdn.example/${file.name}` }));
    const m = await mountEditor("x", { onImageUpload: upload });
    act(() => void m.editor.commands.focus("end"));
    const files = ["a.png", "b.png", "c.png"].map(
      (name) => new File([new Uint8Array([1])], name, { type: "image/png" }),
    );
    await act(async () => {
      await m.handle.uploadImages(files);
    });
    const srcs: string[] = [];
    m.editor.state.doc.descendants((node) => {
      if (node.type.name === "image") srcs.push(node.attrs.src as string);
    });
    expect(srcs.map((s) => s.split("/").pop())).toEqual(["a.png", "b.png", "c.png"]);
  });
});
