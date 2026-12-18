import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { useState } from "react";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { HiermarkCanvas } from "../src/HiermarkCanvas";
import type {
  HiermarkBranchEdge,
  HiermarkCanvasHandle,
  HiermarkCanvasHandlers,
  HiermarkCanvasLayoutConfig,
  HiermarkCanvasSlots,
  HiermarkSurface,
  HiermarkSurfaceHeaderProps,
} from "../src/types";

afterEach(() => cleanup());
beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

const BLOCKS = ["blk_a", "blk_b", "blk_c"];
const surfaces: Record<string, HiermarkSurface> = {
  s_root: {
    id: "s_root",
    rootBlockId: "blk_root",
    title: "Root",
    content: {
      kind: "tiptap-json",
      json: {
        type: "doc",
        content: BLOCKS.map((id) => ({
          type: "paragraph",
          attrs: { dataBlockId: id },
          content: [{ type: "text", text: id }],
        })),
      },
    },
  },
};
const edges: HiermarkBranchEdge[] = [];
for (let i = 0; i < 6; i++) {
  const id = `s_c${i}`;
  surfaces[id] = {
    id,
    rootBlockId: `${id}_root`,
    title: `Child ${i}`,
    content: { kind: "markdown", markdown: `Child ${i}.` },
  };
  edges.push({
    id: `e${i}`,
    fromSurfaceId: "s_root",
    fromBlockId: BLOCKS[i % 3]!,
    toSurfaceId: id,
    order: i,
  });
}

// Everything the host passes is referentially stable, as a careful host's is.
const renders: Record<string, number> = {};
function CountingHeader({ item }: HiermarkSurfaceHeaderProps) {
  renders[item.surface.id] = (renders[item.surface.id] ?? 0) + 1;
  return <div className="hdr">{item.surface.title}</div>;
}
const slots: HiermarkCanvasSlots = { SurfaceHeader: CountingHeader };
const handlers: HiermarkCanvasHandlers = { saveSurface: async () => {} };
const ALL_CONNECTORS = { showConnectors: "all" as const };
const childCounts = () =>
  Object.fromEntries(Object.entries(renders).filter(([id]) => id !== "s_root"));

/** A host that re-renders on every activation and passes inline callbacks. */
function Host({
  onHandle,
  layout,
}: {
  onHandle: (h: HiermarkCanvasHandle) => void;
  layout?: Partial<HiermarkCanvasLayoutConfig>;
}) {
  const [, setTicks] = useState(0);
  return (
    <HiermarkCanvas
      rootSurfaceId="s_root"
      surfaces={surfaces}
      branchEdges={edges}
      handlers={handlers}
      slots={slots}
      {...(layout ? { layout } : {})}
      onActiveChange={() => setTicks((n) => n + 1)}
      onOperationError={() => {}}
      onReady={onHandle}
    />
  );
}

describe("caret moves between blocks do not re-render the canvas (#113)", () => {
  it("re-renders only the active surface and keeps the projection identity", async () => {
    for (const k of Object.keys(renders)) delete renders[k];
    let handle: HiermarkCanvasHandle | null = null;
    const { container } = render(<Host onHandle={(h) => (handle = h)} />);
    await waitFor(() => expect(container.querySelector(".tiptap")).not.toBeNull());
    await waitFor(() => expect(handle).not.toBeNull());
    await waitFor(() => expect(container.querySelectorAll(".hiermark-surface")).toHaveLength(7));
    // Let mount-time work (snapshot seeding, connector measure) settle.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    const before = childCounts();
    const rootBefore = renders.s_root!;
    const columnsBefore = handle!.getColumns();
    const itemsBefore = columnsBefore.flatMap((c) => c.items);

    for (const blockId of ["blk_b", "blk_c", "blk_a", "blk_b"]) {
      act(() => handle!.focusBlock("s_root", blockId));
      expect(handle!.getActivePath().activeBlockId).toBe(blockId);
    }

    // The six inactive surfaces did not render again, four caret moves later.
    expect(childCounts()).toEqual(before);
    // The active surface did (it shows the active block) — but only it.
    expect(renders.s_root!).toBeGreaterThan(rootBefore);
    // The projection was not recomputed: same columns, same item objects.
    expect(handle!.getColumns()).toBe(columnsBefore);
    handle!
      .getColumns()
      .flatMap((c) => c.items)
      .forEach((item, i) => expect(item).toBe(itemsBefore[i]));
  });

  it("does not re-measure connectors when the visible edge set is unchanged", async () => {
    let handle: HiermarkCanvasHandle | null = null;
    const { container } = render(<Host onHandle={(h) => (handle = h)} layout={ALL_CONNECTORS} />);
    await waitFor(() => expect(container.querySelector(".tiptap")).not.toBeNull());
    await waitFor(() => expect(handle).not.toBeNull());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const root = container.querySelector<HTMLElement>(".hiermark-canvas")!;
    // A measure pass indexes every block element under the canvas root.
    let blockQueries = 0;
    const original = root.querySelectorAll.bind(root);
    root.querySelectorAll = ((selector: string) => {
      if (selector === "[data-block-id]") blockQueries += 1;
      return original(selector);
    }) as typeof root.querySelectorAll;

    for (const blockId of ["blk_b", "blk_c", "blk_a"]) {
      act(() => handle!.focusBlock("s_root", blockId));
    }
    expect(blockQueries).toBe(0);

    // Sanity: the spy does see a measure when the layout really changes.
    act(() => handle!.focusSurface("s_c0"));
    await waitFor(() => expect(blockQueries).toBeGreaterThan(0));
  });
});
