import type { Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Placeholder } from "@tiptap/extension-placeholder";
import { TableKit } from "@tiptap/extension-table";
import { Image } from "@tiptap/extension-image";
import { Collaboration } from "@tiptap/extension-collaboration";
import { CollaborationCaret } from "@tiptap/extension-collaboration-caret";

import type { Node as PMNode } from "@tiptap/pm/model";
import type * as Y from "yjs";

import { HIERMARK_COLLAB_FIELD } from "../collab/seed";
import { BlockId } from "./block-id";
import { HiermarkMarkdown } from "./markdown";
import { HiermarkHtmlBlock, HiermarkHtmlInline } from "./raw-html";
import { HiermarkCodeBlock } from "./code-block";
import { HiermarkBlockMath, HiermarkInlineMath, type HiermarkMathClick } from "./math";
import { ImageUpload, type ImageUploadContext } from "./image-upload";
import { ImageEditor, type ImageEditorContext } from "./image-editor";
import { LinkEditor, type LinkEditorContext } from "./link-editor";
import { Sanitize, isSafeUri } from "./sanitize";
import { TaskInputRules } from "./task-input-rules";
import { typedMarkdownExtensions } from "./typed-markdown";
import { MarkdownPaste } from "./markdown-paste";
import { Navigation } from "./navigation";
import { BrokenImage } from "./broken-image";
import type { HiermarkCollaborationProvider, HiermarkCollaborationUser } from "../types";

export interface HiermarkCollabBinding {
  /** The shared Yjs document (typed loosely to avoid a hard yjs type here). */
  ydoc: unknown;
  provider?: HiermarkCollaborationProvider;
  user?: HiermarkCollaborationUser;
}

export interface HiermarkEditorExtensionOptions {
  /** Placeholder text shown in an empty editor. */
  placeholder?: string;
  /**
   * Disable StarterKit's built-in undo/redo history. Required when collaboration
   * is enabled (Yjs owns history); harmless otherwise. Implied by `collab`.
   */
  collaboration?: boolean;
  /** Bind the editor to a shared Y.Doc (adds Collaboration + caret extensions). */
  collab?: HiermarkCollabBinding;
  /** Node types that receive a stable block id. */
  blockIdTypes?: string[];
  /** Render `$…$` / `$$…$$` math with KaTeX. Default true. */
  math?: boolean;
  /** Fired when an editable math node is clicked (drives the LaTeX edit popover). */
  onMathClick?: (info: HiermarkMathClick) => void;
  /**
   * Wire image paste / drop / picker uploads to a host handler. When omitted,
   * the image node still renders/round-trips but no upload path is installed.
   */
  imageUpload?: { getContext: () => ImageUploadContext | null };
  /**
   * Image-`src` policy for the sanitizer. Defaults to {@link isSafeImageSrc}:
   * http/https/blob, relative URLs, and `data:image/*`.
   */
  isAllowedImageSrc?: (src: string) => boolean;
  /**
   * Link-`href` policy for the sanitizer. Defaults to {@link isSafeUri}:
   * http/https/mailto and relative URLs (normalization-first allowlist).
   */
  isAllowedLinkHref?: (href: string) => boolean;
  /** Wire link click / Mod-k to a host edit popover. */
  linkEditor?: { getContext: () => LinkEditorContext | null };
  /** Wire image click to a host alt-text / title edit popover. */
  imageEditor?: { getContext: () => ImageEditorContext | null };
  /** Whether a popover of the editor is open (Escape then closes it, nothing more). */
  isPopoverOpen?: () => boolean;
}

/** The text of a task item's own line (its first block), without nested items. */
function taskItemLabel(node: PMNode): string {
  return node.firstChild?.textContent.trim() ?? "";
}

/**
 * A remote collaborator's caret. Presence is the host's to announce (a
 * presence list, a status region); the caret and its name label are drawn
 * inside the text, so without `aria-hidden` a screen reader read the
 * collaborator's name in the middle of the sentence.
 */
export function renderRemoteCaret(user: { name?: string | null; color?: string | null }) {
  const caret = document.createElement("span");
  caret.classList.add("collaboration-carets__caret");
  caret.setAttribute("style", `border-color: ${user.color}`);
  caret.setAttribute("aria-hidden", "true");
  const label = document.createElement("div");
  label.classList.add("collaboration-carets__label");
  label.setAttribute("style", `background-color: ${user.color}`);
  label.setAttribute("aria-hidden", "true");
  label.append(document.createTextNode(user.name ?? ""));
  caret.append(label);
  return caret;
}

/**
 * Build the standard Hiermark editor extension set: StarterKit, task lists,
 * placeholder, official Markdown import/export, optional math, and the stable
 * block-id extension.
 */
