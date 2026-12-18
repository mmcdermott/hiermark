import { describe, it, expect, vi } from "vitest";
import { SaveController, isRemoteChange } from "../src/saveController";
import type { HiermarkEditorHandle } from "@hiermark/editor";
import { defaultBehavior } from "../src/defaults";

/**
 * `@hiermark/editor` >= 0.6 reports `origin` on its change event. A
 * collaborator's edit is saved by the client that typed it, so by default it
 * must not mark the surface dirty on every other connected client.
 */
const handle = {} as HiermarkEditorHandle;

function controller(saveRemoteChanges?: boolean) {
  const saves = new SaveController({
    getSave: () => vi.fn(async () => {}),
    getConfig: () => ({
      debounceMs: 800,
      retryDelayMs: 1000,
      retryMaxDelayMs: 30_000,
      ...(saveRemoteChanges === undefined ? {} : { saveRemoteChanges }),
    }),
    surfaceExists: () => true,
    onStateChange: () => {},
    onError: () => {},
  });
  // Edits only count once an editor is attached.
  for (const id of ["s", "a", "b", "c"]) saves.attach(id, handle);
  return saves;
}

describe("remote editor changes and autosave", () => {
  it("recognizes only an explicit remote origin", () => {
    expect(isRemoteChange({ origin: "remote" })).toBe(true);
    expect(isRemoteChange({ origin: "local" })).toBe(false);
    expect(isRemoteChange({})).toBe(false);
    expect(isRemoteChange(undefined)).toBe(false);
  });

  it("a remote change does not mark the surface dirty by default", () => {
    vi.useFakeTimers();
    const saves = controller();
    saves.markEdited("s", { origin: "remote" });
    expect(saves.isDirty("s")).toBe(false);
    saves.dispose();
    vi.useRealTimers();
  });

  it("a local change, or one from an editor that reports no origin, does", () => {
    vi.useFakeTimers();
    const saves = controller();
    saves.markEdited("a", { origin: "local" });
    saves.markEdited("b", {});
    saves.markEdited("c");
    expect(saves.isDirty("a")).toBe(true);
    expect(saves.isDirty("b")).toBe(true);
    expect(saves.isDirty("c")).toBe(true);
    saves.dispose();
    vi.useRealTimers();
  });

  it("saveRemoteChanges opts back in, and is off by default", () => {
    expect(defaultBehavior.saveRemoteChanges).toBe(false);
    vi.useFakeTimers();
    const saves = controller(true);
    saves.markEdited("s", { origin: "remote" });
    expect(saves.isDirty("s")).toBe(true);
    saves.dispose();
    vi.useRealTimers();
  });
});
