import { useCallback, useMemo, useRef, useState } from "react";
import type {
  HiermarkBlockId,
  HiermarkBranchRequestEvent,
  HiermarkSurfaceSnapshot,
} from "@hiermark/editor";

import { resolveBehavior, resolveLayout } from "./defaults";
import { devWarn } from "./devWarn";
import { getHiermarkActivePath } from "./topology/getHiermarkActivePath";
import {
  buildProjectionContext,
  projectColumnsFromContext,
} from "./topology/projectHiermarkColumns";
import {
  areSameAnchorSiblings,
  buildReorderEvent,
  computeSiblingInsert,
  siblingEdges,
} from "./topology/reorderBranchSiblings";
import type {
  HiermarkActivePath,
  HiermarkCanvasColumn,
  HiermarkCanvasOperationError,
  HiermarkCanvasOperationType,
  HiermarkCanvasProps,
  HiermarkSurfaceId,
} from "./types";

export interface HiermarkCanvasActions {
  activate(surfaceId: HiermarkSurfaceId, blockId?: HiermarkBlockId | null): void;
  updateSnapshot(surfaceId: HiermarkSurfaceId, snapshot: HiermarkSurfaceSnapshot): void;
  toggleCollapsed(surfaceId: HiermarkSurfaceId): void;
  /**
   * Resolves with the id of the surface the host created **and** the canvas
   * activated, or `null` when nothing was created/activated (blocked, failed,
   * or the host returned `activate: false`).
   */
  branchFromBlock(event: HiermarkBranchRequestEvent): Promise<HiermarkSurfaceId | null>;
  /** Same resolution contract as {@link HiermarkCanvasActions.branchFromBlock}. */
  addSibling(
    fromSurfaceId: HiermarkSurfaceId,
    fromBlockId: HiermarkBlockId,
    opts?: { insertOrder?: number; afterEdgeId?: string },
  ): Promise<HiermarkSurfaceId | null>;
  /**
   * Resolves `true` when the host handler committed the reorder, `false` when
   * it rejected (the error went to `onOperationError`) — so callers (e.g. the
   * canvas undo stack) can keep their bookkeeping consistent. `orderedEdgeIds`
   * must be an exact permutation of the anchor's whole sibling group; anything
   * else resolves `false` without calling the host.
   */
  reorderSiblings(
    fromSurfaceId: HiermarkSurfaceId,
    fromBlockId: HiermarkBlockId,
    orderedEdgeIds: string[],
  ): Promise<boolean>;
  /** Resolves `true` when the host deleted the surface, `false` when it was blocked or failed. */
  removeSurface(surfaceId: HiermarkSurfaceId): Promise<boolean>;
}

export interface UseHiermarkCanvasResult<SurfaceMeta = unknown, EdgeMeta = unknown> {
  columns: HiermarkCanvasColumn<SurfaceMeta, EdgeMeta>[];
  activePath: HiermarkActivePath;
  activeSurfaceId: HiermarkSurfaceId;
  activeBlockId: HiermarkBlockId | null;
  collapsedSurfaceIds: Set<HiermarkSurfaceId>;
  snapshotsBySurfaceId: Record<HiermarkSurfaceId, HiermarkSurfaceSnapshot | undefined>;
  /** Surfaces with an in-flight topology operation (pessimistic UI). */
  pendingSurfaceIds: Set<HiermarkSurfaceId>;
  actions: HiermarkCanvasActions;
}

/**
 * Headless orchestrator for the canvas: owns the active selection, the
 * per-surface snapshot cache (used to order child columns by source-block
 * preorder), collapse state, and the pessimistic topology operations. The host
 * still owns `surfaces`/`branchEdges` (passed as props); topology handlers are
 * awaited before the result is reflected — the host updates the props.
 */
