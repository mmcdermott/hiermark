import { describe, it, expect, afterEach } from "vitest";
import { cleanup, waitFor, act } from "@testing-library/react";
import * as Y from "yjs";

import { blockIds, mountEditor } from "./helpers";
import type { HiermarkCollaborationProvider } from "../src/types";

afterEach(() => cleanup());

// Markdown that parses to a document the schema does not accept (#124).
const TRIGGERS: [string, string, string][] = [
  ["an image alone on a line", "![alt](https://example.com/i.png)", "i.png"],
  ["an inline HTML comment", "a <!-- x --> b", "a"],
  ["a heading inside a list item", "- # heading", "heading"],
  ["an inline stable-id comment", "- [ ] task <!-- hiermark:task=abc -->", "task"],
];

describe("markdown that does not fit the schema (#124)", () => {
  it.each(TRIGGERS)("mounts a valid, id-stamped document from %s", async (_n, md, needle) => {
    const m = await mountEditor(md);
    expect(() => m.editor.state.doc.check()).not.toThrow();
    const ids = blockIds(m.editor);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every(Boolean)).toBe(true);
    expect(m.handle.getMarkdown()).toContain(needle);
    // Editing still works: Enter must not throw and must leave a valid doc.
    act(() => {
      m.editor.commands.focus("end");
      m.editor.commands.enter();
    });
    expect(() => m.editor.state.doc.check()).not.toThrow();
    expect(blockIds(m.editor).every(Boolean)).toBe(true);
  });

  it("wraps a top-level image in a paragraph and round-trips it", async () => {
    const m = await mountEditor("![alt](https://example.com/i.png)");
    const first = m.editor.state.doc.firstChild!;
    expect(first.type.name).toBe("paragraph");
    expect(first.firstChild!.type.name).toBe("image");
    const out = m.handle.getMarkdown();
    m.unmount();
    const again = await mountEditor(out);
    expect(again.editor.state.doc.firstChild!.firstChild!.type.name).toBe("image");
    expect(again.handle.getMarkdown()).toBe(out);
  });

  it.each(TRIGGERS)("source mode survives %s", async (_n, md, needle) => {
    const m = await mountEditor("start");
    act(() => m.handle.setMode("source"));
    const ta = m.container.querySelector("textarea")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(ta, md);
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(() => act(() => m.handle.setMode("rich"))).not.toThrow();
    expect(() => m.handle.getMarkdown()).not.toThrow();
    expect(m.handle.getMarkdown()).toContain(needle);
    await expect(m.handle.save()).resolves.toBeTruthy();
    expect(() => m.editor.state.doc.check()).not.toThrow();
  });

  it.each(TRIGGERS)("a collaborative seed of %s is not empty", async (_n, md, needle) => {
    const ydoc = new Y.Doc();
    const provider: HiermarkCollaborationProvider = {
      synced: true,
      hasUnsyncedChanges: false,
      on() {},
      off() {},
      destroy() {},
    };
    const m = await mountEditor(md, {
      collaboration: {
        enabled: true,
        documentName: "d",
        ydoc,
        runtime: { ydoc, connect: async () => provider },
      },
    });
    await waitFor(() => expect(m.handle.getMarkdown()).toContain(needle));
    expect(() => m.editor.state.doc.check()).not.toThrow();
  });
});
