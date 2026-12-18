/**
 * Per-keystroke cost against document size (#138). Not part of the test suite:
 *
 *   pnpm -F @hiermark/editor bench
 *
 * Mounts a document of N blocks (a heading and a paragraph per section, each
 * paragraph carrying a citation and a URL so the annotation layer has work),
 * types single characters at the start and at the end, and reports medians:
 * "keystroke" is one whole dispatch (state update, ProseMirror's view update,
 * React's flush); "state" is the state update alone, which is where the
 * editor's own decoration plugins run. "Enter" is a structural edit (a block
 * split), which also re-derives the gutter entries for React. jsdom, so the absolute numbers are not
 * a browser's; the growth with N is what matters.
 *
 *   BENCH_SIZES=200,2000 BENCH_KEYS=100 pnpm -F @hiermark/editor bench
 */
import { it, beforeAll } from "vitest";
import { act, cleanup } from "@testing-library/react";

import { createExampleAnnotationRegistry } from "../src/annotations/recognizers";
import type { HiermarkAnnotationRegistry } from "../src/types";
import { mountEditor } from "../tests/helpers";

const SIZES = (process.env.BENCH_SIZES ?? "200,1000,5000").split(",").map(Number);
const KEYS = Number(process.env.BENCH_KEYS ?? 40);

const doc = (blocks: number) =>
  Array.from(
    { length: blocks >> 1 },
    (_, i) => `## Section ${i}\n\nBody ${i} cites @key${i} and https://example.com/${i}.`,
  ).join("\n\n");

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;

beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

it("per-keystroke time", async () => {
  const rows: Record<string, string | number>[] = [];
  for (const blocks of SIZES) {
    const t0 = performance.now();
    const m = await mountEditor(doc(blocks), {
      annotations: createExampleAnnotationRegistry() as unknown as HiermarkAnnotationRegistry,
      annotationContext: {},
    });
    await new Promise((r) => setTimeout(r, 50));
    const mount = performance.now() - t0;
    const row: Record<string, string | number> = { blocks, "mount ms": Math.round(mount) };
    for (const where of ["start", "end"] as const) {
      act(() => void m.editor.commands.focus(where));
      const state: number[] = [];
      const total: number[] = [];
      for (let i = 0; i < KEYS + 5; i++) {
        const tr = m.editor.state.tr.insertText("x");
        // The state update alone (every plugin's `apply`, the decoration
        // plugins included), on the side; then the real dispatch, which adds
        // ProseMirror's view update and React's flush.
        const t0 = performance.now();
        m.editor.state.apply(tr);
        const t1 = performance.now();
        act(() => m.editor.view.dispatch(tr));
        const t2 = performance.now();
        if (i < 5) continue; // the first few warm the JIT
        state.push(t1 - t0);
        total.push(t2 - t1);
      }
      row[`${where}: state ms`] = median(state).toFixed(2);
      row[`${where}: keystroke ms`] = median(total).toFixed(2);
    }
    // A structural edit: Enter in the middle of the document, then Backspace.
    const middle = m.editor.state.doc.content.size >> 1;
    act(() => void m.editor.commands.setTextSelection(middle));
    const enter: number[] = [];
    for (let i = 0; i < 12; i++) {
      const t = performance.now();
      act(() => void m.editor.commands.keyboardShortcut("Enter"));
      enter.push(performance.now() - t);
      act(() => void m.editor.commands.keyboardShortcut("Backspace"));
    }
    row["Enter ms"] = median(enter.slice(2)).toFixed(2);
    rows.push(row);
    m.unmount();
    cleanup();
  }
  console.table(rows);
}, 600_000);
