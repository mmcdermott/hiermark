// Real-browser layout, scroll and focus checks for the canvas (hiermark #123).
// jsdom has no layout and the unit tests stub scrollIntoView, so these are the
// only tests that can see a scroll jump, a phantom scroll area, or where focus
// lands after a topology change. They drive the bare `?fixture=canvas` page.
import { test, expect } from "@playwright/test";

test.use({ viewport: { width: 1366, height: 768 } });

const canvas = ".hiermark-canvas";
const surface = (id) => `.hiermark-surface[data-surface-id="${id}"]`;

/** Drag a surface by its handle until the pointer sits on another surface. */
async function dragOnto(page, fromId, toId) {
  const handle = page.locator(`${surface(fromId)} .hiermark-surface-drag`);
  const from = await handle.boundingBox();
  const target = await page.locator(surface(toId)).boundingBox();
  const x = from.x + from.width / 2;
  const y0 = from.y + from.height / 2;
  const y1 = target.y + target.height / 2 + 6;
  await page.mouse.move(x, y0);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(x, y0 + ((y1 - y0) * i) / 12);
  await page.mouse.up();
}

async function open(page, query = "") {
  await page.goto(`?fixture=canvas${query}`, { waitUntil: "networkidle" });
  await page.waitForSelector(`${surface("s_root")} .tiptap`);
}

test("clicking deep in a long surface that has a child does not move the page (#108)", async ({
  page,
}) => {
  await open(page);
  const para = page.locator('[data-block-id="blk_p40"]');
  await para.scrollIntoViewIfNeeded();
  const y0 = (await para.boundingBox()).y;
  await para.click();
  // The fixture saves 800 ms after an edit and hands back new edges; type so
  // the "host re-rendered with new branchEdges" path runs too.
  await page.keyboard.type("x");
  const samples = [];
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(250);
    samples.push((await para.boundingBox()).y);
  }
  await expect(page.getByTestId("canvas-fixture")).not.toHaveAttribute("data-saves", "0");
  for (const y of samples) expect(Math.abs(y - y0), `paragraph moved to y=${y}`).toBeLessThan(4);
  // The caret is still where the user put it, and on screen.
  const box = await para.boundingBox();
  expect(box.y).toBeGreaterThan(0);
  expect(box.y).toBeLessThan(768);
  await expect(para).toContainText("x");
});

test("activating a short surface after a long one leaves no phantom scroll area (#109)", async ({
  page,
}) => {
  await open(page);
  const size = () =>
    page.evaluate(() => {
      const root = document.querySelector(".hiermark-canvas");
      const svg = root.querySelector("svg.hiermark-connectors");
      const columnsBottom = Math.max(
        ...[...root.querySelectorAll(".hiermark-column")].map(
          (c) =>
            c.getBoundingClientRect().bottom - root.getBoundingClientRect().top + root.scrollTop,
        ),
      );
      return {
        clientHeight: root.clientHeight,
        scrollHeight: root.scrollHeight,
        svgHeight: svg ? svg.getBoundingClientRect().height : 0,
        columnsBottom,
      };
    });
  // The long root is active: the canvas genuinely scrolls.
  const before = await size();
  expect(before.scrollHeight).toBeGreaterThan(before.clientHeight + 500);

  // Open the child: the root condenses to a short card, so nothing is tall.
  await page.locator(`${surface("s_child")} .hiermark-surface-open`).click();
  await page.waitForSelector(`${surface("s_child")} .tiptap`);
  await expect
    .poll(async () => {
      const s = await size();
      return s.scrollHeight - s.clientHeight;
    })
    .toBeLessThanOrEqual(1);
  const after = await size();
  expect(after.columnsBottom).toBeLessThan(after.clientHeight);
  expect(after.svgHeight).toBeLessThanOrEqual(after.clientHeight);
  // And the connector to the active child is still drawn.
  await expect(page.locator("svg.hiermark-connectors path")).toHaveCount(1);
});

test("branching from a block focuses the new surface: typing lands in the child (#122)", async ({
  page,
}) => {
  await open(page, "&delay=150");
  // Put the caret in a paragraph, then use that block's branch button.
  const para = page.locator('[data-block-id="blk_p2"]');
  await para.click();
  await para.hover();
  const button = page.locator('.hiermark-branch-button[data-hiermark-branch-for="blk_p2"]');
  await button.click();

  const child = page.locator(surface("s_new0"));
  await child.waitFor();
  // No click into the child: the keystrokes must land there on their own.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.activeElement;
        return el?.closest("[data-surface-id]")?.getAttribute("data-surface-id") ?? el?.tagName;
      }),
    )
    .toBe("s_new0");
  await page.keyboard.type("typed without clicking");
  await expect(child.locator(".tiptap")).toContainText("typed without clicking");
  await expect(page.locator(surface("s_root"))).not.toContainText("typed without clicking");
});

