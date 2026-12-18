import { StrictMode } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, waitFor, act, fireEvent } from "@testing-library/react";
import * as Y from "yjs";

import { createHocuspocusCollab } from "../src/collab/hocuspocus";
import type { HocuspocusProviderInit } from "../src/collab/hocuspocus";
import { FakeProvider, Network, mountClient, serverDoc } from "./collab-harness";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("collaboration status for the whole session (#127)", () => {
  it("reports connecting → connected → synced, then every drop and recovery", async () => {
    const provider = new FakeProvider();
    const c = mountClient("# T", { provider });
    await waitFor(() => expect(c.statuses).toEqual(["connecting", "connected"]));
    expect(c.handle()).toBeNull(); // not mounted before the first sync
    act(() => provider.sync());
    await c.ready();
    expect(c.statuses).toEqual(["connecting", "connected", "synced"]);

    // The server restarts after the first sync.
    act(() => provider.status("disconnected"));
    expect(c.statuses.at(-1)).toBe("disconnected");
    // The editor stays mounted, with its content.
    expect(c.handle()!.getMarkdown().trim()).toBe("# T");
    act(() => provider.status("connecting"));
    act(() => provider.status("connected"));
    act(() => provider.sync());
    expect(c.statuses).toEqual([
      "connecting",
      "connected",
      "synced",
      "disconnected",
      "connecting",
      "connected",
      "synced",
    ]);
    expect(c.readyCount()).toBe(1); // no remount across the reconnect
  });

  it("surfaces unsynced-change counts for the whole session", async () => {
    const provider = new FakeProvider({ synced: true });
    provider.unsyncedChanges = 1;
    const counts: number[] = [];
    const c = mountClient("# T", {
      provider,
      collaboration: { onUnsyncedChangesChange: (n) => counts.push(n) },
    });
    await c.ready();
    expect(counts).toEqual([1]); // the value at connect
    act(() => provider.emit("unsyncedChanges", { number: 0 }));
    act(() => provider.status("disconnected"));
    act(() => provider.emit("unsyncedChanges", { number: 3 }));
    expect(counts).toEqual([1, 0, 3]);
  });

  it("a rejected token before the first sync shows the error state, not a blank editor", async () => {
    const first = new FakeProvider();
    const second = new FakeProvider();
    const providers = [first, second];
    const errors: Error[] = [];
    const ydoc = new Y.Doc();
    const c = mountClient("# T", {
      ydoc,
      collaboration: {
        runtime: { ydoc, connect: async () => providers.shift()! },
        onError: (e) => errors.push(e),
      },
    });
    await waitFor(() => expect(c.statuses).toContain("connected"));
    act(() => first.emit("authenticationFailed", { reason: "token expired" }));
    await waitFor(() => expect(c.container.querySelector(".hiermark-editor-error")).not.toBeNull());
    expect(c.statuses.at(-1)).toBe("unauthorized");
    expect(errors.map((e) => e.message)).toEqual([
      "collaboration authentication failed: token expired",
    ]);
    expect(c.container.textContent).toContain("token expired");
    expect(first.destroyed).toBe(true);
    expect(c.handle()).toBeNull();
    expect(c.container.querySelector(".ProseMirror")).toBeNull();

    // Retry opens a NEW provider (the host's token resolver runs again).
    fireEvent.click(c.container.querySelector(".hiermark-collab-retry")!);
    await waitFor(() => expect(c.statuses.at(-1)).toBe("connected"));
    act(() => second.sync());
    await c.ready();
    expect(c.statuses.at(-1)).toBe("synced");
  });

  it("a rejected token after the first sync keeps the editor and reports it", async () => {
    const provider = new FakeProvider({ synced: true });
    const errors: Error[] = [];
    const c = mountClient("# T", { provider, collaboration: { onError: (e) => errors.push(e) } });
    await c.ready();
    act(() => provider.emit("authenticationFailed", { reason: "expired" }));
    expect(c.statuses.at(-1)).toBe("unauthorized");
    expect(errors).toHaveLength(1);
    expect(provider.destroyed).toBe(false);
    expect(c.container.querySelector(".ProseMirror")).not.toBeNull();
    expect(c.handle()!.getMarkdown().trim()).toBe("# T");
  });

  it("stops listening when it unmounts", async () => {
    const provider = new FakeProvider({ synced: true });
    const c = mountClient("# T", { provider });
    await c.ready();
    expect(provider.listenerCount("status")).toBe(1);
    c.unmount();
    for (const event of ["status", "synced", "authenticationFailed", "unsyncedChanges"]) {
      expect(provider.listenerCount(event)).toBe(0);
    }
    await waitFor(() => expect(provider.destroyed).toBe(true));
  });
});

