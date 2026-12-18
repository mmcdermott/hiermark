import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { render, waitFor, cleanup, fireEvent, act } from "@testing-library/react";
import { HiermarkCanvas } from "../src/HiermarkCanvas";
import type {
  HiermarkCanvasHandle,
  HiermarkCanvasOperationError,
  HiermarkCreateSurfaceResult,
  HiermarkSurface,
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
const ROOT = { s_root: surface("s_root", "# Root\n\nBranch me.", "Root") };
const created = (): HiermarkCreateSurfaceResult => ({
  surface: surface("s_new", "New.", "New"),
  edge: { id: "e_new", fromSurfaceId: "s_root", fromBlockId: "b", toSurfaceId: "s_new", order: 0 },
  activate: true,
});

async function branchButton(container: HTMLElement) {
  let button: HTMLElement | null = null;
  await waitFor(() => {
    button = container.querySelector<HTMLElement>(".hiermark-branch-button");
    expect(button).not.toBeNull();
  });
  return button!;
}
const rootCard = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('.hiermark-surface[data-surface-id="s_root"]')!;

describe("topology operations time out (#115)", () => {
  it("clears pending and reports an error when a handler never settles", async () => {
    let resolveLate: (r: HiermarkCreateSurfaceResult) => void = () => {};
    const createSurfaceFromBlock = vi.fn(
      () => new Promise<HiermarkCreateSurfaceResult>((resolve) => (resolveLate = resolve)),
    );
    const errors: HiermarkCanvasOperationError[] = [];
    let handle: HiermarkCanvasHandle | null = null;
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={ROOT}
        branchEdges={[]}
        handlers={{ createSurfaceFromBlock }}
        behavior={{ operationTimeoutMs: 5000 }}
        onOperationError={(e) => errors.push(e)}
        onReady={(h) => (handle = h)}
      />,
    );
    const button = await branchButton(container);
    vi.useFakeTimers();
    fireEvent.click(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(createSurfaceFromBlock).toHaveBeenCalledTimes(1);
    expect(rootCard(container).getAttribute("aria-busy")).toBe("true");

    // A second click on the same affordance while the first is pending is a
    // duplicate, not a second branch.
    fireEvent.click(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(createSurfaceFromBlock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(rootCard(container).hasAttribute("aria-busy")).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ type: "create-branch", surfaceId: "s_root", timedOut: true });
    expect(String((errors[0]!.error as Error).message)).toMatch(/timed out after 5000 ?ms/);

    // The handler finally answers: the stale result is not acted on.
    await act(async () => {
      resolveLate(created());
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(handle!.getActivePath().activeSurfaceId).toBe("s_root");
    expect(errors).toHaveLength(1);

    // And the affordance works again.
    fireEvent.click(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(createSurfaceFromBlock).toHaveBeenCalledTimes(2);
  });

  it("operationTimeoutMs: 0 waits indefinitely", async () => {
    const createSurfaceFromBlock = vi.fn(() => new Promise<HiermarkCreateSurfaceResult>(() => {}));
    const errors: HiermarkCanvasOperationError[] = [];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={ROOT}
        branchEdges={[]}
        handlers={{ createSurfaceFromBlock }}
        behavior={{ operationTimeoutMs: 0 }}
        onOperationError={(e) => errors.push(e)}
      />,
    );
    const button = await branchButton(container);
    vi.useFakeTimers();
    fireEvent.click(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(errors).toEqual([]);
    expect(rootCard(container).getAttribute("aria-busy")).toBe("true");
  });
});
