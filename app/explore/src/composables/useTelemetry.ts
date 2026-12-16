// app/explore/src/composables/useTelemetry.ts
//
// Preserves all kg.explore.* CustomEvent contracts (#446, #3497).

export type ExploreTelemetryEvent =
  | 'kg.explore.viewed'
  | 'kg.explore.filter'
  | 'kg.explore.node_clicked'
  | 'kg.explore.node_navigated'
  | 'kg.explore.search'
  | 'kg.explore.path_drawn'

export function emitExploreEvent(
  name: ExploreTelemetryEvent,
  detail: Record<string, unknown>,
): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  try {
    window.dispatchEvent(new CustomEvent(name, { detail }))
  } catch {
    /* ignore in restricted test sandboxes */
  }
}

export function useTelemetry() {
  return { emit: emitExploreEvent }
}