export function createHiermarkEditorExtensions(
  opts: HiermarkEditorExtensionOptions = {},
): Extensions {
  const {
    placeholder = "Write…",
    blockIdTypes,
    math = true,
    collab,
    imageUpload,
    onMathClick,
    isAllowedImageSrc,
    isAllowedLinkHref,
    linkEditor,
    imageEditor,
    isPopoverOpen,
  } = opts;
  const collaboration = opts.collaboration || !!collab;

  const extensions: Extensions = [
    StarterKit.configure({
      // Replaced by HiermarkCodeBlock (lowlight highlighting + copy button).
      codeBlock: false,
      // Replaced by `typedMarkdownExtensions` (CommonMark-flanking emphasis
      // input rules; underline written as `<u>`).
      bold: false,
      italic: false,
      underline: false,
      // Restrict link schemes (stored-XSS): no javascript:/data: etc., and open
      // external links safely. The Sanitize extension below is the catch-all.
      // A host's isAllowedLinkHref override is authoritative on EVERY path —
      // typed/pasted/autolink validation, render-time href blanking, and the
      // sanitizer — so a widened policy (e.g. tel:) actually renders.
      link: {
        protocols: ["http", "https", "mailto"],
        defaultProtocol: "https",
        openOnClick: false, // clicking opens the edit popover (LinkEditor), not a nav
        isAllowedUri: (url, ctx) =>
          isAllowedLinkHref ? isAllowedLinkHref(url) : ctx.defaultValidate(url) && isSafeUri(url),
        HTMLAttributes: { rel: "noopener noreferrer nofollow" },
      },
      // Yjs provides collaborative history; StarterKit's would conflict.
      ...(collaboration ? { undoRedo: false } : {}),
    }),
    ...typedMarkdownExtensions(isAllowedLinkHref ? { isAllowedLinkHref } : {}),
    HiermarkCodeBlock,
    TaskList,
    TaskItem.configure({
      nested: true,
      // Named by its own line. The default reads the whole item, nested items
      // included, as one run ("…First taskSecond task").
      a11y: {
        checkboxLabel: (node) => taskItemLabel(node) || "Empty task",
      },
    }),
    TaskInputRules,
    MarkdownPaste,
    Navigation.configure(isPopoverOpen ? { isPopoverOpen } : {}),
    BrokenImage,
    // GFM tables (the snapshot already treats `table` as an opaque leaf block).
    TableKit.configure({ table: { resizable: true } }),
    // Inline image node — matches marked's inline `![alt](src)` token (so it
    // round-trips inside a paragraph) and accepts data URIs for object-URL/base64
    // hosts. Uploads are wired separately via ImageUpload.
    // Block image (`![alt](src)` on its own line reads as a figure) with built-in
    // drag-resize handles. Inline `![alt](src)` mid-paragraph still works.
    // Resize stores width/height attrs (kept in JSON/collab; markdown export is
    // size-agnostic by design). Click-to-edit alt/title is wired via ImageEditor.
    Image.configure({ inline: true, allowBase64: true, resize: { enabled: true, minWidth: 48 } }),
    // Defense-in-depth: strip dangerous link hrefs / image srcs from any source
    // (paste, markdown parse, setContent, collab seed).
    Sanitize.configure({
      ...(isAllowedImageSrc ? { isAllowedImageSrc } : {}),
      ...(isAllowedLinkHref ? { isAllowedLinkHref } : {}),
    }),
    Placeholder.configure({ placeholder }),
    // HTML the schema cannot represent, kept verbatim (see HiermarkMarkdown).
    HiermarkHtmlInline,
    HiermarkHtmlBlock,
    HiermarkMarkdown,
    BlockId.configure({
      ...(blockIdTypes ? { types: blockIdTypes } : {}),
      // Never create the first node of a shared document as mount mechanics.
      ...(collab
        ? {
            deferInitialStamp: () =>
              (collab.ydoc as Y.Doc).getXmlFragment(HIERMARK_COLLAB_FIELD).length === 0,
          }
        : {}),
    }),
  ];

  if (imageUpload) {
    extensions.push(ImageUpload.configure({ getContext: imageUpload.getContext }));
  }
  if (linkEditor) {
    extensions.push(LinkEditor.configure({ getContext: linkEditor.getContext }));
  }
  if (imageEditor) {
    extensions.push(ImageEditor.configure({ getContext: imageEditor.getContext }));
  }

  if (math) {
    // Markdown-aligned input rules ($…$ inline, $$…$$ block) + click-to-edit;
    // throwOnError:false renders malformed LaTeX as a red error token.
    const mathOpts = onMathClick ? { onClick: onMathClick } : {};
    extensions.push(HiermarkInlineMath(mathOpts), HiermarkBlockMath(mathOpts));
  }

  if (collab) {
    extensions.push(
      Collaboration.configure({ document: collab.ydoc as any, field: HIERMARK_COLLAB_FIELD }),
    );
    if (collab.provider?.awareness) {
      extensions.push(
        CollaborationCaret.configure({
          provider: collab.provider as any,
          ...(collab.user ? { user: collab.user } : {}),
          render: renderRemoteCaret,
        }),
      );
    }
  }

  return extensions;
}
