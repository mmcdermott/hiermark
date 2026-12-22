import { useState } from "react";

import type { GutterEntry } from "../extensions/block-gutter";
import type {
  HiermarkBlockSlotProps,
  HiermarkBranchChildChipProps,
  HiermarkBranchChildSummary,
  HiermarkBranchMode,
  HiermarkBlockId,
  HiermarkEditorSlots,
  HiermarkSurfaceId,
} from "../types";

/**
 * Default branch affordance: a full-height button on the block's right. Renders
 * `+` to create the first child surface, or `⊕` once the block already has a
 * child (mode `"add-sibling"`) — a clicked sibling-add creates another branch
 * alongside the existing ones.
 */
export function DefaultBranchButton({
  blockId,
  blockType,
  mode,
  onBranch,
  getBlockText,
}: HiermarkBlockSlotProps) {
  const sibling = mode === "add-sibling";
  // The button is not re-rendered while its block is typed in, so its name is
  // read again whenever the button is reached (focus / hover).
  const [, refresh] = useState(0);
  const text = blockType === "root" ? "" : (getBlockText?.().trim() ?? "");
  // The document-level affordance (the synthetic root) branches the whole
  // surface, not a block — say so. A block's button names its block, so a
  // list of these buttons tells them apart.
  const subject = blockType === "root" ? "this document" : "this block";
  const label = text
    ? sibling
      ? `Add a sibling branch from: ${text}`
      : `Branch from: ${text}`
    : sibling
      ? `Add a sibling branch from ${subject}`
      : `Branch ${subject} into a new surface`;
  return (
    <button
      type="button"
      className={"hiermark-branch-button" + (sibling ? " hiermark-branch-button-sibling" : "")}
      title={label}
      aria-label={label}
      data-hiermark-branch-for={blockId}
      data-hiermark-branch-mode={mode}
      onFocus={() => refresh((n) => n + 1)}
      onPointerEnter={() => refresh((n) => n + 1)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.preventDefault();
        onBranch();
      }}
    >
      {sibling ? "⊕" : "+"}
    </button>
  );
}

/** Default branch-child chip: a pill linking to an existing child surface. */
export function DefaultBranchChildChip({ child, onOpen }: HiermarkBranchChildChipProps) {
  return (
    <button
      type="button"
      className={
        "hiermark-branch-child-chip" + (child.active ? " hiermark-branch-child-chip-active" : "")
      }
      // Lets the canvas connectors anchor an edge to this chip (the "bubble"
      // around the child's name) rather than the block's far right edge.
      data-hiermark-branch-child={child.surfaceId}
      aria-label={`Open branch child: ${child.title ?? "Untitled"}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.preventDefault();
        onOpen();
      }}
    >
      → {child.title ?? "Untitled"}
    </button>
  );
}

export interface BlockGutterAffordancesProps {
  entry: GutterEntry;
  surfaceId: HiermarkSurfaceId;
  slots?: HiermarkEditorSlots;
  branchChildren: HiermarkBranchChildSummary[];
  onBranch: (blockId: HiermarkBlockId, mode: HiermarkBranchMode) => void;
  onOpenChild: (child: HiermarkBranchChildSummary, blockId: HiermarkBlockId) => void;
  /** The current text preview of a block (for the branch button's name). */
  getBlockText?: (blockId: HiermarkBlockId) => string;
}

/**
 * The contents React renders into a block's gutter overlay: any existing
 * branch-child chips, then the branch button — laid out on the block's right
 * (children appear to the right). Both default components are replaceable via
 * `HiermarkEditorSlots.BlockBranchButton` / `BranchChildChip`.
 */
export function BlockGutterAffordances({
  entry,
  surfaceId,
  slots,
  branchChildren,
  onBranch,
  onOpenChild,
  getBlockText,
}: BlockGutterAffordancesProps) {
  const BranchButton = slots?.BlockBranchButton ?? DefaultBranchButton;
  // The sibling-add affordance defaults to the (mode-aware) branch button, so a
  // host can style both at once via BlockBranchButton, or swap just the
  // sibling-add via BlockSiblingBranchButton.
  const SiblingButton = slots?.BlockSiblingBranchButton ?? BranchButton;
  const Chip = slots?.BranchChildChip ?? DefaultBranchChildChip;
  const sorted = [...branchChildren].sort((a, b) => a.order - b.order);
  const Affordance = entry.mode === "add-sibling" ? SiblingButton : BranchButton;

  return (
    <div className="hiermark-block-gutter-affordances">
      {sorted.length > 0 && (
        <span className="hiermark-branch-children">
          {sorted.map((child) => (
            <Chip
              key={child.edgeId}
              surfaceId={surfaceId}
              blockId={entry.blockId}
              child={child}
              onOpen={() => onOpenChild(child, entry.blockId)}
            />
          ))}
        </span>
      )}
      {entry.mode !== "none" && (
        <Affordance
          surfaceId={surfaceId}
          blockId={entry.blockId}
          blockType={entry.blockType}
          mode={entry.mode}
          onBranch={() => onBranch(entry.blockId, entry.mode)}
          getBlockText={() => getBlockText?.(entry.blockId) ?? ""}
        />
      )}
    </div>
  );
}
