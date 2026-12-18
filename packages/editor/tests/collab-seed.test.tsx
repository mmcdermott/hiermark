import { describe, it, expect, afterEach } from "vitest";
import { cleanup, waitFor, act } from "@testing-library/react";
import * as Y from "yjs";

import { blockIds } from "./helpers";
import { FakeProvider, Network, mountClient, serverDoc } from "./collab-harness";

afterEach(() => cleanup());

const SEED = "# Title\n\nBody.";

describe("seeding a never-opened shared document (#126)", () => {
  it("two clients on SEPARATE Y.Docs that both seed end with one copy", async () => {
    const net = new Network();
    // Both have synced with a server that holds nothing, and neither has yet
    // heard of the other: the race the single-shared-doc test could not see.
    const a = mountClient(SEED, { ydoc: net.join(new Y.Doc()), surfaceId: "a" });
    const b = mountClient(SEED, { ydoc: net.join(new Y.Doc()), surfaceId: "b" });
    await a.ready();
    await b.ready();
    expect(a.handle()!.getMarkdown().trim()).toBe(SEED);
    expect(b.handle()!.getMarkdown().trim()).toBe(SEED);

    act(() => net.flush());

    await waitFor(() => {
      expect(a.handle()!.getMarkdown().trim()).toBe(SEED);
      expect(b.handle()!.getMarkdown().trim()).toBe(SEED);
    });
    // Same document, same block ids, on both sides.
    expect(blockIds(a.editor())).toEqual(blockIds(b.editor()));
    expect(a.editor().getJSON()).toEqual(b.editor().getJSON());
    expect(a.ydoc.getXmlFragment("default").length).toBe(2);
    expect(b.ydoc.getXmlFragment("default").length).toBe(2);

    // And it stays one copy once they edit and exchange again.
    act(() => {
      a.editor().commands.focus("end");
      a.editor().commands.insertContent(" More.");
    });
    act(() => net.flush());
    await waitFor(() => expect(b.handle()!.getMarkdown().trim()).toBe("# Title\n\nBody. More."));
    expect(a.handle()!.getMarkdown().trim()).toBe("# Title\n\nBody. More.");
  });

  it("three clients, a list-terminated seed: still one copy and one trailing paragraph", async () => {
    const md = "# T\n\n- one\n- two";
    const net = new Network();
    const clients = ["a", "b", "c"].map((id) =>
      mountClient(md, { ydoc: net.join(new Y.Doc()), surfaceId: id }),
    );
    for (const c of clients) await c.ready();
    act(() => net.flush());
    await waitFor(() => {
      for (const c of clients) expect(c.handle()!.getMarkdown().trim()).toBe(md);
    });
    const json = clients.map((c) => JSON.stringify(c.editor().getJSON()));
    expect(new Set(json).size).toBe(1);
    expect(clients[0]!.editor().state.doc.childCount).toBe(3); // heading, list, trailing ¶
  });

  it("a late client does not seed a document that already has content", async () => {
    const net = new Network();
    const a = mountClient(SEED, { ydoc: net.join(new Y.Doc()), surfaceId: "a" });
    await a.ready();
    const bDoc = net.join(new Y.Doc());
    act(() => net.flush());
    Y.applyUpdate(bDoc, Y.encodeStateAsUpdate(a.ydoc), net); // what the server sends on sync
    const b = mountClient("# Something else", { ydoc: bDoc, surfaceId: "b" });
    await b.ready();
    act(() => net.flush());
    expect(b.handle()!.getMarkdown().trim()).toBe(SEED);
    expect(a.handle()!.getMarkdown().trim()).toBe(SEED);
    expect(net.localUpdates.get(bDoc)).toBe(0);
  });

  it("does not re-seed a document its users emptied", async () => {
    const ydoc = new Y.Doc();
    const a = mountClient(SEED, { ydoc });
    await a.ready();
    act(() => void a.editor().commands.clearContent(true));
    expect(a.handle()!.getMarkdown().trim()).toBe("");
    a.unmount();
    const again = mountClient(SEED, { ydoc, surfaceId: "again" });
    await again.ready();
    expect(again.handle()!.getMarkdown().trim()).toBe("");
  });

  it("seed: false leaves the shared document untouched (the server seeds)", async () => {
    const net = new Network();
    const a = mountClient(SEED, {
      ydoc: net.join(new Y.Doc()),
      collaboration: { seed: false },
    });
    await a.ready();
    await new Promise((r) => setTimeout(r, 30)); // Tiptap's deferred `create`
    expect(a.handle()!.getMarkdown().trim()).toBe("");
    expect(net.localUpdates.get(a.ydoc)).toBe(0);
    expect(a.ydoc.getXmlFragment("default").length).toBe(0);
    expect(a.changes).toEqual([]);

    // The server's seed arrives afterwards: exactly that, no blank line before it.
    const fromServer = await serverDoc(SEED);
    act(() => Y.applyUpdate(a.ydoc, fromServer, net));
    await waitFor(() => expect(a.handle()!.getMarkdown().trim()).toBe(SEED));
    expect(a.editor().state.doc.childCount).toBe(2);
  });

  it("seed: false on an empty document: the first keystroke still gets a block id", async () => {
    const a = mountClient("", { collaboration: { seed: false } });
    await a.ready();
    act(() => {
      a.editor().view.dispatch(a.editor().state.tr.insertText("hello"));
    });
    expect(blockIds(a.editor())).toHaveLength(1);
    expect(blockIds(a.editor())[0]).toBeTruthy();
    expect(a.ydoc.getXmlFragment("default").length).toBe(1);
  });

  it("the seed is not reported as a change, and is in the first snapshot", async () => {
    const provider = new FakeProvider({ synced: true });
    const a = mountClient(SEED, { provider });
    await a.ready();
    await new Promise((r) => setTimeout(r, 30));
    expect(a.changes).toEqual([]);
    expect(a.handle()!.getSnapshot().blockOrder).toHaveLength(3); // root + 2
  });
});
