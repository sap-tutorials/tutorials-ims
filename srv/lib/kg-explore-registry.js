// Workspace-first shim — full surface in local dev; bundle fallback at CF deploy.
let mod;
try { mod = await import('@tutorials/kg/kg-explore-registry.js'); }
catch { mod = await import('./_shared/kg.bundle.mjs'); }
export const EXPLORE_SHORT_BY_TYPE = mod.EXPLORE_SHORT_BY_TYPE;
export const EXPLORE_TYPE_BY_SHORT = mod.EXPLORE_TYPE_BY_SHORT;
export const EXPLORE_ENTITY_TYPES = mod.EXPLORE_ENTITY_TYPES;
export const EXPLORE_PREDICATES = mod.EXPLORE_PREDICATES;
export const EXPLORE_ENTITY_META = mod.EXPLORE_ENTITY_META;
export const EXPLORE_PREDICATE_META = mod.EXPLORE_PREDICATE_META;
export const EXPLORE_LENSES = mod.EXPLORE_LENSES;
export const EXPLORE_LENS_BY_KEY = mod.EXPLORE_LENS_BY_KEY;
export const sanitizeExploreUrl = mod.sanitizeExploreUrl;
export const safeDecodeSlug = mod.safeDecodeSlug;
export const buildEntityUrl = mod.buildEntityUrl;
export const parseExploreNodeId = mod.parseExploreNodeId;
export const buildOntologyLinks = mod.buildOntologyLinks;
