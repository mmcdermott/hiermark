import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createDocument, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Selection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { EditorContent, useEditor } from "@tiptap/react";
import { createPortal } from "react-dom";
import * as Y from "yjs";

import { AnnotationPopover, type OpenAnnotation } from "./annotations/AnnotationPopover";
import {
  AnnotationLayer,
  annotationLayerKey,
  resolveHitDocRange,
  type AnnotationLayerContext,
} from "./annotations/plugin";
import {
  AnnotationSuggest,
  annotationSuggestKey,
  dismissAnnotationSuggest,
  type AnnotationSuggestContext,
  type AnnotationSuggestState,
} from "./annotations/suggest";
import { SuggestPopover } from "./annotations/SuggestPopover";
import { MathPopover, type OpenMath } from "./components/MathPopover";
import { LinkPopover } from "./components/LinkPopover";
import type { LinkEditTarget, LinkEditorContext } from "./extensions/link-editor";
import { ImagePopover } from "./components/ImagePopover";
import { BubbleToolbar } from "./components/BubbleToolbar";
import type { ImageEditTarget, ImageEditorContext } from "./extensions/image-editor";
import { createHocuspocusCollab, flushAndDestroy } from "./collab/hocuspocus";
import { seedSharedDoc } from "./collab/seed";
import {
  BlockFold,
  blockFoldKey,
  foldedHeadingsHidingRange,
  type BlockFoldContext,
} from "./extensions/block-fold";
import {
  BlockGutter,
  blockGutterKey,
  type BlockGutterContext,
  type GutterEntry,
} from "./extensions/block-gutter";
import { BlockGutterAffordances } from "./components/gutter";
import {
  createHiermarkEditorExtensions,
  type HiermarkCollabBinding,
} from "./extensions/createHiermarkEditorExtensions";
import { uploadHiermarkImages, type ImageUploadContext } from "./extensions/image-upload";
import { ensureBlockIds } from "./extensions/block-id";
import { isSafeUri } from "./extensions/sanitize";
import { surfaceSnapshotFromDoc } from "./snapshot/getHiermarkSurfaceSnapshot";
import { collectBlockIdentities, planBlockIdRestore } from "./snapshot/blockIdentity";
import { isHiermarkBlockNode } from "./snapshot/blockTreePolicy";
import { devWarn } from "./devWarn";
import type {
  HiermarkChangeOrigin,
  HiermarkAnnotationEdit,
  HiermarkAnnotationHit,
  HiermarkAnnotationSuggestion,
  HiermarkBlockId,
  HiermarkBranchChildSummary,
  HiermarkBranchMode,
  HiermarkBranchRequestEvent,
  HiermarkCollaborationProvider,
  HiermarkCollaborationStatus,
  HiermarkCollaborationUser,
  HiermarkEditorContent,
  HiermarkEditorHandle,
  HiermarkEditorMode,
  HiermarkEditorProps,
  HiermarkEditorSavePayload,
  HiermarkSurfaceSnapshot,
} from "./types";

declare const __HIERMARK_PKG_VERSION__: string;
const HIERMARK_PKG_VERSION: string = __HIERMARK_PKG_VERSION__;

function findBlockPos(doc: Editor["state"]["doc"], blockId: HiermarkBlockId): number | null {
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found != null) return false;
    if ((node.attrs?.dataBlockId as string | null) === blockId) {
      found = pos;
      return false;
    }
    return undefined;
  });
  return found;
}

/**
 * Merge `attrs` onto the block with `blockId` as one transaction (synced via
 * Yjs). Shared by the handle's `updateBlock` and annotation `update`. Protects
 * `dataBlockId` so a write can't change a block's identity (which would orphan
 * branch edges and anchored annotations). Returns false if the block is gone.
 */
function applyBlockAttrs(
  editor: Editor,
  blockId: HiermarkBlockId,
  attrs: Record<string, unknown>,
): boolean {
  const pos = findBlockPos(editor.state.doc, blockId);
  if (pos == null) return false;
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return false;
  const { dataBlockId: _protected, ...safe } = attrs;
  editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...safe }));
  return true;
}

/**
 * Replace the whole document with `content`, keeping block ids: unchanged,
 * reordered and edited-in-place blocks keep theirs (see
 * {@link planBlockIdRestore}), so branch edges and annotations anchored on them
 * survive a host rewrite, a revision swap or a source-mode edit. The new
 * document is built first and its ids restored inside the SAME transaction
 * that inserts it — hosts see one change carrying the final ids, never an
 * intermediate document of fresh ones.
 */
function replaceContentKeepingIds(
  editor: Editor,
  content: HiermarkEditorContent,
  opts: { emitUpdate: boolean },
): void {
  const json =
    content.kind === "markdown" && editor.markdown
      ? editor.markdown.parse(content.markdown)
      : content.kind === "markdown"
        ? content.markdown
        : (content.json as object);
  const next = createDocument(json, editor.schema);
  const oldIdentities = collectBlockIdentities(editor.state.doc);
  const tr = editor.state.tr;
  tr.replaceWith(0, tr.doc.content.size, next.content);
  for (const { pos, id } of planBlockIdRestore(oldIdentities, tr.doc, { includeUnstamped: true })) {
    tr.setNodeAttribute(pos, "dataBlockId", id);
  }
  tr.setMeta("preventUpdate", !opts.emitUpdate);
  editor.view.dispatch(tr);
}

/**
 * Whose change a transaction is. The Yjs binding tags what it applies from the
 * shared document with `isChangeOrigin`; this client's own collaborative undo /
 * redo arrives the same way but is the local user's doing.
 */
function changeOriginOf(transaction: Transaction): HiermarkChangeOrigin {
  const meta = transaction.getMeta("y-sync$") as
    | { isChangeOrigin?: boolean; isUndoRedoOperation?: boolean }
    | undefined;
  return meta?.isChangeOrigin && !meta.isUndoRedoOperation ? "remote" : "local";
}

/** Where folds are remembered when the host passes `foldPersistenceKey`. */
const foldStorageKey = (key: string) => `hiermark:folds:${key}`;

function readStoredFolds(key: string | undefined): HiermarkBlockId[] | null {
  if (!key || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(foldStorageKey(key));
    const ids: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : null;
  } catch {
    return null; // storage unavailable (private mode, sandboxed frame) or corrupt
  }
}

function writeStoredFolds(key: string, ids: HiermarkBlockId[]): void {
  try {
    if (ids.length) window.localStorage.setItem(foldStorageKey(key), JSON.stringify(ids));
    else window.localStorage.removeItem(foldStorageKey(key));
  } catch {
    // Not being able to remember a fold is not worth an error.
  }
}

/** A readable, distinct caret color when the host doesn't supply one. */
const CARET_COLORS = [
  "#6f5cff",
  "#0a7d4f",
  "#c73b3b",
  "#1b6ec2",
  "#b5651d",
  "#9b2fae",
  "#138086",
  "#d4793b",
];
function randomCaretColor(): string {
  return CARET_COLORS[Math.floor(Math.random() * CARET_COLORS.length)]!;
}

/**
 * The block the caret is in, as the snapshot names it. A paragraph inside a
 * list item / quote / table cell carries its own `dataBlockId` but is not a
 * Hiermark block (it is its container's text), so the walk skips to the first
 * ancestor the snapshot reports — otherwise hosts get an id no snapshot holds.
 */
