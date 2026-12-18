import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { HiermarkCanvas } from "../src/HiermarkCanvas";
import type { HiermarkBranchEdge, HiermarkCanvasHandle, HiermarkSurface } from "../src/types";

afterEach(() => cleanup());
beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

const rootSurface: HiermarkSurface = {
  id: "s_root",
  rootBlockId: "blk_root",
  title: "Root",
  content: {
    kind: "tiptap-json",
    json: {
      type: "doc",
      content: ["blk_a", "blk_b"].map((id) => ({
        type: "paragraph",
        attrs: { dataBlockId: id },
        content: [{ type: "text", text: id }],
      })),
    },
  },
};
const child: HiermarkSurface = {
  id: "s_child",
  rootBlockId: "s_child_root",
  title: "Child",
  content: { kind: "markdown", markdown: "Child." },
};
const edges: HiermarkBranchEdge[] = [
  { id: "e1", fromSurfaceId: "s_root", fromBlockId: "blk_a", toSurfaceId: "s_child", order: 0 },
];

describe("telling a surface change from a block change (#114)", () => {
  it("tags onActiveChange with a reason and fires onActiveSurfaceChange for surfaces only", async () => {
    const onActiveChange = vi.fn();
    const onActiveSurfaceChange = vi.fn();
    let handle: HiermarkCanvasHandle | null = null;
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: rootSurface, s_child: child }}
        branchEdges={edges}
        handlers={{}}
        onActiveChange={onActiveChange}
        onActiveSurfaceChange={onActiveSurfaceChange}
        onReady={(h) => {
          handle = h;
        }}
      />,
    );
    await waitFor(() => expect(container.querySelector(".tiptap")).not.toBeNull());
    await waitFor(() => expect(handle).not.toBeNull());
    onActiveChange.mockClear();
    onActiveSurfaceChange.mockClear();

    // Moving between blocks of the active surface is a "block" change.
    act(() => handle!.focusBlock("s_root", "blk_b"));
    expect(onActiveChange).toHaveBeenLastCalledWith({
      surfaceId: "s_root",
      blockId: "blk_b",
      reason: "block",
    });
    act(() => handle!.focusBlock("s_root", "blk_a"));
    expect(onActiveChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ blockId: "blk_a", reason: "block" }),
    );
    expect(onActiveSurfaceChange).not.toHaveBeenCalled();

    // Activating another surface is a "surface" change, reported on both.
    act(() => handle!.focusSurface("s_child"));
    expect(onActiveChange).toHaveBeenLastCalledWith({
      surfaceId: "s_child",
      blockId: null,
      reason: "surface",
    });
    expect(onActiveSurfaceChange).toHaveBeenCalledTimes(1);
    expect(onActiveSurfaceChange).toHaveBeenCalledWith({
      surfaceId: "s_child",
      previousSurfaceId: "s_root",
    });
  });
});
