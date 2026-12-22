import { axe } from "vitest-axe";
import * as axeMatchers from "vitest-axe/matchers";
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { HiermarkCanvas } from "../src/HiermarkCanvas";
import type { HiermarkCanvasHandlers, HiermarkSurface } from "../src/types";

expect.extend(axeMatchers);

declare module "vitest" {
  interface Assertion {
    toHaveNoViolations(): void;
  }
}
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
const handlers: HiermarkCanvasHandlers = { createSurfaceFromBlock: vi.fn() };

// jsdom can't compute layout, so color-contrast is not assertable here.
const axeOpts = { rules: { "color-contrast": { enabled: false } } };

describe("canvas a11y (axe)", () => {
  it("a canvas with a branched tree has no axe violations", async () => {
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{
          s_root: surface("s_root", "# Root\n\n## A\n\n## B", "Root"),
          s_a: surface("s_a", "# A", "A"),
          s_b: surface("s_b", "# B", "B"),
        }}
        branchEdges={[
          {
            id: "e_a",
            fromSurfaceId: "s_root",
            fromBlockId: "blk_A",
            toSurfaceId: "s_a",
            order: 0,
          },
          {
            id: "e_b",
            fromSurfaceId: "s_root",
            fromBlockId: "blk_B",
            toSurfaceId: "s_b",
            order: 1,
          },
        ]}
        activeSurfaceId="s_root"
        handlers={handlers}
      />,
    );
    await waitFor(() => expect(container.querySelector('[data-surface-id="s_a"]')).not.toBeNull());
    const results = await axe(container, axeOpts);
    expect(results).toHaveNoViolations();
  });

  it("is groups of labelled cards, not a tree, with every affordance on (#161)", async () => {
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{
          s_root: surface("s_root", "# Root\n\n## A\n\n## B", "Root"),
          s_a: surface("s_a", "# A", "A"),
          s_b: surface("s_b", "", "B"),
        }}
        branchEdges={[
          {
            id: "e_a",
            fromSurfaceId: "s_root",
            fromBlockId: "blk_A",
            toSurfaceId: "s_a",
            order: 0,
          },
          {
            id: "e_b",
            fromSurfaceId: "s_root",
            fromBlockId: "blk_A",
            toSurfaceId: "s_b",
            order: 1,
          },
        ]}
        activeSurfaceId="s_root"
        layout={{ showGroupHeaders: true }}
        handlers={{
          ...handlers,
          createSiblingSurface: vi.fn(),
          reorderBranchSiblings: vi.fn(),
          deleteSurface: vi.fn(),
        }}
      />,
    );
    await waitFor(() => expect(container.querySelector('[data-surface-id="s_a"]')).not.toBeNull());
    // Group headers, "+" inserters and drag handles all sit inside the columns.
    expect(container.querySelector(".hiermark-group-header")).not.toBeNull();
    expect(container.querySelector(".hiermark-add-sibling")).not.toBeNull();
    expect(container.querySelector(".hiermark-surface-drag")).not.toBeNull();
    expect(container.querySelector('[role="tree"], [role="treeitem"]')).toBeNull();

    const canvas = container.querySelector(".hiermark-canvas")!;
    expect(canvas.getAttribute("role")).toBe("group");
    // The keyboard model is described once, on the canvas.
    const help = container.ownerDocument.getElementById(canvas.getAttribute("aria-describedby")!);
    expect(help?.textContent).toMatch(/Escape to leave its editor/);

    const card = (id: string) => container.querySelector(`[data-surface-id="${id}"]`)!;
    expect(card("s_root").getAttribute("role")).toBe("group");
    expect(card("s_root").getAttribute("aria-label")).toBe("Root");
    expect(card("s_root").getAttribute("aria-current")).toBe("true");
    expect(card("s_a").hasAttribute("aria-current")).toBe(false);
    for (const attr of ["aria-level", "aria-setsize", "aria-posinset", "aria-expanded"]) {
      expect(card("s_a").hasAttribute(attr)).toBe(false);
    }
    const results = await axe(container, axeOpts);
    expect(results).toHaveNoViolations();
  });

  it("the empty-canvas state has no axe violations", async () => {
    const { container } = render(
      <HiermarkCanvas rootSurfaceId="missing" surfaces={{}} branchEdges={[]} handlers={handlers} />,
    );
    await waitFor(() => expect(container.querySelector(".hiermark-canvas-empty")).not.toBeNull());
    const results = await axe(container, axeOpts);
    expect(results).toHaveNoViolations();
  });
});