function activeBlockIdAt(state: EditorState): HiermarkBlockId | null {
  const $head = state.selection.$head;
  for (let d = $head.depth; d > 0; d--) {
    const node = $head.node(d);
    if (!isHiermarkBlockNode(node, $head.node(d - 1))) continue;
    const id = node.attrs?.dataBlockId as string | null;
    if (id) return id;
  }
  return null;
}

/**
 * Focus the editor with the caret in the first text position inside the block
 * at `pos`. `pos + 1` itself is a text position only for a textblock; in a
 * list item, quote or table it sits between nodes, where typing would insert
 * a new paragraph (or table row) ahead of the block's own text.
 */
function focusInsideBlock(editor: Editor, pos: number): void {
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      tr.setSelection(Selection.near(tr.doc.resolve(pos + 1), 1));
      return true;
    })
    .run();
}

/**
 * The editor view itself. Mounted directly for local editing, or by the collab
 * gate (post-sync) with a `collab` binding to a shared Y.Doc.
 */
function HiermarkEditorInner<AnnotationData = unknown>(
  props: HiermarkEditorProps<AnnotationData> & {
    collab?: HiermarkCollabBinding;
    /** Collab only: this client may seed a never-opened document from `value`. */
    seedAllowed?: boolean;
    /** Collab only: the document name, part of the seed's identity. */
    seedDocumentName?: string;
    /** Shown above the content (the gate's "not connected, read-only" note). */
    notice?: string;
  },
) {
  const collab = props.collab;
  const seededRef = useRef(false);
  // False until the editor has been handed to the host. Everything before
  // that — the first render of a shared document, its seed, the block-id
  // stamp — is mount mechanics, not a change the host should hear about.
  const readyRef = useRef(false);

  // View-only fold state, seeded from collapsedBlockIds (spec §2.4, §8 fold).
  // With `foldPersistenceKey`, what the user last left folded wins at mount.
  const [foldedSet, setFoldedSet] = useState<Set<HiermarkBlockId>>(
    () => new Set(readStoredFolds(props.foldPersistenceKey) ?? props.collapsedBlockIds ?? []),
  );
  const foldRef = useRef<BlockFoldContext | null>(null);
  // `collapsedBlockIds` stays live after mount: when its CONTENT changes the
  // fold state follows it. A fresh iterable holding the same ids is not a
  // change, so it never undoes a toggle the user made in between.
  const collapsedKey = props.collapsedBlockIds
    ? [...props.collapsedBlockIds].sort().join("\u0000")
    : "";
  const lastCollapsedKey = useRef(collapsedKey);
  useEffect(() => {
    if (collapsedKey === lastCollapsedKey.current) return;
    lastCollapsedKey.current = collapsedKey;
    setFoldedSet(new Set(collapsedKey ? collapsedKey.split("\u0000") : []));
  }, [collapsedKey]);
  // Open any folded section the caret has entered (Enter at the end of a
  // folded heading, arrowing down into it, a programmatic focus): hidden
  // content cannot show a caret, so the user would be typing blind.
  const revealBlocks = useCallback((hiding: HiermarkBlockId[]) => {
    if (!hiding.length) return;
    setFoldedSet((prev) => {
      const next = new Set(prev);
      for (const id of hiding) next.delete(id);
      return next.size === prev.size ? prev : next;
    });
  }, []);
  // The same for a selection that merely passes OVER a folded section
  // (Shift+Down across a folded heading, select-all): it holds the hidden
  // blocks, and typing would delete them without the user ever seeing them.
  const revealSelection = useCallback(
    (state: EditorState) => {
      const folded = foldRef.current?.folded;
      if (!folded?.size) return;
      const { from, to } = state.selection;
      revealBlocks(foldedHeadingsHidingRange(state.doc, folded, from, to));
    },
    [revealBlocks],
  );
  // The annotation popover currently open (Floating UI).
  const [openAnnotation, setOpenAnnotation] = useState<OpenAnnotation | null>(null);
  // The math node being edited (click-to-edit LaTeX popover).
  const [openMath, setOpenMath] = useState<OpenMath | null>(null);
  // The link being edited (click / Mod-k popover).
  const [openLink, setOpenLink] = useState<LinkEditTarget | null>(null);
  // Whether any popover is open, for the (build-once) Escape binding.
  const popoverOpenRef = useRef(false);
  const linkEditCtxRef = useRef<LinkEditorContext>({ onEdit: () => {} });
  // The image being edited (alt text / title popover).
  const [openImage, setOpenImage] = useState<ImageEditTarget | null>(null);
  const imageEditCtxRef = useRef<ImageEditorContext>({ onEdit: () => {} });
  // Live editor ref so the (build-once) math-click handler resolves the node DOM.
  const editorRef = useRef<Editor | null>(null);
  // The annotation type-ahead (search) state, plus the highlighted candidate.
  const suggestCtxRef = useRef<AnnotationSuggestContext | null>(null);
  const [suggest, setSuggest] = useState<AnnotationSuggestState>({
    active: false,
    trigger: null,
    query: "",
    range: null,
    items: [],
  });
  const [suggestIndex, setSuggestIndex] = useState(0);
  // Mirror of the highlighted index for the keyboard handler — read synchronously
  // so rapid keystrokes (e.g. ArrowDown then Enter) never act on a stale index.
  const suggestIndexRef = useRef(0);

  const {
    surfaceId,
    value,
    title,
    editable = true,
    rootBlockId = "blk_root",
    branchPolicy = "bubble-up",
    className,
    onReady,
    onChange,
    onSnapshotChange,
    onBranchRequest,
    onOpenBranchChild,
    onActiveBlockChange,
    onImageUpload,
    onImageUploadError,
    onModeChange,
    isAllowedImageSrc,
    isAllowedLinkHref,
  } = props;

  // Edit surface: the rich editor or a raw-markdown <textarea> (source mode).
  // Source mode is unavailable under collaboration (a full re-parse would
  // clobber the shared Y.Doc).
  const sourceAvailable = !collab;
  const [editorMode, setEditorMode] = useState<HiermarkEditorMode>("rich");
  const [sourceText, setSourceText] = useState("");
  const modeRef = useRef<HiermarkEditorMode>("rich");
  modeRef.current = editorMode;
  const sourceTextRef = useRef("");
  // Markdown captured when source mode opened — lets us skip the re-parse (and
  // thus preserve block ids) when the user toggles back without edits.
  const sourceEnteredRef = useRef("");
  const onModeChangeRef = useRef(onModeChange);
  onModeChangeRef.current = onModeChange;
  // Read by the (stable) source-commit helper so a fresh host closure each
  // render is always honored without churning the imperative handle.
  const onSnapshotChangeRef = useRef(onSnapshotChange);
  onSnapshotChangeRef.current = onSnapshotChange;
  // setMode is invoked from the imperative handle (captured once); route through
  // a ref so it always runs the latest closure (current editor, source text).
  const applyModeRef = useRef<(next: HiermarkEditorMode) => void>(() => {});

  // The gutter reads its data/handlers through a stable getter (never a cloned
  // ref object — Tiptap deep-clones extension options).
  const ctxRef = useRef<BlockGutterContext | null>(null);
  const [gutterEntries, setGutterEntries] = useState<GutterEntry[]>([]);
  const annoCtxRef = useRef<AnnotationLayerContext | null>(null);
  const lastActiveBlock = useRef<HiermarkBlockId | null>(null);
  // Read the latest onReady via a ref so the handle is published exactly once
  // per editor — a new onReady closure each render must not re-fire it.
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  // Live image-upload context for the ImageUpload extension + the handle's
  // uploadImages(). Read through a ref so a new handler closure each render is
  // picked up without rebuilding the (build-once) extension list.
  const imageUploadRef = useRef<ImageUploadContext>({
    upload: onImageUpload ?? null,
    surfaceId,
    onError: onImageUploadError,
  });
  imageUploadRef.current = {
    upload: onImageUpload ?? null,
    surfaceId,
    onError: onImageUploadError,
  };
  // Debounce timer for host snapshot emission (see onUpdate).
  const snapshotTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
    },
    [],
  );

  // One snapshot projection per document, shared across consumers. Every
  // keystroke otherwise re-walks the whole doc 3-4× (onUpdate, the gutter, and
  // the annotation layer each project independently); memoizing by doc identity
  // (PM docs are immutable, so same ref ⇒ same content) collapses that to a
  // single walk per doc — and plain typing produces exactly one doc per stroke.
  const snapshotCacheRef = useRef<{ doc: PMNode; snap: HiermarkSurfaceSnapshot } | null>(null);
  // The cache key is the doc, but the snapshot also bakes in surfaceId /
  // rootBlockId / title — drop the cache when those change so a re-titled or
  // re-identified surface can't serve a stale snapshot for an unchanged doc.
  useEffect(() => {
    snapshotCacheRef.current = null;
  }, [surfaceId, rootBlockId, title]);
  const computeSnapshot = useCallback(
    (doc: PMNode): HiermarkSurfaceSnapshot => {
      const cached = snapshotCacheRef.current;
      if (cached && cached.doc === doc) return cached.snap;
      const snap = surfaceSnapshotFromDoc(doc, {
        surfaceId,
        rootBlockId,
        ...(title !== undefined ? { title } : {}),
      });
      snapshotCacheRef.current = { doc, snap };
      return snap;
    },
    [surfaceId, rootBlockId, title],
  );

  const snapshotOf = useCallback(
    (editor: Editor): HiermarkSurfaceSnapshot => computeSnapshot(editor.state.doc),
    [computeSnapshot],
  );

  // Branch-edge count per block, so the gutter knows when to switch a block's
  // `+` to an "add sibling" affordance (mode `add-sibling`).
  const branchChildCounts = useMemo(() => {
    const counts: Record<HiermarkBlockId, number> = {};
    const map = props.branchChildren;
    if (map) for (const blockId in map) counts[blockId] = map[blockId]?.length ?? 0;
    return counts;
  }, [props.branchChildren]);

  const buildSavePayload = useCallback(
    (editor: Editor): HiermarkEditorSavePayload => ({
      surfaceId,
      content: { tiptapJson: editor.getJSON(), markdown: editor.getMarkdown() },
      snapshot: snapshotOf(editor),
    }),
    [surfaceId, snapshotOf],
  );

  const extensions = useMemo(
    () => [
      ...createHiermarkEditorExtensions({
        ...(collab ? { collab } : {}),
        imageUpload: { getContext: () => imageUploadRef.current },
        linkEditor: { getContext: () => linkEditCtxRef.current },
        imageEditor: { getContext: () => imageEditCtxRef.current },
        isPopoverOpen: () => popoverOpenRef.current,
        ...(isAllowedImageSrc ? { isAllowedImageSrc } : {}),
        ...(isAllowedLinkHref ? { isAllowedLinkHref } : {}),
        onMathClick: (info) => {
          const ed = editorRef.current;
          if (!ed || !ed.isEditable) return;
          const el = ed.view.nodeDOM(info.pos) as HTMLElement | null;
          if (!el) return;
          setOpenAnnotation(null);
          setOpenLink(null);
          setOpenImage(null);
          setOpenMath({ ...info, element: el });
        },
      }),
      BlockGutter.configure({ getContext: () => ctxRef.current }),
      BlockFold.configure({ getContext: () => foldRef.current }),
      AnnotationLayer.configure({ getContext: () => annoCtxRef.current }),
      AnnotationSuggest.configure({ getContext: () => suggestCtxRef.current }),
    ],
    // Extensions are intentionally built once; surface/collab identity is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const initialContent = useMemo(
    () =>
      // In collab mode the Y.Doc is the source of truth — start empty and seed
      // only if the synced doc is empty (below). Otherwise seed from `value`.
      collab
        ? { content: "" }
        : value.kind === "markdown"
          ? { content: value.markdown, contentType: "markdown" as const }
          : { content: value.json as object },
    // Treat value as the initial content; the host owns subsequent updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const editor = useEditor({
    extensions,
    editable,
    // booleans and "start"/"end" map straight onto Tiptap's autofocus; a
    // block id is resolved after mount (effect below) via findBlockPos.
    autofocus:
      typeof props.autofocus === "boolean" ||
      props.autofocus === "start" ||
      props.autofocus === "end"
        ? props.autofocus
        : false,
    // Render synchronously in the browser, but NOT during SSR — Tiptap throws /
    // hydration-mismatches if it renders on the server (Next.js App Router, Remix).
    immediatelyRender: typeof window !== "undefined",
    // Give the contenteditable (role="textbox") an accessible name + multiline
    // semantics, so screen readers announce it (axe: aria-input-field-name).
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": props.ariaLabel ?? (title ? `Markdown editor: ${title}` : "Markdown editor"),
        "aria-multiline": "true",
      },
      // Keep the caret's line clear of the viewport edge while typing or
      // moving through a long document (ProseMirror's default is 5px, which
      // leaves the line touching the bottom).
      scrollThreshold: { top: 24, right: 5, bottom: 48, left: 5 },
      scrollMargin: { top: 24, right: 5, bottom: 48, left: 5 },
    },
    ...initialContent,
    onUpdate({ editor, transaction }) {
      // Every open popover anchors to a position/element captured at click
      // time; ANY doc change (remote collab edit, image upload resolving, host
      // setContent, sanitize pass) can shift those positions, after which a
      // commit would write to — or link — the wrong range. Close them all on
      // edit; they reopen on the next click against fresh positions.
      setOpenAnnotation(null);
      setOpenMath(null);
      setOpenLink(null);
      setOpenImage(null);
      // The initial block-id stamp is mount mechanics, not a user edit: hosts
      // (e.g. the canvas autosave) must not see a change event for it. The
      // snapshot below still refreshes, so id consumers stay correct.
      if (readyRef.current && transaction.getMeta("hiermarkInitialBlockIdStamp") !== true) {
        onChange?.({
          surfaceId,
          content: { kind: "tiptap-json", json: editor.getJSON() },
          origin: changeOriginOf(transaction),
        });
      }
      // Debounce the host snapshot emission: it drives only the canvas's column
      // ordering (cosmetic), while branch/save capture snapshots synchronously
      // when they actually need them. This keeps a full projection off the
      // keystroke hot path.
      if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
      snapshotTimerRef.current = setTimeout(() => onSnapshotChange?.(snapshotOf(editor)), 300);
    },
    onSelectionUpdate({ editor }) {
      revealSelection(editor.state);
      const id = activeBlockIdAt(editor.state);
      if (id !== lastActiveBlock.current) {
        lastActiveBlock.current = id;
        onActiveBlockChange?.(id);
      }
    },
  });
  editorRef.current = editor;
  popoverOpenRef.current =
    !!openAnnotation || !!openMath || !!openLink || !!openImage || suggest.active;
  // One popover at a time: each anchors to its own place, and two open at once
  // stacked on top of each other.
  const closePopovers = () => {
    setOpenAnnotation(null);
    setOpenMath(null);
    setOpenLink(null);
    setOpenImage(null);
  };
  // Link editing: the extension reports a click / Mod-k; we open the popover.
  linkEditCtxRef.current = {
    onEdit: (target) => {
      closePopovers();
      setOpenLink(target);
    },
    onDismiss: () => setOpenLink(null),
  };
  imageEditCtxRef.current = {
    onEdit: (target) => {
      if (!editor?.isEditable) return;
      closePopovers();
      setOpenImage(target);
    },
  };
  const applyImage = useCallback(
    (pos: number, attrs: { alt: string; title: string }) => {
      if (!editor) return;
      editor
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .command(({ tr, state }) => {
          const node = state.doc.nodeAt(pos);
          if (!node || node.type.name !== "image") return false;
          tr.setNodeMarkup(pos, undefined, {
            ...node.attrs,
            alt: attrs.alt || null,
            title: attrs.title || null,
          });
          return true;
        })
        .run();
    },
    [editor],
  );
  const applyLink = useCallback(
    (from: number, to: number, href: string) => {
      editor
        ?.chain()
        .focus(undefined, { scrollIntoView: false })
        .setTextSelection({ from, to })
        .extendMarkRange("link")
        .setLink({ href })
        .run();
    },
    [editor],
  );
  const removeLink = useCallback(
    (from: number, to: number) => {
      editor
        ?.chain()
        .focus(undefined, { scrollIntoView: false })
        .setTextSelection({ from, to })
        .extendMarkRange("link")
        .unsetLink()
        .run();
    },
    [editor],
  );

  // Write edited LaTeX back to / delete a math node by position (drives MathPopover).
  // The write-back an annotation's `render` component gets, scoped to its hit:
  // `setAttrs` targets the hit's block; `replaceText` its inline range. Both go
  // through the editor transaction so they sync via Yjs.
  const applyAnnotationEdit = useCallback(
    (hit: HiermarkAnnotationHit, edit: HiermarkAnnotationEdit): boolean => {
      if (!editor) return false;
      if ("setAttrs" in edit) return applyBlockAttrs(editor, hit.blockId, edit.setAttrs);
      const range = resolveHitDocRange(editor.state.doc, hit);
      if (!range) return false;
      editor.view.dispatch(editor.state.tr.insertText(edit.replaceText, range.from, range.to));
      return true;
    },
    [editor],
  );
  const setMathLatex = useCallback(
    (pos: number, latex: string) => {
      if (!editor) return;
      editor
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .command(({ tr, state }) => {
          const node = state.doc.nodeAt(pos);
          if (!node || !("latex" in node.attrs)) return false;
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, latex });
          return true;
        })
        .run();
    },
    [editor],
  );
  const deleteMath = useCallback(
    (pos: number) => {
      if (!editor) return;
      editor
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .command(({ tr, state }) => {
          const node = state.doc.nodeAt(pos);
          if (!node || !("latex" in node.attrs)) return false;
          tr.delete(pos, pos + node.nodeSize);
          return true;
        })
        .run();
    },
    [editor],
  );

  // Commit edited source markdown into the live editor, preserving block ids.
  // This is the single convergence point for setMode("rich"), save(),
  // getMarkdown(), getJSON(), and getSnapshot() while in source mode — whatever
  // the read path, the text visible in the textarea is what gets read and
  // persisted, never the stale pre-source document. No-op when unchanged, so a
  // "peek at source" round-trip never re-stamps ids.
  const commitSourceText = useCallback(
    (opts?: { emitUpdate?: boolean }) => {
      if (!editor) return;
      if (sourceTextRef.current === sourceEnteredRef.current) return;
      // Re-parse the markdown and restore ids onto the matching blocks, so
      // branch edges / annotations keyed on them survive the round-trip.
      replaceContentKeepingIds(
        editor,
        { kind: "markdown", markdown: sourceTextRef.current },
        { emitUpdate: opts?.emitUpdate ?? false },
      );
      // The editor now equals the source text: a later setMode("rich") must
      // not re-parse (and re-stamp ids) a second time.
      sourceEnteredRef.current = sourceTextRef.current;
      // Snapshot consumers (e.g. canvas column ordering) see the committed doc
      // even when the commit bypassed onUpdate (emitUpdate: false).
      onSnapshotChangeRef.current?.(snapshotOf(editor));
    },
    [editor, snapshotOf],
  );

  // Switch the edit surface. To source: snapshot the current markdown into the
  // textarea. To rich: commit the (possibly edited) markdown.
  applyModeRef.current = (next: HiermarkEditorMode) => {
    if (next === modeRef.current) return;
    if (next === "source") {
      if (!sourceAvailable || !editor) return;
      const md = editor.getMarkdown();
      sourceEnteredRef.current = md;
      sourceTextRef.current = md;
      setSourceText(md);
      setEditorMode("source");
      modeRef.current = "source";
      onModeChangeRef.current?.("source");
      return;
    }
    // → rich
    commitSourceText({ emitUpdate: true });
    setEditorMode("rich");
    modeRef.current = "rich";
    onModeChangeRef.current?.("rich");
  };

  // Branch handler: capture the snapshot synchronously (spec §5.7), then emit.
  const handleBranch = useCallback(
    (blockId: HiermarkBlockId, mode: HiermarkBranchMode = "branch") => {
      if (!editor) return;
      const surfaceSnapshot = snapshotOf(editor);
      const blockSnapshot = surfaceSnapshot.blocks[blockId];
      if (!blockSnapshot) return;
      const event: HiermarkBranchRequestEvent = {
        surfaceId,
        blockId,
        blockSnapshot,
        surfaceSnapshot,
        textPreview: blockSnapshot.textPreview,
        mode,
        save: async () => {
          if (modeRef.current === "source") commitSourceText();
          return buildSavePayload(editor);
        },
      };
      onBranchRequest?.(event);
    },
    [editor, surfaceId, snapshotOf, buildSavePayload, onBranchRequest, commitSourceText],
  );

  const handleOpenChild = useCallback(
    (child: HiermarkBranchChildSummary, blockId: HiermarkBlockId) => {
      onOpenBranchChild?.({
        surfaceId,
        blockId,
        edgeId: child.edgeId,
        childSurfaceId: child.surfaceId,
      });
    },
    [surfaceId, onOpenBranchChild],
  );

  const toggleFold = useCallback((blockId: HiermarkBlockId) => {
    setFoldedSet((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });
  }, []);

  // Remember folds (when asked to) and tell the host about them — after
  // mount only: the initial state is the host's own / the stored one.
  const foldsReported = useRef(foldedSet);
  const onCollapsedChangeRef = useRef(props.onCollapsedChange);
  onCollapsedChangeRef.current = props.onCollapsedChange;
  const foldPersistenceKey = props.foldPersistenceKey;
  useEffect(() => {
    if (foldsReported.current === foldedSet) return;
    foldsReported.current = foldedSet;
    const ids = [...foldedSet];
    if (foldPersistenceKey) writeStoredFolds(foldPersistenceKey, ids);
    onCollapsedChangeRef.current?.(ids);
  }, [foldedSet, foldPersistenceKey]);

  // Keep the fold context current and rebuild fold decorations.
  useEffect(() => {
    foldRef.current = {
      folded: foldedSet,
      editable,
      onToggle: toggleFold,
      onReveal: revealBlocks,
      blockText: (id) =>
        editorRef.current ? (snapshotOf(editorRef.current).blocks[id]?.textPreview ?? "") : "",
    };
    if (editor) {
      editor.view.dispatch(editor.state.tr.setMeta(blockFoldKey, true));
    }
  }, [editor, foldedSet, editable, toggleFold, revealBlocks, snapshotOf]);

  // Normalize the host's iterable into a Set memoized by CONTENT, so a fresh
  // iterable with the same ids doesn't force a decoration rebuild every render.
  const highlightedKey = props.highlightedBlockIds
    ? [...props.highlightedBlockIds].sort().join("\u0000")
    : "";
  const highlightedSet = useMemo(
    () => (highlightedKey ? new Set(highlightedKey.split("\u0000")) : undefined),
    [highlightedKey],
  );

  // Keep the gutter context current and force a decoration rebuild when the
  // branch policy / active block / highlight set / editability change, or when
  // a block's branch children change (which can flip a block's mode to
  // `add-sibling`).
  useEffect(() => {
    ctxRef.current = {
      branchPolicy,
      activeBlockId: props.activeBlockId ?? null,
      ...(highlightedSet ? { highlightedBlockIds: highlightedSet } : {}),
      editable,
      branchChildCounts,
      computeSnapshot,
      // Only from the live editor. Under React StrictMode (and any remount)
      // a discarded editor can still report once more; its containers are
      // detached, and taking them emptied every gutter of the live one.
      onGutter: (entries, view) => {
        const live = editorRef.current;
        if (live && !live.isDestroyed && live.view !== view) return;
        setGutterEntries(entries);
      },
    };
    if (editor) {
      editor.view.dispatch(editor.state.tr.setMeta(blockGutterKey, true));
    }
  }, [
    editor,
    branchPolicy,
    props.activeBlockId,
    highlightedSet,
    editable,
    branchChildCounts,
    computeSnapshot,
  ]);

  // Keep the annotation context current and rebuild the annotation decorations.
  useEffect(() => {
    annoCtxRef.current = props.annotations
      ? {
          registry: props.annotations as AnnotationLayerContext["registry"],
          context: props.annotationContext ?? {},
          surfaceId,
          rootBlockId,
          computeSnapshot,
          onOpen: (hit, element, opts) => {
            setOpenMath(null);
            setOpenLink(null);
            setOpenImage(null);
            setOpenAnnotation({ hit, element, ...(opts?.keyboard ? { keyboard: true } : {}) });
          },
        }
      : null;
    if (editor) {
      editor.view.dispatch(editor.state.tr.setMeta(annotationLayerKey, true));
    }
  }, [editor, props.annotations, props.annotationContext, surfaceId, rootBlockId, computeSnapshot]);

  // Set the highlighted index in both the ref (for the keyboard handler) and
  // React state (for the render) so they can't diverge.
  const setSuggestHighlight = useCallback((next: number | ((i: number) => number)) => {
    setSuggestIndex((i) => {
      const v = typeof next === "function" ? next(i) : next;
      suggestIndexRef.current = v;
      return v;
    });
  }, []);

  // Insert a chosen suggestion's literal text over the trigger + query range,
  // then let the recognizers turn it into an annotation (e.g. an @key pill). The
  // range is read from the live plugin state — never a captured (possibly stale)
  // React value.
  const commitSuggestion = useCallback(
    (item: HiermarkAnnotationSuggestion) => {
      if (!editor) return;
      const range = annotationSuggestKey.getState(editor.state)?.suggest.range;
      if (!range) return;
      const { from, to } = range;
      editor
        .chain()
        .focus()
        .command(({ tr }) => {
          tr.insertText(item.insert, from, to);
          return true;
        })
        .run();
    },
    [editor],
  );

  // A STABLE keyboard handler: it reads the live items/range from plugin state
  // and the index from a ref, so it's immune to React-render lag under rapid
  // keystrokes (the plugin forwards keys to it while the popover is open).
  const onSuggestKeyDown = useCallback(
    (event: KeyboardEvent): boolean => {
      if (!editor) return false;
      // Never act on keys while an IME composition is in progress (CJK input):
      // committing/navigating mid-composition would eat the user's input.
      if (event.isComposing || event.keyCode === 229) return false;
      const st = annotationSuggestKey.getState(editor.state)?.suggest;
      if (!st?.active || st.items.length === 0) return false;
      const n = st.items.length;
      if (event.key === "ArrowDown") {
        setSuggestHighlight((i) => (i + 1) % n);
        return true;
      }
      if (event.key === "ArrowUp") {
        setSuggestHighlight((i) => (i - 1 + n) % n);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        const item = st.items[Math.min(suggestIndexRef.current, n - 1)] ?? st.items[0];
        if (item) commitSuggestion(item);
        return true;
      }
      if (event.key === "Escape") {
        dismissAnnotationSuggest(editor);
        return true;
      }
      return false;
    },
    [editor, commitSuggestion, setSuggestHighlight],
  );

  // Keep the type-ahead context current. onState/onKeyDown are stable, so the
  // context is set once per editor — the plugin always sees a fresh handler.
  useEffect(() => {
    suggestCtxRef.current = props.annotations
      ? {
          registry: props.annotations as AnnotationSuggestContext["registry"],
          context: props.annotationContext ?? {},
          onState: (state) => {
            setSuggest(state);
            setSuggestHighlight(0);
          },
          onKeyDown: onSuggestKeyDown,
        }
      : null;
  }, [props.annotations, props.annotationContext, onSuggestKeyDown, setSuggestHighlight]);

  // Collaboration seed (spec §5.14). The gate mounts this editor only after a
  // real sync, so the shared document's state is the server's. Runs BEFORE the
  // handle is published, so the host's first snapshot already has the content.
  useEffect(() => {
    // One-time bootstrap: a re-render while the doc is empty must never
    // resurrect content the user just deleted.
    if (seededRef.current || !editor || !collab) return;
    seededRef.current = true;
    if (!props.seedAllowed) return;
    if (value.kind !== "markdown") {
      // json seeding into a Y.Doc is unsupported — the doc just stays empty.
      devWarn(
        "collab-json-seed",
        "collaboration seeds from markdown only; a `tiptap-json` value won't seed the shared doc.",
      );
      return;
    }
    seedSharedDoc(editor, collab.ydoc as Y.Doc, value.markdown, {
      documentName: props.seedDocumentName ?? "",
      version: HIERMARK_PKG_VERSION,
    });
  }, [editor, collab, props.seedAllowed, props.seedDocumentName, value]);

  // Mirror the source textarea onto the editor after its document was replaced
  // from outside (revision swap, handle.setContent) — otherwise the stale text
  // would silently overwrite the replacement on the next keystroke / commit.
  const resyncSource = useCallback(() => {
    if (!editor || modeRef.current !== "source") return;
    const md = editor.getMarkdown();
    sourceEnteredRef.current = md;
    sourceTextRef.current = md;
    setSourceText(md);
  }, [editor]);

  // The handle is built once per editor and reads everything that can change
  // (surface id, title, callbacks) through this ref — a new `title` must not
  // republish it.
  const liveRef = useRef({ surfaceId, snapshotOf, buildSavePayload, commitSourceText });
  liveRef.current = { surfaceId, snapshotOf, buildSavePayload, commitSourceText };

  // Build and publish the imperative handle once the editor exists.
  useEffect(() => {
    if (!editor) return;
    // Tiptap emits `create` (where the block-id extension stamps) a tick after
    // mount; stamp now so the first snapshot a host takes has the real ids.
    ensureBlockIds(editor);
    readyRef.current = true;
    if (!onReadyRef.current) return;
    const live = () => liveRef.current;
    const commitSource = () => {
      if (modeRef.current === "source") live().commitSourceText();
    };
    const handle: HiermarkEditorHandle = {
      get surfaceId() {
        return live().surfaceId;
      },
      focusBlock(blockId, opts) {
        const pos = findBlockPos(editor.state.doc, blockId);
        if (pos == null) return;
        focusInsideBlock(editor, pos);
        if (opts?.scroll) this.scrollBlockIntoView(blockId);
      },
      scrollBlockIntoView(blockId, opts) {
        // CSS.escape the id: a host-configured `BlockId.generate` (or an imported
        // id) may contain quotes/other CSS-special chars that would otherwise
        // throw a SyntaxError from querySelector.
        const el = editor.view.dom.querySelector<HTMLElement>(
          `[data-block-id="${CSS.escape(blockId)}"]`,
        );
        el?.scrollIntoView(opts ?? { block: "nearest" });
      },
      // Every read path is source-aware: while in source mode, edited markdown
      // is committed (id-preserving) into the editor first, so the text the
      // user sees is the text that reads/saves — never a stale document.
      getSnapshot: () => {
        commitSource();
        return live().snapshotOf(editor);
      },
      getMarkdown: () => {
        commitSource();
        return editor.getMarkdown();
      },
      getJSON: () => {
        commitSource();
        return editor.getJSON();
      },
      save: async () => {
        commitSource();
        return live().buildSavePayload(editor);
      },
      setContent(content, opts) {
        replaceContentKeepingIds(editor, content, { emitUpdate: opts?.emitUpdate ?? true });
        resyncSource();
      },
      uploadImages: (files) => uploadHiermarkImages(editor.view, imageUploadRef.current, files),
      getMode: () => modeRef.current,
      setMode: (next) => applyModeRef.current(next),
      collapseBlock(blockId) {
        setFoldedSet((prev) => (prev.has(blockId) ? prev : new Set(prev).add(blockId)));
      },
      expandBlock(blockId) {
        setFoldedSet((prev) => {
          if (!prev.has(blockId)) return prev;
          const next = new Set(prev);
          next.delete(blockId);
          return next;
        });
      },
      updateBlock(blockId, edit) {
        return applyBlockAttrs(editor, blockId, edit.setAttrs);
      },
      getUnsafeTiptapEditor: () => editor,
    };
    onReadyRef.current(handle);
  }, [editor, resyncSource]);

  // Reflect editable changes.
  useEffect(() => {
    // Only when it actually changes — Tiptap's setEditable emits an `update`
    // event even when the value is identical, which hosts would misread as a
    // content change (it armed the canvas autosave timer on every mount).
    if (editor && editor.isEditable !== editable) editor.setEditable(editable);
  }, [editor, editable]);

  // Block-id autofocus (mount-time, like `value`): place the caret inside the
  // requested block once the editor exists. Unknown ids fail gracefully.
  const autofocusBlockRef = useRef(props.autofocus);
  useEffect(() => {
    const target = autofocusBlockRef.current;
    if (!editor || typeof target !== "string" || target === "start" || target === "end") return;
    const pos = findBlockPos(editor.state.doc, target);
    if (pos == null) return;
    focusInsideBlock(editor, pos);
  }, [editor]);

  // Declarative revision swap: when `revision` changes after mount, re-apply
  // `value` (history restore / server push) — preserving block ids for matching
  // blocks. Not under collab (the Y.Doc owns content).
  const lastRevisionRef = useRef(props.revision);
  useEffect(() => {
    if (!editor || collab) return;
    if (props.revision === lastRevisionRef.current) return;
    lastRevisionRef.current = props.revision;
    replaceContentKeepingIds(editor, value, { emitUpdate: true });
    resyncSource();
  }, [editor, collab, props.revision, value, resyncSource]);

  const openType =
    openAnnotation && props.annotations
      ? props.annotations.types.find((t) => t.name === openAnnotation.hit.type)
      : undefined;
  const SuggestPopoverComp = props.slots?.SuggestPopover ?? SuggestPopover;

  const inSource = editorMode === "source";

  return (
    <div
      className={["hiermark-editor", className, inSource ? "hiermark-editor-source" : null]
        .filter(Boolean)
        .join(" ")}
      data-surface-id={surfaceId}
      data-mode={editorMode}
    >
      {props.notice ? (
        <div className="hiermark-collab-notice" role="status">
          {props.notice}
        </div>
      ) : null}
      {/* Keep EditorContent mounted (the ProseMirror view must persist) but hide
          it while the raw-markdown textarea is shown. */}
      <div hidden={inSource}>
        <EditorContent editor={editor} />
      </div>
      {inSource && (
        <textarea
          className="hiermark-source-editor"
          aria-label="Markdown source"
          spellCheck={false}
          readOnly={!editable}
          value={sourceText}
          onChange={(e) => {
            sourceTextRef.current = e.target.value;
            setSourceText(e.target.value);
            // Source edits are real edits: emit them so hosts (and the canvas
            // autosave, which schedules a save() on every change) never treat
            // the textarea as an invisible draft buffer.
            onChange?.({
              surfaceId,
              content: { kind: "markdown", markdown: e.target.value },
              origin: "local",
            });
          }}
        />
      )}
      {gutterEntries.map((entry) => {
        // Usually portal straight into the cached container (fast — important on
        // big docs). Only when that node has gone stale (a ProseMirror redraw or
        // an editor remount under React StrictMode / concurrent rendering can
        // leave the entry pointing at a DETACHED node while the real in-DOM
        // widget container is a different object — which silently dropped every
        // gutter affordance) do we look the live container up by block id.
        const container = entry.container.isConnected
          ? entry.container
          : ((editor?.view.dom.querySelector(
              `[data-hiermark-gutter-for="${entry.blockId}"]`,
            ) as HTMLElement | null) ?? entry.container);
        return createPortal(
          <BlockGutterAffordances
            entry={entry}
            surfaceId={surfaceId}
            {...(props.slots ? { slots: props.slots } : {})}
            branchChildren={props.branchChildren?.[entry.blockId] ?? []}
            onBranch={handleBranch}
            onOpenChild={handleOpenChild}
            getBlockText={(id) =>
              editor ? (snapshotOf(editor).blocks[id]?.textPreview ?? "") : ""
            }
          />,
          container,
          entry.blockId,
        );
      })}
      <AnnotationPopover
        open={openAnnotation}
        type={openType}
        context={(props.annotationContext ?? {}) as AnnotationData}
        onClose={() => setOpenAnnotation(null)}
        update={applyAnnotationEdit}
        onRequestEditorFocus={() => editor?.commands.focus()}
      />
      <SuggestPopoverComp
        state={suggest}
        index={suggestIndex}
        editor={editor}
        onHover={setSuggestHighlight}
        onSelect={commitSuggestion}
      />
      <MathPopover
        open={openMath}
        onCommit={setMathLatex}
        onDelete={deleteMath}
        onClose={() => setOpenMath(null)}
        onRequestEditorFocus={() => editor?.commands.focus()}
      />
      <LinkPopover
        open={openLink}
        onApply={applyLink}
        onRemove={removeLink}
        onClose={() => setOpenLink(null)}
        isAllowedHref={isAllowedLinkHref ?? isSafeUri}
        onRequestEditorFocus={() => editor?.commands.focus()}
      />
      <ImagePopover
        open={openImage}
        onApply={applyImage}
        onClose={() => setOpenImage(null)}
        onRequestEditorFocus={() => editor?.commands.focus()}
      />
      <BubbleToolbar editor={editor} enabled={props.bubbleMenu !== false && !inSource} />
    </div>
  );
}

