import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { useState } from "react";
import { render, waitFor, cleanup, fireEvent, act } from "@testing-library/react";
import { HiermarkCanvas } from "../src/HiermarkCanvas";
import type {
  HiermarkBranchEdge,
  HiermarkCanvasHandle,
  HiermarkCanvasOperationError,
  HiermarkSaveStateEvent,
  HiermarkSurface,
  HiermarkSurfaceId,
} from "../src/types";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});
beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

const surface = (id: string, markdown: string, title?: string): HiermarkSurface => ({
  id,
  rootBlockId: `${id}_root`,
  ...(title ? { title } : {}),
  content: { kind: "markdown", markdown },
});

const ROOT = { s_root: surface("s_root", "# Root\n\nBody.", "Root") };
const TWO = {
  surfaces: { ...ROOT, s_child: surface("s_child", "# Child\n\nChild body.", "Child") },
  edges: [
    { id: "e1", fromSurfaceId: "s_root", fromBlockId: "blk_x", toSurfaceId: "s_child", order: 0 },
  ] as HiermarkBranchEdge[],
};

/** Simulate a real edit: PM handles synthetic keydown through its keymap. */
function typeEnter(container: HTMLElement) {
  fireEvent.keyDown(container.querySelector<HTMLElement>(".tiptap")!, { key: "Enter" });
}
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

type SaveFn = (payload: { surfaceId: string }) => Promise<void | boolean>;

async function mount(
  saveSurface: SaveFn,
  extra: {
    onOperationError?: (e: HiermarkCanvasOperationError) => void;
    onSaveStateChange?: (e: HiermarkSaveStateEvent) => void;
  } = {},
) {
  let handle: HiermarkCanvasHandle | null = null;
  const utils = render(
    <HiermarkCanvas
      rootSurfaceId="s_root"
      surfaces={ROOT}
      branchEdges={[]}
      handlers={{ saveSurface }}
      onReady={(h) => {
        handle = h;
      }}
      {...extra}
    />,
  );
  await waitFor(() => expect(utils.container.querySelector(".tiptap")).not.toBeNull());
  await waitFor(() => expect(handle).not.toBeNull());
  return { ...utils, handle: handle! as HiermarkCanvasHandle };
}

