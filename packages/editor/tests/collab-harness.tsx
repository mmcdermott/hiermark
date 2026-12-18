import { render, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";

import { HiermarkEditor } from "../src/HiermarkEditor";
import type {
  HiermarkCollaborationConfig,
  HiermarkCollaborationProvider,
  HiermarkCollaborationStatus,
  HiermarkEditorChangeEvent,
  HiermarkEditorHandle,
  HiermarkEditorProps,
} from "../src/types";

/** A provider driven by the test: it emits what a transport would. */
export class FakeProvider implements HiermarkCollaborationProvider {
  synced = false;
  unsyncedChanges = 0;
  destroyed = false;
  private handlers = new Map<string, Set<(...args: any[]) => void>>();

  constructor(opts: { synced?: boolean } = {}) {
    this.synced = opts.synced ?? false;
  }
  get hasUnsyncedChanges() {
    return this.unsyncedChanges > 0;
  }
  on(event: string, handler: (...args: any[]) => void) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(handler);
  }
  off(event: string, handler: (...args: any[]) => void) {
    this.handlers.get(event)?.delete(handler);
  }
  destroy() {
    this.destroyed = true;
  }
  emit(event: string, payload?: unknown) {
    for (const h of [...(this.handlers.get(event) ?? [])]) h(payload);
  }
  listenerCount(event: string) {
    return this.handlers.get(event)?.size ?? 0;
  }
  /** The server's state has arrived. */
  sync() {
    this.synced = true;
    this.emit("synced", { state: true });
  }
  status(status: "connecting" | "connected" | "disconnected") {
    if (status === "disconnected") {
      this.synced = false;
      this.emit("synced", { state: false });
    }
    this.emit("status", { status });
  }
}

/**
 * A "server" relaying Yjs updates between separate documents, on demand — so a
 * test decides exactly when each client learns what the others did.
 */
export class Network {
  private docs: Y.Doc[] = [];
  private queue: { to: Y.Doc; update: Uint8Array }[] = [];
  /** Local (non-relayed) updates each document has produced. */
  localUpdates = new Map<Y.Doc, number>();

  join(doc: Y.Doc): Y.Doc {
    this.docs.push(doc);
    this.localUpdates.set(doc, 0);
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      this.localUpdates.set(doc, (this.localUpdates.get(doc) ?? 0) + 1);
      for (const other of this.docs) if (other !== doc) this.queue.push({ to: other, update });
    });
    return doc;
  }
  /** Deliver everything in flight (and whatever that triggers), until quiet. */
  flush() {
    for (let guard = 0; this.queue.length && guard < 10_000; guard++) {
      const { to, update } = this.queue.shift()!;
      Y.applyUpdate(to, update, this);
    }
  }
}

export interface CollabClient {
  ydoc: Y.Doc;
  provider: FakeProvider;
  statuses: HiermarkCollaborationStatus[];
  changes: HiermarkEditorChangeEvent[];
  readyCount: () => number;
  handle: () => HiermarkEditorHandle | null;
  editor: () => Editor;
  ready: () => Promise<void>;
  container: HTMLElement;
  unmount: () => void;
  rerender: (collaboration?: Partial<HiermarkCollaborationConfig>) => void;
}

/** Mount one collaborating editor on its own Y.Doc with a test-driven provider. */
export function mountClient(
  markdown: string,
  opts: {
    ydoc?: Y.Doc;
    provider?: FakeProvider;
    collaboration?: Partial<HiermarkCollaborationConfig>;
    props?: Partial<HiermarkEditorProps>;
    surfaceId?: string;
    wrap?: (node: React.ReactElement) => React.ReactElement;
  } = {},
): CollabClient {
  const ydoc = opts.ydoc ?? new Y.Doc();
  const provider = opts.provider ?? new FakeProvider({ synced: true });
  const statuses: HiermarkCollaborationStatus[] = [];
  const changes: HiermarkEditorChangeEvent[] = [];
  let handle: HiermarkEditorHandle | null = null;
  let readyCount = 0;
  const element = (collaboration: Partial<HiermarkCollaborationConfig> = {}) => {
    const node = (
      <HiermarkEditor
        surfaceId={opts.surfaceId ?? "s"}
        rootBlockId="blk_root"
        value={{ kind: "markdown", markdown }}
        {...opts.props}
        collaboration={
          {
            enabled: true,
            documentName: "doc-1",
            ydoc,
            runtime: { ydoc, connect: async () => provider },
            onStatusChange: (s: HiermarkCollaborationStatus) => statuses.push(s),
            ...opts.collaboration,
            ...collaboration,
          } as HiermarkCollaborationConfig
        }
        onChange={(e) => changes.push(e)}
        onReady={(h) => {
          handle = h;
          readyCount += 1;
        }}
      />
    );
    return opts.wrap ? opts.wrap(node) : node;
  };
  const utils = render(element());
  return {
    ydoc,
    provider,
    statuses,
    changes,
    readyCount: () => readyCount,
    handle: () => handle,
    editor: () => handle!.getUnsafeTiptapEditor() as Editor,
    ready: () =>
      waitFor(() => {
        if (!handle) throw new Error("editor not ready");
      }),
    container: utils.container,
    unmount: utils.unmount,
    rerender: (collaboration) => utils.rerender(element(collaboration)),
  };
}

/** A Y.Doc as the server would hand it out: `markdown` already in it. */
export async function serverDoc(markdown: string): Promise<Uint8Array> {
  const ydoc = new Y.Doc();
  const c = mountClient(markdown, { ydoc, surfaceId: "server" });
  await c.ready();
  await waitFor(() => {
    if (!c.handle()!.getMarkdown().trim()) throw new Error("not seeded");
  });
  const state = Y.encodeStateAsUpdate(ydoc);
  c.unmount();
  return state;
}
