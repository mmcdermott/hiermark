import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";

import type {
  HiermarkCollaborationFlushResult,
  HiermarkCollaborationHocuspocusConfig,
  HiermarkCollaborationProvider,
  HiermarkCollaborationRuntime,
} from "../types";

/** What {@link createHocuspocusCollab} needs to construct a provider (injectable for tests). */
export interface HocuspocusProviderInit {
  url: string;
  name: string;
  document: Y.Doc;
  token?: string | (() => string | Promise<string>);
}

/** Builds the transport provider. Defaults to a real `HocuspocusProvider`. */
export type HocuspocusProviderFactory = (
  init: HocuspocusProviderInit,
) => HiermarkCollaborationProvider;

const defaultFactory: HocuspocusProviderFactory = ({ token, ...init }) => {
  const provider = new HocuspocusProvider({
    ...init,
    // One async shape for both resolver flavours (and a plain string as is).
    ...(token === undefined
      ? {}
      : { token: typeof token === "function" ? async () => token() : token }),
  });
  return Object.assign(provider, {
    // The server closed this document but the socket is still open: nothing
    // will re-open it (the provider only authenticates on a socket open). Do
    // what a socket open does — present a (fresh) token, then sync. NOT
    // detach()/attach(): detach sends a close message the server would replay
    // onto the connection the re-authentication creates.
    reattach: async () => {
      await provider.sendToken();
      provider.startSync();
    },
  }) as unknown as HiermarkCollaborationProvider;
};

/**
 * Build a Hocuspocus-backed collaboration runtime from a {@link HiermarkCollaborationConfig}.
 * The editor owns the Y.Doc; `connect()` opens the transport against it. The
 * server side must persist/load **raw `Uint8Array`** Yjs state, never a `Y.Doc`
 * (under a duplicated-yjs runtime a returned `Y.Doc` fails Hocuspocus's
 * `instanceof Doc` check and silently loads empty).
 *
 * `connect()` resolves once the socket is actually **open**, and rejects if the
 * first attempt closes before it opens (server down, wrong URL) — so the
 * editor's bounded retry / error UI can react. A provider that merely exists is
 * not a connection: constructing one never fails. After the first open the
 * provider reconnects on its own and reports drops through its `status` event.
 * A document the server closes while the socket stays open (Hocuspocus
 * `closeConnections(documentName)`) is reported through the provider's `close`
 * event and re-opened with the provider's `reattach()`.
 *
 * `token` may be a string or a (sync / async) resolver; a resolver is called on
 * every (re)connect, so short-lived JWTs stay fresh.
 */
export function createHocuspocusCollab(
  config: HiermarkCollaborationHocuspocusConfig,
  existingYdoc?: Y.Doc,
  createProvider: HocuspocusProviderFactory = defaultFactory,
): HiermarkCollaborationRuntime {
  const ydoc = existingYdoc ?? (config.ydoc as Y.Doc | undefined) ?? new Y.Doc();
  return {
    ydoc,
    connect(): Promise<HiermarkCollaborationProvider> {
      return new Promise((resolve, reject) => {
        let provider: HiermarkCollaborationProvider;
        try {
          provider = createProvider({
            url: config.url,
            name: config.documentName,
            document: ydoc,
            ...(config.token ? { token: config.token } : {}),
          });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        let settled = false;
        const settle = () => {
          settled = true;
          provider.off("status", onStatus);
          provider.off("close", onClosed);
          provider.off("disconnect", onClosed);
        };
        const onStatus = (event: { status?: string } | undefined) => {
          if (settled || event?.status !== "connected") return;
          settle();
          resolve(provider);
        };
        const onClosed = () => {
          if (settled) return;
          settle();
          provider.destroy();
          reject(new Error(`could not reach the collaboration server at ${config.url}`));
        };
        provider.on("status", onStatus);
        provider.on("close", onClosed);
        provider.on("disconnect", onClosed);
        // Already open (a shared / pre-connected socket): nothing to wait for.
        if (provider.synced) onStatus({ status: "connected" });
      });
    },
  };
}

/**
 * Tear down a provider, flushing unsynced changes first. Destroys immediately if
 * nothing is pending; otherwise waits for the unsynced count to drain to 0, with
 * a hard 3s cap so a wedged transport can't leak the provider. Resolves with the
 * outcome: `{ flushed: true }` when everything drained, or `{ flushed: false,
 * pendingChanges }` on timeout — so a host can warn about potentially lost edits.
 */
export function flushAndDestroy(
  provider: HiermarkCollaborationProvider,
): Promise<HiermarkCollaborationFlushResult> {
  return new Promise((resolve) => {
    if (!provider.hasUnsyncedChanges) {
      provider.destroy();
      resolve({ flushed: true });
      return;
    }
    let done = false;
    let lastPending: number | undefined;
    const onChanges = ({ number }: { number: number }) => {
      lastPending = number;
      if (number === 0) finalize(true);
    };
    const finalize = (flushed: boolean) => {
      if (done) return;
      done = true;
      provider.off("unsyncedChanges", onChanges);
      clearTimeout(timer);
      provider.destroy();
      resolve(flushed ? { flushed: true } : { flushed: false, pendingChanges: lastPending });
    };
    const timer = setTimeout(() => finalize(false), 3000);
    provider.on("unsyncedChanges", onChanges);
    // Close the TOCTOU gap: if the changes drained between the initial
    // `hasUnsyncedChanges` read and this subscription, the `unsyncedChanges`
    // event already fired and won't fire again — re-check so we don't wait the
    // full 3s and falsely report unflushed (potential-data-loss) changes.
    if (!provider.hasUnsyncedChanges) finalize(true);
  });
}
