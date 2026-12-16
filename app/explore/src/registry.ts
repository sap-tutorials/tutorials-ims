// app/explore/src/registry.ts
//
// Typed facade over packages/kg/kg-explore-registry.js (the canonical single
// source of truth shared with the backend and lockstep-tested against HANA).

import {
  EXPLORE_ENTITY_TYPES,
  EXPLORE_SHORT_BY_TYPE,
  EXPLORE_TYPE_BY_SHORT,
  EXPLORE_PREDICATES,
  EXPLORE_ENTITY_META,
  EXPLORE_PREDICATE_META,
  EXPLORE_LENSES,
  EXPLORE_LENS_BY_KEY,
  buildEntityUrl,
  parseExploreNodeId,
  buildOntologyLinks,
  sanitizeExploreUrl,
} from '@tutorials/kg/kg-explore-registry.js'

import type {
  EntityMeta,
  LensDefinition,
  LensKey,
  NodeType,
  Predicate,
  PredicateMeta,
} from './types'

export const ALL_NODE_TYPES = EXPLORE_ENTITY_TYPES as readonly NodeType[]
export const ALL_PREDICATES = EXPLORE_PREDICATES as readonly Predicate[]
export const SHORT_BY_TYPE = EXPLORE_SHORT_BY_TYPE as Readonly<Record<NodeType, string>>
export const TYPE_BY_SHORT = EXPLORE_TYPE_BY_SHORT as Readonly<Record<string, NodeType>>
export const ENTITY_META = EXPLORE_ENTITY_META as Readonly<Record<NodeType, EntityMeta>>
export const PREDICATE_META = EXPLORE_PREDICATE_META as Readonly<Record<Predicate, PredicateMeta>>
export const CURATED_LENSES = EXPLORE_LENSES as readonly LensDefinition[]
export const LENS_BY_KEY = EXPLORE_LENS_BY_KEY as Readonly<Record<LensKey, LensDefinition>>

export const CATEGORY_LABELS: Readonly<Record<'core' | 'naming' | 'external' | 'events', string>> =
  Object.freeze({
    core: 'Core Learning',
    naming: 'Naming & Portfolio',
    external: 'External Ecosystem',
    events: 'Events & TechEd',
  })

export { buildEntityUrl, parseExploreNodeId, buildOntologyLinks, sanitizeExploreUrl }