export function useHiermarkCanvas<SurfaceMeta = unknown, EdgeMeta = unknown>(
  props: HiermarkCanvasProps<SurfaceMeta, EdgeMeta>,
): UseHiermarkCanvasResult<SurfaceMeta, EdgeMeta> {
  const layout = useMemo(() => resolveLayout(props.layout), [props.layout]);
  const behavior = useMemo(() => resolveBehavior(props.behavior), [props.behavior]);

  const [internalActiveSurface, setInternalActiveSurface] = useState<HiermarkSurfaceId>(
    props.activeSurfaceId ?? props.rootSurfaceId,
  );
  const [internalActiveBlock, setInternalActiveBlock] = useState<HiermarkBlockId | null>(
    props.activeBlockId ?? null,
  );
  const activeSurfaceId = props.activeSurfaceId ?? internalActiveSurface;
  const activeBlockId =
    props.activeBlockId !== undefined ? props.activeBlockId : internalActiveBlock;

  const [snapshots, setSnapshots] = useState<
    Record<HiermarkSurfaceId, HiermarkSurfaceSnapshot | undefined>
  >({});
  const [collapsedSurfaceIds, setCollapsed] = useState<Set<HiermarkSurfaceId>>(new Set());
  // Pending ops are COUNTED per surface (not a Set) so two overlapping ops on
  // one surface don't clear its pending state when the first settles.
  const [pendingCounts, setPendingCounts] = useState<Record<HiermarkSurfaceId, number>>({});
  const pendingSurfaceIds = useMemo(() => new Set(Object.keys(pendingCounts)), [pendingCounts]);
  // Every action reads the host's props at CALL time through this ref, so the
  // action functions keep one identity for the life of the canvas. A host that
  // passes inline callbacks / a fresh `handlers` object on each render (most
  // do) therefore does not invalidate the actions — which is what lets the
  // surface components stay memoized across caret moves.
  const live = useRef({ props, behavior });
  live.current = { props, behavior };
  // Keep live refs so async callbacks don't read stale edges / active id.
  const edgesRef = useRef(props.branchEdges);
  edgesRef.current = props.branchEdges;
  const activeRef = useRef(activeSurfaceId);
  activeRef.current = activeSurfaceId;

  const activate = useCallback(
    (surfaceId: HiermarkSurfaceId, blockId: HiermarkBlockId | null = null) => {
      // Compare against the live active surface (two activations in one tick
      // must not both read as a surface change), then advance it; the next
      // render re-syncs it with a controlled `activeSurfaceId`.
      const previousSurfaceId = activeRef.current;
      const reason = previousSurfaceId === surfaceId ? "block" : "surface";
      activeRef.current = surfaceId;
      setInternalActiveSurface(surfaceId);
      setInternalActiveBlock(blockId);
      const { onActiveChange, onActiveSurfaceChange } = live.current.props;
      onActiveChange?.({ surfaceId, blockId, reason });
      if (reason === "surface") onActiveSurfaceChange?.({ surfaceId, previousSurfaceId });
    },
    [],
  );

  const onOperationError = useCallback(
    (error: HiermarkCanvasOperationError) => live.current.props.onOperationError?.(error),
    [],
  );
  const updateSnapshot = useCallback(
    (surfaceId: HiermarkSurfaceId, snapshot: HiermarkSurfaceSnapshot) => {
      setSnapshots((prev) =>
        prev[surfaceId] === snapshot ? prev : { ...prev, [surfaceId]: snapshot },
      );
      const run = live.current.props.handlers.updateSurfaceSnapshot;
      if (!run) return;
      // Route sync throws AND async rejections to onOperationError — a host
      // persisting snapshots must never produce an unhandled rejection.
      void Promise.resolve()
        .then(() => run({ surfaceId, snapshot }))
        .catch((error: unknown) => onOperationError({ type: "update-snapshot", surfaceId, error }));
    },
    [onOperationError],
  );

  const toggleCollapsed = useCallback((surfaceId: HiermarkSurfaceId) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(surfaceId)) next.delete(surfaceId);
      else next.add(surfaceId);
      return next;
    });
  }, []);

  // Operations in flight by affordance, so a second click on the same
  // affordance while the first is pending is ignored instead of duplicated.
  const inFlightKeys = useRef(new Set<string>());
  const withPending = useCallback(
    async (
      surfaceId: HiermarkSurfaceId,
      type: HiermarkCanvasOperationType,
      /** `op.timedOut` flips once the canvas has given up on this run. */
      run: (op: { timedOut: boolean }) => Promise<void>,
      /** Identity of the affordance; a pending run with the same key wins. */
      key?: string,
    ): Promise<boolean> => {
      if (key) {
        if (inFlightKeys.current.has(key)) return false;
        inFlightKeys.current.add(key);
      }
      setPendingCounts((prev) => ({ ...prev, [surfaceId]: (prev[surfaceId] ?? 0) + 1 }));
      const op = { timedOut: false };
      const timeoutMs = live.current.behavior.operationTimeoutMs;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const work = run(op);
        if (timeoutMs > 0) {
          const outcome = await Promise.race([
            work.then(() => "done" as const),
            new Promise<"timeout">((resolve) => {
              timer = setTimeout(() => resolve("timeout"), timeoutMs);
            }),
          ]);
          if (outcome === "timeout") {
            // A handler that never settles must not leave the surface pending
            // forever. Give up: clear pending, tell the host, and ignore
            // whatever the handler eventually does.
            op.timedOut = true;
            work.catch(() => {});
            onOperationError({
              type,
              surfaceId,
              timedOut: true,
              error: new Error(`Hiermark canvas: "${type}" timed out after ${timeoutMs} ms`),
            });
            return false;
          }
        } else {
          await work;
        }
        return true;
      } catch (error) {
        // Surface the rejection rather than letting it become an unhandled
        // promise rejection; the host owns recovery.
        onOperationError({ type, surfaceId, error });
        return false;
      } finally {
        if (timer) clearTimeout(timer);
        if (key) inFlightKeys.current.delete(key);
        setPendingCounts((prev) => {
          const remaining = (prev[surfaceId] ?? 0) - 1;
          const next = { ...prev };
          if (remaining <= 0) delete next[surfaceId];
          else next[surfaceId] = remaining;
          return next;
        });
      }
    },
    [onOperationError],
  );

  const addSibling = useCallback(
    async (
      fromSurfaceId: HiermarkSurfaceId,
      fromBlockId: HiermarkBlockId,
      opts?: { insertOrder?: number; afterEdgeId?: string },
    ): Promise<HiermarkSurfaceId | null> => {
      const { props, behavior } = live.current;
      if (!props.handlers.createSiblingSurface) return null;
      // The behavior flag is enforced at the ACTION layer (not only in
      // rendering), so a gutter affordance, custom slot, or imperative call
      // can't bypass a host that disabled sibling creation.
      if (!behavior.enableSiblingBranchCreation) {
        onOperationError({
          type: "create-sibling",
          surfaceId: fromSurfaceId,
          blocked: true,
          reason: "behavior.enableSiblingBranchCreation is false",
        });
        return null;
      }
      // The canvas is the single source of order truth: resolve where the new
      // sibling lands and which existing siblings shift, so every host gets
      // "insert between" correct without re-deriving it.
      const group = siblingEdges(edgesRef.current, fromSurfaceId, fromBlockId);
      const afterEdgeId = opts?.afterEdgeId;
      // Append must clear the group's MAX order, not its length — sibling
      // orders are sparse after any delete, and length lands mid-group.
      const appendOrder = group.length ? Math.max(...group.map((e) => e.order)) + 1 : 0;
      const insertOrder =
        opts?.insertOrder ??
        (afterEdgeId
          ? (group.find((e) => e.id === afterEdgeId)?.order ?? appendOrder - 1) + 1
          : appendOrder);
      const { shiftedSiblingOrders } = computeSiblingInsert(group, insertOrder);
      let created: HiermarkSurfaceId | null = null;
      await withPending(
        fromSurfaceId,
        "create-sibling",
        async (op) => {
          const result = await props.handlers.createSiblingSurface!({
            fromSurfaceId,
            fromBlockId,
            ...(afterEdgeId ? { insertAfterEdgeId: afterEdgeId } : {}),
            order: insertOrder,
            ...(Object.keys(shiftedSiblingOrders).length ? { shiftedSiblingOrders } : {}),
          });
          if (op.timedOut) return;
          if (result?.activate !== false && result?.surface) {
            activate(result.surface.id, null);
            created = result.surface.id;
          }
        },
        `create-sibling:${fromSurfaceId}:${fromBlockId}:${insertOrder}`,
      );
      return created;
    },
    [onOperationError, withPending, activate],
  );

  const branchFromBlock = useCallback(
    async (event: HiermarkBranchRequestEvent): Promise<HiermarkSurfaceId | null> => {
      const { props, behavior } = live.current;
      // A block that already has a branch child presents an "add sibling"
      // affordance — route it to the sibling path (append) when the host
      // supports it, so the two affordances hit the handlers the design
      // intends. addSibling itself enforces enableSiblingBranchCreation.
      if (event.mode === "add-sibling" && props.handlers.createSiblingSurface) {
        if (!behavior.enableSiblingBranchCreation) {
          onOperationError({
            type: "create-sibling",
            surfaceId: event.surfaceId,
            blocked: true,
            reason: "behavior.enableSiblingBranchCreation is false",
          });
          return null;
        }
        return addSibling(event.surfaceId, event.blockId);
      }
      // Respect the behavior flag even if a stray affordance fired.
      if (!behavior.enableBranchCreation) return null;
      const createSurfaceFromBlock = props.handlers.createSurfaceFromBlock;
      if (!createSurfaceFromBlock) {
        devWarn(
          "no-create-handler",
          "a branch was requested but handlers.createSurfaceFromBlock is not set — provide it or set behavior.enableBranchCreation to false.",
        );
        return null;
      }
      let created: HiermarkSurfaceId | null = null;
      await withPending(
        event.surfaceId,
        "create-branch",
        async (op) => {
          const result = await createSurfaceFromBlock({
            sourceSurfaceId: event.surfaceId,
            sourceBlockId: event.blockId,
            sourceBlockSnapshot: event.blockSnapshot,
            sourceSurfaceSnapshot: event.surfaceSnapshot,
            suggestedTitle: event.textPreview,
            saveSourceSurface: event.save,
          });
          if (op.timedOut) return;
          if (result?.activate !== false && result?.surface) {
            activate(result.surface.id, null);
            created = result.surface.id;
          }
        },
        `create-branch:${event.surfaceId}:${event.blockId}`,
      );
      return created;
    },
    [onOperationError, withPending, activate, addSibling],
  );

  const reorderSiblings = useCallback(
    async (
      fromSurfaceId: HiermarkSurfaceId,
      fromBlockId: HiermarkBlockId,
      orderedEdgeIds: string[],
    ): Promise<boolean> => {
      const { props } = live.current;
      if (!props.handlers.reorderBranchSiblings) return false;
      // Strict guard (spec §8.3): only same-anchor siblings may be reordered…
      if (!areSameAnchorSiblings(edgesRef.current, orderedEdgeIds)) return false;
      // …and only as an exact permutation of the anchor's WHOLE sibling group.
      // A partial or duplicated list (a stale order captured before a sibling
      // was added) would leave the host with an inconsistent order.
      const group = siblingEdges(edgesRef.current, fromSurfaceId, fromBlockId);
      if (
        group.length !== orderedEdgeIds.length ||
        new Set(orderedEdgeIds).size !== orderedEdgeIds.length ||
        !group.every((e) => orderedEdgeIds.includes(e.id))
      ) {
        return false;
      }
      const orderedSurfaceIds = orderedEdgeIds.map(
        (id) => edgesRef.current.find((e) => e.id === id)!.toSurfaceId,
      );
      return withPending(fromSurfaceId, "reorder-siblings", async () => {
        await props.handlers.reorderBranchSiblings!({
          fromSurfaceId,
          fromBlockId,
          orderedEdgeIds,
          orderedSurfaceIds,
        });
      });
    },
    [withPending],
  );

  const removeSurface = useCallback(
    async (surfaceId: HiermarkSurfaceId): Promise<boolean> => {
      const { props, behavior } = live.current;
      if (!props.handlers.deleteSurface) return false;
      const edgesBefore = edgesRef.current;
      const parentSurfaceId = edgesBefore.find((e) => e.toSurfaceId === surfaceId)?.fromSurfaceId;
      const incomingEdgeId = edgesBefore.find((e) => e.toSurfaceId === surfaceId)?.id;
      // Collect the deleted subtree (surface + descendants) for the host to
      // validate against its delete policy, and to drive re-activation/eviction.
      const descendantSurfaceIds: HiermarkSurfaceId[] = [];
      const removedSet = new Set<HiermarkSurfaceId>([surfaceId]);
      const queue = [surfaceId];
      while (queue.length) {
        const cur = queue.shift()!;
        for (const e of edgesBefore.filter((x) => x.fromSurfaceId === cur)) {
          if (!removedSet.has(e.toSurfaceId)) {
            removedSet.add(e.toSurfaceId);
            descendantSurfaceIds.push(e.toSurfaceId);
            queue.push(e.toSurfaceId);
          }
        }
      }
      // Enforce the protective built-in policy package-side (spec §8.4) so a
      // host can't accidentally delete a subtree behind the default policy.
      if (
        behavior.deleteSurfacePolicy === "prevent-if-has-children" &&
        descendantSurfaceIds.length
      ) {
        onOperationError({
          type: "delete-surface",
          surfaceId,
          blocked: true,
          reason: 'deleteSurfacePolicy is "prevent-if-has-children" and this surface has children',
        });
        return false;
      }
      return withPending(
        surfaceId,
        "delete-surface",
        async (op) => {
          await props.handlers.deleteSurface!({
            surfaceId,
            ...(incomingEdgeId ? { incomingEdgeId } : {}),
            descendantSurfaceIds,
            policy: behavior.deleteSurfacePolicy,
          });
          if (op.timedOut) return;
          // If the (live) active surface was deleted or orphaned by this delete,
          // re-activate the deleted surface's parent so it doesn't vanish.
          if (removedSet.has(activeRef.current)) {
            activate(parentSurfaceId ?? props.rootSurfaceId, null);
          }
          // Evict the snapshot cache for everything the host removed (prevents a
          // stale snapshot corrupting ordering if a surface id is later reused).
          setSnapshots((prev) => {
            const next = { ...prev };
            delete next[surfaceId];
            for (const d of descendantSurfaceIds) delete next[d];
            return next;
          });
        },
        `delete-surface:${surfaceId}`,
      );
    },
    [withPending, activate, onOperationError],
  );

  const activePath = useMemo(
    () =>
      getHiermarkActivePath({
        rootSurfaceId: props.rootSurfaceId,
        activeSurfaceId,
        activeBlockId,
        branchEdges: props.branchEdges,
      }),
    [props.rootSurfaceId, activeSurfaceId, activeBlockId, props.branchEdges],
  );

  // Two-stage projection so snapshot churn (a debounced snapshot per keystroke)
  // doesn't re-run the index / active-path / display-mode work. `topologyInput`
  // and the context memo are snapshot-free — stable across snapshot-only
  // updates — and the columns memo re-runs only the BFS + sibling-ordering pass
  // (which is all the snapshot actually drives) when a snapshot changes.
  //
  // The active BLOCK is deliberately not an input: no part of the projection
  // (columns, path states, display modes) depends on it, and including it
  // rebuilt every surface's item — and so re-rendered the whole canvas — on
  // each caret move between blocks. It lives on `activePath` only.
  const topologyInput = useMemo(
    () => ({
      rootSurfaceId: props.rootSurfaceId,
      surfaces: props.surfaces,
      branchEdges: props.branchEdges,
      activeSurfaceId,
      collapsedSurfaceIds,
      layout,
    }),
    [
      props.rootSurfaceId,
      props.surfaces,
      props.branchEdges,
      activeSurfaceId,
      collapsedSurfaceIds,
      layout,
    ],
  );

  const projectionContext = useMemo(
    () => buildProjectionContext<SurfaceMeta, EdgeMeta>(topologyInput),
    [topologyInput],
  );

  const columns = useMemo(
    () =>
      projectColumnsFromContext<SurfaceMeta, EdgeMeta>(projectionContext, {
        ...topologyInput,
        snapshotsBySurfaceId: snapshots,
        blockOrderBySurfaceId: props.blockOrderBySurfaceId,
      }),
    [projectionContext, topologyInput, snapshots, props.blockOrderBySurfaceId],
  );

  const actions = useMemo<HiermarkCanvasActions>(
    () => ({
      activate,
      updateSnapshot,
      toggleCollapsed,
      branchFromBlock,
      addSibling,
      reorderSiblings,
      removeSurface,
    }),
    [
      activate,
      updateSnapshot,
      toggleCollapsed,
      branchFromBlock,
      addSibling,
      reorderSiblings,
      removeSurface,
    ],
  );

  return {
    columns,
    activePath,
    activeSurfaceId,
    activeBlockId,
    collapsedSurfaceIds,
    snapshotsBySurfaceId: snapshots,
    pendingSurfaceIds,
    actions,
  };
}

/** Re-exported for advanced consumers building custom canvases. */
export { siblingEdges, buildReorderEvent };
