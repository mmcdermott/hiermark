import { describe, it, expect } from "vitest";
import {
  projectHiermarkColumns,
  buildProjectionContext,
  projectColumnsFromContext,
} from "../src/topology/projectHiermarkColumns";
import { getHiermarkActivePath } from "../src/topology/getHiermarkActivePath";
import { buildIndices, collectDescendants } from "../src/topology/buildIndices";
import {
  areSameAnchorSiblings,
  computeSiblingInsert,
  reorderSiblingEdgesByIndex,
  reorderSiblingEdgesByIds,
  siblingEdges,
} from "../src/topology/reorderBranchSiblings";
import { pickDisplayMode } from "../src/topology/pathState";
import { resolveLayout } from "../src/defaults";
import type { HiermarkBranchEdge, HiermarkSurface, HiermarkSurfaceId } from "../src/types";
import type { HiermarkSurfaceSnapshot } from "@hiermark/editor";

const surface = (id: string, rootBlockId = `${id}_root`): HiermarkSurface => ({
  id,
  rootBlockId,
  content: { kind: "markdown", markdown: `# ${id}` },
});

function snapshot(surfaceId: string, blockOrder: string[]): HiermarkSurfaceSnapshot {
  const blocks: HiermarkSurfaceSnapshot["blocks"] = {};
  blockOrder.forEach((id, i) => {
    blocks[id] = {
      id,
      type: i === 0 ? "root" : "paragraph",
      parentId: i === 0 ? null : blockOrder[0]!,
      childIds: [],
      order: i,
      depth: i === 0 ? 0 : 1,
      textPreview: id,
      isEmpty: false,
    };
  });
  return { surfaceId, rootBlockId: blockOrder[0]!, blocks, blockOrder };
}

