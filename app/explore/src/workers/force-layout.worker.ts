// app/explore/src/workers/force-layout.worker.ts
//
// Dedicated Web Worker running graphology ForceAtlas2 (Barnes-Hut) off the
// main thread so the /explore/ canvas stays 60fps during layout refinement (#3497).

import { MultiDirectedGraph } from 'graphology'
import forceAtlas2 from 'graphology-layout-forceatlas2'

interface LayoutRequest {
  runId: number
  nodes: Array<{ id: string; x: number; y: number }>
  edges: Array<{ s: string; o: string; weight?: number }>
  iterations?: number
}

self.onmessage = (event: MessageEvent<LayoutRequest>) => {
  const { runId, nodes, edges, iterations = 48 } = event.data || {}
  if (!Array.isArray(nodes) || nodes.length === 0) {
    self.postMessage({ runId, positions: [] })
    return
  }

  const graph = new MultiDirectedGraph()
  for (const n of nodes) {
    if (!graph.hasNode(n.id)) {
      graph.addNode(n.id, { x: n.x, y: n.y })
    }
  }
  for (const e of edges || []) {
    if (graph.hasNode(e.s) && graph.hasNode(e.o) && e.s !== e.o) {
      graph.addEdge(e.s, e.o, { weight: e.weight ?? 1 })
    }
  }

  const totalIters = Math.min(80, Math.max(12, iterations))
  const batchSize = 16
  const settings = {
    barnesHutOptimize: graph.order > 80,
    barnesHutTheta: 0.6,
    gravity: graph.order > 500 ? 0.6 : 1.0,
    scalingRatio: graph.order > 500 ? 4.0 : 2.2,
    slowDown: 2.5,
    strongGravityMode: false,
  }

  let done = 0
  while (done < totalIters) {
    const step = Math.min(batchSize, totalIters - done)
    forceAtlas2.assign(graph, { iterations: step, settings })
    done += step
    const positions: Array<{ id: string; x: number; y: number }> = []
    graph.forEachNode((id, attrs) => {
      positions.push({ id, x: attrs.x as number, y: attrs.y as number })
    })
    self.postMessage({ runId, positions, done: done >= totalIters })
  }
}
