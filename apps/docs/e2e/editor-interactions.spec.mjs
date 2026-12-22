// Editor interactions that only a real browser shows: where a click or a key
// press puts the caret and the focus, what the clipboard hands over, and where
// things are drawn. Each test names the issue it guards. They drive the bare
// editor fixture (`?fixture=editor`, see src/demos/EditorE2EFixture.tsx), whose
// document comes from the query string.
import { test, expect } from "@playwright/test";

const open = async (page, md, extra = {}) => {
  const params = new URLSearchParams({ fixture: "editor", md, ...extra });
  await page.goto(`?${params}`, { waitUntil: "networkidle" });
  const editor = page.locator(".hiermark-editor .ProseMirror");
  await expect(editor).toBeVisible();
  await page.waitForFunction(() => !!window.__hiermark);
  return editor;
};
const markdown = (page) => page.evaluate(() => window.__hiermark.getMarkdown());

/**
 * Click into the document and wait until the editor has taken the caret the
 * click made. ProseMirror learns of it from `selectionchange`, a task later;
 * a key pressed before that (which no person can do) acts on the old caret.
 */
const settle = (page) =>
  page.waitForFunction(() => {
    const view = window.__hiermark.getUnsafeTiptapEditor().view;
    const selection = getSelection();
    if (!view.hasFocus() || !selection.rangeCount) return false;
    try {
      return (
        view.posAtDOM(selection.focusNode, selection.focusOffset) === view.state.selection.head
      );
    } catch {
      return false;
    }
  });
const clickInto = async (page, locator) => {
  await locator.click();
  await settle(page);
};

/** A block's own text: without its gutter buttons, fold toggle and chips. */
const blockText = (locator) =>
  locator.evaluate((el) => {
    const copy = el.cloneNode(true);
    for (const extra of copy.querySelectorAll(
      ".hiermark-block-gutter, .hiermark-fold-toggle, .hiermark-annotation-chip",
    )) {
      extra.remove();
    }
    return copy.textContent;
  });
const expectBlockText = (locator, expected) =>
  expected instanceof RegExp
    ? expect.poll(() => blockText(locator)).toMatch(expected)
    : expect.poll(() => blockText(locator)).toBe(expected);

/** Hand the editor a paste, as the browser does (`data`: MIME type → string). */
const paste = (page, data) =>
  page.evaluate((entries) => {
    const transfer = new DataTransfer();
    for (const [type, value] of Object.entries(entries)) transfer.setData(type, value);
    document
      .querySelector(".hiermark-editor .ProseMirror")
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
      );
  }, data);