// §7.2 worked example: root has blocks A and B; branches off each, plus a second
// branch from A (a sibling).
const surfaces: Record<HiermarkSurfaceId, HiermarkSurface> = {
  s_root: surface("s_root", "blk_root"),
  s_a: surface("s_a"),
  s_a2: surface("s_a2"),
  s_b: surface("s_b"),
};
const edges: HiermarkBranchEdge[] = [
  { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
  { id: "e_a2", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a2", order: 1 },
  { id: "e_b", fromSurfaceId: "s_root", fromBlockId: "blk_B", toSurfaceId: "s_b", order: 0 },
];
const snapshots = { s_root: snapshot("s_root", ["blk_root", "blk_A", "blk_B"]) };

describe("projectHiermarkColumns", () => {
  it("places two branches from two different blocks in the next column", () => {
    const cols = projectHiermarkColumns({
      rootSurfaceId: "s_root",
      surfaces,
      branchEdges: [edges[0]!, edges[2]!], // A → s_a, B → s_b
      snapshotsBySurfaceId: snapshots,
      activeSurfaceId: "s_root",
    });
    // s_a2 is in `surfaces` but its edge is omitted here, so it is unreachable
    // from the root and now projects into a trailing `detached` column.
    const reachable = cols.filter((c) => !c.detached);
    expect(reachable).toHaveLength(2);
    expect(reachable[0]!.items.map((i) => i.surface.id)).toEqual(["s_root"]);
    expect(reachable[1]!.items.map((i) => i.surface.id)).toEqual(["s_a", "s_b"]);
    expect(cols.find((c) => c.detached)?.items.map((i) => i.surface.id)).toEqual(["s_a2"]);
  });

  it("orders same-block siblings by edge order, ahead of a later block's branch", () => {
    const cols = projectHiermarkColumns({
      rootSurfaceId: "s_root",
      surfaces,
      branchEdges: edges, // A→s_a(0), A→s_a2(1), B→s_b(0)
      snapshotsBySurfaceId: snapshots,
      activeSurfaceId: "s_root",
    });
    // block A (rank 1) before block B (rank 2); within A, order 0 then 1.
    expect(cols[1]!.items.map((i) => i.surface.id)).toEqual(["s_a", "s_a2", "s_b"]);
  });

  it("respects edge.order after a reorder", () => {
    const reordered = edges.map((e) =>
      e.id === "e_a" ? { ...e, order: 1 } : e.id === "e_a2" ? { ...e, order: 0 } : e,
    );
    const cols = projectHiermarkColumns({
      rootSurfaceId: "s_root",
      surfaces,
      branchEdges: reordered,
      snapshotsBySurfaceId: snapshots,
      activeSurfaceId: "s_root",
    });
    expect(cols[1]!.items.map((i) => i.surface.id)).toEqual(["s_a2", "s_a", "s_b"]);
  });

  describe("child order before the parent's editor has mounted (#112)", () => {
    // Document order is zzz then aaa — the opposite of the id strings.
    const lateSurfaces: Record<HiermarkSurfaceId, HiermarkSurface> = {
      s_root: surface("s_root", "blk_root"),
      s_first: surface("s_first"),
      s_second: surface("s_second"),
    };
    const lateEdges: HiermarkBranchEdge[] = [
      {
        id: "e1",
        fromSurfaceId: "s_root",
        fromBlockId: "blk_zzz",
        toSurfaceId: "s_first",
        order: 0,
      },
      {
        id: "e2",
        fromSurfaceId: "s_root",
        fromBlockId: "blk_aaa",
        toSurfaceId: "s_second",
        order: 0,
      },
    ];
    const project = (
      extra: Partial<Parameters<typeof projectHiermarkColumns>[0]> = {},
      branchEdges = lateEdges,
    ) =>
      projectHiermarkColumns({
        rootSurfaceId: "s_root",
        surfaces: lateSurfaces,
        branchEdges,
        snapshotsBySurfaceId: {},
        activeSurfaceId: "s_first", // the root's editor never mounted
        ...extra,
      })[1]!.items.map((i) => i.surface.id);

    it("uses the host-supplied block order when there is no snapshot", () => {
      expect(
        project({ blockOrderBySurfaceId: { s_root: ["blk_root", "blk_zzz", "blk_aaa"] } }),
      ).toEqual(["s_first", "s_second"]);
      expect(
        project({ blockOrderBySurfaceId: { s_root: ["blk_root", "blk_aaa", "blk_zzz"] } }),
      ).toEqual(["s_second", "s_first"]);
    });

    it("never falls back to comparing block-id strings: edge order, then the edges' own order", () => {
      // No snapshot, no host order: the two anchors tie on edge.order, so the
      // host's edge array order decides (it used to be localeCompare → aaa first).
      expect(project()).toEqual(["s_first", "s_second"]);
      expect(project({}, [...lateEdges].reverse())).toEqual(["s_second", "s_first"]);
      // A lower edge.order wins over array position.
      expect(
        project({}, [
          { ...lateEdges[0]!, order: 5 },
          { ...lateEdges[1]!, order: 2 },
        ]),
      ).toEqual(["s_second", "s_first"]);
    });

    it("a live snapshot still wins over the host-supplied order", () => {
      expect(
        project({
          blockOrderBySurfaceId: { s_root: ["blk_root", "blk_aaa", "blk_zzz"] },
          snapshotsBySurfaceId: { s_root: snapshot("s_root", ["blk_root", "blk_zzz", "blk_aaa"]) },
        }),
      ).toEqual(["s_first", "s_second"]);
    });

    it("keeps same-anchor siblings together and in edge order when unranked", () => {
      const three: HiermarkBranchEdge[] = [
        {
          id: "e1",
          fromSurfaceId: "s_root",
          fromBlockId: "blk_zzz",
          toSurfaceId: "s_first",
          order: 1,
        },
        {
          id: "e2",
          fromSurfaceId: "s_root",
          fromBlockId: "blk_aaa",
          toSurfaceId: "s_second",
          order: 0,
        },
        {
          id: "e3",
          fromSurfaceId: "s_root",
          fromBlockId: "blk_zzz",
          toSurfaceId: "s_third",
          order: 0,
        },
      ];
      const cols = projectHiermarkColumns({
        rootSurfaceId: "s_root",
        surfaces: { ...lateSurfaces, s_third: surface("s_third") },
        branchEdges: three,
        snapshotsBySurfaceId: {},
        activeSurfaceId: "s_first",
      });
      // zzz's group (min order 0, first in the array) leads; inside it 0 then 1.
      expect(cols[1]!.items.map((i) => i.surface.id)).toEqual(["s_third", "s_first", "s_second"]);
    });
  });

  it("marks active, ancestor, sibling, and unrelated path states", () => {
    const cols = projectHiermarkColumns({
      rootSurfaceId: "s_root",
      surfaces,
      branchEdges: edges,
      snapshotsBySurfaceId: snapshots,
      activeSurfaceId: "s_a",
    });
    const item = (id: string) => cols.flatMap((c) => c.items).find((i) => i.surface.id === id)!;
    expect(item("s_a").pathState).toBe("active");
    expect(item("s_root").pathState).toBe("ancestor");
    expect(item("s_a2").pathState).toBe("sibling"); // same anchor block A
    expect(item("s_b").pathState).toBe("unrelated"); // different anchor block
    expect(item("s_a").displayMode).toBe("expanded");
  });

  it("marks descendants of the active surface", () => {
    const deepEdges: HiermarkBranchEdge[] = [
      ...edges,
      { id: "e_deep", fromSurfaceId: "s_a", fromBlockId: "blk_x", toSurfaceId: "s_deep", order: 0 },
    ];
    const cols = projectHiermarkColumns({
      rootSurfaceId: "s_root",
      surfaces: { ...surfaces, s_deep: surface("s_deep") },
      branchEdges: deepEdges,
      snapshotsBySurfaceId: snapshots,
      activeSurfaceId: "s_root",
    });
    const sDeep = cols.flatMap((c) => c.items).find((i) => i.surface.id === "s_deep")!;
    expect(sDeep.pathState).toBe("descendant");
  });

  it("tolerates a stale anchor (block missing from snapshot) by sorting it last", () => {
    const staleEdges: HiermarkBranchEdge[] = [
      { id: "e_stale", fromSurfaceId: "s_root", fromBlockId: "gone", toSurfaceId: "s_a", order: 0 },
      { id: "e_b", fromSurfaceId: "s_root", fromBlockId: "blk_B", toSurfaceId: "s_b", order: 0 },
    ];
    const cols = projectHiermarkColumns({
      rootSurfaceId: "s_root",
      surfaces,
      branchEdges: staleEdges,
      snapshotsBySurfaceId: snapshots,
      activeSurfaceId: "s_root",
    });
    expect(cols[1]!.items.map((i) => i.surface.id)).toEqual(["s_b", "s_a"]);
  });
});

describe("projection split (buildProjectionContext / projectColumnsFromContext)", () => {
  const input = {
    rootSurfaceId: "s_root" as HiermarkSurfaceId,
    surfaces,
    branchEdges: edges,
    snapshotsBySurfaceId: snapshots,
    activeSurfaceId: "s_a" as HiermarkSurfaceId,
  };

  it("composes to exactly the same columns as projectHiermarkColumns", () => {
    const direct = projectHiermarkColumns(input);
    const split = projectColumnsFromContext(buildProjectionContext(input), input);
    expect(split).toEqual(direct);
  });

  it("a snapshot-free context re-orders correctly when only snapshots change", () => {
    // The context (display modes, path states, indices) is snapshot-independent;
    // the same context fed two different snapshots must yield the two orderings —
    // proving snapshot churn never needs a context rebuild.
    const ctx = buildProjectionContext(input);
    const order = (snaps: typeof snapshots) =>
      projectColumnsFromContext(ctx, { ...input, snapshotsBySurfaceId: snaps })[1]!.items.map(
        (i) => i.surface.id,
      );

    // A before B → s_a, s_a2 (A's two branches) then s_b.
    expect(order({ s_root: snapshot("s_root", ["blk_root", "blk_A", "blk_B"]) })).toEqual([
      "s_a",
      "s_a2",
      "s_b",
    ]);
    // Swap block preorder (B before A) using the *same* context → s_b leads.
    expect(order({ s_root: snapshot("s_root", ["blk_root", "blk_B", "blk_A"]) })).toEqual([
      "s_b",
      "s_a",
      "s_a2",
    ]);
  });

  it("preserves path state and display mode in the precomputed items", () => {
    const ctx = buildProjectionContext(input);
    expect(ctx.itemBySurface.get("s_a")!.pathState).toBe("active");
    expect(ctx.itemBySurface.get("s_a")!.displayMode).toBe("expanded");
    expect(ctx.itemBySurface.get("s_root")!.pathState).toBe("ancestor");
    expect(ctx.itemBySurface.get("s_a2")!.pathState).toBe("sibling");
  });
});

describe("pickDisplayMode (collapse preserves active path)", () => {
  const layout = resolveLayout();
  it("compacts collapsed active-path surfaces to a rail (visible, never hidden)", () => {
    // Collapsing an active-path surface (via the caret or Alt+C) compacts it to
    // a header-only rail — still VISIBLE (the active path is never "hidden"),
    // but the toggle actually does something. Previously collapse was a silent
    // no-op on active-path surfaces (they stayed "expanded").
    expect(pickDisplayMode("active", true, layout)).toBe("rail");
    expect(pickDisplayMode("ancestor", true, layout)).toBe("rail");
    expect(pickDisplayMode("active", true, layout)).not.toBe("hidden");
  });
  it("compacts collapsed unrelated surfaces to a rail/hidden", () => {
    expect(["rail", "hidden"]).toContain(pickDisplayMode("unrelated", true, layout));
  });
  it('always gives the ACTIVE surface an editor, even with activeColumnMode "normal" (#120)', () => {
    // "normal" only stops the active column from widening. It used to turn the
    // active surface into a preview card, leaving the canvas silently read-only.
    const normal = resolveLayout({ activeColumnMode: "normal" });
    expect(pickDisplayMode("active", false, normal)).toBe("expanded");
    expect(pickDisplayMode("sibling", false, normal)).toBe("card");
    // Collapsing still wins.
    expect(pickDisplayMode("active", true, normal)).toBe("rail");
  });
  it('keeps every surface expanded when inactiveColumnMode is "expanded"', () => {
    const all = resolveLayout({ inactiveColumnMode: "expanded" });
    expect(pickDisplayMode("ancestor", false, all)).toBe("expanded");
    expect(pickDisplayMode("sibling", false, all)).toBe("expanded");
    expect(pickDisplayMode("unrelated", false, all)).toBe("expanded");
  });
});

describe("getHiermarkActivePath", () => {
  it("walks root→active and records edges + anchors", () => {
    const path = getHiermarkActivePath({
      rootSurfaceId: "s_root",
      activeSurfaceId: "s_a",
      branchEdges: edges,
    });
    expect(path.surfaceIds).toEqual(["s_root", "s_a"]);
    expect(path.edgeIds).toEqual(["e_a"]);
    expect(path.anchorBlockIds).toEqual(["blk_A"]);
  });

  it("clamps an orphan active surface to itself", () => {
    const path = getHiermarkActivePath({
      rootSurfaceId: "s_root",
      activeSurfaceId: "orphan",
      branchEdges: edges,
    });
    expect(path.surfaceIds).toEqual(["orphan"]);
  });

  it("does not loop on cyclic edge data", () => {
    const cyclic: HiermarkBranchEdge[] = [
      { id: "e1", fromSurfaceId: "x", fromBlockId: "b", toSurfaceId: "y", order: 0 },
      { id: "e2", fromSurfaceId: "y", fromBlockId: "b", toSurfaceId: "x", order: 0 },
    ];
    const path = getHiermarkActivePath({
      rootSurfaceId: "s_root",
      activeSurfaceId: "x",
      branchEdges: cyclic,
    });
    expect(path.surfaceIds[path.surfaceIds.length - 1]).toBe("x");
  });
});

describe("collectDescendants", () => {
  it("collects all reachable surfaces", () => {
    const { childEdgesBySurface } = buildIndices(edges);
    expect([...collectDescendants("s_root", childEdgesBySurface)].sort()).toEqual([
      "s_a",
      "s_a2",
      "s_b",
    ]);
  });
});

describe("reorder siblings (same-anchor only)", () => {
  it("siblingEdges returns only same-anchor edges in order", () => {
    expect(siblingEdges(edges, "s_root", "blk_A").map((e) => e.id)).toEqual(["e_a", "e_a2"]);
  });

  it("rejects a cross-anchor reorder", () => {
    expect(areSameAnchorSiblings(edges, ["e_a", "e_b"])).toBe(false);
    expect(areSameAnchorSiblings(edges, ["e_a", "e_a2"])).toBe(true);
    // reorderByIds with a cross-anchor set is a no-op (same reference).
    expect(reorderSiblingEdgesByIds(edges, ["e_a", "e_b"])).toBe(edges);
  });

  it("reorders by index and renormalizes order; out-of-range is a no-op", () => {
    const moved = reorderSiblingEdgesByIndex(edges, "s_root", "blk_A", 1, 0);
    expect(siblingEdges(moved, "s_root", "blk_A").map((e) => e.id)).toEqual(["e_a2", "e_a"]);
    expect(siblingEdges(moved, "s_root", "blk_A").map((e) => e.order)).toEqual([0, 1]);
    expect(reorderSiblingEdgesByIndex(edges, "s_root", "blk_A", 9, 0)).toBe(edges);
  });

  it("reorders by explicit edge-id order", () => {
    const moved = reorderSiblingEdgesByIds(edges, ["e_a2", "e_a"]);
    expect(siblingEdges(moved, "s_root", "blk_A").map((e) => e.id)).toEqual(["e_a2", "e_a"]);
  });

  it("requires a complete permutation: partial or duplicate id lists are no-ops", () => {
    expect(reorderSiblingEdgesByIds(edges, ["e_a"])).toBe(edges); // partial (group has 2)
    expect(reorderSiblingEdgesByIds(edges, ["e_a", "e_a"])).toBe(edges); // duplicate
    expect(reorderSiblingEdgesByIds(edges, ["e_a2", "e_a"])).not.toBe(edges); // full permutation
  });
});

describe("computeSiblingInsert (positioned add-sibling)", () => {
  // A sibling group of three children at dense orders 0, 1, 2.
  const group: HiermarkBranchEdge[] = [
    { id: "c1", fromSurfaceId: "s_p", fromBlockId: "blk_B", toSurfaceId: "s1", order: 0 },
    { id: "c2", fromSurfaceId: "s_p", fromBlockId: "blk_B", toSurfaceId: "s2", order: 1 },
    { id: "c3", fromSurfaceId: "s_p", fromBlockId: "blk_B", toSurfaceId: "s3", order: 2 },
  ];

  it("inserts between 2 and 3: new order 2, the order-2 sibling shifts to 3", () => {
    // afterEdgeId = c2 (order 1) → insertOrder 2.
    const { insertOrder, shiftedSiblingOrders } = computeSiblingInsert(group, 2);
    expect(insertOrder).toBe(2);
    expect(shiftedSiblingOrders).toEqual({ c3: 3 }); // only c3 (order >= 2) shifts
  });

  it("inserts at the top: order 0, every existing sibling shifts up", () => {
    const { insertOrder, shiftedSiblingOrders } = computeSiblingInsert(group, 0);
    expect(insertOrder).toBe(0);
    expect(shiftedSiblingOrders).toEqual({ c1: 1, c2: 2, c3: 3 });
  });

  it("appends at the end: order n, nothing shifts", () => {
    const { insertOrder, shiftedSiblingOrders } = computeSiblingInsert(group, 3);
    expect(insertOrder).toBe(3);
    expect(shiftedSiblingOrders).toEqual({});
  });

  it("the projection places the inserted surface between its siblings", () => {
    // Apply the renumber + the new edge, then project: order must be 1,2,3.
    const inserted: HiermarkBranchEdge = {
      id: "c_new",
      fromSurfaceId: "s_p",
      fromBlockId: "blk_B",
      toSurfaceId: "s_new",
      order: 2,
    };
    const next = group.map((e) => (e.id === "c3" ? { ...e, order: 3 } : e)).concat(inserted);
    const sib = siblingEdges(next, "s_p", "blk_B").map((e) => e.id);
    expect(sib).toEqual(["c1", "c2", "c_new", "c3"]); // new surface sits between 2 and 3
  });
});
