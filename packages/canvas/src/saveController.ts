import type { HiermarkEditorHandle, HiermarkEditorSavePayload } from "@hiermark/editor";

import type { HiermarkSaveStateEvent, HiermarkSurfaceId, HiermarkSurfaceSaveState } from "./types";

type SaveHandler = (payload: HiermarkEditorSavePayload) => Promise<void | boolean>;

export interface SaveControllerDeps {
  /** The host's current `handlers.saveSurface` (read at call time). */
  getSave(): SaveHandler | undefined;
  /** Current timing config (read at call time). */
  getConfig(): {
    debounceMs: number;
    retryDelayMs: number;
    retryMaxDelayMs: number;
    saveRemoteChanges?: boolean;
  };
  /** Whether the host still lists this surface — retries stop for removed ones. */
  surfaceExists(surfaceId: HiermarkSurfaceId): boolean;
  onStateChange(event: HiermarkSaveStateEvent): void;
  /** A save was rejected (reported once per failure streak). */
  onError(surfaceId: HiermarkSurfaceId, error: unknown): void;
}

interface Entry {
  /** The mounted editor, when there is one. */
  handle: HiermarkEditorHandle | null;
  /**
   * The content captured when the editor went away with unsaved edits — the
   * only copy of them once the editor is gone, so it is what later attempts
   * send until it is saved or superseded by a newer edit.
   */
  detached: Promise<HiermarkEditorSavePayload | null> | null;
  /** Bumped on every edit; `savedVersion` trails it while dirty. */
  editVersion: number;
  savedVersion: number;
  saving: boolean;
  /** Consecutive unsuccessful attempts (rejections and `false` deferrals). */
  attempts: number;
  /** Consecutive rejections, for the once-per-streak error report. */
  rejections: number;
  /** While a delete of this surface is pending: capture, but send nothing. */
  suspended: boolean;
  /** Save even though nothing is dirty (`flush(id, { force: true })`). */
  force: boolean;
  state: HiermarkSurfaceSaveState;
  timer: ReturnType<typeof setTimeout> | null;
  waiters: ((saved: boolean) => void)[];
}

/**
 * Owns the save lifecycle of every surface on a canvas: an explicit dirty flag,
 * the debounce, serialization (one save in flight per surface, newest content
 * wins), retry with exponential backoff, and the state the host can observe.
 *
 * It lives at the canvas level (not in a surface component) so the state
 * survives a surface's editor unmounting — which is exactly when unsaved edits
 * are most at risk.
 */
export class SaveController {
  private entries = new Map<HiermarkSurfaceId, Entry>();
  /** After the canvas unmounts: finish what is owed, but arm no more timers. */
  private disposed = false;

  constructor(private deps: SaveControllerDeps) {}

  private entry(surfaceId: HiermarkSurfaceId): Entry {
    let e = this.entries.get(surfaceId);
    if (!e) {
      e = {
        handle: null,
        detached: null,
        editVersion: 0,
        savedVersion: 0,
        saving: false,
        attempts: 0,
        rejections: 0,
        suspended: false,
        force: false,
        state: "saved",
        timer: null,
        waiters: [],
      };
      this.entries.set(surfaceId, e);
    }
    return e;
  }

  private dirty(e: Entry): boolean {
    return e.editVersion > e.savedVersion;
  }

  private setState(
    surfaceId: HiermarkSurfaceId,
    e: Entry,
    state: HiermarkSurfaceSaveState,
    error?: unknown,
  ) {
    // A repeated failure is a new event (the attempt count moved); any other
    // repeat is noise.
    if (e.state === state && state !== "failed") return;
    e.state = state;
    this.deps.onStateChange({
      surfaceId,
      state,
      attempt: e.attempts,
      ...(error !== undefined ? { error } : {}),
    });
  }

  private clearTimer(e: Entry) {
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
  }

  private settle(e: Entry, saved: boolean) {
    const waiters = e.waiters;
    e.waiters = [];
    for (const w of waiters) w(saved);
  }

  /** (Re)activate after a canvas remount (StrictMode double-invokes effects). */
  resume() {
    this.disposed = false;
  }

  /** The canvas is unmounting: stop every timer. In-flight work still completes. */
  dispose() {
    this.disposed = true;
    for (const e of this.entries.values()) this.clearTimer(e);
  }