describe("the built-in Hocuspocus transport (#127)", () => {
  const config = {
    enabled: true,
    provider: "hocuspocus",
    url: "ws://collab.test",
    documentName: "doc-1",
  } as const;

  it("connect() resolves only when the socket is open", async () => {
    const provider = new FakeProvider();
    const runtime = createHocuspocusCollab(config, new Y.Doc(), () => provider);
    let resolved = false;
    const pending = runtime.connect().then((p) => {
      resolved = true;
      return p;
    });
    provider.status("connecting");
    await Promise.resolve();
    expect(resolved).toBe(false); // constructing a provider is not a connection
    provider.status("connected");
    expect(await pending).toBe(provider);
  });

  it("connect() rejects when the first attempt closes before opening", async () => {
    const provider = new FakeProvider();
    const runtime = createHocuspocusCollab(config, new Y.Doc(), () => provider);
    const pending = runtime.connect();
    provider.status("connecting");
    provider.emit("close", { event: { code: 1006 } });
    await expect(pending).rejects.toThrow(/could not reach the collaboration server/);
    expect(provider.destroyed).toBe(true);
  });

  it("passes a token resolver through, uncalled", () => {
    const seen: HocuspocusProviderInit[] = [];
    const token = vi.fn(async () => "jwt");
    const runtime = createHocuspocusCollab({ ...config, token }, new Y.Doc(), (init) => {
      seen.push(init);
      return new FakeProvider();
    });
    void runtime.connect();
    expect(seen[0]!.token).toBe(token);
    expect(seen[0]!.name).toBe("doc-1");
    expect(token).not.toHaveBeenCalled();
  });

  it("an unreachable server ends in the error state after the bounded retries", async () => {
    vi.spyOn(globalThis, "setTimeout");
    const ydoc = new Y.Doc();
    const made: FakeProvider[] = [];
    const runtime = createHocuspocusCollab(config, ydoc, () => {
      const p = new FakeProvider();
      made.push(p);
      queueMicrotask(() => p.emit("close", {}));
      return p;
    });
    const retries: number[] = [];
    const errors: Error[] = [];
    const c = mountClient("# T", {
      ydoc,
      collaboration: {
        runtime,
        maxRetries: 1,
        onRetry: (n) => retries.push(n),
        onError: (e) => errors.push(e),
      },
    });
    await waitFor(() => expect(c.statuses.at(-1)).toBe("error"), { timeout: 3000 });
    expect(retries).toEqual([1]);
    expect(made).toHaveLength(2);
    expect(errors).toHaveLength(1);
    expect(c.statuses).not.toContain("connected");
    expect(c.container.querySelector(".hiermark-collab-retry")).not.toBeNull();
  });
});

describe("before the first sync (#128)", () => {
  const VALUE = "# Saved title\n\nSaved body.";

  it("after the timeout shows `value` read-only and writes nothing to the Y.Doc", async () => {
    const net = new Network();
    const ydoc = net.join(new Y.Doc());
    const provider = new FakeProvider(); // connected, never syncs
    const c = mountClient(VALUE, {
      ydoc,
      provider,
      collaboration: { initialSyncTimeoutMs: 40 },
    });
    await waitFor(() => expect(c.statuses.at(-1)).toBe("timedout"));
    const pm = await waitFor(() => {
      const el = c.container.querySelector<HTMLElement>(".ProseMirror");
      if (!el) throw new Error("no view");
      return el;
    });
    // The saved content is visible — not a blank editor.
    expect(pm.textContent).toContain("Saved title");
    expect(pm.textContent).toContain("Saved body.");
    expect(pm.getAttribute("contenteditable")).toBe("false");
    expect(c.container.querySelector(".hiermark-collab-notice")).not.toBeNull();
    await new Promise((r) => setTimeout(r, 30)); // Tiptap's deferred `create` (the stamp)
    // Nothing reached the shared document, and the host was told nothing.
    expect(net.localUpdates.get(ydoc)).toBe(0);
    expect(ydoc.getXmlFragment("default").length).toBe(0);
    expect(c.handle()).toBeNull();
    expect(c.changes).toEqual([]);
  });

  it("a late sync brings exactly the server's document — no extra blank paragraph", async () => {
    const net = new Network();
    const ydoc = net.join(new Y.Doc());
    const provider = new FakeProvider();
    const c = mountClient(VALUE, { ydoc, provider, collaboration: { initialSyncTimeoutMs: 40 } });
    await waitFor(() => expect(c.statuses.at(-1)).toBe("timedout"));
    await new Promise((r) => setTimeout(r, 30));

    const fromServer = await serverDoc("# Server title\n\nServer body.");
    act(() => {
      Y.applyUpdate(ydoc, fromServer, net);
      provider.sync();
    });
    await c.ready();
    expect(c.statuses.at(-1)).toBe("synced");
    expect(c.handle()!.getMarkdown().trim()).toBe("# Server title\n\nServer body.");
    expect(c.editor().state.doc.childCount).toBe(2);
    expect(c.editor().isEditable).toBe(true);
    expect(c.container.querySelector(".hiermark-collab-notice")).toBeNull();
    expect(net.localUpdates.get(ydoc)).toBe(0);
  });

  it("does not time out a provider that is already synced", async () => {
    const c = mountClient("# T", { collaboration: { initialSyncTimeoutMs: 20 } });
    await c.ready();
    await new Promise((r) => setTimeout(r, 60));
    expect(c.statuses).toEqual(["connecting", "connected", "synced"]);
  });
});