/** Pause before re-opening a document the server closed, so its teardown settles. */
const SERVER_CLOSE_REATTACH_DELAY_MS = 500;

/**
 * Collaboration gate (spec §5.14): owns the Y.Doc, opens the transport via the
 * runtime, and **mounts the bound editor only after the provider has really
 * synced** — so ProseMirror never binds to (or writes into) the Y.Doc before
 * the server's state arrives. Until then it shows the loading state, or, once
 * `initialSyncTimeoutMs` has passed, `value` read-only. Reports the session's
 * status for as long as it is mounted. Flushes and destroys the provider on
 * unmount.
 */
function CollabHiermarkEditor<AnnotationData = unknown>(
  props: HiermarkEditorProps<AnnotationData>,
) {
  const config = props.collaboration!;
  // The editor must bind to the SAME Y.Doc the transport syncs. Prefer the
  // injected runtime's doc, then config.ydoc, else create one — and remember
  // whether WE created it, so unmount only destroys a doc the host doesn't own.
  const ownsDocRef = useRef(false);
  const [ydoc] = useState<Y.Doc>(() => {
    const supplied =
      (config.runtime?.ydoc as Y.Doc | undefined) ?? (config.ydoc as Y.Doc | undefined);
    if (supplied) return supplied;
    ownsDocRef.current = true;
    return new Y.Doc();
  });
  // True only between a real unmount and the end of time, so the connect
  // effect's async flush chain destroys our own doc after the provider has
  // torn down — and never on a mere reconnect. Reset on (re)mount: React
  // StrictMode runs this cleanup once before the component is really live, and
  // a ref left `true` made every later reconnect destroy the document in use.
  const unmountedRef = useRef(false);
  useEffect(() => {
    unmountedRef.current = false;
    return () => void (unmountedRef.current = true);
  }, []);
  // Latest config via a ref so the connect effect doesn't churn on callbacks,
  // and so a token passed on a later render is the one a reconnect presents.
  const cbRef = useRef(config);
  cbRef.current = config;
  const runtime = useMemo(
    () =>
      config.runtime ??
      createHocuspocusCollab(
        {
          ...config,
          ...(config.token === undefined
            ? {}
            : {
                token: async () => {
                  const token = cbRef.current.token;
                  return (typeof token === "function" ? await token() : token) ?? "";
                },
              }),
        },
        ydoc,
      ),
    // Build the runtime once for this doc/config.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ydoc],
  );

  const [provider, setProvider] = useState<HiermarkCollaborationProvider | null>(null);
  // `synced` is a *real* sync: only then is the bound editor mounted.
  // `timedOut` swaps the loading state for a read-only view of `value`.
  const [synced, setSynced] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bump to force a manual reconnect (the Retry affordance).
  const [retryToken, setRetryToken] = useState(0);
  // Server-closed documents re-opened in a row without a sync in between; a
  // ref because re-opening through the runtime re-runs the connect effect.
  const reattachesRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let created: HiermarkCollaborationProvider | null = null;
    let subscriptions: [string, (...args: any[]) => void][] = [];
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let syncTimer: ReturnType<typeof setTimeout> | undefined;
    let reattachTimer: ReturnType<typeof setTimeout> | undefined;
    let everSynced = false;
    let lastStatus: HiermarkCollaborationStatus | null = null;
    const setStatus = (s: HiermarkCollaborationStatus) => {
      if (cancelled || s === lastStatus) return;
      lastStatus = s;
      cbRef.current.onStatusChange?.(s);
    };
    const BACKOFF = [1000, 2000, 4000];
    const maxRetries = config.maxRetries ?? 3;

    const unsubscribe = () => {
      if (created) for (const [event, handler] of subscriptions) created.off(event, handler);
      subscriptions = [];
    };

    const markSynced = () => {
      if (syncTimer) clearTimeout(syncTimer);
      everSynced = true;
      reattachesRef.current = 0;
      setSynced(true);
      setTimedOut(false);
      setStatus("synced");
    };

    /** Follow the provider for the rest of the session. */
    const watch = (p: HiermarkCollaborationProvider) => {
      const on = (event: string, handler: (...args: any[]) => void) => {
        p.on(event, handler);
        subscriptions.push([event, handler]);
      };
      on("unsyncedChanges", (e?: { number?: number }) => {
        if (!cancelled && typeof e?.number === "number") {
          cbRef.current.onUnsyncedChangesChange?.(e.number);
        }
      });
      on("synced", (e?: { state?: boolean }) => {
        // `{ state: false }` is the transport noting it lost sync (a drop);
        // the `status` event reports that transition.
        if (!cancelled && e?.state !== false) markSynced();
      });
      // Whether the transport itself is open. A `close` while it is means the
      // server closed this one document (Hocuspocus `closeConnections(name)`):
      // no `status` event follows and nothing re-opens it, so without this the
      // session sat on "synced" with edits going nowhere.
      let transportUp = true;
      on("close", () => {
        if (cancelled || !transportUp) return;
        // After a rejected token the server has nothing open to close, and
        // re-presenting the token would only loop.
        if (lastStatus === "unauthorized" || lastStatus === "error") return;
        if (reattachTimer) clearTimeout(reattachTimer);
        setStatus("closed");
        if (cbRef.current.reattachOnServerClose === false) return;
        if (reattachesRef.current >= maxRetries) return;
        reattachTimer = setTimeout(() => {
          // A transport drop in the meantime re-opens the document itself.
          if (cancelled || !transportUp || lastStatus !== "closed") return;
          reattachesRef.current += 1;
          if (!p.reattach) {
            // Unknown transport: open a new provider through the runtime.
            setRetryToken((t) => t + 1);
            return;
          }
          setStatus("connecting");
          void Promise.resolve()
            .then(() => p.reattach!())
            .catch((err: unknown) => {
              if (cancelled) return;
              setStatus("closed");
              cbRef.current.onError?.(err instanceof Error ? err : new Error(String(err)));
            });
        }, SERVER_CLOSE_REATTACH_DELAY_MS);
      });
      on("status", (e?: { status?: string }) => {
        if (cancelled) return;
        transportUp = e?.status === "connected";
        if (e?.status === "disconnected") setStatus("disconnected");
        else if (e?.status === "connecting") setStatus("connecting");
        else if (e?.status === "connected") setStatus(p.synced ? "synced" : "connected");
      });
      on("authenticationFailed", (e?: { reason?: string }) => {
        if (cancelled) return;
        const failure = new Error(
          `collaboration authentication failed${e?.reason ? `: ${e.reason}` : ""}`,
        );
        setStatus("unauthorized");
        cbRef.current.onError?.(failure);
        // Never synced: there is nothing to show and nothing to keep alive
        // behind the error panel. Stop the provider; Retry opens a new one
        // (with a freshly resolved token). After a sync the editor stays up and
        // the transport keeps trying.
        if (!everSynced) {
          if (syncTimer) clearTimeout(syncTimer);
          unsubscribe();
          p.destroy();
          created = null;
          setProvider(null);
          setError(failure.message);
        }
      });
    };

    const attempt = async (n: number): Promise<void> => {
      if (cancelled) return;
      setStatus("connecting");
      try {
        const p = await runtime.connect();
        if (cancelled) return void p.destroy();
        created = p;
        setProvider(p);
        setStatus("connected");
        watch(p);
        if (typeof p.unsyncedChanges === "number") {
          cbRef.current.onUnsyncedChangesChange?.(p.unsyncedChanges);
        }
        if (p.synced) markSynced();
      } catch (err) {
        if (cancelled) return;
        const e = err instanceof Error ? err : new Error("collaboration failed");
        if (n < maxRetries) {
          cbRef.current.onRetry?.(n + 1);
          retryTimer = setTimeout(
            () => void attempt(n + 1),
            BACKOFF[Math.min(n, BACKOFF.length - 1)],
          );
        } else {
          if (syncTimer) clearTimeout(syncTimer);
          setError(e.message);
          setStatus("error");
          cbRef.current.onError?.(e);
        }
      }
    };

    // The timeout covers the whole road to the first sync — connecting
    // included, so a server that accepts the socket and then says nothing
    // cannot hold the loading state forever. It only swaps what is shown;
    // seeding and binding stay gated on a real sync.
    if (config.initialSyncTimeoutMs) {
      syncTimer = setTimeout(() => {
        if (cancelled || everSynced) return;
        setTimedOut(true);
        setStatus("timedout");
      }, config.initialSyncTimeoutMs);
    }
    void attempt(0);

    return () => {
      unsubscribe();
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (syncTimer) clearTimeout(syncTimer);
      if (reattachTimer) clearTimeout(reattachTimer);
      setProvider(null);
      setSynced(false);
      setTimedOut(false);
      const cleaning = created;
      if (cleaning) {
        void flushAndDestroy(cleaning).then((result) => {
          cbRef.current.onBeforeUnmount?.(result);
          // Destroy the Y.Doc we created ourselves — only on real unmount (a
          // reconnect reuses it) and only after the provider finished flushing,
          // so teardown can't race the flush. A host-supplied doc is never ours.
          if (unmountedRef.current && ownsDocRef.current) ydoc.destroy();
        });
      }
    };
    // retryToken re-runs the whole connect cycle for a manual reconnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, config.initialSyncTimeoutMs, retryToken]);

  // Always give the caret a name + color so remote cursors are visible by
  // default (CollaborationCaret needs a user to render a labeled caret) — the
  // host's user wins; otherwise we pick a stable random color for this session.
  const user = useMemo<HiermarkCollaborationUser>(
    () => ({
      name: config.user?.name ?? "Anonymous",
      color: config.user?.color ?? randomCaretColor(),
    }),
    [config.user?.name, config.user?.color],
  );
  // Stable collab binding so the inner editor's effects don't churn on identity.
  const collab = useMemo<HiermarkCollabBinding | null>(
    () => (provider ? { ydoc, provider, user } : null),
    [ydoc, provider, user],
  );

  if (error) {
    const retry = () => {
      setError(null);
      setSynced(false);
      setTimedOut(false);
      setRetryToken((t) => t + 1);
    };
    const ErrorState = props.slots?.ErrorState;
    return ErrorState ? (
      <ErrorState surfaceId={props.surfaceId} error={new Error(error)} retry={retry} />
    ) : (
      <div className="hiermark-editor hiermark-editor-error" data-surface-id={props.surfaceId}>
        <span>Collaboration error: {error}</span>{" "}
        <button type="button" className="hiermark-collab-retry" onClick={retry}>
          Retry
        </button>
      </div>
    );
  }
  if (collab && synced) {
    return (
      <HiermarkEditorInner
        key="live"
        {...props}
        collab={collab}
        seedAllowed={config.seed !== false}
        seedDocumentName={config.documentName}
      />
    );
  }
  if (timedOut) {
    // No sync yet: show what the host last had, read-only and UNBOUND. A blank
    // editable editor here invited typing into a document that then looked
    // almost empty to the host's save, and bound to the Y.Doc it wrote its
    // placeholder paragraph into the shared document. This view never touches
    // the Y.Doc and reports nothing to the host (no handle, no change events);
    // the bound editor replaces it the moment the sync arrives.
    return (
      <HiermarkEditorInner<AnnotationData>
        key="unsynced"
        surfaceId={props.surfaceId}
        value={props.value}
        editable={false}
        branchPolicy="off"
        bubbleMenu={false}
        className={[props.className, "hiermark-editor-unsynced"].filter(Boolean).join(" ")}
        notice="Not connected yet — showing the last saved version, read-only."
        {...(props.rootBlockId !== undefined ? { rootBlockId: props.rootBlockId } : {})}
        {...(props.title !== undefined ? { title: props.title } : {})}
        {...(props.ariaLabel !== undefined ? { ariaLabel: props.ariaLabel } : {})}
        {...(props.annotations ? { annotations: props.annotations } : {})}
        {...(props.annotationContext !== undefined
          ? { annotationContext: props.annotationContext }
          : {})}
        {...(props.isAllowedImageSrc ? { isAllowedImageSrc: props.isAllowedImageSrc } : {})}
        {...(props.isAllowedLinkHref ? { isAllowedLinkHref: props.isAllowedLinkHref } : {})}
        {...(props.slots ? { slots: props.slots } : {})}
      />
    );
  }
  const LoadingState = props.slots?.LoadingState;
  return LoadingState ? (
    <LoadingState surfaceId={props.surfaceId} />
  ) : (
    <div className="hiermark-editor hiermark-editor-loading" data-surface-id={props.surfaceId}>
      Connecting…
    </div>
  );
}

/**
 * Renders and edits one surface: a collaborative-capable, block-centric markdown
 * document rooted at a stable block. Routes to the collaboration gate when
 * `collaboration.enabled`, otherwise renders the local editor directly.
 */
export function HiermarkEditor<AnnotationData = unknown>(
  props: HiermarkEditorProps<AnnotationData>,
) {
  if (props.collaboration?.enabled) {
    if (!props.collaboration.runtime && !props.collaboration.url) {
      devWarn(
        "collab-no-transport",
        "collaboration.enabled is true but neither `url` nor a custom `runtime` is set — the editor can't connect.",
      );
    }
    return <CollabHiermarkEditor {...props} />;
  }
  return <HiermarkEditorInner {...props} />;
}
