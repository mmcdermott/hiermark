import { Extension } from "@tiptap/core";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { Plugin, PluginKey } from "@tiptap/pm/state";

import type { HiermarkImageUploadHandler, HiermarkUploadedImage } from "../types";

export interface ImageUploadContext {
  /** Host-provided upload: decides where bytes are stored, returns the `src`. */
  upload: HiermarkImageUploadHandler | null;
  /** Surface the upload belongs to (passed through to the handler). */
  surfaceId: string;
  /** Reports an upload rejection so the host can toast/log it. */
  onError?: ((error: unknown, file: File) => void) | undefined;
}

export interface ImageUploadOptions {
  getContext: () => ImageUploadContext | null;
}

interface UploadAnchorAction {
  add?: { id: object; pos: number };
  remove?: object;
}

/**
 * The plugin tracks where each in-flight upload will land as a widget
 * decoration, so the position is mapped through every transaction that happens
 * while the host is uploading (the user keeps typing, a collaborator edits
 * above). A position captured before the `await` and reused after it would
 * point at whatever text has since moved there.
 */
export const imageUploadKey = new PluginKey<DecorationSet>("hiermarkImageUpload");

function anchorEl(): HTMLElement {
  const el = document.createElement("span");
  el.className = "hiermark-image-uploading";
  el.setAttribute("aria-hidden", "true");
  return el;
}

/** Where the upload anchored by `id` sits now; null once its surroundings were deleted. */
function anchorPos(view: EditorView, id: object): number | null {
  const found = imageUploadKey.getState(view.state)?.find(undefined, undefined, (s) => s.id === id);
  return found?.length ? found[0]!.from : null;
}

/** Files whose type is an image (drag-drop / paste / file picker all funnel here). */
function imageFilesFrom(list: FileList | File[] | null | undefined): File[] {
  if (!list) return [];
  return Array.from(list).filter((f) => f.type.startsWith("image/"));
}

/**
 * Whether a clipboard carries real text alongside its files. Word, Excel and
 * friends put a rendered picture of the selection on the clipboard next to the
 * `text/html` / `text/plain` of the selection itself; the user copied text and
 * must get text. HTML that is only an `<img>` wrapper (a browser's "copy image")
 * has no text, so that still uploads the file.
 */
function clipboardHasText(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  if (data.getData("text/plain").trim()) return true;
  const html = data.getData("text/html");
  if (!html) return false;
  const doc = new DOMParser().parseFromString(html, "text/html");
  return !!doc.body.textContent?.trim();
}

/**
 * Insert each file as an image node at `pos`, awaiting the host upload for the
 * real `src`. Sequential so multiple drops keep their order; a rejected upload
 * is reported via `onError` and skipped (no broken node is inserted).
 */
async function insertUploads(
  view: EditorView,
  ctx: ImageUploadContext,
  files: File[],
  pos: number,
): Promise<void> {
  if (!ctx.upload || !files.length) return;
  const id = {};
  const tracked = !!imageUploadKey.getState(view.state);
  if (tracked) {
    const action: UploadAnchorAction = { add: { id, pos } };
    view.dispatch(view.state.tr.setMeta(imageUploadKey, action).setMeta("addToHistory", false));
  }
  // Fallback when the plugin is not installed (bare `uploadHiermarkImages` use).
  let untrackedAt = pos;
  try {
    for (const file of files) {
      let uploaded: HiermarkUploadedImage | null;
      try {
        uploaded = await ctx.upload(file, { surfaceId: ctx.surfaceId });
      } catch (error) {
        ctx.onError?.(error, file);
        continue;
      }
      if (!uploaded) continue;
      if (view.isDestroyed) return;
      const imageType = view.state.schema.nodes.image;
      if (!imageType) return;
      const node = imageType.create({
        src: uploaded.src,
        ...(uploaded.alt ? { alt: uploaded.alt } : { alt: file.name }),
        ...(uploaded.title ? { title: uploaded.title } : {}),
        ...(uploaded.width ? { width: uploaded.width } : {}),
        ...(uploaded.height ? { height: uploaded.height } : {}),
      });
      // The anchor has been mapped through everything that happened during the
      // upload; if its surroundings were deleted, fall back to the caret.
      const at = tracked ? (anchorPos(view, id) ?? view.state.selection.from) : untrackedAt;
      const safePos = Math.min(at, view.state.doc.content.size);
      // The anchor widget maps forward past the insert, so the next file follows it.
      view.dispatch(view.state.tr.insert(safePos, node));
      untrackedAt = safePos + node.nodeSize;
    }
  } finally {
    if (tracked && !view.isDestroyed) {
      const action: UploadAnchorAction = { remove: id };
      view.dispatch(view.state.tr.setMeta(imageUploadKey, action).setMeta("addToHistory", false));
    }
  }
}

/**
 * Routes image bytes from paste, drag-drop, and the programmatic picker through
 * a host {@link HiermarkImageUploadHandler}, so the editor never decides how images
 * are stored — the host returns a `src` (an uploaded URL, an object URL, a
 * base64 data URI, …) and the editor inserts a standard image node (which
 * round-trips to `![alt](src)` markdown).
 */
export const ImageUpload = Extension.create<ImageUploadOptions>({
  name: "hiermarkImageUpload",

  addOptions() {
    return { getContext: () => null };
  },

  addProseMirrorPlugins() {
    const getContext = this.options.getContext;
    return [
      new Plugin<DecorationSet>({
        key: imageUploadKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            let next = set.map(tr.mapping, tr.doc);
            const action = tr.getMeta(imageUploadKey) as UploadAnchorAction | undefined;
            if (action?.add) {
              const at = Math.min(action.add.pos, tr.doc.content.size);
              next = next.add(tr.doc, [Decoration.widget(at, anchorEl, { id: action.add.id })]);
            }
            if (action?.remove) {
              const id = action.remove;
              next = next.remove(next.find(undefined, undefined, (spec) => spec.id === id));
            }
            return next;
          },
        },
        props: {
          decorations(state) {
            return imageUploadKey.getState(state);
          },
          handlePaste(view, event) {
            const ctx = getContext();
            if (!ctx?.upload) return false;
            const files = imageFilesFrom(event.clipboardData?.files);
            if (!files.length) return false;
            // Text wins over a picture of that text: let the normal paste run.
            if (clipboardHasText(event.clipboardData)) return false;
            event.preventDefault();
            void insertUploads(view, ctx, files, view.state.selection.from);
            return true;
          },
          handleDrop(view, event) {
            const ctx = getContext();
            if (!ctx?.upload) return false;
            const dt = (event as DragEvent).dataTransfer;
            const files = imageFilesFrom(dt?.files);
            if (!files.length) return false;
            event.preventDefault();
            const coords = {
              left: (event as DragEvent).clientX,
              top: (event as DragEvent).clientY,
            };
            const at = view.posAtCoords(coords)?.pos ?? view.state.selection.from;
            void insertUploads(view, ctx, files, at);
            return true;
          },
        },
      }),
    ];
  },
});

/**
 * Programmatic entry point for a host "insert image" button: upload `files`
 * through the editor's configured handler and insert them at the cursor. Shares
 * the exact path used by paste/drop.
 */
export function uploadHiermarkImages(
  view: EditorView,
  ctx: ImageUploadContext,
  files: FileList | File[],
): Promise<void> {
  return insertUploads(view, ctx, imageFilesFrom(files), view.state.selection.from);
}
