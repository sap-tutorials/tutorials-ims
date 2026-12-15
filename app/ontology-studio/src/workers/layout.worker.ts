/// <reference lib="webworker" />
import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkNode, ElkExtendedEdge } from 'elkjs/lib/elk-api';
import {
  resolvePinnedCollisions,
  type LayoutEdgeInput,
  type LayoutNodeInput,
  type LayoutPositionMap,
} from '../lib/d3-force-layout';

export interface ElkLayoutWorkerRequest {
  id: number;
  nodes: LayoutNodeInput[];
  edges: LayoutEdgeInput[];
}

export interface ElkLayoutWorkerResponse {
  id: number;
  positions?: LayoutPositionMap;
  error?: string;
}

const elk = new ELK();

self.onmessage = async (event: MessageEvent<ElkLayoutWorkerRequest>) => {
  const { id, nodes, edges } = event.data;
  try {
    const nodeIds = new Set(nodes.map((n) => n.id));
    const elkChildren: ElkNode[] = nodes.map((n) => ({
      id: n.id,
      width: Math.max(220, n.width || 272),
      height: Math.max(76, n.height || 140),
    }));

    // Reverse `rdfs:subClassOf` edges in ELK input so abstract superclasses
    // sit cleanly at the TOP of the layered hierarchy (UML / TopBraid convention).
    const elkEdges: ElkExtendedEdge[] = [];
    for (const e of edges) {
      if (e.source === e.target) continue;
      if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) continue;
      const source = e.edgeKind === 'subClassOf' ? e.target : e.source;
      const target = e.edgeKind === 'subClassOf' ? e.source : e.target;
      elkEdges.push({
        id: e.id,
        sources: [source],
        targets: [target],
      });
    }

    const laidOut = await elk.layout({
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'DOWN',
        'elk.spacing.nodeNode': '64',
        'elk.layered.spacing.nodeNodeBetweenLayers': '96',
        'elk.layered.spacing.edgeNodeBetweenLayers': '42',
        'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
        'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
        'elk.separateConnectedComponents': 'true',
        'elk.spacing.componentComponent': '96',
      },
      children: elkChildren,
      edges: elkEdges,
    });

    const pinnedById = new Map(
      nodes
        .filter((n) => n.pinned && Number.isFinite(n.x) && Number.isFinite(n.y))
        .map((n) => [n.id, { x: Math.round(n.x as number), y: Math.round(n.y as number) }])
    );

    const positions: LayoutPositionMap = {};
    for (const child of laidOut.children || []) {
      const pinnedPos = pinnedById.get(child.id);
      if (pinnedPos) {
        positions[child.id] = pinnedPos;
      } else {
        positions[child.id] = {
          x: Math.round(child.x ?? 0),
          y: Math.round(child.y ?? 0),
        };
      }
    }

    const resolvedPositions = resolvePinnedCollisions(positions, nodes);
    const response: ElkLayoutWorkerResponse = { id, positions: resolvedPositions };
    self.postMessage(response);
  } catch (err) {
    const response: ElkLayoutWorkerResponse = {
      id,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
