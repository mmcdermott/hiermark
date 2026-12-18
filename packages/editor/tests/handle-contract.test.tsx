import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, act, waitFor, fireEvent } from "@testing-library/react";

import { blockIds, mountEditor } from "./helpers";
import type { HiermarkEditorHandle, HiermarkSurfaceSnapshot } from "../src/types";

afterEach(() => cleanup());

const byText = (snap: HiermarkSurfaceSnapshot) =>
  Object.fromEntries(
    Object.values(snap.blocks)
      .filter((b) => b.id !== snap.rootBlockId)
      .map((b) => [b.textPreview, b.id]),
  );

describe("onReady hands out a finished handle, once (#137)", () => {
  it("getSnapshot() inside onReady already has the ids the document keeps", async () => {
    let atReady: HiermarkSurfaceSnapshot | null = null;
    const m = await mountEditor("# Title\n\nBody.\n\nTail.", {
      onReady: (h) => {
        atReady = h.getSnapshot();
      },
    });
    const idsAtReady = atReady!.blockOrder.filter((id) => id !== atReady!.rootBlockId);
    expect(idsAtReady).toHaveLength(3);
    // Let Tiptap's deferred `create` event (the old stamping point) run.
    await new Promise((r) => setTimeout(r, 20));
    const later = m.handle.getSnapshot();
    expect(later.blockOrder).toEqual(atReady!.blockOrder);
    for (const id of idsAtReady) expect(blockIds(m.editor)).toContain(id);
  });

  it("does not report the mount-time id stamp as a change", async () => {
    const onChange = vi.fn();
    await mountEditor("# Title\n\nBody.", { onChange });
    await new Promise((r) => setTimeout(r, 20));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("fires once even when title / surface props change, and the handle stays current", async () => {
    const handles: HiermarkEditorHandle[] = [];
    const m = await mountEditor("# Title\n\nBody.", {
      title: "One",
      onReady: (h) => handles.push(h),
    });
    expect(handles).toHaveLength(1);
    m.rerender({ title: "Two", onReady: (h) => handles.push(h) });
    m.rerender({ title: "Three", onReady: (h) => handles.push(h) });
    await new Promise((r) => setTimeout(r, 20));
    expect(handles).toHaveLength(1);
    const snap = handles[0]!.getSnapshot();
    expect(snap.blocks[snap.rootBlockId]!.textPreview).toBe("Three");
  });
});

describe("handle.setContent (#136)", () => {
  it("keeps the ids of unchanged and edited-in-place blocks", async () => {
    const m = await mountEditor("# Title\n\nFirst paragraph.\n\n- item one\n- item two");
    const before = byText(m.handle.getSnapshot());
    act(() =>
      m.handle.setContent({
        kind: "markdown",
        markdown: "# Title\n\nFirst paragraph, rewritten.\n\n- item one\n- item two\n\nNew tail.",
      }),
    );
    const after = byText(m.handle.getSnapshot());
    expect(after["Title"]).toBe(before["Title"]);
    expect(after["item one"]).toBe(before["item one"]);
    expect(after["item two"]).toBe(before["item two"]);
    expect(after["First paragraph, rewritten."]).toBe(before["First paragraph."]);
    expect(after["New tail."]).toBeTruthy();
    const ids = blockIds(m.editor);
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("emits exactly one change by default and none with emitUpdate: false", async () => {
    const onChange = vi.fn();
    const m = await mountEditor("# Title\n\nBody.", { onChange });
    act(() => m.handle.setContent({ kind: "markdown", markdown: "# Title\n\nBody two." }));
    expect(onChange).toHaveBeenCalledTimes(1);
    // The one event already carries the restored ids.
    const json = JSON.stringify(onChange.mock.calls[0]![0].content.json);
    for (const id of blockIds(m.editor)) expect(json).toContain(id!);
    act(() =>
      m.handle.setContent(
        { kind: "markdown", markdown: "# Title\n\nBody three." },
        { emitUpdate: false },
      ),
    );
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(m.handle.getMarkdown()).toContain("Body three.");
  });

  it("accepts tiptap-json and keeps ids there too", async () => {
    const m = await mountEditor("# Title\n\nBody.");
    const before = byText(m.handle.getSnapshot());
    act(() =>
      m.handle.setContent({
        kind: "tiptap-json",
        json: {
          type: "doc",
          content: [
            { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Title" }] },
            { type: "paragraph", content: [{ type: "text", text: "Other." }] },
          ],
        },
      }),
    );
    const after = byText(m.handle.getSnapshot());
    expect(after["Title"]).toBe(before["Title"]);
    expect(after["Other."]).toBe(before["Body."]);
  });

  it("in source mode, replaces the textarea too, so the next keystroke keeps it", async () => {
    const m = await mountEditor("old content");
    act(() => m.handle.setMode("source"));
    const textarea = () => m.container.querySelector("textarea")!;
    expect(textarea().value).toContain("old content");
    act(() => m.handle.setContent({ kind: "markdown", markdown: "host replacement" }));
    await waitFor(() => expect(textarea().value).toBe("host replacement"));
    fireEvent.change(textarea(), { target: { value: textarea().value + "!" } });
    expect(m.handle.getMarkdown()).toBe("host replacement!");
    expect(m.handle.getMarkdown()).not.toContain("old content");
  });
});
