import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';

export interface LayoutNodeInput {
  id: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
  pinned?: boolean;
}

export interface LayoutEdgeInput {
  id: string;
  source: string;
  target: string;
  edgeKind?: string;
}

export type LayoutPositionMap = Record<string, { x: number; y: number }>;

interface ForceNode extends SimulationNodeDatum {
  id: string;
  width: number;
  height: number;
  radius: number;
  pinned: boolean;
}

interface ForceLink extends SimulationLinkDatum<ForceNode> {
  id: string;
}

/**
 * Collision-aware d3-force layout (#3473 PR 3).
 * - Uses card-sized collision radii (`forceCollide`) so TopBraid class cards never overlap.
 * - Strictly preserves pinned node coordinates via `fx` / `fy`.
 * - Runs deterministically without timers (synchronous `tick`) so it is fast in both
 *   browser and Vitest environments.
 */
export function computeD3ForceLayout(
  nodes: LayoutNodeInput[],
  edges: LayoutEdgeInput[],
  ticks = 260
): LayoutPositionMap {
  if (nodes.length === 0) return {};

  const cols = Math.max(1, Math.ceil(Math.sqrt(nodes.length)));
  const simNodes: ForceNode[] = nodes.map((n, idx) => {
    const hasPos = Number.isFinite(n.x) && Number.isFinite(n.y);
    const initX = hasPos ? (n.x as number) : (idx % cols) * 340;
    const initY = hasPos ? (n.y as number) : Math.floor(idx / cols) * 240;
    const radius = Math.hypot(n.width, n.height) * 0.52 + 24;
    const node: ForceNode = {
      id: n.id,
      width: n.width,
      height: n.height,
      radius,
      pinned: Boolean(n.pinned),
      x: initX,
      y: initY,
    };
    if (n.pinned && hasPos) {
      node.fx = n.x;
      node.fy = n.y;
    }
    return node;
  });

  const nodeById = new Map(simNodes.map((n) => [n.id, n]));
  const simLinks: ForceLink[] = [];
  const seenPairs = new Set<string>();
  for (const e of edges) {
    if (e.source === e.target) continue;
    if (!nodeById.has(e.source) || !nodeById.has(e.target)) continue;
    const pairKey = [e.source, e.target].sort().join('||');
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    simLinks.push({ id: e.id, source: e.source, target: e.target });
  }

  // Compute centroid anchor around pinned nodes (or canvas origin)
  const pinnedNodes = simNodes.filter((n) => n.pinned);
  const centerX =
    pinnedNodes.length > 0
      ? pinnedNodes.reduce((sum, n) => sum + (n.x ?? 0), 0) / pinnedNodes.length
      : 420;
  const centerY =
    pinnedNodes.length > 0
      ? pinnedNodes.reduce((sum, n) => sum + (n.y ?? 0), 0) / pinnedNodes.length
      : 320;

  const sim = forceSimulation<ForceNode>(simNodes)
    .force(
      'link',
      forceLink<ForceNode, ForceLink>(simLinks)
        .id((d) => d.id)
        .distance(310)
        .strength(0.35)
    )
    .force('charge', forceManyBody<ForceNode>().strength(-950).distanceMax(1400))
    .force(
      'collide',
      forceCollide<ForceNode>((d) => d.radius)
        .strength(0.95)
        .iterations(3)
    )
    .force('x', forceX<ForceNode>(centerX).strength(0.05))
    .force('y', forceY<ForceNode>(centerY).strength(0.05))
    .stop();

  for (let i = 0; i < ticks; i++) {
    sim.tick();
  }

  const result: LayoutPositionMap = {};
  for (const n of simNodes) {
    if (n.pinned && n.fx != null && n.fy != null) {
      result[n.id] = { x: Math.round(n.fx), y: Math.round(n.fy) };
    } else {
      result[n.id] = {
        x: Math.round(n.x ?? 0),
        y: Math.round(n.y ?? 0),
      };
    }
  }
  return result;
}

/**
 * Deterministic topological layered fallback layout used only when Web Workers
 * are unavailable (e.g. happy-dom tests or restricted browser environments).
 * Places superclasses at the top (`layer 0`) and subclasses beneath them, while
 * strictly preserving pinned node coordinates.
 */
export function computeFallbackLayeredLayout(
  nodes: LayoutNodeInput[],
  edges: LayoutEdgeInput[]
): LayoutPositionMap {
  if (nodes.length === 0) return {};

  const nodeIds = new Set(nodes.map((n) => n.id));
  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  for (const n of nodes) {
    parentsOf.set(n.id, []);
    childrenOf.set(n.id, []);
  }

  for (const e of edges) {
    if (e.source === e.target) continue;
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) continue;
    if (e.edgeKind === 'subClassOf') {
      // Superclass (target) sits above subclass (source)
      parentsOf.get(e.source)!.push(e.target);
      childrenOf.get(e.target)!.push(e.source);
    }
  }

  const layerOf = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((parentsOf.get(n.id) || []).length === 0) {
      layerOf.set(n.id, 0);
      queue.push(n.id);
    }
  }

  // BFS depth assignment with cycle guard
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const currLayer = layerOf.get(curr) ?? 0;
    for (const child of childrenOf.get(curr) || []) {
      const nextLayer = currLayer + 1;
      if ((layerOf.get(child) ?? -1) < nextLayer && nextLayer < nodes.length) {
        layerOf.set(child, nextLayer);
        queue.push(child);
      }
    }
  }

  // Assign any cyclic/unreached nodes to layer 0
  for (const n of nodes) {
    if (!layerOf.has(n.id)) layerOf.set(n.id, 0);
  }

  const buckets = new Map<number, LayoutNodeInput[]>();
  for (const n of nodes) {
    const layer = layerOf.get(n.id) ?? 0;
    const list = buckets.get(layer) || [];
    list.push(n);
    buckets.set(layer, list);
  }

  const result: LayoutPositionMap = {};
  const sortedLayers = [...buckets.keys()].sort((a, b) => a - b);
  let cursorY = 40;

  for (const layer of sortedLayers) {
    const row = buckets.get(layer)!;
    let cursorX = 40;
    let maxRowHeight = 140;

    for (const n of row) {
      if (n.pinned && Number.isFinite(n.x) && Number.isFinite(n.y)) {
        result[n.id] = { x: Math.round(n.x as number), y: Math.round(n.y as number) };
      } else {
        result[n.id] = { x: Math.round(cursorX), y: Math.round(cursorY) };
      }
      cursorX += Math.max(280, n.width) + 64;
      if (n.height > maxRowHeight) maxRowHeight = n.height;
    }
    cursorY += maxRowHeight + 96;
  }

  return result;
}
