declare module '@tutorials/kg/kg-explore-registry.js' {
  export const EXPLORE_ENTITY_TYPES: readonly string[]
  export const EXPLORE_SHORT_BY_TYPE: Readonly<Record<string, string>>
  export const EXPLORE_TYPE_BY_SHORT: Readonly<Record<string, string>>
  export const EXPLORE_PREDICATES: readonly string[]
  export const EXPLORE_ENTITY_META: Readonly<Record<string, any>>
  export const EXPLORE_PREDICATE_META: Readonly<Record<string, any>>
  export const EXPLORE_LENSES: readonly any[]
  export const EXPLORE_LENS_BY_KEY: Readonly<Record<string, any>>
  export function sanitizeExploreUrl(raw: unknown): string | null
  export function buildEntityUrl(type: string, slug: string, externalUrl?: string | null): string | null
  export function parseExploreNodeId(
    rawId: string,
  ): { type: string; short: string; slug: string; id: string } | null
  export function buildOntologyLinks(
    type: string,
    slug?: string,
  ): { classIri: string; lens: string; studioUrl: string; sparqlUrl: string }
}
