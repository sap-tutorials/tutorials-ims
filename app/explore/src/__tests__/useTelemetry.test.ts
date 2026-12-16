// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { emitExploreEvent } from '../composables/useTelemetry'

describe('useTelemetry (#446, #3497)', () => {
  it('dispatches preserved kg.explore.* window CustomEvents', () => {
    const seen: Array<{ type: string; detail: unknown }> = []
    const events = [
      'kg.explore.viewed',
      'kg.explore.search',
      'kg.explore.filter',
      'kg.explore.node_clicked',
      'kg.explore.node_navigated',
      'kg.explore.path_drawn',
    ] as const

    for (const ev of events) {
      window.addEventListener(ev, ((e: CustomEvent) => {
        seen.push({ type: ev, detail: e.detail })
      }) as EventListener)
    }

    emitExploreEvent('kg.explore.viewed', { nodeCount: 10, edgeCount: 12 })
    emitExploreEvent('kg.explore.search', { query: 'cap', resultCount: 3 })
    emitExploreEvent('kg.explore.path_drawn', { from: 't:a', to: 't:b', stepCount: 3 })

    expect(seen).toHaveLength(3)
    expect(seen[0]).toEqual({ type: 'kg.explore.viewed', detail: { nodeCount: 10, edgeCount: 12 } })
    expect(seen[2]).toEqual({ type: 'kg.explore.path_drawn', detail: { from: 't:a', to: 't:b', stepCount: 3 } })
  })
})