  /** A surface's editor mounted. */
  attach(surfaceId: HiermarkSurfaceId, handle: HiermarkEditorHandle) {
    this.entry(surfaceId).handle = handle;
  }

  /**
   * A surface's editor is going away (de-expanded, navigated away from, or the
   * canvas unmounted). MUST be called while the editor can still serve
   * `save()`. Unsaved edits are captured and sent straight away; a clean
   * surface sends nothing.
   */
  detach(surfaceId: HiermarkSurfaceId) {
    const e = this.entries.get(surfaceId);
    if (!e) return;
    const handle = e.handle;
    e.handle = null;
    if (!handle) return;
    if (!this.dirty(e) && !e.force) {
      this.clearTimer(e);
      return;
    }
    // Capture NOW: handle.save() builds its payload synchronously, and the
    // editor is about to be destroyed.
    e.detached = handle.save().then(
      (payload) => payload,
      () => null, // torn down too far to capture — nothing left to send
    );
    this.clearTimer(e);
    this.run(surfaceId);
  }

  /**
   * The user edited a surface: mark it dirty and (re)arm the debounce.
   * The editor reported a change. `event` is its change event when there is
   * one: a collaborator's edit (`origin: "remote"`) is saved by the client
   * that typed it, so it is ignored here unless `saveRemoteChanges` is on.
   */
  markEdited(surfaceId: HiermarkSurfaceId, event?: unknown) {
    if (isRemoteChange(event) && !this.deps.getConfig().saveRemoteChanges) return;
    if (!this.deps.getSave()) return;
    const e = this.entry(surfaceId);
    // Changes before the editor is ready (its initial block-id stamping) are
    // mount mechanics, not user edits.
    if (!e.handle) return;
    e.editVersion += 1;
    e.detached = null; // the live editor now holds newer content
    if (!e.saving) this.setState(surfaceId, e, "dirty");
    this.clearTimer(e);
    e.timer = setTimeout(() => {
      e.timer = null;
      this.run(surfaceId);
    }, this.deps.getConfig().debounceMs);
  }

  isDirty(surfaceId?: HiermarkSurfaceId): boolean {
    if (surfaceId !== undefined) {
      const e = this.entries.get(surfaceId);
      return !!e && (this.dirty(e) || e.saving);
    }
    for (const e of this.entries.values()) if (this.dirty(e) || e.saving) return true;
    return false;
  }

  getState(surfaceId: HiermarkSurfaceId): HiermarkSurfaceSaveState {
    return this.entries.get(surfaceId)?.state ?? "saved";
  }

  /**
   * Save now (skipping the debounce / backoff wait) and resolve once settled:
   * `true` when nothing is left unsaved, `false` when the attempt failed or
   * was deferred by the host.
   */
  flush(surfaceId?: HiermarkSurfaceId, options?: { force?: boolean }): Promise<boolean> {
    const ids = surfaceId !== undefined ? [surfaceId] : [...this.entries.keys()];
    return Promise.all(ids.map((id) => this.flushOne(id, options?.force === true))).then(
      (results) => results.every(Boolean),
    );
  }

  private flushOne(surfaceId: HiermarkSurfaceId, force: boolean): Promise<boolean> {
    const e = this.entries.get(surfaceId);
    if (!e || !this.deps.getSave()) return Promise.resolve(!e || !this.dirty(e));
    if (force && (e.handle || e.detached)) e.force = true;
    if (!this.dirty(e) && !e.force && !e.saving) return Promise.resolve(true);
    const settled = new Promise<boolean>((resolve) => e.waiters.push(resolve));
    this.clearTimer(e);
    this.run(surfaceId);
    return settled;
  }

  /**
   * A delete of these surfaces is in flight: hold their saves (a write to a
   * surface the host is deleting is at best wasted, at worst resurrects it).
   * Follow with {@link SaveController.discard} on success or
   * {@link SaveController.unsuspend} on failure.
   */
  suspend(surfaceIds: Iterable<HiermarkSurfaceId>) {
    for (const id of surfaceIds) {
      const e = this.entries.get(id);
      if (!e) continue;
      e.suspended = true;
      this.clearTimer(e);
    }
  }

