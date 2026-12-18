import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { HiermarkCanvas } from "../src/HiermarkCanvas";
import type {
  HiermarkBranchEdge,
  HiermarkCanvasEditorDefaults,
  HiermarkSurface,
} from "../src/types";

afterEach(() => cleanup());
beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

const surface = (id: string): HiermarkSurface => ({
  id,
  rootBlockId: `${id}_root`,
  title: id,
  content: { kind: "markdown", markdown: `${id} body.` },
});
const surfaces = { s_root: surface("s_root"), s_a: surface("s_a"), s_b: surface("s_b") };
const edges: HiermarkBranchEdge[] = [
  { id: "e_a", fromSurfaceId: "s_root", fromBlockId: "blk_x", toSurfaceId: "s_a", order: 0 },
  { id: "e_b", fromSurfaceId: "s_root", fromBlockId: "blk_x", toSurfaceId: "s_b", order: 1 },
];
const ALL_EXPANDED = { inactiveColumnMode: "expanded" as const };
const DEFAULTS: HiermarkCanvasEditorDefaults = { className: "from-defaults", bubbleMenu: false };

describe("per-surface editor props (#118)", () => {
  it("resolves editorProps per surface and layers it over editorDefaults", async () => {
    // With every surface expanded, three editors are mounted at once: one
    // shared object cannot give each its own value (think `collaboration`).
    const editorProps = vi.fn((s: HiermarkSurface): HiermarkCanvasEditorDefaults | undefined =>
      s.id === "s_b" ? undefined : { className: `editor-for-${s.id}` },
    );
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={surfaces}
        branchEdges={edges}
        layout={ALL_EXPANDED}
        editorDefaults={DEFAULTS}
        editorProps={editorProps}
        handlers={{}}
      />,
    );
    const editor = (id: string) =>
      container.querySelector<HTMLElement>(`.hiermark-editor[data-surface-id="${id}"]`);
    await waitFor(() => {
      for (const id of ["s_root", "s_a", "s_b"]) expect(editor(id)).not.toBeNull();
    });
    expect(editor("s_root")!.classList.contains("editor-for-s_root")).toBe(true);
    expect(editor("s_a")!.classList.contains("editor-for-s_a")).toBe(true);
    expect(editor("s_a")!.classList.contains("from-defaults")).toBe(false);
    // `undefined` from the resolver adds nothing: the default applies.
    expect(editor("s_b")!.classList.contains("from-defaults")).toBe(true);
    // Resolved once per surface, not once per render.
    expect(editorProps.mock.calls.map((c) => c[0].id).sort()).toEqual(["s_a", "s_b", "s_root"]);
  });
});
