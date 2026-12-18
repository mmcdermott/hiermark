// Real-browser layout, scroll and focus checks for the canvas (hiermark #123).
// jsdom has no layout and the unit tests stub scrollIntoView, so these are the
// only tests that can see a scroll jump, a phantom scroll area, or where focus
// lands after a topology change. They drive the bare `?fixture=canvas` page.
import { test, expect } from "@playwright/test";

test.use({ viewport: { width: 1366, height: 768 } });

const canvas = ".hiermark-canvas";
const surface = (id) => `[data-surface-id="${id}"]`;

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
