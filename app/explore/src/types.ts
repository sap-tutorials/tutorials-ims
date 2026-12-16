// app/explore/src/types.ts
//
// Core TypeScript types for the /explore/ Knowledge Graph Explorer (#3497).

export type NodeType =
  | 'tutorial'
  | 'concept'
  | 'mission'
  | 'group'
  | 'product'
  | 'category'
  | 'tag'
  | 'learning-journey'
  | 'blog-post'
  | 'discovery-mission'
  | 'video'
  | 'api-doc'
  | 'sample'
  | 'help-doc'
  | 'community-event'
  | 'devtoberfest-session'
  | 'teched-session'
  | 'teched-speaker'
  | 'teched-track'

export type Predicate =
  | 'teaches'
  | 'requires'
  | 'relatedTo'
  | 'extends'
  | 'partOf'
  | 'taggedWith'
  | 'aboutProduct'
  | 'inCategory'
  | 'coCompletedWith'
  | 'covers'
  | 'journeyPrerequisite'
  | 'discusses'
  | 'officialReferenceFor'
  | 'embodies'
  | 'explains'
  | 'presents'
  | 'aboutTutorial'
  | 'inTrack'
  | 'presentedBy'
  | 'partOfPortfolio'
  | 'canonicalConcept'

export type LensKey =
  | 'topic-galaxies'
  | 'core-learning'
  | 'naming-portfolio'
  | 'external-ecosystem'
  | 'events-teched'
  | 'full'

export type ViewMode = 'galaxies' | '2d' | '3d' | 'table'

export type ColorByMode = 'type' | 'cluster' | 'rank' | 'coverage'

export type HorizonTheme = 'sap_horizon' | 'sap_horizon_dark'

export interface ExploreNode {
  id: string
  type: NodeType
  slug: string
  label: string
  rank?: number
  cluster?: string
  aliases?: string[]
}

export interface ExploreEdge {
  s: string
  p: Predicate | string
  o: string
}

export interface ExploreFeatures {
  threeD?: boolean
}

export interface ExplorePayload {
  nodes: ExploreNode[]
  edges: ExploreEdge[]
  generatedAt: string
  droppedBindings?: number
  features?: ExploreFeatures
}

export interface ClusterConceptRef {
  slug: string
  name: string
}

export interface ClusterPeerRef {
  slug: string
  label: string
  weight: number
}

/**
 * Wire shape from GET /graph/clusters-data (id is `c:<slug>` on wire).
 * Client store remaps `id` to `cl:<slug>` (`GalaxyNode`) so it never collides
 * with concept node IDs (`c:<slug>`).
 */
export interface ClusterWireNode {
  id: string
  type: 'cluster'
  slug: string
  label: string
  size: number
  rationale?: string
  tutorialCount?: number
  topConcepts?: ClusterConceptRef[]
  concepts?: ClusterConceptRef[]
  peers?: ClusterPeerRef[]
}

export interface ClusterWireEdge {
  s: string
  o: string
  weight: number
}

export interface ClustersWirePayload {
  nodes: ClusterWireNode[]
  edges: ClusterWireEdge[]
  generatedAt: string
}

/**
 * Client-side Topic Galaxy super-node with collision-safe `cl:<slug>` ID.
 */
export interface GalaxyNode {
  id: string // 'cl:<slug>'
  wireId: string // 'c:<slug>'
  type: 'cluster'
  slug: string
  label: string
  memberCount: number
  tutorialCount: number
  rationale: string
  topConcepts: ClusterConceptRef[]
  concepts: ClusterConceptRef[]
  peers: ClusterPeerRef[]
}

export interface GalaxyEdge {
  s: string // 'cl:<slugA>'
  o: string // 'cl:<slugB>'
  weight: number
}

export interface NodeDetailNaming {
  canonicalName: string | null
  approvedAbbreviation: string | null
  nameType: string | null
  productCategory: string | null
  formerlyKnownAs: string[]
}

export interface NodeDetailOntologyLinks {
  classIri: string
  lens: string
  studioUrl: string
  sparqlUrl: string
}

export interface NodeDetailResponse {
  id: string
  type: NodeType
  typeLabel: string
  slug: string
  label: string
  summary: string
  url: string | null
  isExternalUrl: boolean
  aliases: string[]
  cluster: { slug: string; label: string } | null
  naming: NodeDetailNaming | null
  meta: Record<string, string | number | boolean | null>
  ontology: NodeDetailOntologyLinks
}

export interface PathVertex {
  id: string
  type: string
  slug: string
  label: string
}

export interface PathStepCompat {
  slug: string
  id?: string
  type?: string
  pathType: string
  pathTypeRank: number
  hopCount: number
}

export interface PathResult {
  from: string
  to: string
  engine: 'v2' | 'v1' | 'bfs'
  vertices: PathVertex[]
  edges: ExploreEdge[]
  steps: PathStepCompat[]
}

export interface UserCoverageState {
  probed: boolean
  authenticated: boolean
  loading: boolean
  learned: Set<string> // concept slugs
  partial: Set<string> // concept slugs
}

export interface FilterState {
  lens: LensKey
  nodeTypes: Set<NodeType>
  predicates: Set<Predicate>
  clusterScope: string | null // active Topic Galaxy slug when drilled into node graph
  isolateCenterId: string | null
  isolateHops: 0 | 1 | 2
}

export interface EntityMeta {
  readonly type: NodeType
  readonly short: string
  readonly label: string
  readonly plural: string
  readonly category: 'core' | 'naming' | 'external' | 'events'
  readonly ontologyClass: string
  readonly ontologyLens: string
  readonly colorLight: string
  readonly colorDark: string
  readonly icon: string
}

export interface PredicateMeta {
  readonly predicate: Predicate
  readonly label: string
  readonly inverseLabel: string
  readonly category: 'core' | 'naming' | 'external' | 'events'
  readonly colorLight: string
  readonly colorDark: string
  readonly directed: boolean
  readonly dashed: boolean
}

export interface LensDefinition {
  readonly key: LensKey
  readonly label: string
  readonly shortLabel: string
  readonly description: string
  readonly mode: 'galaxies' | 'nodes'
  readonly ontologyLens: string
  readonly nodeTypes: readonly NodeType[]
  readonly predicates: readonly Predicate[]
}
