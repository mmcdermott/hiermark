import { useMemo, useState } from "react";
import {
  HiermarkEditor,
  createExampleAnnotationRegistry,
  type HiermarkBranchChildSummary,
  type HiermarkEditorHandle,
  type HiermarkEditorProps,
} from "@hiermark/editor";

import { annotationContext } from "../lib/examples";

/**
 * A bare editor page for the Playwright interaction specs
 * (`e2e/editor-interactions.spec.mjs`), reached with `?fixture=editor`. It is
 * not linked from the docs navigation. The document comes from the query
 * string so each spec states the content it needs:
 *
 * - `md=<markdown>`: the initial document (default: a short paragraph).
 * - `json=<tiptap json>`: the initial document as Tiptap JSON instead (block
 *   ids in it are kept, which markdown cannot carry).
 * - `height=<px>`: put the editor in a scrolling box of that height.
 * - `policy=<name>`: the branch policy preset (default: the editor's own).
 * - `chips=<n>`: give the FIRST block `n` branch children, as a host with
 *   existing branches does (their chips sit in that block's gutter).
 * - `width=<px>`: width of the editor column (default 640).
 * - `persist=<key>`: pass `foldPersistenceKey`, so folds survive a reload.
 *
 * The mounted handle is exposed as `window.__hiermark` (`getMarkdown()` and
 * friends), and two plain buttons bracket the editor so specs can Tab into and
 * out of it.
 */

type Registry = HiermarkEditorProps["annotations"];

declare global {
  interface Window {
    __hiermark?: HiermarkEditorHandle;
  }
}

const DEFAULT = "First paragraph of the fixture.\n\nSecond paragraph.\n";

export function EditorE2EFixture() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const markdown = params.get("md") ?? DEFAULT;
  const chips = Number(params.get("chips") ?? 0);
  const width = Number(params.get("width") ?? 640);
  const persist = params.get("persist");
  const json = params.get("json");
  const height = Number(params.get("height") ?? 0);
  const policy = params.get("policy") as HiermarkEditorProps["branchPolicy"] | null;
  const registry = useMemo(() => createExampleAnnotationRegistry() as Registry, []);
  const [firstBlock, setFirstBlock] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);

  const branchChildren = useMemo(() => {
    if (!firstBlock || !chips) return undefined;
    const children: HiermarkBranchChildSummary[] = Array.from({ length: chips }, (_, i) => ({
      edgeId: `edge_${i}`,
      surfaceId: `child_${i}`,
      title: i === 0 ? "A branched child surface" : `Second child ${i}`,
      order: i,
    }));
    return { [firstBlock]: children };
  }, [firstBlock, chips]);

  return (
    <main style={{ padding: 24 }}>
      <button type="button" id="before">
        before
      </button>
      <div
        id="editor-column"
        style={{
          width,
          maxWidth: "100%",
          margin: "16px 0",
          border: "1px solid #ccc",
          ...(height ? { height, overflowY: "auto" as const } : {}),
        }}
      >
        <HiermarkEditor
          surfaceId="fixture"
          rootBlockId="blk_root"
          title="Fixture"
          value={
            json
              ? { kind: "tiptap-json", json: JSON.parse(json) as object }
              : { kind: "markdown", markdown }
          }
          annotations={registry}
          annotationContext={annotationContext}
          {...(branchChildren ? { branchChildren } : {})}
          {...(persist ? { foldPersistenceKey: persist } : {})}
          {...(policy ? { branchPolicy: policy } : {})}
          onReady={(handle) => {
            window.__hiermark = handle;
            setFirstBlock(handle.getSnapshot().blockOrder.find((id) => id !== "blk_root") ?? null);
          }}
          onBranchRequest={(e) => setLog((l) => [...l, `branch:${e.blockId}`])}
          onOpenBranchChild={(e) => setLog((l) => [...l, `open:${e.childSurfaceId}`])}
        />
      </div>
      <button type="button" id="after">
        after
      </button>
      <pre id="log">{log.join("\n")}</pre>
    </main>
  );
}
