// Real-browser layout, scroll and focus checks for the canvas (hiermark #123).
// jsdom has no layout and the unit tests stub scrollIntoView, so these are the
// only tests that can see a scroll jump, a phantom scroll area, or where focus
// lands after a topology change. They drive the bare `?fixture=canvas` page.
import { test, expect } from "@playwright/test";

test.use({ viewport: { width: 1366, height: 768 } });

const canvas = ".hiermark-canvas";
const surface = (id) => `.hiermark-surface[data-surface-id="${id}"]`;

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
