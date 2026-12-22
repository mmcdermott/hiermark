import {
  FloatingPortal,
  autoUpdate,
  flip,
  offset,
  shift,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from "@floating-ui/react";
import { useEffect, useRef } from "react";

import type {
  HiermarkAnnotationEdit,
  HiermarkAnnotationHit,
  HiermarkAnnotationType,
} from "../types";

export interface OpenAnnotation {
  hit: HiermarkAnnotationHit;
  /** The live annotation element, so the popover tracks scroll/layout shifts. */
  element: HTMLElement;
  /** Opened from the keyboard: the popover takes focus (and gives it back). */
  keyboard?: boolean;
}

export interface AnnotationPopoverProps<Ctx = unknown> {
  open: OpenAnnotation | null;
  type: HiermarkAnnotationType<Ctx> | undefined;
  context: Ctx;
  onClose: () => void;
  /** Apply a write-back for a hit (block attrs / range text) — see HiermarkEditor. */
  update: (hit: HiermarkAnnotationHit, edit: HiermarkAnnotationEdit) => boolean;
  /** Hand focus back to the editor (after a keyboard-opened popover closes). */
  onRequestEditorFocus?: () => void;
}

/**
 * Floating-UI-anchored popover that renders an annotation type's `render`
 * component when one of its hits is clicked. Collision-aware (flip/shift),
 * dismissed by outside-click or Escape, and focus-managed via `useRole`.
 */
export function AnnotationPopover<Ctx = unknown>({
  open,
  type,
  context,
  onClose,
  update,
  onRequestEditorFocus,
}: AnnotationPopoverProps<Ctx>) {
  const floatingRef = useRef<HTMLDivElement | null>(null);
  const keyboard = !!open?.keyboard;
  const close = () => {
    // Focus inside the popover would otherwise fall to <body> when it unmounts.
    const inside = !!floatingRef.current?.contains(document.activeElement);
    onClose();
    if (inside || keyboard) onRequestEditorFocus?.();
  };
  const {
    refs,
    floatingStyles,
    context: floatingContext,
  } = useFloating({
    open: !!open,
    onOpenChange: (next) => {
      if (!next) close();
    },
    placement: "bottom-start",
    middleware: [offset(6), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });
  const dismiss = useDismiss(floatingContext);
  const role = useRole(floatingContext, { role: "dialog" });
  const { getFloatingProps } = useInteractions([dismiss, role]);

  useEffect(() => {
    if (!open) return;
    // Anchor to the annotation, wherever it is drawn NOW. ProseMirror may
    // replace the element it was opened from (decorations are redrawn when
    // the host's annotation data changes), which used to leave the popover
    // anchored to a detached node — at the corner of the page. The anchor is
    // looked up again by annotation id whenever that happens.
    let element = open.element;
    const root = element.closest<HTMLElement>(".ProseMirror") ?? element.ownerDocument.body;
    const selector = `[data-annotation-id="${CSS.escape(open.hit.id)}"]`;
    const live = () => {
      if (!element.isConnected) element = root.querySelector<HTMLElement>(selector) ?? element;
      return element;
    };
    refs.setReference(open.element);
    refs.setPositionReference({
      getBoundingClientRect: () => live().getBoundingClientRect(),
      getClientRects: () => live().getClientRects(),
      contextElement: root,
    });
  }, [open, refs]);

  const hasRender = !!type?.render;
  useEffect(() => {
    if (!open || !keyboard || !hasRender) return;
    // Opened from the keyboard: move focus into the popover (its first
    // control, else the popover itself) so it can be operated and dismissed.
    const id = requestAnimationFrame(() => {
      const el = floatingRef.current;
      if (!el) return;
      const first = el.querySelector<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      (first ?? el).focus();
    });
    return () => cancelAnimationFrame(id);
  }, [open, keyboard, hasRender]);

  if (!open || !type?.render) return null;
  const Render = type.render;
  return (
    <FloatingPortal>
      <div
        ref={(node) => {
          floatingRef.current = node;
          refs.setFloating(node);
        }}
        style={floatingStyles}
        className="hiermark-annotation-popover"
        tabIndex={-1}
        aria-label={open.hit.label ? `${open.hit.type}: ${open.hit.label}` : open.hit.type}
        {...getFloatingProps()}
      >
        <Render
          hit={open.hit}
          context={context}
          close={close}
          update={(edit) => update(open.hit, edit)}
        />
      </div>
    </FloatingPortal>
  );
}
