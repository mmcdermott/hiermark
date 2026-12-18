import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { useState } from "react";
import { render, waitFor, cleanup, fireEvent } from "@testing-library/react";
import { HiermarkCanvas } from "../src/HiermarkCanvas";
import type {
  HiermarkBranchEdge,
  HiermarkCanvasBehaviorConfig,
  HiermarkCanvasSlots,
  HiermarkSurface,
  HiermarkSurfaceHeaderProps,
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

/** A stateful host whose create handler adds the child before resolving. */
function Host({
  behavior,
  slots,
  focusTitleOnCreate = false,
}: {
  behavior?: Partial<HiermarkCanvasBehaviorConfig>;
  slots?: HiermarkCanvasSlots;
  focusTitleOnCreate?: boolean;
}) {
  const [surfaces, setSurfaces] = useState<Record<HiermarkSurfaceId, HiermarkSurface>>({
    s_root: surface("s_root", "# Root\n\nBranch me.", "Root"),
  });
  const [edges, setEdges] = useState<HiermarkBranchEdge[]>([]);
  const [focusTitleId, setFocusTitleId] = useState<string | null>(null);
  const TitleHeader = ({ item }: HiermarkSurfaceHeaderProps) => (
    <input
      aria-label={`Title of ${item.surface.id}`}
      defaultValue={item.surface.title ?? ""}
      autoFocus={item.surface.id === focusTitleId}
    />
  );
  return (
    <HiermarkCanvas
      rootSurfaceId="s_root"
      surfaces={surfaces}
      branchEdges={edges}
      {...(behavior ? { behavior } : {})}
      slots={focusTitleOnCreate ? { SurfaceHeader: TitleHeader } : (slots ?? {})}
      handlers={{
        createSurfaceFromBlock: async (event) => {
          const created = surface("s_new", "Child body.", "New");
          const edge: HiermarkBranchEdge = {
            id: "e_new",
            fromSurfaceId: event.sourceSurfaceId,
            fromBlockId: event.sourceBlockId,
            toSurfaceId: "s_new",
            order: 0,
          };
          setSurfaces((s) => ({ ...s, s_new: created }));
          setEdges((e) => [...e, edge]);
          if (focusTitleOnCreate) setFocusTitleId("s_new");
          return { surface: created, edge, activate: true };
        },
      }}
    />
  );
}

async function branch(container: HTMLElement) {
  let button: HTMLElement | null = null;
  await waitFor(() => {
    button = container.querySelector<HTMLElement>(".hiermark-branch-button");
    expect(button).not.toBeNull();
  });
  fireEvent.click(button!);
  await waitFor(() =>
    expect(
      container.querySelector('.hiermark-surface[data-surface-id="s_new"] .tiptap'),
    ).not.toBeNull(),
  );
  return container.querySelector<HTMLElement>(
    '.hiermark-surface[data-surface-id="s_new"] .tiptap',
  )!;
}

describe("focus after branch creation (#122)", () => {
  it("moves focus into the new surface's editor once it mounts", async () => {
    const { container } = render(<Host />);
    const childEditor = await branch(container);
    await waitFor(() => expect(document.activeElement).toBe(childEditor));
  });

  it('leaves focus alone with behavior.focusCreatedSurface: "none"', async () => {
    const { container } = render(<Host behavior={{ focusCreatedSurface: "none" }} />);
    const childEditor = await branch(container);
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).not.toBe(childEditor);
  });

  it("does not steal focus from a host that focuses its own title input", async () => {
    const { container } = render(<Host focusTitleOnCreate />);
    await branch(container);
    await new Promise((r) => setTimeout(r, 50));
    const title = container.querySelector<HTMLInputElement>('input[aria-label="Title of s_new"]');
    expect(document.activeElement).toBe(title);
  });
});

describe("a parked focus request expires (#117)", () => {
  it("does not pull focus out of an input the user focused while the editor was mounting", async () => {
    // The header slot's input takes focus as soon as its surface activates —
    // i.e. AFTER the Open click parked "focus this surface's editor" and
    // BEFORE that editor has mounted.
    const Header = ({ item, onActivate }: HiermarkSurfaceHeaderProps) => (
      <div>
        <button type="button" className="open" onClick={onActivate}>
          Open {item.surface.id}
        </button>
        {item.pathState === "active" && item.surface.id === "s_child" ? (
          <input aria-label="Child title" autoFocus />
        ) : null}
      </div>
    );
    const { container } = render(
      <HiermarkCanvas
        rootSurfaceId="s_root"
        surfaces={{
          s_root: surface("s_root", "# Root\n\nRoot body.", "Root"),
          s_child: surface("s_child", "# Child\n\nChild body.", "Child"),
        }}
        branchEdges={[
          {
            id: "e1",
            fromSurfaceId: "s_root",
            fromBlockId: "blk_x",
            toSurfaceId: "s_child",
            order: 0,
          },
        ]}
        slots={{ SurfaceHeader: Header }}
        handlers={{}}
      />,
    );
    await waitFor(() => expect(container.querySelector(".tiptap")).not.toBeNull());
    const open = [...container.querySelectorAll<HTMLElement>("button.open")].find((b) =>
      b.closest('[data-surface-id="s_child"]'),
    )!;
    fireEvent.click(open);
    await waitFor(() =>
      expect(
        container.querySelector('.hiermark-surface[data-surface-id="s_child"] .tiptap'),
      ).not.toBeNull(),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(container.querySelector('input[aria-label="Child title"]'));
  });
});
