import {
  computeD3ForceLayout,
  computeFallbackLayeredLayout,
  resolvePinnedCollisions,
  type LayoutEdgeInput,
  type LayoutNodeInput,
  type LayoutPositionMap,
} from './d3-force-layout';
import type {
  ElkLayoutWorkerRequest,
  ElkLayoutWorkerResponse,
} from '../workers/layout.worker';

export type LayoutAlgorithm = 'elk-layered' | 'd3-force';

type PendingResolver = {
  resolve: (positions: LayoutPositionMap) => void;
  reject: (err: Error) => void;
};

class OntologyLayoutClient {
  private worker: Worker | null = null;
  private workerFailed = false;
  private nextId = 1;
  private pending = new Map<number, PendingResolver>();

  private ensureWorker(): Worker | null {
    if (this.workerFailed || typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;

    try {
      const worker = new Worker(new URL('../workers/layout.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (event: MessageEvent<ElkLayoutWorkerResponse>) => {
        const { id, positions, error } = event.data;
        const resolver = this.pending.get(id);
        if (!resolver) return;
        this.pending.delete(id);
        if (error || !positions) {
          resolver.reject(new Error(error || 'ELK layout worker returned no positions'));
        } else {
          resolver.resolve(positions);
        }
      };
      worker.onerror = () => {
        this.workerFailed = true;
        this.worker?.terminate();
        this.worker = null;
        for (const [, resolver] of this.pending) {
          resolver.reject(new Error('ELK layout worker crashed'));
        }
        this.pending.clear();
      };
      this.worker = worker;
      return worker;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }

  async computeLayout(params: {
    algorithm: LayoutAlgorithm;
    nodes: LayoutNodeInput[];
    edges: LayoutEdgeInput[];
  }): Promise<LayoutPositionMap> {
    const { algorithm, nodes, edges } = params;
    if (nodes.length === 0) return {};

    if (algorithm === 'd3-force') {
      return computeD3ForceLayout(nodes, edges);
    }

    const worker = this.ensureWorker();
    if (!worker) {
      return computeFallbackLayeredLayout(nodes, edges);
    }

    const id = this.nextId++;
    const payload: ElkLayoutWorkerRequest = { id, nodes, edges };

    try {
      const rawPositions = await new Promise<LayoutPositionMap>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        worker.postMessage(payload);
      });
      return resolvePinnedCollisions(rawPositions, nodes);
    } catch {
      return computeFallbackLayeredLayout(nodes, edges);
    }
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.workerFailed = false;
    for (const [, resolver] of this.pending) {
      resolver.reject(new Error('ELK layout worker disposed'));
    }
    this.pending.clear();
  }
}

export const ontologyLayoutClient = new OntologyLayoutClient();