describe("failed saves are retried (#110)", () => {
  it("retries a rejected save with backoff until it succeeds, reporting the error once", async () => {
    let failures = 2;
    const saveSurface = vi.fn<SaveFn>(async () => {
      if (failures-- > 0) throw new Error("network down");
    });
    const errors: HiermarkCanvasOperationError[] = [];
    const states: HiermarkSaveStateEvent[] = [];
    const { container, handle } = await mount(saveSurface, {
      onOperationError: (e) => errors.push(e),
      onSaveStateChange: (e) => states.push(e),
    });

    vi.useFakeTimers();
    typeEnter(container);
    expect(handle.isDirty("s_root")).toBe(true);
    expect(handle.getSaveState("s_root")).toBe("dirty");
    await advance(900);
    expect(saveSurface).toHaveBeenCalledTimes(1);
    expect(handle.getSaveState("s_root")).toBe("failed");
    expect(handle.isDirty()).toBe(true);

    // The user has stopped typing. The canvas re-arms on its own: 1s, then 2s.
    await advance(1100);
    expect(saveSurface).toHaveBeenCalledTimes(2);
    expect(handle.getSaveState("s_root")).toBe("failed");
    await advance(1500);
    expect(saveSurface).toHaveBeenCalledTimes(2); // backoff doubled: not yet
    await advance(700);
    expect(saveSurface).toHaveBeenCalledTimes(3);
    expect(handle.getSaveState("s_root")).toBe("saved");
    expect(handle.isDirty()).toBe(false);

    // One error report per failure streak, not one per attempt.
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ type: "save-surface", surfaceId: "s_root" });
    expect(states.map((s) => s.state)).toEqual([
      "dirty",
      "saving",
      "failed",
      "saving",
      "failed",
      "saving",
      "saved",
    ]);
    expect(states.filter((s) => s.state === "failed").map((s) => s.attempt)).toEqual([1, 2]);
    expect(states.find((s) => s.state === "failed")!.error).toBeInstanceOf(Error);

    // Nothing more is sent once saved.
    await advance(60_000);
    expect(saveSurface).toHaveBeenCalledTimes(3);
  });

  it("treats a handler that resolves `false` as not saved: stays dirty and is asked again", async () => {
    let synced = false;
    const saveSurface = vi.fn<SaveFn>(async () => (synced ? undefined : false));
    const errors: HiermarkCanvasOperationError[] = [];
    const { container, handle } = await mount(saveSurface, {
      onOperationError: (e) => errors.push(e),
    });

    vi.useFakeTimers();
    typeEnter(container);
    await advance(900);
    expect(saveSurface).toHaveBeenCalledTimes(1);
    expect(handle.getSaveState("s_root")).toBe("dirty");
    expect(handle.isDirty("s_root")).toBe(true);
    await advance(1100);
    expect(saveSurface).toHaveBeenCalledTimes(2);
    expect(errors).toEqual([]); // a deferral is not an error

    // The host's collaboration layer reports "synced": it asks for a save NOW.
    synced = true;
    let flushed: boolean | null = null;
    await act(async () => {
      flushed = await handle.flush("s_root");
    });
    expect(flushed).toBe(true);
    expect(saveSurface).toHaveBeenCalledTimes(3);
    expect(handle.getSaveState("s_root")).toBe("saved");
  });

  it("flush() saves a dirty surface immediately and resolves when it has settled", async () => {
    const saveSurface = vi.fn<SaveFn>(async () => {});
    const { container, handle } = await mount(saveSurface);
    expect(await handle.flush()).toBe(true); // nothing dirty: no call
    expect(saveSurface).not.toHaveBeenCalled();

    typeEnter(container);
    let ok: boolean | null = null;
    await act(async () => {
      ok = await handle.flush();
    });
    expect(ok).toBe(true);
    expect(saveSurface).toHaveBeenCalledTimes(1); // no 800ms wait
    expect(handle.isDirty()).toBe(false);

    // The debounce timer that the edit armed must not send it a second time.
    await new Promise((r) => setTimeout(r, 950));
    expect(saveSurface).toHaveBeenCalledTimes(1);
  });

  it("flush() resolves false when the save fails, and force saves a clean surface", async () => {
    let fail = true;
    const saveSurface = vi.fn<SaveFn>(async () => {
      if (fail) throw new Error("nope");
    });
    const { container, handle } = await mount(saveSurface, { onOperationError: () => {} });
    typeEnter(container);
    let ok: boolean | null = null;
    await act(async () => {
      ok = await handle.flush("s_root");
    });
    expect(ok).toBe(false);
    expect(handle.getSaveState("s_root")).toBe("failed");

    fail = false;
    await act(async () => {
      ok = await handle.flush("s_root");
    });
    expect(ok).toBe(true);
    const calls = saveSurface.mock.calls.length;

    await act(async () => {
      ok = await handle.flush("s_root"); // clean: no call
    });
    expect(saveSurface).toHaveBeenCalledTimes(calls);
    await act(async () => {
      ok = await handle.flush("s_root", { force: true });
    });
    expect(ok).toBe(true);
    expect(saveSurface).toHaveBeenCalledTimes(calls + 1);
  });

  it("honors behavior.saveDebounceMs and saveRetryDelayMs: 0 (no automatic retry)", async () => {
    const saveSurface = vi.fn<SaveFn>(async () => {
      throw new Error("nope");
    });
    let handle: HiermarkCanvasHandle | null = null;
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={ROOT}
        branchEdges={[]}
        handlers={{ saveSurface }}
        behavior={{ saveDebounceMs: 100, saveRetryDelayMs: 0 }}
        onOperationError={() => {}}
        onReady={(h) => {
          handle = h;
        }}
      />,
    );
    await waitFor(() => expect(container.querySelector(".tiptap")).not.toBeNull());
    vi.useFakeTimers();
    typeEnter(container);
    await advance(150);
    expect(saveSurface).toHaveBeenCalledTimes(1);
    await advance(60_000);
    expect(saveSurface).toHaveBeenCalledTimes(1);
    expect(handle!.getSaveState("s_root")).toBe("failed");
  });
});