describe("onChange says whose change it was (#129)", () => {
  it("nothing on mounting a populated document; remote edits are `remote`, typing is `local`", async () => {
    const net = new Network();
    const state = await serverDoc("# Title\n\nBody.");
    const aDoc = net.join(new Y.Doc());
    const bDoc = net.join(new Y.Doc());
    Y.applyUpdate(aDoc, state, net);
    Y.applyUpdate(bDoc, state, net);
    const a = mountClient("", { ydoc: aDoc, surfaceId: "a" });
    const b = mountClient("", { ydoc: bDoc, surfaceId: "b" });
    await a.ready();
    await b.ready();
    await new Promise((r) => setTimeout(r, 30));
    expect(a.changes).toEqual([]);
    expect(b.changes).toEqual([]);

    // A types; B is passive.
    act(() => {
      a.editor().commands.focus("end");
      a.editor().view.dispatch(a.editor().state.tr.insertText("!"));
    });
    act(() => net.flush());
    await waitFor(() => expect(b.handle()!.getMarkdown()).toContain("Body.!"));
    expect(a.changes.map((e) => e.origin)).toEqual(["local"]);
    expect(b.changes.map((e) => e.origin)).toEqual(["remote"]);
    expect(b.changes[0]!.surfaceId).toBe("b");

    // B types: local for B, remote for A.
    act(() => {
      b.editor().commands.focus("end");
      b.editor().view.dispatch(b.editor().state.tr.insertText("?"));
    });
    act(() => net.flush());
    expect(b.changes.map((e) => e.origin)).toEqual(["remote", "local"]);
    expect(a.changes.map((e) => e.origin)).toEqual(["local", "remote"]);
  });

  it("this client's own collaborative undo is `local`", async () => {
    const a = mountClient("# Title");
    await a.ready();
    act(() => {
      a.editor().commands.focus("end");
      a.editor().view.dispatch(a.editor().state.tr.insertText("!"));
    });
    act(() => void a.editor().commands.undo());
    expect(a.handle()!.getMarkdown().trim()).toBe("# Title");
    expect(a.changes.map((e) => e.origin)).toEqual(["local", "local"]);
  });

  it("without collaboration every change is `local`", async () => {
    const { mountEditor } = await import("./helpers");
    const origins: string[] = [];
    const m = await mountEditor("# T", { onChange: (e) => origins.push(e.origin) });
    act(() => m.editor.view.dispatch(m.editor.state.tr.insertText("x")));
    act(() => m.handle.setContent({ kind: "markdown", markdown: "# U" }));
    expect(origins).toEqual(["local", "local"]);
  });
});

describe("StrictMode (#142)", () => {
  it("a reconnect does not destroy the Y.Doc the editor owns", async () => {
    const destroy = vi.spyOn(Y.Doc.prototype, "destroy");
    const providers: FakeProvider[] = [];
    const runtime = {
      // No ydoc here and none in the config: the gate creates (and owns) one.
      ydoc: undefined,
      connect: async () => {
        const p = new FakeProvider({ synced: true });
        providers.push(p);
        return p;
      },
    };
    const c = mountClient("# T", {
      collaboration: { ydoc: undefined, runtime },
      wrap: (node) => <StrictMode>{node}</StrictMode>,
    });
    await c.ready();
    destroy.mockClear();
    // Anything that re-runs the connect cycle with a live provider: here a
    // changed sync timeout (the Retry button goes through the same cleanup).
    c.rerender({ ydoc: undefined, runtime, initialSyncTimeoutMs: 5000 });
    await waitFor(() => expect(providers.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(providers[0]!.destroyed).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(destroy).not.toHaveBeenCalled();
    // The reconnected editor still works on that document.
    await waitFor(() => expect(c.handle()!.getMarkdown().trim()).toBe("# T"));

    // A real unmount still cleans up the owned document.
    c.unmount();
    await waitFor(() => expect(destroy).toHaveBeenCalledTimes(1));
  });
});