  /** The delete failed: the surfaces live on, so send what they still owe. */
  unsuspend(surfaceIds: Iterable<HiermarkSurfaceId>) {
    for (const id of surfaceIds) {
      const e = this.entries.get(id);
      if (!e || !e.suspended) continue;
      e.suspended = false;
      if (this.dirty(e)) this.run(id);
    }
  }

  /** Forget surfaces the host deleted: no retries, no teardown save. */
  discard(surfaceIds: Iterable<HiermarkSurfaceId>) {
    for (const id of surfaceIds) {
      const e = this.entries.get(id);
      if (!e) continue;
      this.clearTimer(e);
      this.entries.delete(id);
      this.settle(e, true);
    }
  }

  private scheduleRetry(surfaceId: HiermarkSurfaceId, e: Entry) {
    const { retryDelayMs, retryMaxDelayMs } = this.deps.getConfig();
    if (this.disposed || retryDelayMs <= 0 || e.timer) return;
    if (!this.deps.surfaceExists(surfaceId)) return;
    const delay = Math.min(retryDelayMs * 2 ** Math.max(0, e.attempts - 1), retryMaxDelayMs);
    e.timer = setTimeout(() => {
      e.timer = null;
      if (this.entries.get(surfaceId) !== e) return;
      if (!this.deps.surfaceExists(surfaceId)) return;
      this.run(surfaceId);
    }, delay);
  }

  private run(surfaceId: HiermarkSurfaceId) {
    const e = this.entries.get(surfaceId);
    const save = this.deps.getSave();
    if (!e || !save) return;
    // One save in flight per surface. The settle step below re-runs if newer
    // edits arrived meanwhile, so the latest content always wins.
    if (e.saving || e.suspended) return;
    if (!this.dirty(e) && !e.force) {
      this.settle(e, true);
      return;
    }
    const source: Promise<HiermarkEditorSavePayload | null> | null = e.handle
      ? e.handle.save()
      : e.detached;
    if (!source) {
      // Dirty with nothing to read the content from (cannot normally happen).
      this.settle(e, false);
      return;
    }
    this.clearTimer(e);
    const version = e.editVersion;
    e.saving = true;
    e.force = false;
    this.setState(surfaceId, e, "saving");

    const finish = (outcome: "saved" | "deferred" | "failed", error?: unknown) => {
      e.saving = false;
      if (this.entries.get(surfaceId) !== e) return; // discarded mid-save
      if (outcome === "saved") {
        e.savedVersion = Math.max(e.savedVersion, version);
        e.attempts = 0;
        e.rejections = 0;
        if (this.dirty(e)) {
          // More edits landed during the save: send them now (one follow-up).
          this.setState(surfaceId, e, "dirty");
          if (e.timer === null || !e.handle) this.run(surfaceId);
          return;
        }
        e.detached = null;
        this.setState(surfaceId, e, "saved");
        this.settle(e, true);
        return;
      }
      e.attempts += 1;
      if (outcome === "failed") {
        e.rejections += 1;
        this.setState(surfaceId, e, "failed", error);
        if (e.rejections === 1) this.deps.onError(surfaceId, error);
      } else {
        // The host declined for now ("not synced yet"): still unsaved, no error.
        e.rejections = 0;
        this.setState(surfaceId, e, "dirty");
      }
      this.settle(e, false);
      this.scheduleRetry(surfaceId, e);
    };

    void source
      .then((payload) => {
        if (!payload) {
          // The captured payload was lost with the editor: nothing to send.
          e.savedVersion = Math.max(e.savedVersion, version);
          return "saved" as const;
        }
        return save(payload).then((result) =>
          result === false ? ("deferred" as const) : ("saved" as const),
        );
      })
      .then(
        (outcome) => finish(outcome),
        (error: unknown) => finish("failed", error),
      );
  }
}

/**
 * True when an editor change event says it came from a collaborator rather
 * than this client. `@hiermark/editor` reports `origin` from 0.6; an event
 * without one (an older editor) counts as local.
 */
export function isRemoteChange(event: unknown): boolean {
  return (
    typeof event === "object" &&
    event !== null &&
    (event as { origin?: unknown }).origin === "remote"
  );
}
