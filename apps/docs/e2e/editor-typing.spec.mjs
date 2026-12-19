// Typing in a real browser. The block gutter puts the `hiermark-block` class
// on paragraphs, headings, quotes and list items through a node view (so no
// per-block decoration has to be kept in step with the document); this checks
// that real keyboard input — characters, Enter, a list shortcut, Backspace
// joining blocks — still lands where the caret is and leaves every block, and
// only the blocks, classed and carrying its gutter overlay.
import { test, expect } from "@playwright/test";

test("typing, splitting, listing and joining keep blocks classed", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("#branching", { waitUntil: "networkidle" });
  const editor = page.locator(".branch-policy-demo .hiermark-editor .ProseMirror").first();
  await expect(editor).toBeVisible();

  // What the DOM says about blocks, checked after every step.
  const audit = () =>
    editor.evaluate((root) => {
      const isBlock = (el) => el.tagName !== "P" || el.parentElement === root; // a nested paragraph is its item's text
      const withId = [...root.querySelectorAll("[data-block-id]")];
      return {
        unclassed: withId.filter((el) => isBlock(el) && !el.classList.contains("hiermark-block"))
          .length,
        wronglyClassed: withId.filter(
          (el) => !isBlock(el) && el.classList.contains("hiermark-block"),
        ).length,
        strays: [...root.querySelectorAll(".hiermark-block")].filter(
          (el) => !el.hasAttribute("data-block-id"),
        ).length,
        withoutGutter: withId.filter(
          (el) =>
            isBlock(el) &&
            !root.querySelector(`[data-hiermark-gutter-for="${el.getAttribute("data-block-id")}"]`),
        ).length,
        blocks: withId.filter(isBlock).length,
      };
    });
  const clean = { unclassed: 0, wronglyClassed: 0, strays: 0, withoutGutter: 0 };
  const start = await audit();
  expect(start).toMatchObject(clean);
  expect(start.blocks).toBeGreaterThan(0);

  // Type in the last top-level paragraph, then split it.
  const last = editor.locator(":scope > p").last();
  await last.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" typed-here");
  await expect(last).toContainText("typed-here");
  await page.keyboard.press("Enter");
  await page.keyboard.type("a new paragraph");
  await expect(editor.locator(":scope > p").last()).toContainText("a new paragraph");
  await expect.poll(audit).toMatchObject(clean);

  // A list by its markdown shortcut: the item is a block, its paragraph is not.
  await page.keyboard.press("Enter");
  await page.keyboard.type("- first item");
  await page.keyboard.press("Enter");
  await page.keyboard.type("second item");
  await expect(editor.locator(":scope > ul").last().locator("li")).toHaveCount(2);
  await expect.poll(audit).toMatchObject(clean);
  await expect(editor.locator(":scope > ul").last().locator("li.hiermark-block")).toHaveCount(2);
  await expect(editor.locator("li p.hiermark-block")).toHaveCount(0);

  // Leave the list (Enter on an empty item), then a heading by shortcut.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("## A heading");
  await expect(editor.locator(":scope > h2").last()).toContainText("A heading");
  await expect.poll(audit).toMatchObject(clean);

  // Backspace through the heading's text and its start: it becomes a
  // paragraph again and then joins what is above; the caret keeps working.
  for (let i = 0; i < "A heading".length + 1; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type("still typing");
  await expect(editor).toContainText("still typing");
  await expect.poll(audit).toMatchObject(clean);

  // Undo all the way back: the document, and its classes, as they started.
  for (let i = 0; i < 60; i++) await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).not.toContainText("typed-here");
  await expect.poll(audit).toEqual(start);
  expect(errors).toEqual([]);
});