describe("no redundant saves (#111)", () => {
  it("does not save again on unmount once the debounced save has gone out", async () => {
    const saveSurface = vi.fn<SaveFn>(async () => {});
    const { container, unmount } = await mount(saveSurface);
    vi.useFakeTimers();
    typeEnter(container);
    await advance(900);
    vi.useRealTimers();
    await waitFor(() => expect(saveSurface).toHaveBeenCalledTimes(1));
    unmount();
    await new Promise((r) => setTimeout(r, 30));
    expect(saveSurface).toHaveBeenCalledTimes(1);
  });

  it("does not re-save an already-saved surface when another surface is activated", async () => {
    const saveSurface = vi.fn<SaveFn>(async () => {});
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={TWO.surfaces}
        branchEdges={TWO.edges}
        handlers={{ saveSurface }}
      />,
    );
    await waitFor(() => expect(container.querySelector(".tiptap")).not.toBeNull());
    vi.useFakeTimers();
    typeEnter(container);
    await advance(900);
    vi.useRealTimers();
    await waitFor(() => expect(saveSurface).toHaveBeenCalledTimes(1));

    const open = [...container.querySelectorAll<HTMLElement>(".hiermark-surface-open")].find((b) =>
      b.closest('[data-surface-id="s_child"]'),
    )!;
    fireEvent.click(open);
    await waitFor(() =>
      expect(
        container.querySelector('.hiermark-surface[data-surface-id="s_child"] .tiptap'),
      ).not.toBeNull(),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(saveSurface).toHaveBeenCalledTimes(1);
  });

  it("does not save a surface that was edited, saved and then deleted", async () => {
    const saveSurface = vi.fn<SaveFn>(async () => {});
    function Host() {
      const [surfaces, setSurfaces] = useState<Record<HiermarkSurfaceId, HiermarkSurface>>(
        TWO.surfaces,
      );
      const [edges, setEdges] = useState(TWO.edges);
      return (
        <HiermarkCanvas
          rootSurfaceId="s_root"
          surfaces={surfaces}
          branchEdges={edges}
          activeSurfaceId="s_child"
          handlers={{
            saveSurface,
            deleteSurface: async ({ surfaceId }) => {
              setSurfaces((s) =>
                Object.fromEntries(Object.entries(s).filter(([id]) => id !== surfaceId)),
              );
              setEdges((e) => e.filter((x) => x.toSurfaceId !== surfaceId));
            },
          }}
        />
      );
    }
    const { container } = render(<Host />);
    const child = () =>
      container.querySelector<HTMLElement>('.hiermark-surface[data-surface-id="s_child"]');
    await waitFor(() => expect(child()?.querySelector(".tiptap")).not.toBeNull());
    vi.useFakeTimers();
    fireEvent.keyDown(child()!.querySelector<HTMLElement>(".tiptap")!, { key: "Enter" });
    await advance(900);
    vi.useRealTimers();
    await waitFor(() => expect(saveSurface).toHaveBeenCalledTimes(1));

    fireEvent.click(child()!.querySelector<HTMLElement>(".hiermark-surface-delete")!);
    await waitFor(() => expect(child()).toBeNull());
    await new Promise((r) => setTimeout(r, 30));
    expect(saveSurface).toHaveBeenCalledTimes(1);
  });
});
