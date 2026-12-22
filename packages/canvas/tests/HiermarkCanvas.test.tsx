import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { useState } from "react";
import { render, waitFor, cleanup, fireEvent } from "@testing-library/react";
import { HiermarkCanvas } from "../src/HiermarkCanvas";
import type {
  HiermarkBranchEdge,
  HiermarkCanvasHandle,
  HiermarkCanvasHandlers,
  HiermarkCreateSiblingSurfaceEvent,
  HiermarkSurface,
  HiermarkSurfaceId,
} from "../src/types";

afterEach(() => cleanup());
beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

const surface = (id: string, markdown: string, title?: string): HiermarkSurface => ({
  id,
  rootBlockId: `${id}_root`,
  ...(title ? { title } : {}),
  content: { kind: "markdown", markdown },
});

function makeHandlers(over: Partial<HiermarkCanvasHandlers> = {}): HiermarkCanvasHandlers {
  return {
    createSurfaceFromBlock: vi.fn(async (event) => {
      const newSurface = surface("s_new", "# New branch", "New branch");
      const edge: HiermarkBranchEdge = {
        id: "e_new",
        fromSurfaceId: event.sourceSurfaceId,
        fromBlockId: event.sourceBlockId,
        toSurfaceId: "s_new",
        order: 0,
      };
      return { surface: newSurface, edge, activate: true };
    }),
    ...over,
  };
}