test.describe("links", () => {
  // The popover opens under the link; the paragraph to click is well below it.
  const DOC =
    "Opening paragraph.\n\nSee [a link](https://example.org/one) for details.\n\nFiller one.\n\nFiller two.\n\nFiller three.\n\nFiller four.\n\nAnother paragraph to write in.\n";

  test("clicking away from a link closes its popover and typing lands where clicked (#151)", async ({
    page,
  }) => {
    const editor = await open(page, DOC);
    // The very first click, in an editor that has never had focus, opens the link.
    await editor.locator("a").click();
    const popover = page.locator(".hiermark-link-popover");
    await expect(popover).toBeVisible();
    await expect(popover.locator("input")).toHaveValue("https://example.org/one");

    await clickInto(page, editor.locator("p").last());
    await expect(popover).toBeHidden();
    await page.keyboard.press("End");
    await page.keyboard.type(" More words");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Next line");

    const md = await markdown(page);
    expect(md).toContain("[a link](https://example.org/one)");
    expect(md).toContain("Another paragraph to write in. More words");
    expect(md).toContain("Next line");
  });

  test("a click elsewhere never opens the popover of the link the caret was in (#151)", async ({
    page,
  }) => {
    const editor = await open(page, DOC);
    await editor.locator("a").click();
    await expect(page.locator(".hiermark-link-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".hiermark-link-popover")).toBeHidden();
    // The caret is still inside the link; click another paragraph.
    await clickInto(page, editor.locator("p").first());
    await page.waitForTimeout(150);
    await expect(page.locator(".hiermark-link-popover")).toBeHidden();
    await expect(editor).toBeFocused();
  });

  test("clicking a link does not move typing into the URL field (#151)", async ({ page }) => {
    const editor = await open(page, DOC);
    await editor.locator("a").click();
    await expect(page.locator(".hiermark-link-popover")).toBeVisible();
    await page.keyboard.type("X");
    // The keystroke went into the document, next to where the link was clicked.
    await expect(page.locator(".hiermark-link-popover")).toBeHidden();
    expect(await markdown(page)).toContain("X");
    expect(await markdown(page)).toContain("(https://example.org/one)");
  });

  test("typing [text](url) makes a link (#158)", async ({ page }) => {
    const editor = await open(page, "Start\n");
    await clickInto(page, editor.locator("p").first());
    await page.keyboard.press("End");
    await page.keyboard.type(" see [the docs](https://example.org/docs) now");
    await expect(editor.locator("a")).toHaveText("the docs");
    await expect(editor.locator("a")).toHaveAttribute("href", "https://example.org/docs");
    expect(await markdown(page)).toContain("see [the docs](https://example.org/docs) now");
    // An unsafe target stays literal text.
    await page.keyboard.type(" [bad](javascript:alert(1))");
    await expect(editor.locator("a")).toHaveCount(1);
  });
});

test.describe("keyboard", () => {
  test("Tab into the editor gives a caret that types (#152)", async ({ page }) => {
    const editor = await open(page, "First paragraph.\n\nSecond paragraph.\n");
    await page.locator("#before").focus();
    await page.keyboard.press("Tab");
    await expect(editor).toBeFocused();
    await expect.poll(() => page.evaluate(() => getSelection().rangeCount)).toBe(1);
    await page.keyboard.type("Typed ");
    await expectBlockText(editor.locator("p").first(), "Typed First paragraph.");
    // Arrow keys move that caret.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Home");
    await page.keyboard.type("Also ");
    await expectBlockText(editor.locator("p").nth(1), "Also Second paragraph.");
  });

  test("Tab back into the editor returns to where the caret was (#152)", async ({ page }) => {
    const editor = await open(page, "First paragraph.\n\nSecond paragraph.\n");
    await clickInto(page, editor.locator("p").nth(1));
    await page.keyboard.press("End");
    await page.locator("#before").focus();
    await page.keyboard.press("Tab");
    await expect(editor).toBeFocused();
    await page.keyboard.type(" back");
    await expectBlockText(editor.locator("p").nth(1), "Second paragraph. back");
  });

  for (const first of ["A first paragraph.", "## A first heading"]) {
    test(`Ctrl+Home and Ctrl+End reach both ends (${first.startsWith("#") ? "heading" : "paragraph"} first) (#153)`, async ({
      page,
    }) => {
      const editor = await open(page, `${first}\n\nMiddle paragraph.\n\nLast paragraph.\n`);
      await clickInto(page, editor.locator("p", { hasText: "Middle" }));
      await page.keyboard.press("Control+Home");
      await page.keyboard.type("TOP ");
      await expectBlockText(editor.locator(":scope > .hiermark-block").first(), /^TOP A first/);
      await page.keyboard.press("Control+End");
      await page.keyboard.type(" END");
      await expectBlockText(
        editor.locator(":scope > .hiermark-block").last(),
        "Last paragraph. END",
      );
    });
  }

  test("Escape leaves the editor for its focusable container (#179)", async ({ page }) => {
    const editor = await open(page, "Some text.\n");
    await page.evaluate(() => {
      const column = document.getElementById("editor-column");
      column.tabIndex = 0;
      column.setAttribute("role", "group");
      column.setAttribute("aria-label", "Card");
    });
    await clickInto(page, editor.locator("p").first());
    await page.keyboard.press("Escape");
    await expect(page.locator("#editor-column")).toBeFocused();
  });

  test("a task chip is a button reachable with Tab; Alt+Enter opens a citation (#162)", async ({
    page,
  }) => {
    const editor = await open(page, "Cite @vaswani2017 here.\n\n- [ ] Write the draft\n");
    const chip = editor.locator(".hiermark-annotation-chip-task");
    await expect(chip).toHaveCount(1);
    expect(await chip.evaluate((el) => el.tagName)).toBe("BUTTON");
    await expect(page.getByRole("button", { name: "task: Write the draft" })).toHaveCount(1);
    await chip.focus();
    await page.keyboard.press("Enter");
    const popover = page.locator(".hiermark-annotation-popover");
    await expect(popover).toBeVisible();
    // The document was not split by that Enter.
    expect(await markdown(page)).toContain("- [ ] Write the draft");
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();

    // A citation pill: caret inside it, Alt+Enter.
    await editor.locator(".hiermark-annotation-citation").click();
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();
    await settle(page);
    await page.keyboard.press("Alt+Enter");
    await expect(popover).toBeVisible();
    await expect(popover).toContainText("vaswani2017");
    expect(await markdown(page)).toContain("Cite @vaswani2017 here.");
  });
});

test.describe("typing", () => {
  test("spaced asterisks stay as typed; real emphasis still converts (#156)", async ({ page }) => {
    const editor = await open(page, "Start\n");
    await clickInto(page, editor.locator("p").first());
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Batch is 4 * 8 * 2 tokens and 4 _ 8 _ 2 too.");
    const p = editor.locator("p").nth(1);
    await expectBlockText(p, "Batch is 4 * 8 * 2 tokens and 4 _ 8 _ 2 too.");
    await expect(p.locator("em")).toHaveCount(0);
    await page.keyboard.type(" Then *really* and **strongly** so.");
    await expect(p.locator("em")).toHaveText("really");
    await expect(p.locator("strong")).toHaveText("strongly");
  });

  test("a typed header row and delimiter row become a table (#158)", async ({ page }) => {
    const editor = await open(page, "Start\n");
    await clickInto(page, editor.locator("p").first());
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("| Name | Value |");
    await page.keyboard.press("Enter");
    await page.keyboard.type("| --- | --- |");
    await page.keyboard.press("Enter");
    await expect(editor.locator("table")).toHaveCount(1);
    await expect(editor.locator("th")).toHaveText(["Name", "Value"]);
    // The caret is in the first body cell.
    await page.keyboard.type("alpha");
    await expect(editor.locator("td").first()).toHaveText("alpha");
    expect(await markdown(page)).toMatch(/\| Name\s*\| Value\s*\|\n\| -+\s*\| -+\s*\|\n\| alpha/);
  });
});

test.describe("paste", () => {
  const MD = [
    "# Plan",
    "",
    "Some **bold** intro.",
    "",
    "- [ ] first task",
    "- [x] second task",
    "- [ ] third task",
    "",
    "| a | b |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "```js",
    "const x = 1;",
    "```",
    "",
  ].join("\n");

  test("plain-text markdown is pasted as blocks (#157)", async ({ page }) => {
    const editor = await open(page, "Start\n");
    await clickInto(page, editor.locator("p").first());
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await paste(page, { "text/plain": MD });
    await expectBlockText(editor.locator("h1"), "Plan");
    await expect(editor.locator('ul[data-type="taskList"] li[data-checked]')).toHaveCount(3);
    await expect(editor.locator('ul[data-type="taskList"] > li[data-checked="true"]')).toHaveCount(
      1,
    );
    await expect(editor.locator("table")).toHaveCount(1);
    await expectBlockText(editor.locator("pre code"), "const x = 1;");
    await expect(editor.locator("strong")).toHaveText("bold");
    const md = await markdown(page);
    expect(md).toContain("- [ ] first task");
    expect(md).toContain("- [x] second task");
    // The paragraph the paste started in is not left behind as an empty block.
    expect(md.startsWith("Start\n\n# Plan")).toBe(true);
  });

  test("150 pasted task lines become 150 task items, also inside a checklist (#157)", async ({
    page,
  }) => {
    const lines = Array.from({ length: 150 }, (_, i) => `- [ ] task number ${i}`).join("\n");
    const editor = await open(page, "- [ ] existing\n");
    await clickInto(page, editor.locator('ul[data-type="taskList"] li[data-checked] p').first());
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await paste(page, { "text/plain": lines });
    await expect(editor.locator('ul[data-type="taskList"] li[data-checked]')).toHaveCount(151);
    await expect(editor.locator('ul[data-type="taskList"]')).toHaveCount(1);
  });

  test("Shift+paste keeps markdown literal; ordinary multi-line text is untouched (#157)", async ({
    page,
  }) => {
    const editor = await open(page, "Start\n");
    await clickInto(page, editor.locator("p").first());
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.down("Shift");
    await paste(page, { "text/plain": "# Not a heading\n- [ ] not a task" });
    await page.keyboard.up("Shift");
    await expect(editor.locator("h1")).toHaveCount(0);
    await expect(editor.locator('ul[data-type="taskList"] li[data-checked]')).toHaveCount(0);
    await expect(editor).toContainText("# Not a heading");

    await page.keyboard.press("Enter");
    await paste(page, { "text/plain": "one line\nanother line" });
    await expect.poll(() => markdown(page)).toContain("one line\n\nanother line");
  });

  test("markdown pasted into a code block stays code (#157)", async ({ page }) => {
    const editor = await open(page, "```\nx\n```\n");
    await clickInto(page, editor.locator("pre"));
    await paste(page, { "text/plain": "# heading\n- [ ] task" });
    await expect(editor.locator("h1")).toHaveCount(0);
    await expect(editor.locator("pre code")).toContainText("# heading");
  });

  test("a Google Docs checklist pastes as task items (#178)", async ({ page }) => {
    const editor = await open(page, "Start\n");
    await clickInto(page, editor.locator("p").first());
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    const img = (alt) =>
      `<img src="data:image/png;base64,iVBORw0KGgo=" width="17.25px" height="17.25px" alt="${alt}" aria-roledescription="checkbox" style="margin-right:3px;" />`;
    const html = `<meta charset='utf-8'><b style="font-weight:normal;" id="docs-internal-guid-1234"><ul style="margin-top:0;margin-bottom:0;padding-inline-start:28px;"><li dir="ltr" role="checkbox" aria-checked="false" style="list-style-type:none;">${img("unchecked")}<p dir="ltr" role="presentation"><span>Buy reagents</span></p></li><li dir="ltr" role="checkbox" aria-checked="true" style="list-style-type:none;">${img("checked")}<p dir="ltr" role="presentation"><span>Book the room</span></p></li></ul></b>`;
    await paste(page, { "text/html": html, "text/plain": "Buy reagents\nBook the room" });
    await expect(editor.locator('ul[data-type="taskList"] li[data-checked]')).toHaveCount(2);
    await expect(editor.locator("img:not(.ProseMirror-separator)")).toHaveCount(0);
    const md = await markdown(page);
    expect(md).toContain("- [ ] Buy reagents");
    expect(md).toContain("- [x] Book the room");
  });
});

test.describe("layout and semantics", () => {
  const LONG =
    "This paragraph is long enough to wrap over several lines in a narrow column, so that its first line runs all the way to the right edge where the branch affordances are drawn, and then some more.";

  for (const width of [390, 640]) {
    test(`branch-child chips never cover block text at ${width}px (#154)`, async ({ page }) => {
      const editor = await open(page, `${LONG}\n\nShort one.\n`, {
        chips: "2",
        width: String(width),
      });
      await expect(editor.locator(".hiermark-branch-child-chip")).toHaveCount(2);
      const overlaps = await editor.evaluate((root) => {
        const block = root.querySelector(":scope > p");
        const rects = [];
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (n.parentElement.closest(".hiermark-block-gutter")) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          rects.push(...range.getClientRects());
        }
        const hit = (a, b) =>
          a.left < b.right - 0.5 &&
          b.left < a.right - 0.5 &&
          a.top < b.bottom - 0.5 &&
          b.top < a.bottom - 0.5;
        return [...block.querySelectorAll(".hiermark-branch-child-chip")].filter((chip) => {
          const c = chip.getBoundingClientRect();
          return c.width === 0 || rects.some((r) => hit(c, r));
        }).length;
      });
      expect(overlaps).toBe(0);
      // Chips stay inside the editor column.
      const inside = await editor.evaluate((root) => {
        const box = root.getBoundingClientRect();
        return [...root.querySelectorAll(".hiermark-branch-child-chip")].every((chip) => {
          const c = chip.getBoundingClientRect();
          return c.left >= box.left - 0.5 && c.right <= box.right + 0.5;
        });
      });
      expect(inside).toBe(true);
    });
  }

  test("a heading's accessible name is its text; its controls name the block (#160, #165)", async ({
    page,
  }) => {
    await open(page, "## Weekly sync\n\nNotes under it.\n\n## Other things\n\nMore notes.\n", {
      policy: "any-nonempty-block",
    });
    await expect(page.getByRole("heading", { name: "Weekly sync", exact: true })).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "Other things", exact: true })).toHaveCount(1);
    const names = await page
      .locator(".hiermark-branch-button")
      .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("Branch from: Weekly sync");
    await expect(page.getByRole("button", { name: "Collapse section: Weekly sync" })).toHaveCount(
      1,
    );
  });

  test("resting branch buttons reach 3:1 against the page (#165)", async ({ page }) => {
    const editor = await open(page, "One paragraph.\n\nAnother paragraph.\n", {
      policy: "any-nonempty-block",
    });
    await page.mouse.move(0, 0);
    const ratio = await editor.evaluate((root) => {
      const button = root.querySelector(":scope > p .hiermark-branch-button");
      const style = getComputedStyle(button);
      const parse = (c) =>
        c
          .match(/[\d.]+/g)
          .slice(0, 3)
          .map(Number);
      const fg = parse(style.color);
      const bg = [255, 255, 255];
      const alpha = Number(style.opacity);
      const mixed = fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));
      const lum = (rgb) => {
        const [r, g, b] = rgb.map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const [hi, lo] = [lum(bg), lum(mixed)].sort((a, b) => b - a);
      return (hi + 0.05) / (lo + 0.05);
    });
    expect(ratio).toBeGreaterThanOrEqual(3);
  });

  test("a right-to-left paragraph is laid out right-to-left (#170)", async ({ page }) => {
    const editor = await open(page, "English paragraph.\n\nهذه فقرة باللغة العربية فقط.\n");
    const directions = await editor.evaluate((root) =>
      [...root.querySelectorAll(":scope > p")].map((p) => getComputedStyle(p).direction),
    );
    expect(directions).toEqual(["ltr", "rtl"]);
  });

  test("a broken image shows a placeholder with its alt text (#171)", async ({ page }) => {
    await page.route("**/missing-image.png", (route) => route.abort());
    const editor = await open(
      page,
      "Before.\n\n![A chart of results](https://example.invalid/missing-image.png)\n\nAfter.\n",
    );
    const broken = editor.locator(".hiermark-image-broken");
    await expect(broken).toHaveCount(1);
    const box = await broken.boundingBox();
    expect(box.height).toBeGreaterThan(20);
    expect(box.width).toBeGreaterThan(60);
    await expect(broken).toHaveAttribute("data-hiermark-broken-label", /A chart of results/);
  });

  test("the code block's wrap control is labelled (#175)", async ({ page }) => {
    const editor = await open(page, "```js\nconst x = 1;\n```\n");
    const wrap = editor.getByRole("button", { name: "Wrap long lines" });
    await expect(wrap).toHaveText("Wrap");
    await wrap.click();
    await expect(wrap).toHaveAttribute("aria-pressed", "true");
  });

  test("typing at the end of a long document keeps the caret off the viewport edge (#176)", async ({
    page,
  }) => {
    const long = Array.from({ length: 60 }, (_, i) => `Paragraph number ${i}.`).join("\n\n");
    const editor = await open(page, long, { height: "320" });
    const gap = () =>
      page.evaluate(() => {
        const box = document.getElementById("editor-column").getBoundingClientRect();
        const range = getSelection().getRangeAt(0);
        const rect =
          range.getClientRects()[0] ?? range.startContainer.parentElement.getBoundingClientRect();
        return box.bottom - rect.bottom;
      });
    // In the middle of the document: each new line scrolls into view with room under it.
    await clickInto(page, editor.locator("p").nth(5));
    await page.keyboard.press("End");
    let smallest = Infinity;
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Enter");
      await page.keyboard.type(`line ${i}`);
      smallest = Math.min(smallest, await gap());
    }
    expect(smallest).toBeGreaterThanOrEqual(24);
    // And at the very end, where there is nothing below to scroll to.
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("the last line");
    expect(await gap()).toBeGreaterThanOrEqual(12);
  });
});