test("a slow branch creation does not lock the surface being typed in (#115)", async ({ page }) => {
  await open(page, "&delay=1500");
  const para = page.locator('[data-block-id="blk_p2"]');
  await para.click();
  await para.hover();
  await page.locator('.hiermark-branch-button[data-hiermark-branch-for="blk_p2"]').click();

  // The create handler is still running: the source surface shows it is busy…
  const root = page.locator(surface("s_root"));
  await expect(root).toHaveAttribute("aria-busy", "true");
  // …but is neither dimmed nor click-through.
  const style = await root.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { pointerEvents: cs.pointerEvents, opacity: cs.opacity };
  });
  expect(style).toEqual({ pointerEvents: "auto", opacity: "1" });
  // The user keeps typing where they were while the branch is created.
  await page.keyboard.type("still typing ");
  await expect(para).toContainText("still typing");
  await expect(root).toHaveAttribute("aria-busy", "true");

  await page.locator(surface("s_new0")).waitFor();
  await expect(root).not.toHaveAttribute("aria-busy", "true");
});

test("drag-reorder lands immediately and stays while the host is still saving (#116)", async ({
  page,
}) => {
  await open(page, "&scenario=siblings&delay=1500");
  const order = () =>
    page.evaluate(() =>
      [
        ...document.querySelectorAll(".hiermark-column")[1].querySelectorAll(".hiermark-surface"),
      ].map((el) => el.getAttribute("data-surface-id")),
    );
  expect(await order()).toEqual(["s_a", "s_b", "s_c"]);

  // Drag Alpha's handle down onto Beta.
  await dragOnto(page, "s_a", "s_b");

  // The host needs 1.5 s. The card must already sit in its new slot — not snap
  // back to the old one until the refetch lands.
  await page.waitForTimeout(350);
  expect(await order()).toEqual(["s_b", "s_a", "s_c"]);
  await expect(page.locator(surface("s_root"))).toHaveAttribute("aria-busy", "true");
  await page.waitForTimeout(500);
  expect(await order()).toEqual(["s_b", "s_a", "s_c"]);

  // And it is still there once the host has answered.
  await expect(page.locator(surface("s_root"))).not.toHaveAttribute("aria-busy", "true");
  expect(await order()).toEqual(["s_b", "s_a", "s_c"]);
});

test("reorder undo never sends a partial sibling list after a sibling was added (#119)", async ({
  page,
}) => {
  await open(page, "&scenario=siblings&delay=50");
  const order = () =>
    page.evaluate(() =>
      [
        ...document.querySelectorAll(".hiermark-column")[1].querySelectorAll(".hiermark-surface"),
      ].map((el) => el.getAttribute("data-surface-id")),
    );
  const drag = (fromId, toId) => dragOnto(page, fromId, toId);
  const reorders = () => page.evaluate(() => window.__reorders ?? []);
  const undo = async () => {
    // Undo is recorded when the host has answered, not when it was asked.
    await expect(page.locator(surface("s_root"))).not.toHaveAttribute("aria-busy", "true");
    await page.locator(canvas).focus();
    await page.keyboard.press("Control+z");
  };

  // Reorder, then undo: undo replays the previous order through the host.
  await drag("s_a", "s_b");
  await expect.poll(order).toEqual(["s_b", "s_a", "s_c"]);
  await expect.poll(reorders).toHaveLength(1);
  await undo();
  await expect.poll(order).toEqual(["s_a", "s_b", "s_c"]);
  expect(await reorders()).toEqual([
    ["e_b", "e_a", "e_c"],
    ["e_a", "e_b", "e_c"],
  ]);

  // Reorder again, then ADD a sibling: the recorded order is now one short.
  await drag("s_a", "s_b");
  await expect.poll(reorders).toHaveLength(3);
  // (dnd-kit swallows a click in the first moments after a drop: let it settle.)
  await expect(page.locator(surface("s_root"))).not.toHaveAttribute("aria-busy", "true");
  await page.waitForTimeout(150);
  await page.locator(".hiermark-add-sibling").last().click();
  await expect.poll(async () => (await order()).length).toBe(4);
  const before = await order();

  await undo();
  await page.waitForTimeout(400);
  // The stale entry is dropped: nothing is sent, nothing moves.
  expect(await reorders()).toHaveLength(3);
  expect(await order()).toEqual(before);
});

