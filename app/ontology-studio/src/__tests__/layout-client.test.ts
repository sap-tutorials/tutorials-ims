import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  computeFallbackLayeredLayout,
  resolvePinnedCollisions,
  type LayoutNodeInput,
} from '../lib/d3-force-layout';
import { ontologyLayoutClient } from '../lib/layout-client';

function boxesOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
  margin = 0
): boolean {
  return (
    a.x < b.x + b.w + margin &&
    a.x + a.w + margin > b.x &&
    a.y < b.y + b.h + margin &&
    a.y + a.h + margin > b.y
  );
}

describe('Layout Client, Pinned Collision Avoidance & Worker Fallback (#3473 PR 3)', () => {
  const originalWorker = globalThis.Worker;

  afterEach(() => {
    ontologyLayoutClient.dispose();
    globalThis.Worker = originalWorker;
    vi.restoreAllMocks();
  });

  it('resolvePinnedCollisions nudges unpinned cards out of pinned card bounding boxes while preserving pinned coordinates', () => {
    const nodes: LayoutNodeInput[] = [
      { id: 'pinnedA', width: 272, height: 140, x: 200, y: 120, pinned: true },
      { id: 'unpinnedB', width: 272, height: 140, x: 210, y: 130, pinned: false },
      { id: 'unpinnedC', width: 272, height: 140, x: 205, y: 125, pinned: false },
    ];
    const overlapping = {
      pinnedA: { x: 200, y: 120 },
      unpinnedB: { x: 210, y: 130 },
      unpinnedC: { x: 205, y: 125 },
    };

    const resolved = resolvePinnedCollisions(overlapping, nodes, 28);
    expect(resolved.pinnedA).toEqual({ x: 200, y: 120 });

    const boxA = { ...resolved.pinnedA, w: 272, h: 140 };
    const boxB = { ...resolved.unpinnedB, w: 272, h: 140 };
    const boxC = { ...resolved.unpinnedC, w: 272, h: 140 };
    expect(boxesOverlap(boxA, boxB, 20)).toBe(false);
    expect(boxesOverlap(boxA, boxC, 20)).toBe(false);
  });

  it('computeFallbackLayeredLayout avoids placing unpinned nodes on top of a pinned node', () => {
    // Pin a node right at the default layer-0 origin (40, 40)
    const nodes: LayoutNodeInput[] = [
      { id: 'root', width: 272, height: 140, x: 0, y: 0, pinned: false },
      { id: 'pinnedBlocker', width: 272, height: 140, x: 40, y: 40, pinned: true },
      { id: 'child', width: 272, height: 140, x: 0, y: 0, pinned: false },
    ];
    const edges = [{ id: 'e1', source: 'child', target: 'root', edgeKind: 'subClassOf' }];

    const pos = computeFallbackLayeredLayout(nodes, edges);
    expect(pos.pinnedBlocker).toEqual({ x: 40, y: 40 });
    expect(
      boxesOverlap(
        { ...pos.pinnedBlocker, w: 272, h: 140 },
        { ...pos.root, w: 272, h: 140 },
        20
      )
    ).toBe(false);
  });

  it('uses Web Worker when available, applies pinned collision resolution, and falls back gracefully on worker crash or dispose()', async () => {
    const terminateSpy = vi.fn();
    let mode: 'success' | 'error' | 'hang' = 'success';

    class MockElkWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;

      postMessage(data: { id: number }) {
        if (mode === 'success') {
          queueMicrotask(() => {
            this.onmessage?.({
              data: {
                id: data.id,
                positions: {
                  p1: { x: 100, y: 100 },
                  u1: { x: 110, y: 105 }, // deliberately overlaps pinned p1
                },
              },
            } as MessageEvent);
          });
        } else if (mode === 'error') {
          queueMicrotask(() => {
            this.onerror?.(new Event('error'));
          });
        }
      }

      terminate() {
        terminateSpy();
      }
    }

    globalThis.Worker = MockElkWorker as unknown as typeof Worker;

    const nodes: LayoutNodeInput[] = [
      { id: 'p1', width: 272, height: 140, x: 100, y: 100, pinned: true },
      { id: 'u1', width: 272, height: 140, x: 0, y: 0, pinned: false },
    ];

    // 1. Worker success + collision resolution
    const okPositions = await ontologyLayoutClient.computeLayout({
      algorithm: 'elk-layered',
      nodes,
      edges: [],
    });
    expect(okPositions.p1).toEqual({ x: 100, y: 100 });
    expect(
      boxesOverlap(
        { ...okPositions.p1, w: 272, h: 140 },
        { ...okPositions.u1, w: 272, h: 140 },
        20
      )
    ).toBe(false);

    // 2. Worker crash → graceful fallback to layered layout
    mode = 'error';
    const fallbackPositions = await ontologyLayoutClient.computeLayout({
      algorithm: 'elk-layered',
      nodes,
      edges: [],
    });
    expect(fallbackPositions.p1).toEqual({ x: 100, y: 100 });
    expect(fallbackPositions.u1).toBeDefined();
    expect(terminateSpy).toHaveBeenCalled();

    // 3. dispose() while a request is pending rejects internally and falls back cleanly
    ontologyLayoutClient.dispose();
    mode = 'hang';
    const pendingPromise = ontologyLayoutClient.computeLayout({
      algorithm: 'elk-layered',
      nodes,
      edges: [],
    });
    ontologyLayoutClient.dispose();
    const afterDisposePositions = await pendingPromise;
    expect(afterDisposePositions.p1).toEqual({ x: 100, y: 100 });
    expect(afterDisposePositions.u1).toBeDefined();
  });
});