test.describe("folding and tasks", () => {
  const DOC = "Intro.\n\n## Section\n\nHidden one.\n\nHidden two.\n\n## Next\n\nTail.\n";

  test("a selection extended across a folded heading opens it before anything is typed (#167)", async ({
    page,
  }) => {
    const editor = await open(page, DOC);
    await page
      .getByRole("button", { name: /^Collapse section/ })
      .first()
      .click();
    await expect(editor.locator("p", { hasText: "Hidden one." })).toBeHidden();
    await clickInto(page, editor.locator("p", { hasText: "Intro." }));
    await page.keyboard.press("Home");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowDown");
    await expect(editor.locator("p", { hasText: "Hidden one." })).toBeVisible();
  });

  test("Delete at the end of a folded heading opens the section instead of joining (#168)", async ({
    page,
  }) => {
    const editor = await open(page, DOC);
    await page
      .getByRole("button", { name: /^Collapse section/ })
      .first()
      .click();
    await clickInto(page, editor.locator("h2", { hasText: "Section" }));
    await page.keyboard.press("End");
    await settle(page);
    await page.keyboard.press("Delete");
    await expectBlockText(editor.locator("h2").first(), "Section");
    await expect(editor.locator("p", { hasText: "Hidden one." })).toBeVisible();
    // Backspace at the start of the block after a folded section, likewise.
    await page
      .getByRole("button", { name: /^Collapse section/ })
      .first()
      .click();
    await clickInto(page, editor.locator("h2", { hasText: "Next" }));
    await page.keyboard.press("Home");
    await settle(page);
    await page.keyboard.press("Backspace");
    await expectBlockText(editor.locator("h2").nth(1), "Next");
    await expect(editor.locator("p", { hasText: "Hidden two." })).toBeVisible();
    expect(await markdown(page)).toContain("Hidden two.\n\n## Next");
  });

  test("folds survive a reload when the host names the document (#166)", async ({ page }) => {
    // Folds are remembered by block id, so the document carries its ids.
    const text = (value) => [{ type: "text", text: value }];
    const json = JSON.stringify({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2, dataBlockId: "blk_h" }, content: text("Section") },
        { type: "paragraph", attrs: { dataBlockId: "blk_p" }, content: text("Hidden one.") },
      ],
    });
    const editor = await open(page, "", { json, persist: "e2e-doc" });
    await page.getByRole("button", { name: /^Collapse section/ }).click();
    await expect(editor.locator("p", { hasText: "Hidden one." })).toBeHidden();
    await page.reload({ waitUntil: "networkidle" });
    await expect(editor.locator("h2")).toBeVisible();
    await expect(editor.locator("p", { hasText: "Hidden one." })).toBeHidden();
    // Opening it again is remembered too.
    await page.getByRole("button", { name: /^Expand section/ }).click();
    await page.reload({ waitUntil: "networkidle" });
    await expect(editor.locator("p", { hasText: "Hidden one." })).toBeVisible();
  });

  test("the first click on a checkbox does not send typing to the document start (#174)", async ({
    page,
  }) => {
    const editor = await open(page, "Top paragraph.\n\n- [ ] first\n- [ ] second\n");
    await editor.locator('ul[data-type="taskList"] li[data-checked] input').nth(1).click();
    await expect(
      editor.locator('ul[data-type="taskList"] li[data-checked]').nth(1),
    ).toHaveAttribute("data-checked", "true");
    await page.keyboard.type("!");
    await expectBlockText(editor.locator("p").first(), "Top paragraph.");
    await expect(editor.locator('ul[data-type="taskList"] li[data-checked]').nth(1)).toContainText(
      "second!",
    );
  });
});