// --- December 2026 interaction simulations (hiermark #155–#179) -------------

const focusedSurface = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    const id = el?.closest("[data-surface-id]")?.getAttribute("data-surface-id") ?? "";
    return `${id}:${el?.classList.contains("tiptap") ? "editor" : (el?.tagName ?? "")}`;
  });
const scrollLeft = (page) =>
  page.evaluate(() => document.querySelector(".hiermark-canvas").scrollLeft);

test("a card preview reads as the reader sees the text, not as markdown source (#155)", async ({
  page,
}) => {
  await open(page, "&scenario=deep");
  await expect(page.locator(`${surface("s_c")} .hiermark-surface-preview`)).toHaveText(
    "See [the proposal](https://example.org/p?a=1&b=2): $5 and $10, AT&T, a < b, snake_case, 2*3*4, a link and x_1.",
  );
});

test("a keyboard reorder is announced with titles and positions, not ids (#159)", async ({
  page,
}) => {
  await open(page, "&scenario=siblings&delay=50");
  const live = page.locator('[id^="DndLiveRegion"]');
  const handle = page.locator(`${surface("s_a")} .hiermark-surface-drag`);
  await handle.focus();
  // The handle is described by instructions that name what is being moved.
  const describedBy = await handle.getAttribute("aria-describedby");
  await expect(page.locator(`[id="${describedBy}"]`)).toContainText("reorder this surface", {
    ignoreCase: true,
  });

  await page.keyboard.press("Space");
  await expect(live).toHaveText("Picked up Alpha, position 1 of 3.");
  await page.keyboard.press("ArrowDown");
  await expect(live).toHaveText("Alpha is at position 2 of 3.");
  await page.keyboard.press("Space");
  await expect(live).toHaveText("Moved Alpha after Beta, position 2 of 3.");
  await expect
    .poll(() => page.evaluate(() => window.__reorders ?? []))
    .toEqual([["e_b", "e_a", "e_c"]]);

  await expect(page.locator(surface("s_root"))).not.toHaveAttribute("aria-busy", "true");
  await page.locator(`${surface("s_a")} .hiermark-surface-drag`).focus();
  await page.keyboard.press("Space");
  await expect(live).toHaveText("Picked up Alpha, position 2 of 3.");
  // (dnd-kit starts listening for the keys a tick after the pick-up.)
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(live).toHaveText("Reordering cancelled. Alpha was put back.", { timeout: 500 });
  }).toPass();
  for (const text of await live.allInnerTexts()) expect(text).not.toMatch(/e_a|s_a|Draggable/);
});

test("the canvas is labelled groups with the active card marked, not a tree (#161)", async ({
  page,
}) => {
  await open(page, "&scenario=deep");
  await expect(page.locator('[role="tree"], [role="treeitem"]')).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Canvas of linked surfaces" })).toBeVisible();
  const root = page.getByRole("group", { name: "Short root", exact: true });
  await expect(root).toHaveAttribute("aria-current", "true");
  const alpha = page.getByRole("group", { name: "Alpha", exact: true });
  await expect(alpha).not.toHaveAttribute("aria-current", "true");
  // Every card is a group whose controls are ordinary named buttons inside it.
  await expect(alpha.getByRole("button", { name: "Open" })).toBeVisible();
});

test("a click on an inactive card's title or on an empty card opens it (#172)", async ({
  page,
}) => {
  await open(page, "&scenario=deep");
  // The empty surface offers a real target…
  const preview = page.locator(`${surface("s_b")} .hiermark-surface-preview`);
  await expect(preview).toHaveText("Empty");
  expect((await preview.boundingBox()).height).toBeGreaterThanOrEqual(20);
  // …and so does a card's title.
  await page.locator(`${surface("s_b")} .hiermark-surface-title`).click();
  await expect.poll(() => focusedSurface(page)).toBe("s_b:editor");
  await page.keyboard.type("typed into beta");
  await expect(page.locator(`${surface("s_b")} .tiptap`)).toContainText("typed into beta");

  await preview.waitFor({ state: "detached" });
  await page.locator(`${surface("s_c")} .hiermark-surface-preview`).click();
  await expect.poll(() => focusedSurface(page)).toBe("s_c:editor");
});

