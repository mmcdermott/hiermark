import { useMemo, useRef, useState } from "react";
import {
  HiermarkCanvas,
  type HiermarkBranchEdge,
  type HiermarkCanvasHandlers,
  type HiermarkSurface,
  type HiermarkSurfaceId,
} from "@hiermark/canvas";

/**
 * A bare canvas page for the Playwright layout/scroll/focus specs
 * (`e2e/canvas-layout.spec.mjs`), reached with `?fixture=canvas`. It is not
 * linked from the docs navigation. It behaves like a real host in the ways the
 * specs depend on: the canvas sits in a bounded-height box (so it scrolls on
 * its own), every save hands the canvas a NEW `branchEdges` array (hosts that
 * refetch after a save do exactly this), and topology handlers resolve after a
 * delay.
 *
 * Query parameters:
 * - `scenario=long` (default): a 60-paragraph root with one child branched from
 *   its heading. `scenario=siblings`: a short root with three sibling branches.
 * - `delay=<ms>`: how long create / reorder handlers take (default 80).
 */

const text = (value: string) => [{ type: "text", text: value }];

function longRoot(): HiermarkSurface {
  const paragraphs = Array.from({ length: 60 }, (_, i) => ({
    type: "paragraph",
    attrs: { dataBlockId: `blk_p${i}` },
    content: text(`Paragraph ${i}: the quick brown fox jumps over the lazy dog, again and again.`),
  }));
  return {
    id: "s_root",
    rootBlockId: "blk_root",
    title: "Long root",
    content: {
      kind: "tiptap-json",
      json: {
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 2, dataBlockId: "blk_h" }, content: text("Intro") },
          ...paragraphs,
        ],
      },
    },
  };
}

function shortRoot(): HiermarkSurface {
  return {
    id: "s_root",
    rootBlockId: "blk_root",
    title: "Short root",
    content: {
      kind: "tiptap-json",
      json: {
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 2, dataBlockId: "blk_h" }, content: text("Intro") },
          { type: "paragraph", attrs: { dataBlockId: "blk_p0" }, content: text("Body.") },
        ],
      },
    },
  };
}

const child = (id: string, title: string): HiermarkSurface => ({
  id,
  rootBlockId: `${id}_root`,
  title,
  content: { kind: "markdown", markdown: `${title} body.` },
});

const edge = (id: string, toSurfaceId: string, order: number): HiermarkBranchEdge => ({
  id,
  fromSurfaceId: "s_root",
  fromBlockId: "blk_h",
  toSurfaceId,
  order,
});

function initialState(scenario: string): {
  surfaces: Record<HiermarkSurfaceId, HiermarkSurface>;
  branchEdges: HiermarkBranchEdge[];
} {
  if (scenario === "siblings") {
    return {
      surfaces: {
        s_root: shortRoot(),
        s_a: child("s_a", "Alpha"),
        s_b: child("s_b", "Beta"),
        s_c: child("s_c", "Gamma"),
      },
      branchEdges: [edge("e_a", "s_a", 0), edge("e_b", "s_b", 1), edge("e_c", "s_c", 2)],
    };
  }
  return {
    surfaces: { s_root: longRoot(), s_child: child("s_child", "Child") },
    branchEdges: [edge("e_child", "s_child", 0)],
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function CanvasE2EFixture() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const scenario = params.get("scenario") ?? "long";
  const delay = Number(params.get("delay") ?? 80);

  const initial = useMemo(() => initialState(scenario), [scenario]);
  const [surfaces, setSurfaces] = useState(initial.surfaces);
  const [branchEdges, setEdges] = useState(initial.branchEdges);
  const [saves, setSaves] = useState(0);
  const counter = useRef(0);

  const handlers = useMemo<HiermarkCanvasHandlers>(
    () => ({
      saveSurface: async (payload) => {
        setSurfaces((s) =>
          s[payload.surfaceId]
            ? {
                ...s,
                [payload.surfaceId]: {
                  ...s[payload.surfaceId]!,
                  content: { kind: "tiptap-json", json: payload.content.tiptapJson },
                },
              }
            : s,
        );
        // A refetching host: same edges, new array identity, after every save.
        setEdges((e) => [...e]);
        setSaves((n) => n + 1);
      },
      createSurfaceFromBlock: async (event) => {
        await event.saveSourceSurface();
        await sleep(delay);
        const n = counter.current++;
        const id = `s_new${n}`;
        const surface = child(id, `New branch ${n}`);
        const created: HiermarkBranchEdge = {
          id: `e_new${n}`,
          fromSurfaceId: event.sourceSurfaceId,
          fromBlockId: event.sourceBlockId,
          toSurfaceId: id,
          order: 0,
        };
        setSurfaces((s) => ({ ...s, [id]: surface }));
        setEdges((e) => [...e, created]);
        return { surface, edge: created, activate: true };
      },
      createSiblingSurface: async (event) => {
        const n = counter.current++;
        const id = `s_sib${n}`;
        const surface = child(id, `Sibling ${n}`);
        const created: HiermarkBranchEdge = {
          id: `e_sib${n}`,
          fromSurfaceId: event.fromSurfaceId,
          fromBlockId: event.fromBlockId,
          toSurfaceId: id,
          order: event.order ?? 0,
        };
        const shift = event.shiftedSiblingOrders ?? {};
        setSurfaces((s) => ({ ...s, [id]: surface }));
        setEdges((e) => [
          ...e.map((x) => (shift[x.id] != null ? { ...x, order: shift[x.id]! } : x)),
          created,
        ]);
        return { surface, edge: created, activate: true };
      },
      reorderBranchSiblings: async ({ orderedEdgeIds }) => {
        // Every list the canvas sends, for the specs to inspect.
        (window as unknown as { __reorders?: string[][] }).__reorders ??= [];
        (window as unknown as { __reorders: string[][] }).__reorders.push([...orderedEdgeIds]);
        await sleep(delay);
        const orderById = new Map(orderedEdgeIds.map((id, i) => [id, i]));
        let next: HiermarkBranchEdge[] = [];
        setEdges((e) => {
          next = e.map((x) => (orderById.has(x.id) ? { ...x, order: orderById.get(x.id)! } : x));
          return next;
        });
        return next;
      },
    }),
    [delay],
  );

  return (
    <div
      data-testid="canvas-fixture"
      data-saves={saves}
      style={{ height: 600, margin: 16, display: "flex", flexDirection: "column" }}
    >
      <HiermarkCanvas
        className="canvas-fixture-canvas"
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={branchEdges}
        handlers={handlers}
        onOperationError={(e) => console.error("canvas operation error", e.type, e)}
      />
    </div>
  );
}
