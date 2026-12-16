// app/explore/src/focus-param.ts
//
// Parses `?focus=<idOrSlug>` from window.location.search.
// Supports both legacy bare slugs (`cap-handlers`) and typed node IDs (`c:cap`,
// `t:cap-handlers`, `tes:te26-ad100`) (#3497).

import { parseExploreNodeId } from './registry'

const BARE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/

/**
 * Legacy helper preserved for backward compatibility with focus-param.test.ts:
 * returns normalized lowercase focus string (bare slug or typed `<short>:<slug>`),
 * or null if absent/invalid.
 */
export function parseFocusParam(search: string): string | null {
  if (!search) return null
  const params = new URLSearchParams(search)
  const raw = params.get('focus')
  if (!raw) return null
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return null
  if (normalized.includes(':')) {
    const parsed = parseExploreNodeId(normalized)
    return parsed ? parsed.id : null
  }
  return BARE_SLUG_RE.test(normalized) ? normalized : null
}
