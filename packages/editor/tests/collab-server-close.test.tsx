import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, waitFor, act } from "@testing-library/react";
import { Server } from "@hocuspocus/server";
import { WebSocket as NodeWebSocket } from "ws";
import * as Y from "yjs";

import { FakeProvider, mountClient } from "./collab-harness";

/**
 * #146: Hocuspocus `closeConnections(documentName)` closes ONE document with a
 * protocol message; the WebSocket stays open, so no `status` event follows.
 * These run against a real in-process Hocuspocus server and the built-in
 * transport.
 */
describe("a per-document server close, against a real Hocuspocus server (#146)", () => {
  let server: Server;
  let url: string;
  let rejectAuth = false;

  beforeEach(async () => {
    rejectAuth = false;
    // jsdom's Event is not the Event Node's built-in WebSocket dispatches.
    vi.stubGlobal("WebSocket", NodeWebSocket);
    server = new Server({
      quiet: true,
      port: 0,
      address: "127.0.0.1",
      stopOnSignals: false,
      async onAuthenticate() {
        if (rejectAuth) throw new Error("gone");
      },
    });
    await server.listen();
    url = `ws://127.0.0.1:${server.address.port}`;
  });
  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    await server.destroy();
  });

  const mount = (collaboration: Record<string, unknown> = {}) => {
    const errors: Error[] = [];
    const c = mountClient("# T", {
      collaboration: {
        provider: "hocuspocus",
        url,
        token: "t",
        documentName: "doc-1",
        runtime: undefined,
        onError: (e: Error) => errors.push(e),
        ...collaboration,
      } as never,
    });
    return Object.assign(c, { errors });
  };
  const serverState = () => Y.encodeStateVector(server.hocuspocus.documents.get("doc-1")!);

  it("reports closed, re-attaches on the open socket, and syncs later edits", async () => {
    const c = mount();
    await c.ready();
    await waitFor(() => expect(c.statuses.at(-1)).toBe("synced"));
    const before = c.statuses.length;

    server.hocuspocus.closeConnections("doc-1");
    await waitFor(() => expect(c.statuses.slice(before)).toEqual(["closed"]));
    // Mounted and intact while closed.
    expect(c.handle()!.getMarkdown().trim()).toBe("# T");
    await waitFor(
      () => expect(c.statuses.slice(before)).toEqual(["closed", "connecting", "synced"]),
      {
        timeout: 4000,
      },
    );
    // The socket never dropped, and the editor was not remounted.
    expect(c.statuses.slice(before)).not.toContain("disconnected");
    expect(c.readyCount()).toBe(1);

    // Edits made after the re-attach reach the server.
    act(() => c.handle()!.setContent({ kind: "markdown", markdown: "# T\n\nafter the close" }));
    await waitFor(() => expect(serverState()).toEqual(Y.encodeStateVector(c.ydoc)), {
      timeout: 4000,
    });
  });

  it("stays closed with reattachOnServerClose: false", async () => {
    const c = mount({ reattachOnServerClose: false });
    await c.ready();
    await waitFor(() => expect(c.statuses.at(-1)).toBe("synced"));
    server.hocuspocus.closeConnections("doc-1");
    await waitFor(() => expect(c.statuses.at(-1)).toBe("closed"));
    await new Promise((r) => setTimeout(r, 900));
    expect(c.statuses.at(-1)).toBe("closed");
    expect(c.container.querySelector(".ProseMirror")).not.toBeNull();
  });

  it("a document the server will not re-open ends on unauthorized, once", async () => {
    const c = mount();
    await c.ready();
    await waitFor(() => expect(c.statuses.at(-1)).toBe("synced"));
    const before = c.statuses.length;
    rejectAuth = true; // e.g. the document was deleted
    server.hocuspocus.closeConnections("doc-1");
    await waitFor(
      () => expect(c.statuses.slice(before)).toEqual(["closed", "connecting", "unauthorized"]),
      { timeout: 4000 },
    );
    await new Promise((r) => setTimeout(r, 900));
    expect(c.statuses.slice(before)).toEqual(["closed", "connecting", "unauthorized"]);
    expect(c.errors).toHaveLength(1);
  });
});

describe("a per-document server close, provider contract (#146)", () => {
  afterEach(() => cleanup());

  it("ignores the close event of a transport drop", async () => {
    const provider = new FakeProvider({ synced: true });
    const c = mountClient("# T", { provider });
    await c.ready();
    act(() => provider.status("disconnected"));
    act(() => provider.emit("close", { event: { code: 1006, reason: "" } }));
    expect(c.statuses).toEqual(["connecting", "connected", "synced", "disconnected"]);
  });

  it("calls the provider's reattach() and gives up after maxRetries closes without a sync", async () => {
    let reattached = 0;
    const provider = Object.assign(new FakeProvider({ synced: true }), {
      reattach: () => void (reattached += 1),
    });
    const c = mountClient("# T", { provider, collaboration: { maxRetries: 2 } });
    await c.ready();
    const close = () =>
      act(() => provider.emit("close", { event: { code: 1000, reason: "Reset Connection" } }));

    close();
    await waitFor(() => expect(reattached).toBe(1), { timeout: 2000 });
    close(); // closed again before it synced
    await waitFor(() => expect(reattached).toBe(2), { timeout: 2000 });
    close();
    await new Promise((r) => setTimeout(r, 900));
    expect(reattached).toBe(2);
    expect(c.statuses).toEqual([
      "connecting",
      "connected",
      "synced",
      "closed",
      "connecting",
      "closed",
      "connecting",
      "closed",
    ]);

    // A sync resets the budget.
    act(() => provider.sync());
    close();
    await waitFor(() => expect(reattached).toBe(3), { timeout: 2000 });
  });

  it("without reattach(), reconnects through runtime.connect()", async () => {
    const first = new FakeProvider({ synced: true });
    const second = new FakeProvider({ synced: true });
    const providers = [first, second];
    const ydoc = new Y.Doc();
    const c = mountClient("# T", {
      ydoc,
      collaboration: { runtime: { ydoc, connect: async () => providers.shift()! } },
    });
    await c.ready();
    act(() => first.emit("close", { event: { code: 1000, reason: "Reset Connection" } }));
    expect(c.statuses.at(-1)).toBe("closed");
    await waitFor(
      () => expect(c.statuses.slice(3)).toEqual(["closed", "connecting", "connected", "synced"]),
      {
        timeout: 2000,
      },
    );
    await waitFor(() => expect(first.destroyed).toBe(true));
    expect(c.handle()!.getMarkdown().trim()).toBe("# T");
  });

  it("does not re-attach after unmount", async () => {
    let reattached = 0;
    const provider = Object.assign(new FakeProvider({ synced: true }), {
      reattach: () => void (reattached += 1),
    });
    const c = mountClient("# T", { provider });
    await c.ready();
    act(() => provider.emit("close", { event: { code: 1000, reason: "Reset Connection" } }));
    c.unmount();
    expect(provider.listenerCount("close")).toBe(0);
    await new Promise((r) => setTimeout(r, 700));
    expect(reattached).toBe(0);
  });
});