test("a host title input opens an inactive card; a second click renames (#172)", async ({
  page,
}) => {
  await open(page, "&scenario=deep&header=input");
  const title = page.locator(`${surface("s_b")} .fixture-title`);
  await title.click();
  await expect.poll(() => focusedSurface(page)).toBe("s_b:editor");
  await expect(page.locator(surface("s_b"))).toHaveAttribute("data-path-state", "active");
  // On the open card the same click is a rename.
  await title.click();
  await expect(title).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect(title).toHaveValue("Beta!");
});

test("following a child chip keeps the parent in view and moves the caret (#173)", async ({
  page,
}) => {
  await open(page, "&scenario=deep");
  await page.locator('[data-hiermark-branch-child="s_a"]').first().click();
  await expect.poll(() => focusedSurface(page)).toBe("s_a:editor");
  // Parent and child both fit: nothing scrolls away.
  await page.waitForTimeout(700);
  expect(await scrollLeft(page)).toBe(0);
  const parent = await page.locator(surface("s_root")).boundingBox();
  expect(parent.x).toBeGreaterThanOrEqual(0);
  await page.keyboard.type("typed after the chip ");
  await expect(page.locator(`${surface("s_a")} .tiptap`)).toContainText("typed after the chip");

  // One level deeper the three no longer fit: the pair (parent, child) is
  // what is aligned to the start, and it is fully visible.
  await page.locator('[data-hiermark-branch-child="s_a1"]').first().click();
  await expect.poll(() => focusedSurface(page)).toBe("s_a1:editor");
  await expect.poll(() => scrollLeft(page)).toBeGreaterThan(400);
  await page.waitForTimeout(700);
  const width = await page.evaluate(() => document.querySelector(".hiermark-canvas").clientWidth);
  const canvasBox = await page.locator(canvas).boundingBox();
  const alpha = await page.locator(surface("s_a")).boundingBox();
  const detail = await page.locator(surface("s_a1")).boundingBox();
  expect(alpha.x).toBeGreaterThanOrEqual(canvasBox.x);
  expect(detail.x + detail.width).toBeLessThanOrEqual(canvasBox.x + width + 1);
});

test("Escape leaves an editor for its card; Alt+Arrow moves on from inside one (#179)", async ({
  page,
}) => {
  await open(page, "&scenario=deep");
  const para = page.locator('[data-block-id="blk_p0"]');
  await para.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" abc");

  await page.keyboard.press("Escape");
  await expect.poll(() => focusedSurface(page)).toBe("s_root:DIV");
  await expect(page.locator(surface("s_root"))).toBeFocused();
  // Enter goes back in, with the caret where it was — not a whole-block
  // selection that the next key would replace.
  await page.keyboard.press("Enter");
  await expect.poll(() => focusedSurface(page)).toBe("s_root:editor");
  await page.keyboard.type("X");
  await expect(para).toContainText("Body. abcX");

  // From inside the editor (this is not macOS): Alt+Right descends to the
  // surface's first child, Alt+Left comes back; focus lands on the card.
  await page.keyboard.press("Alt+ArrowRight");
  await expect.poll(() => focusedSurface(page)).toBe("s_a:DIV");
  await page.keyboard.press("Enter");
  await expect.poll(() => focusedSurface(page)).toBe("s_a:editor");
  await page.keyboard.press("Alt+ArrowLeft");
  await expect.poll(() => focusedSurface(page)).toBe("s_root:DIV");
  // The keyboard model is described on the canvas.
  const help = await page.locator(canvas).getAttribute("aria-describedby");
  await expect(page.locator(`[id="${help}"]`)).toContainText("Escape to leave its editor");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a newly branched surface is scrolled fully into view before typing starts (#164)", async ({
    page,
  }) => {
    await open(page, "&delay=150");
    await page.locator('[data-block-id="blk_p2"]').tap();
    await page.locator('.hiermark-branch-button[data-hiermark-branch-for="blk_p2"]').tap();
    const created = page.locator(surface("s_new0"));
    await created.waitFor();
    await expect.poll(() => focusedSurface(page)).toBe("s_new0:editor");
    const inView = async () => {
      const box = await created.boundingBox();
      const view = await page.locator(canvas).boundingBox();
      return box.x >= view.x && box.x + box.width <= view.x + view.width + 1;
    };
    await expect.poll(inView).toBe(true);
    // …and it stays there once everything has settled and the user types.
    await page.waitForTimeout(1200);
    await page.keyboard.type("hello");
    await expect(created.locator(".tiptap")).toContainText("hello");
    expect(await inView()).toBe(true);
  });
});
