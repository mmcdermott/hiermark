/**
 * Per-keystroke cost against document size (#138). Not part of the test suite:
 *
 *   pnpm -F @hiermark/editor bench
 *
 * Mounts a document of N blocks (a heading and a paragraph per section, each
 * paragraph carrying a citation and a URL so the annotation layer has work),
 * types single characters and reports the median wall time of one dispatch,
 * including the view update and React's flush. jsdom, so the absolute numbers
 * are not a browser's; the growth with N is what matters.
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
      const times: number[] = [];
      for (let i = 0; i < KEYS + 5; i++) {
        const t = performance.now();
        act(() => m.editor.view.dispatch(m.editor.state.tr.insertText("x")));
        if (i >= 5) times.push(performance.now() - t); // first few warm the JIT
      }
      row[`typing at ${where}, ms/key`] = median(times).toFixed(2);
    }
    rows.push(row);
    m.unmount();
    cleanup();
  }
  console.table(rows);
}, 600_000);