describe("HiermarkCanvas", () => {
  it("mounts the active surface as an editor and renders one column at root", async () => {
    const handlers = makeHandlers();
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: surface("s_root", "# Root\n\nBody text.", "Root") }}
        branchEdges={[]}
        handlers={handlers}
      />,
    );
    await waitFor(() => {
      expect(container.querySelector(".hiermark-editor")).not.toBeNull();
    });
    expect(container.querySelectorAll(".hiermark-column")).toHaveLength(1);
    expect(container.querySelector('[data-surface-id="s_root"]')).not.toBeNull();
  });

  it("places branches from two blocks as two items in the next column", async () => {
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A\n\n## B", "Root"),
      s_a: surface("s_a", "# A branch", "A branch"),
      s_b: surface("s_b", "# B branch", "B branch"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
      { id: "e_b", fromSurfaceId: "s_root", fromBlockId: "blk_B", toSurfaceId: "s_b", order: 0 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        activeSurfaceId="s_root"
        handlers={makeHandlers()}
      />,
    );
    await waitFor(() => expect(container.querySelectorAll(".hiermark-column")).toHaveLength(2));
    const col2 = container.querySelectorAll(".hiermark-column")[1]!;
    const ids = [...col2.querySelectorAll("[data-surface-id]")].map((el) =>
      el.getAttribute("data-surface-id"),
    );
    expect(ids).toEqual(["s_a", "s_b"]);
  });

  it("orders an unvisited parent's children by blockOrderBySurfaceId (#112)", async () => {
    // The active surface is a grandchild, so s_mid's editor never mounts and
    // the canvas has no snapshot for it. Document order is zzz, then aaa.
    const surfaces = {
      s_root: surface("s_root", "# Root", "Root"),
      s_mid: surface("s_mid", "# Mid", "Mid"),
      s_one: surface("s_one", "# One", "One"),
      s_two: surface("s_two", "# Two", "Two"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_m", fromSurfaceId: "s_root", fromBlockId: "blk_r", toSurfaceId: "s_mid", order: 0 },
      { id: "e_2", fromSurfaceId: "s_mid", fromBlockId: "blk_aaa", toSurfaceId: "s_two", order: 0 },
      { id: "e_1", fromSurfaceId: "s_mid", fromBlockId: "blk_zzz", toSurfaceId: "s_one", order: 0 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        blockOrderBySurfaceId={{ s_mid: ["blk_zzz", "blk_aaa"] }}
        activeSurfaceId="s_root"
        layout={{ inactiveColumnMode: "card" }}
        handlers={makeHandlers()}
      />,
    );
    await waitFor(() => expect(container.querySelectorAll(".hiermark-column")).toHaveLength(3));
    const ids = [
      ...container.querySelectorAll(".hiermark-column")[2]!.querySelectorAll(".hiermark-surface"),
    ].map((el) => el.getAttribute("data-surface-id"));
    expect(ids).toEqual(["s_one", "s_two"]);
  });

  it('mounts an editor for the active surface with activeColumnMode "normal" (#120)', async () => {
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: surface("s_root", "# Root\n\nBody text.", "Root") }}
        branchEdges={[]}
        layout={{ activeColumnMode: "normal" }}
        handlers={makeHandlers()}
      />,
    );
    await waitFor(() => expect(container.querySelector(".tiptap")).not.toBeNull());
    // The mode only affects the column's width: no widening class.
    expect(container.querySelector(".hiermark-column-active")).toBeNull();
  });

  it("card previews keep hyphens and underscores that are part of the text (#121)", async () => {
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{
          s_root: surface("s_root", "# Root", "Root"),
          s_a: surface(
            "s_a",
            "## Few-shot results\n\n- **MIMIC-IV** early-warning scores use `snake_case` ids\n> quoted _well_",
            "A",
          ),
        }}
        branchEdges={[
          {
            id: "e_a",
            fromSurfaceId: "s_root",
            fromBlockId: "blk_x",
            toSurfaceId: "s_a",
            order: 0,
          },
        ]}
        handlers={makeHandlers()}
      />,
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-surface-id="s_a"] .hiermark-surface-preview'),
      ).not.toBeNull(),
    );
    expect(
      container.querySelector('[data-surface-id="s_a"] .hiermark-surface-preview')!.textContent,
    ).toBe("Few-shot results MIMIC-IV early-warning scores use snake_case ids quoted well");
  });

  it("calls createSurfaceFromBlock when a branch button is clicked", async () => {
    const handlers = makeHandlers();
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: surface("s_root", "# Root\n\nBranch me.", "Root") }}
        branchEdges={[]}
        activeSurfaceId="s_root"
        handlers={handlers}
      />,
    );
    let button: HTMLElement | null = null;
    await waitFor(() => {
      button = container.querySelector<HTMLElement>(".hiermark-branch-button");
      expect(button).not.toBeNull();
    });
    fireEvent.click(button!);
    await waitFor(() => {
      expect(handlers.createSurfaceFromBlock).toHaveBeenCalled();
    });
    const call = (handlers.createSurfaceFromBlock as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.sourceSurfaceId).toBe("s_root");
    // Under the bubble-up default this linear doc collapses to a single branch
    // point on the whole document, so the source is the surface's root block.
    expect(call.sourceBlockId).toBe("s_root_root");
    expect(call.sourceSurfaceSnapshot.blocks[call.sourceBlockId]).toBeDefined();
  });

  it("renders a rail-mode surface as header-only (no body)", async () => {
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{
          s_root: surface("s_root", "# Root\n\n## A", "Root"),
          s_a: surface("s_a", "# A branch\n\nsome body text", "A"),
        }}
        branchEdges={[
          {
            id: "e_a",
            fromSurfaceId: "s_root",
            fromBlockId: "blk_A",
            toSurfaceId: "s_a",
            order: 0,
          },
        ]}
        activeSurfaceId="s_root"
        layout={{ inactiveColumnMode: "rail" }}
        handlers={makeHandlers()}
      />,
    );
    await waitFor(() => {
      const card = container.querySelector('[data-surface-id="s_a"]');
      expect(card?.classList.contains("hiermark-surface-mode-rail")).toBe(true);
      // Rail collapses to just the header — no body wrapper at all.
      expect(card?.querySelector(".hiermark-surface-body")).toBeNull();
      expect(card?.querySelector(".hiermark-surface-header")).not.toBeNull();
    });
  });

  it("reveals the selected block's branch child horizontally and never re-scrolls for new edges", async () => {
    // jsdom has no layout: give the surfaces rects so the reveal has a distance
    // to cover. s_b sits 900px right of the canvas's left edge.
    const recorded: { id: string | null; inline?: string }[] = [];
    const origScroll = Element.prototype.scrollIntoView;
    const origRect = Element.prototype.getBoundingClientRect;
    (
      Element.prototype as unknown as { scrollIntoView: (o?: ScrollIntoViewOptions) => void }
    ).scrollIntoView = function (this: Element, opts?: ScrollIntoViewOptions) {
      recorded.push({ id: this.getAttribute("data-surface-id"), inline: opts?.inline });
    };
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const id = this.getAttribute("data-surface-id");
      const left = id === "s_b" ? 900 : id === "s_a" ? 700 : 0;
      return {
        x: left,
        y: 0,
        left,
        top: 0,
        right: left + 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON() {},
      } as DOMRect;
    };
    try {
      let handle: HiermarkCanvasHandle | null = null;
      const rootJson = {
        type: "doc",
        content: [
          // Above every heading, so no ancestor block of it has a branch.
          {
            type: "paragraph",
            attrs: { dataBlockId: "blk_plain" },
            content: [{ type: "text", text: "no branch here" }],
          },
          {
            type: "heading",
            attrs: { level: 2, dataBlockId: "blk_A" },
            content: [{ type: "text", text: "A" }],
          },
          {
            type: "heading",
            attrs: { level: 2, dataBlockId: "blk_B" },
            content: [{ type: "text", text: "B" }],
          },
        ],
      };
      const surfaces = {
        s_root: {
          id: "s_root",
          rootBlockId: "blk_root",
          title: "Root",
          content: { kind: "tiptap-json" as const, json: rootJson },
        },
        s_a: surface("s_a", "# A branch", "A"),
        s_b: surface("s_b", "# B branch", "B"),
      };
      const edges: HiermarkBranchEdge[] = [
        { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
        { id: "e_b", fromSurfaceId: "s_root", fromBlockId: "blk_B", toSurfaceId: "s_b", order: 0 },
      ];
      const handlers = makeHandlers();
      const ui = (branchEdges: HiermarkBranchEdge[]) => (
        <HiermarkCanvas
          rootSurfaceId="s_root"
          surfaces={surfaces}
          branchEdges={branchEdges}
          handlers={handlers}
          onReady={(h) => {
            handle = h;
          }}
        />
      );
      const { container, rerender } = render(ui(edges));
      await waitFor(() => expect(handle).not.toBeNull());
      const root = container.querySelector<HTMLElement>(".hiermark-canvas")!;
      recorded.length = 0;
      root.scrollLeft = 0;

      // Select block B → its branch child s_b is revealed by scrolling the
      // canvas HORIZONTALLY. (This test used to assert `scrollIntoView` on the
      // child, which also scrolled the shared vertical axis — hiermark #108.)
      handle!.focusBlock("s_root", "blk_B");
      // 900 minus the canvas's 24px left padding.
      await waitFor(() => expect(root.scrollLeft).toBe(876));
      expect(recorded.some((r) => r.id === "s_a" || r.id === "s_b")).toBe(false);
      // The explicit handle call still brings the surface itself to the start.
      expect(recorded.some((r) => r.id === "s_root" && r.inline === "start")).toBe(true);

      // A host that hands over a NEW edges array (a refetch after a save) must
      // not trigger another scroll.
      recorded.length = 0;
      root.scrollLeft = 0;
      rerender(ui([...edges]));
      rerender(ui(edges.map((e) => ({ ...e }))));
      await new Promise((r) => setTimeout(r, 30));
      expect(root.scrollLeft).toBe(0);
      expect(recorded).toEqual([]);

      // A block with no branch in its ancestry reveals nothing: there is no
      // "first child of the surface" fallback.
      handle!.focusBlock("s_root", "blk_plain");
      await new Promise((r) => setTimeout(r, 30));
      expect(root.scrollLeft).toBe(0);
      expect(recorded.some((r) => r.id === "s_a" || r.id === "s_b")).toBe(false);
    } finally {
      Element.prototype.scrollIntoView = origScroll;
      Element.prototype.getBoundingClientRect = origRect;
    }
  });

  it("re-activates the parent when an ancestor of the active surface is deleted", async () => {
    // Stateful host: root -> A -> B. Deleting A (an ancestor of the active
    // surface) must not leave B as an unreachable orphan.
    const onActiveChange = vi.fn();
    function Host() {
      const [surfaces, setSurfaces] = useState<Record<HiermarkSurfaceId, HiermarkSurface>>({
        s_root: surface("s_root", "# Root\n\n## A", "Root"),
        s_a: surface("s_a", "# A\n\n## inner", "A"),
        s_b: surface("s_b", "# B branch", "B"),
      });
      const [edges, setEdges] = useState<HiermarkBranchEdge[]>([
        { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
        { id: "e_b", fromSurfaceId: "s_a", fromBlockId: "blk_inner", toSurfaceId: "s_b", order: 0 },
      ]);
      const handlers = makeHandlers({
        deleteSurface: async ({ surfaceId, descendantSurfaceIds }) => {
          const remove = new Set([surfaceId, ...descendantSurfaceIds]);
          setSurfaces((s) =>
            Object.fromEntries(Object.entries(s).filter(([id]) => !remove.has(id))),
          );
          setEdges((e) =>
            e.filter((x) => !remove.has(x.fromSurfaceId) && !remove.has(x.toSurfaceId)),
          );
        },
      });
      return (
        <HiermarkCanvas
          rootSurfaceId="s_root"
          surfaces={surfaces}
          branchEdges={edges}
          handlers={handlers}
          // Deleting an ancestor requires a subtree policy; the default
          // "prevent-if-has-children" now blocks it package-side.
          behavior={{ deleteSurfacePolicy: "delete-subtree" }}
          onActiveChange={onActiveChange}
        />
      );
    }
    const { container } = render(<Host />);

    // Navigate to B (root -> open A -> open B) so B is the active surface.
    await waitFor(() => {
      const a = container.querySelector('[data-surface-id="s_a"] .hiermark-surface-open');
      expect(a).not.toBeNull();
    });
    fireEvent.click(
      container.querySelector<HTMLElement>('[data-surface-id="s_a"] .hiermark-surface-open')!,
    );
    await waitFor(() => {
      const b = container.querySelector('[data-surface-id="s_b"] .hiermark-surface-open');
      expect(b).not.toBeNull();
    });
    fireEvent.click(
      container.querySelector<HTMLElement>('[data-surface-id="s_b"] .hiermark-surface-open')!,
    );
    await waitFor(() =>
      expect(onActiveChange).toHaveBeenLastCalledWith({
        surfaceId: "s_b",
        blockId: null,
        reason: "surface",
      }),
    );

    // Delete A (ancestor of active B).
    const del = container.querySelector<HTMLElement>(
      '[data-surface-id="s_a"] .hiermark-surface-delete',
    );
    expect(del).not.toBeNull();
    fireEvent.click(del!);

    // Active must fall back to A's parent (root), not stay on the orphaned B.
    await waitFor(() =>
      expect(onActiveChange).toHaveBeenLastCalledWith({
        surfaceId: "s_root",
        blockId: null,
        reason: "surface",
      }),
    );
  });

  it("navigates surfaces with Alt+Arrow keys", async () => {
    const onActiveChange = vi.fn();
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A", "Root"),
      s_a: surface("s_a", "# A branch", "A"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        handlers={makeHandlers()}
        onActiveChange={onActiveChange}
      />,
    );
    await waitFor(() => expect(container.querySelector(".hiermark-editor")).not.toBeNull());
    const canvasEl = container.querySelector<HTMLElement>(".hiermark-canvas")!;

    fireEvent.keyDown(canvasEl, { key: "ArrowRight", altKey: true });
    expect(onActiveChange).toHaveBeenLastCalledWith({
      surfaceId: "s_a",
      blockId: null,
      reason: "surface",
    });

    fireEvent.keyDown(canvasEl, { key: "ArrowLeft", altKey: true });
    expect(onActiveChange).toHaveBeenLastCalledWith({
      surfaceId: "s_root",
      blockId: null,
      reason: "surface",
    });
  });

  it("collapses a surface via its header toggle", async () => {
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A", "Root"),
      s_a: surface("s_a", "# A branch", "A"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        activeSurfaceId="s_root"
        handlers={makeHandlers()}
      />,
    );
    let collapseBtn: HTMLElement | null = null;
    await waitFor(() => {
      collapseBtn = container.querySelector<HTMLElement>(
        '[data-surface-id="s_a"] .hiermark-surface-collapse',
      );
      expect(collapseBtn).not.toBeNull();
    });
    expect(collapseBtn!.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(collapseBtn!);
    await waitFor(() => {
      const btn = container.querySelector('[data-surface-id="s_a"] .hiermark-surface-collapse')!;
      expect(btn.getAttribute("aria-expanded")).toBe("false");
    });
  });

  describe("keys that leave an editor (#179)", () => {
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A", "Root"),
      s_a: surface("s_a", "# A branch", "A"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
    ];
    const mount = async () => {
      const onActiveChange = vi.fn();
      const { container } = render(
        <HiermarkCanvas
          rootSurfaceId="s_root"
          surfaces={surfaces}
          branchEdges={edges}
          handlers={makeHandlers()}
          onActiveChange={onActiveChange}
        />,
      );
      let editorEl: HTMLElement | null = null;
      await waitFor(() => {
        editorEl = container.querySelector<HTMLElement>(".hiermark-editor .ProseMirror");
        expect(editorEl).not.toBeNull();
      });
      return { container, onActiveChange, editorEl: editorEl! };
    };
    const platform = (value: string) =>
      vi.spyOn(window.navigator, "platform", "get").mockReturnValue(value);
    afterEach(() => vi.restoreAllMocks());

    it("Alt+Arrow from inside an editor moves between surfaces where it is not text movement", async () => {
      platform("Linux x86_64");
      const { container, onActiveChange, editorEl } = await mount();
      fireEvent.keyDown(editorEl, { key: "ArrowRight", altKey: true, bubbles: true });
      await waitFor(() =>
        expect(onActiveChange).toHaveBeenCalledWith(expect.objectContaining({ surfaceId: "s_a" })),
      );
      // Focus follows to the card, as it does when the shortcut starts on a card.
      expect(document.activeElement).toBe(container.querySelector('[data-surface-id="s_a"]'));
    });

    it("Alt+Arrow stays word navigation inside an editor on macOS", async () => {
      platform("MacIntel");
      const { onActiveChange, editorEl } = await mount();
      fireEvent.keyDown(editorEl, { key: "ArrowRight", altKey: true, bubbles: true });
      expect(onActiveChange).not.toHaveBeenCalled();
    });

    it("leaves a key the editor used itself alone", async () => {
      platform("Linux x86_64");
      const { container, onActiveChange, editorEl } = await mount();
      editorEl.addEventListener("keydown", (e) => e.preventDefault(), { once: true });
      fireEvent.keyDown(editorEl, { key: "ArrowRight", altKey: true, bubbles: true });
      expect(onActiveChange).not.toHaveBeenCalled();

      // Escape belongs to an open editor popover (a type-ahead, say) first.
      editorEl.focus();
      const popover = document.createElement("div");
      popover.className = "hiermark-suggest-popover";
      document.body.appendChild(popover);
      const seen = vi.fn();
      editorEl.addEventListener("keydown", seen, { once: true });
      fireEvent.keyDown(editorEl, { key: "Escape", bubbles: true });
      popover.remove();
      // The canvas neither swallowed the key nor acted on it: the editor got
      // it untouched. (What the editor then does with Escape is its own
      // business: it knows its real popovers; this stand-in is only a class.)
      expect(seen).toHaveBeenCalled();
      expect((seen.mock.calls[0]![0] as KeyboardEvent).defaultPrevented).toBe(false);
    });

    it("Escape moves focus from the editor to its card, and Enter goes back in", async () => {
      const { container, editorEl } = await mount();
      editorEl.focus();
      // The editor never sees the key (ProseMirror would select the parent node).
      const seen = vi.fn();
      editorEl.addEventListener("keydown", seen, { once: true });
      fireEvent.keyDown(editorEl, { key: "Escape", bubbles: true });
      expect(seen).not.toHaveBeenCalled();
      const card = container.querySelector<HTMLElement>('[data-surface-id="s_root"]')!;
      expect(document.activeElement).toBe(card);
      fireEvent.keyDown(card, { key: "Enter", bubbles: true });
      await waitFor(() => expect(document.activeElement).toBe(editorEl));
    });
  });

  it("activates an inactive expanded surface when you click into its body", async () => {
    const onActiveChange = vi.fn();
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A", "Root"),
      s_a: surface("s_a", "# A branch", "A"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        handlers={makeHandlers()}
        onActiveChange={onActiveChange}
        layout={{ inactiveColumnMode: "expanded" }}
      />,
    );
    // In expanded mode, both surfaces mount full editors.
    await waitFor(() => expect(container.querySelectorAll(".hiermark-editor").length).toBe(2));
    const body = container.querySelector<HTMLElement>(
      '[data-surface-id="s_a"] .hiermark-surface-body',
    )!;
    fireEvent.mouseDown(body);
    expect(onActiveChange).toHaveBeenLastCalledWith({
      surfaceId: "s_a",
      blockId: null,
      reason: "surface",
    });
  });

  it("applies the appearance class on the canvas root", async () => {
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: surface("s_root", "# Root", "Root") }}
        branchEdges={[]}
        handlers={makeHandlers()}
        layout={{ appearance: "flat" }}
      />,
    );
    await waitFor(() => expect(container.querySelector(".hiermark-canvas")).not.toBeNull());
    expect(container.querySelector(".hiermark-canvas.hiermark-appearance-flat")).not.toBeNull();
  });

  it("renders a positioned add-sibling rail and inserts at the clicked gap", async () => {
    const createSiblingSurface = vi.fn(async (_event: HiermarkCreateSiblingSurfaceEvent) => ({
      surface: surface("s_new", "# New", "New"),
      edge: {
        id: "e_new",
        fromSurfaceId: "s_root",
        fromBlockId: "blk_A",
        toSurfaceId: "s_new",
        order: 1,
      } as HiermarkBranchEdge,
      activate: true as const,
    }));
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A", "Root"),
      s_a1: surface("s_a1", "# A1", "A1"),
      s_a2: surface("s_a2", "# A2", "A2"),
    };
    // Two children of the SAME block → a sibling group with insert gaps.
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a1", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a1", order: 0 },
      { id: "e_a2", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a2", order: 1 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        activeSurfaceId="s_root"
        handlers={makeHandlers({ createSiblingSurface })}
      />,
    );
    let rails: HTMLElement[] = [];
    await waitFor(() => {
      rails = [
        ...container
          .querySelectorAll<HTMLElement>(".hiermark-column")[1]!
          .querySelectorAll<HTMLElement>(".hiermark-add-sibling"),
      ];
      expect(rails).toHaveLength(3); // top, between, append
    });
    // Click the "between a1 and a2" inserter (index 1) → insertOrder 1, a2 shifts to 2.
    fireEvent.click(rails[1]!);
    await waitFor(() => expect(createSiblingSurface).toHaveBeenCalled());
    const event = createSiblingSurface.mock.calls[0]![0];
    expect(event.fromBlockId).toBe("blk_A");
    expect(event.order).toBe(1);
    expect(event.insertAfterEdgeId).toBe("e_a1");
    expect(event.shiftedSiblingOrders).toEqual({ e_a2: 2 });
  });

  it("routes the gutter add-sibling affordance to createSiblingSurface", async () => {
    // After a block has one branch child, its gutter "+" becomes an add-sibling
    // "⊕" — clicking it must hit createSiblingSurface, not createSurfaceFromBlock.
    const createSiblingSurface = vi.fn(async (event: HiermarkCreateSiblingSurfaceEvent) => ({
      surface: surface("s_sib", "# Sibling", "Sibling"),
      edge: {
        id: "e_sib",
        fromSurfaceId: event.fromSurfaceId,
        fromBlockId: event.fromBlockId,
        toSurfaceId: "s_sib",
        order: event.order ?? 1,
      } as HiermarkBranchEdge,
      activate: false as const,
    }));
    let n = 0;
    function Host() {
      const [surfaces, setSurfaces] = useState<Record<HiermarkSurfaceId, HiermarkSurface>>({
        s_root: surface("s_root", "# Root\n\nBranch me.", "Root"),
      });
      const [edges, setEdges] = useState<HiermarkBranchEdge[]>([]);
      const handlers = makeHandlers({
        // Branch the first time → first child; keep root active so its gutter stays mounted.
        createSurfaceFromBlock: async (event) => {
          const id = `s_c${n++}`;
          const newSurface = surface(id, "# Child", "Child");
          const edge: HiermarkBranchEdge = {
            id: `e_${id}`,
            fromSurfaceId: event.sourceSurfaceId,
            fromBlockId: event.sourceBlockId,
            toSurfaceId: id,
            order: 0,
          };
          setSurfaces((s) => ({ ...s, [id]: newSurface }));
          setEdges((e) => [...e, edge]);
          return { surface: newSurface, edge, activate: false as const };
        },
        createSiblingSurface,
      });
      return (
        <HiermarkCanvas
          rootSurfaceId="s_root"
          surfaces={surfaces}
          branchEdges={edges}
          activeSurfaceId="s_root"
          handlers={handlers}
        />
      );
    }
    const { container } = render(<Host />);

    // 1) Branch a block (mode "branch") → it gains a child.
    let branchBtn: HTMLElement | null = null;
    await waitFor(() => {
      branchBtn = container.querySelector<HTMLElement>(
        '.hiermark-branch-button[data-hiermark-branch-mode="branch"]',
      );
      expect(branchBtn).not.toBeNull();
    });
    fireEvent.click(branchBtn!);

    // 2) That same block now presents an add-sibling affordance.
    let sibBtn: HTMLElement | null = null;
    await waitFor(() => {
      sibBtn = container.querySelector<HTMLElement>(
        '.hiermark-branch-button[data-hiermark-branch-mode="add-sibling"]',
      );
      expect(sibBtn).not.toBeNull();
    });

    // 3) Clicking it routes to createSiblingSurface (not another createSurfaceFromBlock).
    fireEvent.click(sibBtn!);
    await waitFor(() => expect(createSiblingSurface).toHaveBeenCalled());
    expect(createSiblingSurface.mock.calls[0]![0].fromSurfaceId).toBe("s_root");
  });

  it("blocks deleting a surface with children under the default policy and reports it", async () => {
    const deleteSurface = vi.fn(async () => {});
    const onOperationError = vi.fn();
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A", "Root"),
      s_a: surface("s_a", "# A\n\n## inner", "A"),
      s_b: surface("s_b", "# B", "B"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
      { id: "e_b", fromSurfaceId: "s_a", fromBlockId: "blk_inner", toSurfaceId: "s_b", order: 0 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        activeSurfaceId="s_root"
        handlers={makeHandlers({ deleteSurface })}
        onOperationError={onOperationError}
      />,
    );
    // s_a has a child (s_b); deleting it must be refused package-side.
    let del: HTMLElement | null = null;
    await waitFor(() => {
      del = container.querySelector<HTMLElement>(
        '[data-surface-id="s_a"] .hiermark-surface-delete',
      );
      expect(del).not.toBeNull();
    });
    fireEvent.click(del!);
    await waitFor(() =>
      expect(onOperationError).toHaveBeenCalledWith(
        expect.objectContaining({ type: "delete-surface", surfaceId: "s_a", blocked: true }),
      ),
    );
    expect(deleteSurface).not.toHaveBeenCalled();
  });

  it("hides the delete control when enableSurfaceDeletion is false", async () => {
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A", "Root"),
      s_a: surface("s_a", "# A", "A"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        activeSurfaceId="s_root"
        handlers={makeHandlers({ deleteSurface: vi.fn(async () => {}) })}
        behavior={{ enableSurfaceDeletion: false }}
      />,
    );
    await waitFor(() => expect(container.querySelector('[data-surface-id="s_a"]')).not.toBeNull());
    expect(container.querySelector(".hiermark-surface-delete")).toBeNull();
  });

  it("hides every branch affordance when enableBranchCreation is false", async () => {
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: surface("s_root", "# Root\n\nBranch me.", "Root") }}
        branchEdges={[]}
        activeSurfaceId="s_root"
        handlers={makeHandlers()}
        behavior={{ enableBranchCreation: false }}
      />,
    );
    await waitFor(() => expect(container.querySelector(".hiermark-editor")).not.toBeNull());
    // Give the gutter a tick to settle, then assert no branch buttons exist.
    await new Promise((r) => setTimeout(r, 50));
    expect(container.querySelector(".hiermark-branch-button")).toBeNull();
  });

  it("passes editorDefaults through to the child editor (custom branch button)", async () => {
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: surface("s_root", "# Root\n\nBranch me.", "Root") }}
        branchEdges={[]}
        activeSurfaceId="s_root"
        handlers={makeHandlers()}
        editorDefaults={{
          slots: {
            BlockBranchButton: ({ onBranch }) => (
              <button type="button" className="my-branch" onClick={onBranch}>
                grow
              </button>
            ),
          },
        }}
      />,
    );
    await waitFor(() => expect(container.querySelector(".my-branch")).not.toBeNull());
    expect(container.querySelector(".hiermark-branch-button")).toBeNull();
  });

  it("shows a non-blank preview for a surface persisted as tiptap-json", async () => {
    const jsonSurface: HiermarkSurface = {
      id: "s_a",
      rootBlockId: "s_a_root",
      title: "A",
      content: {
        kind: "tiptap-json",
        json: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "hello json world" }] }],
        },
      },
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: surface("s_root", "# Root\n\n## A", "Root"), s_a: jsonSurface }}
        branchEdges={edges}
        activeSurfaceId="s_root"
        handlers={makeHandlers()}
      />,
    );
    // s_a is inactive → card preview; its tiptap-json text must be extracted.
    let preview: HTMLElement | null = null;
    await waitFor(() => {
      preview = container.querySelector<HTMLElement>(
        '[data-surface-id="s_a"] .hiermark-surface-preview',
      );
      expect(preview).not.toBeNull();
    });
    expect(preview!.textContent).toContain("hello json world");
  });

  it("publishes an imperative canvas handle via onReady", async () => {
    let handle: HiermarkCanvasHandle | null = null;
    render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: surface("s_root", "# Root", "Root") }}
        branchEdges={[]}
        handlers={makeHandlers()}
        onReady={(h) => {
          handle = h;
        }}
      />,
    );
    await waitFor(() => expect(handle).not.toBeNull());
    expect(typeof handle!.focusSurface).toBe("function");
    expect(typeof handle!.revealChildren).toBe("function");
    expect(handle!.getColumns().map((c) => c.depth)).toEqual([0]);
    expect(handle!.getActivePath().activeSurfaceId).toBe("s_root");
  });

  it("renders a sibling-group provenance header when showGroupHeaders is on", async () => {
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A", "Root"),
      s_a1: surface("s_a1", "# A1", "A1"),
      s_a2: surface("s_a2", "# A2", "A2"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a1", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a1", order: 0 },
      { id: "e_a2", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a2", order: 1 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        activeSurfaceId="s_root"
        handlers={makeHandlers()}
        layout={{ showGroupHeaders: true }}
      />,
    );
    let header: HTMLElement | null = null;
    await waitFor(() => {
      header = container.querySelector<HTMLElement>(".hiermark-group-header");
      expect(header).not.toBeNull();
    });
    expect(header!.querySelector(".hiermark-group-header-parent")?.textContent).toBe("Root");
  });

  it("adds the column-scroll class when layout.columnScroll is set", async () => {
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: surface("s_root", "# Root", "Root") }}
        branchEdges={[]}
        handlers={makeHandlers()}
        layout={{ columnScroll: true }}
      />,
    );
    await waitFor(() => expect(container.querySelector(".hiermark-canvas")).not.toBeNull());
    expect(container.querySelector(".hiermark-canvas.hiermark-columns-scroll")).not.toBeNull();
  });

  it("tags each column with its widest display mode (so rail columns are compact)", async () => {
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A", "Root"),
      s_a: surface("s_a", "# A", "A"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        activeSurfaceId="s_root"
        handlers={makeHandlers()}
        layout={{ inactiveColumnMode: "rail" }}
      />,
    );
    await waitFor(() => expect(container.querySelectorAll(".hiermark-column").length).toBe(2));
    // Active root column hosts the editor (expanded); the inactive child is a rail.
    expect(
      container.querySelector('.hiermark-column[data-depth="0"]')?.getAttribute("data-col-mode"),
    ).toBe("expanded");
    expect(
      container.querySelector('.hiermark-column[data-depth="1"]')?.getAttribute("data-col-mode"),
    ).toBe("rail");
  });

  it("renders custom SurfaceFrame and ColumnHeader slots", async () => {
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{ s_root: surface("s_root", "# Root", "Root") }}
        branchEdges={[]}
        handlers={makeHandlers()}
        slots={{
          SurfaceFrame: ({ children }) => <div className="custom-frame">{children}</div>,
          ColumnHeader: ({ count }) => <div className="custom-col-header">cols:{count}</div>,
        }}
      />,
    );
    await waitFor(() => expect(container.querySelector(".hiermark-editor")).not.toBeNull());
    expect(container.querySelector(".custom-frame")).not.toBeNull();
    expect(container.querySelector(".custom-col-header")?.textContent).toBe("cols:1");
  });

  it("activates a surface when its preview is opened", async () => {
    const onActiveChange = vi.fn();
    const surfaces = {
      s_root: surface("s_root", "# Root\n\n## A", "Root"),
      s_a: surface("s_a", "# A branch", "A branch"),
    };
    const edges: HiermarkBranchEdge[] = [
      { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_A", toSurfaceId: "s_a", order: 0 },
    ];
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        handlers={makeHandlers()}
        onActiveChange={onActiveChange}
      />,
    );
    let open: HTMLElement | null = null;
    await waitFor(() => {
      const item = container.querySelector('[data-surface-id="s_a"]');
      open = item?.querySelector<HTMLElement>(".hiermark-surface-open") ?? null;
      expect(open).not.toBeNull();
    });
    fireEvent.click(open!);
    expect(onActiveChange).toHaveBeenCalledWith({
      surfaceId: "s_a",
      blockId: null,
      reason: "surface",
    });
  });
});
