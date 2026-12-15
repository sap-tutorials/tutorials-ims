import type { Edge, Node } from '@xyflow/react';
import type { Store } from 'n3';
import {
  getInheritedProperties,
  type ClassPropertyInfo,
  type ObjectPropertyInfo,
  type OntologyClassInfo,
} from '@tutorials/ontology/rdf-model.js';
import type {
  OntologyDiagnostic,
  ValidationResult,
} from '@tutorials/ontology/validator.js';
import type { OntologyDiagramDto } from '../api/ontology-api';
import type { LayoutEntry } from './sandbox-db';

export type WebVowlEdgeKind =
  | 'subClassOf'
  | 'objectProperty'
  | 'equivalentClass'
  | 'disjointWith';

export interface OntologyClassNodeData extends Record<string, unknown> {
  classInfo: OntologyClassInfo;
  pinned: boolean;
  collapsed: boolean;
  showInherited: boolean;
  inheritedProperties: ClassPropertyInfo[];
  errorCount: number;
  warningCount: number;
  infoCount: number;
  nodeDiagnostics: OntologyDiagnostic[];
  hiddenNeighborCount: number;
  hiddenSubclassCount: number;
}

export type OntologyClassNode = Node<OntologyClassNodeData, 'ontologyClass'>;

export interface WebVowlEdgeData extends Record<string, unknown> {
  edgeKind: WebVowlEdgeKind;
  label: string;
  propertyIri?: string;
  propertyInfo?: ObjectPropertyInfo;
  isSelfLoop: boolean;
  selfLoopIndex: number;
  selfLoopCount: number;
  parallelIndex: number;
  parallelCount: number;
  curveOffset: number;
}

export type WebVowlEdge = Edge<WebVowlEdgeData, 'webvowl'>;

export interface NodeDimensions {
  width: number;
  height: number;
}

const DEFAULT_CARD_WIDTH = 272;
const HEADER_HEIGHT = 76;
const PROP_ROW_HEIGHT = 24;
const FOOTER_HEIGHT = 32;
const PARALLEL_EDGE_STEP = 36;

export function parseViewportVisibleIris(diagram: OntologyDiagramDto | undefined): string[] {
  if (!diagram?.viewportJson) return [];
  try {
    const parsed = JSON.parse(diagram.viewportJson) as { visibleIris?: unknown };
    if (Array.isArray(parsed?.visibleIris)) {
      return parsed.visibleIris.filter((v): v is string => typeof v === 'string' && v.length > 0);
    }
  } catch {
    // Ignore malformed viewportJson
  }
  return [];
}

export function resolveActiveDiagram(
  diagrams: OntologyDiagramDto[],
  activeLensKey: string
): OntologyDiagramDto | undefined {
  return diagrams.find((d) => d.lensKey === activeLensKey) || diagrams[0];
}

export function hasFiniteCoordinates(
  entry: LayoutEntry | undefined
): entry is LayoutEntry & { x: number; y: number } {
  return Boolean(entry && Number.isFinite(entry.x) && Number.isFinite(entry.y));
}

/**
 * Compute the set of visible class IRIs given the active diagram lens and any
 * progressively disclosed / newly added IRIs (`expandedIris`).
 * The canonical `'full'` lens is ALWAYS unfiltered so newly created classes
 * remain visible after reload, lens switch, or Reset Lens (#3473 PR 3).
 * Falls back to showing all classes if a lens filter matches none (e.g. imported custom RDF).
 */
export function computeVisibleClassIris(
  classes: OntologyClassInfo[],
  activeDiagram: OntologyDiagramDto | undefined,
  expandedIris: string[] = []
): Set<string> {
  const allIris = new Set(classes.map((c) => c.iri));
  if (!activeDiagram || activeDiagram.lensKey === 'full') {
    return allIris;
  }
  const lensIris = parseViewportVisibleIris(activeDiagram);
  if (lensIris.length === 0) {
    return allIris;
  }

  const combined = new Set<string>();
  for (const iri of lensIris) {
    if (allIris.has(iri)) combined.add(iri);
  }
  for (const iri of expandedIris) {
    if (allIris.has(iri)) combined.add(iri);
  }
  return combined.size > 0 ? combined : allIris;
}

/**
 * Find all 1-hop neighbor class IRIs connected to `classIri` via `rdfs:subClassOf`
 * (both directions), `owl:equivalentClass`, `owl:disjointWith`, or `owl:ObjectProperty`
 * domain/range pairs.
 */
export function computeOneHopNeighbors(
  classIri: string,
  classes: OntologyClassInfo[],
  objectProperties: ObjectPropertyInfo[]
): string[] {
  const knownIris = new Set(classes.map((c) => c.iri));
  const neighbors = new Set<string>();

  for (const cls of classes) {
    if (cls.iri === classIri) {
      for (const s of cls.superClasses) if (knownIris.has(s)) neighbors.add(s);
      for (const e of cls.equivalentClasses) if (knownIris.has(e)) neighbors.add(e);
      for (const d of cls.disjointClasses) if (knownIris.has(d)) neighbors.add(d);
    } else {
      if (cls.superClasses.includes(classIri)) neighbors.add(cls.iri);
      if (cls.equivalentClasses.includes(classIri)) neighbors.add(cls.iri);
      if (cls.disjointClasses.includes(classIri)) neighbors.add(cls.iri);
    }
  }

  for (const prop of objectProperties) {
    const inDomain = prop.domains.includes(classIri);
    const inRange = prop.ranges.includes(classIri);
    if (inDomain) {
      for (const r of prop.ranges) {
        if (knownIris.has(r)) neighbors.add(r);
      }
    }
    if (inRange) {
      for (const d of prop.domains) {
        if (knownIris.has(d)) neighbors.add(d);
      }
    }
  }

  neighbors.delete(classIri);
  return [...neighbors].sort();
}

/**
 * Cycle-safe BFS computing all direct and transitive subclasses of `classIri`.
 */
export function computeTransitiveSubclasses(
  classIri: string,
  classes: OntologyClassInfo[]
): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const cls of classes) {
    for (const sup of cls.superClasses) {
      const list = childrenByParent.get(sup) || [];
      list.push(cls.iri);
      childrenByParent.set(sup, list);
    }
  }

  const visited = new Set<string>([classIri]);
  const result: string[] = [];
  const queue: string[] = [...(childrenByParent.get(classIri) || [])];

  while (queue.length > 0) {
    const next = queue.shift()!;
    if (visited.has(next)) continue;
    visited.add(next);
    result.push(next);
    for (const child of childrenByParent.get(next) || []) {
      if (!visited.has(child)) queue.push(child);
    }
  }

  return result.sort();
}

/**
 * Estimate rendered card dimensions for ELK and d3-force collision layout.
 */
export function estimateNodeDimensions(
  cls: OntologyClassInfo,
  entry: LayoutEntry | undefined,
  inheritedCount = 0
): NodeDimensions {
  const collapsed = Boolean(entry?.collapsed);
  const showInherited = Boolean(entry?.showInherited);
  if (collapsed) {
    return { width: DEFAULT_CARD_WIDTH, height: HEADER_HEIGHT };
  }
  const visibleProps = cls.properties.length + (showInherited ? inheritedCount : 0);
  const hasSuperToggle = cls.superClasses.length > 0 || showInherited;
  const rowsHeight = visibleProps > 0 ? visibleProps * PROP_ROW_HEIGHT + 16 : 0;
  const footer = hasSuperToggle ? FOOTER_HEIGHT : 0;
  return {
    width: DEFAULT_CARD_WIDTH,
    height: Math.max(HEADER_HEIGHT, HEADER_HEIGHT + rowsHeight + footer),
  };
}

/**
 * Coordinate stability invariant (#3473 §7.2):
 * Given an existing `layoutMap`, preserve EVERY existing `{ x, y, pinned, collapsed, showInherited }`
 * entry verbatim, and place ONLY newly added classes near their closest already-positioned
 * neighbor (superclass, equivalent/disjoint peer, or object-property neighbor) without
 * disturbing any existing nodes.
 */
export function placeNewClassesNearNeighbors(
  prevLayoutMap: Record<string, LayoutEntry>,
  classes: OntologyClassInfo[],
  objectProperties: ObjectPropertyInfo[]
): { layoutMap: Record<string, LayoutEntry>; addedIris: string[] } {
  const nextMap: Record<string, LayoutEntry> = { ...prevLayoutMap };
  const addedIris: string[] = [];

  const existingEntries = Object.entries(prevLayoutMap).filter(([, e]) =>
    hasFiniteCoordinates(e)
  ) as Array<[string, LayoutEntry & { x: number; y: number }]>;
  // If the layoutMap is completely empty (initial cold load before first layout),
  // do not fabricate bogus coordinates — let the layout worker compute initial ELK layout.
  if (existingEntries.length === 0) {
    return { layoutMap: nextMap, addedIris };
  }

  // Compute bounding box of existing positioned nodes for disconnected fallback
  let maxX = -Infinity;
  let minY = Infinity;
  for (const [, entry] of existingEntries) {
    if (entry.x > maxX) maxX = entry.x;
    if (entry.y < minY) minY = entry.y;
  }
  if (!Number.isFinite(maxX)) maxX = 0;
  if (!Number.isFinite(minY)) minY = 60;

  const anchorUsageCount = new Map<string, number>();
  let orphanIdx = 0;

  for (const cls of classes) {
    if (hasFiniteCoordinates(nextMap[cls.iri])) continue;
    addedIris.push(cls.iri);
    const existingMeta = nextMap[cls.iri];

    // 1. Prefer direct superclass with existing coordinates (place below superclass)
    let anchorIri: string | null =
      cls.superClasses.find((sup) => hasFiniteCoordinates(nextMap[sup])) || null;
    let preferredDy = 190;
    let preferredDx = 0;

    // 2. Otherwise check equivalent / disjoint / 1-hop object property neighbors
    if (!anchorIri) {
      const neighbors = computeOneHopNeighbors(cls.iri, classes, objectProperties);
      anchorIri = neighbors.find((n) => hasFiniteCoordinates(nextMap[n])) || null;
      preferredDx = 330;
      preferredDy = 0;
    }

    const anchor = anchorIri ? nextMap[anchorIri] : undefined;
    if (anchorIri && hasFiniteCoordinates(anchor)) {
      const slot = anchorUsageCount.get(anchorIri) ?? 0;
      anchorUsageCount.set(anchorIri, slot + 1);
      // Fan multiple new children/neighbors horizontally/diagonally around the anchor
      const spread = slot === 0 ? 0 : (slot % 2 === 1 ? 1 : -1) * Math.ceil(slot / 2) * 310;
      nextMap[cls.iri] = {
        ...existingMeta,
        x: Math.round(anchor.x + preferredDx + spread),
        y: Math.round(anchor.y + preferredDy + (preferredDy === 0 ? slot * 140 : 0)),
        pinned: existingMeta?.pinned ?? false,
      };
    } else {
      nextMap[cls.iri] = {
        ...existingMeta,
        x: Math.round(maxX + 340),
        y: Math.round(minY + orphanIdx * 170),
        pinned: existingMeta?.pinned ?? false,
      };
      orphanIdx++;
    }
  }

  return { layoutMap: nextMap, addedIris };
}

export interface ProjectGraphInput {
  quadStore: Store;
  classes: OntologyClassInfo[];
  objectProperties: ObjectPropertyInfo[];
  prefixes: Record<string, string>;
  layoutMap: Record<string, LayoutEntry>;
  diagnostics: ValidationResult;
  activeDiagram: OntologyDiagramDto | undefined;
  expandedIris: string[];
  selectedIri: string | null;
}

export interface ProjectedGraph {
  nodes: OntologyClassNode[];
  edges: WebVowlEdge[];
  visibleIris: Set<string>;
  hiddenClassCount: number;
  needsInitialLayout: boolean;
  unpositionedIris: string[];
}

/**
 * Project canonical ontology store entities + layoutMap + active diagram lens
 * into React Flow `<OntologyClassNode>` nodes and `<WebVowlEdge>` edges.
 */
export function projectOntologyToGraph(input: ProjectGraphInput): ProjectedGraph {
  const {
    quadStore,
    classes,
    objectProperties,
    prefixes,
    layoutMap,
    diagnostics,
    activeDiagram,
    expandedIris,
    selectedIri,
  } = input;

  const visibleIris = computeVisibleClassIris(classes, activeDiagram, expandedIris);
  const visibleClasses = classes.filter((c) => visibleIris.has(c.iri));
  const hiddenClassCount = Math.max(0, classes.length - visibleClasses.length);

  // Index diagnostics by subjectIri for O(1) card badge lookup
  const diagBySubject = new Map<
    string,
    { errors: number; warnings: number; infos: number; items: OntologyDiagnostic[] }
  >();
  const addDiags = (list: OntologyDiagnostic[], key: 'errors' | 'warnings' | 'infos') => {
    for (const d of list) {
      if (!d.subjectIri) continue;
      let bucket = diagBySubject.get(d.subjectIri);
      if (!bucket) {
        bucket = { errors: 0, warnings: 0, infos: 0, items: [] };
        diagBySubject.set(d.subjectIri, bucket);
      }
      bucket[key]++;
      bucket.items.push(d);
    }
  };
  addDiags(diagnostics.errors, 'errors');
  addDiags(diagnostics.warnings, 'warnings');
  addDiags(diagnostics.infos, 'infos');

  const unpositionedIris: string[] = [];
  const cols = Math.max(1, Math.ceil(Math.sqrt(visibleClasses.length)));

  const nodes: OntologyClassNode[] = visibleClasses.map((cls, idx) => {
    const entry = layoutMap[cls.iri];
    const hasCoords = hasFiniteCoordinates(entry);
    if (!hasCoords) unpositionedIris.push(cls.iri);

    const fallbackX = (idx % cols) * 330;
    const fallbackY = Math.floor(idx / cols) * 220;

    const showInherited = Boolean(entry?.showInherited);
    const inheritedProperties = showInherited
      ? getInheritedProperties(quadStore, cls.iri, prefixes).inherited
      : [];

    const diagBucket = diagBySubject.get(cls.iri);
    const allNeighbors = computeOneHopNeighbors(cls.iri, classes, objectProperties);
    const hiddenNeighborCount = allNeighbors.filter((n) => !visibleIris.has(n)).length;
    const allSubclasses = computeTransitiveSubclasses(cls.iri, classes);
    const hiddenSubclassCount = allSubclasses.filter((s) => !visibleIris.has(s)).length;

    return {
      id: cls.iri,
      type: 'ontologyClass',
      position: hasCoords ? { x: entry.x, y: entry.y } : { x: fallbackX, y: fallbackY },
      selected: cls.iri === selectedIri,
      data: {
        classInfo: cls,
        pinned: Boolean(entry?.pinned),
        collapsed: Boolean(entry?.collapsed),
        showInherited,
        inheritedProperties,
        errorCount: diagBucket?.errors ?? 0,
        warningCount: diagBucket?.warnings ?? 0,
        infoCount: diagBucket?.infos ?? 0,
        nodeDiagnostics: diagBucket?.items ?? [],
        hiddenNeighborCount,
        hiddenSubclassCount,
      },
    };
  });

  // Collect raw edges between visible classes
  interface RawEdge {
    id: string;
    source: string;
    target: string;
    edgeKind: WebVowlEdgeKind;
    label: string;
    propertyIri?: string;
    propertyInfo?: ObjectPropertyInfo;
    selected: boolean;
  }

  const rawEdges: RawEdge[] = [];
  const seenUndirectedEquiv = new Set<string>();
  const seenUndirectedDisjoint = new Set<string>();

  for (const cls of visibleClasses) {
    for (const sup of cls.superClasses) {
      if (!visibleIris.has(sup) || sup === cls.iri) continue;
      rawEdges.push({
        id: `sub::${cls.iri}::${sup}`,
        source: cls.iri,
        target: sup,
        edgeKind: 'subClassOf',
        label: 'subClassOf',
        selected: false,
      });
    }

    for (const eq of cls.equivalentClasses) {
      if (!visibleIris.has(eq) || eq === cls.iri) continue;
      const pairKey = [cls.iri, eq].sort().join('||');
      if (seenUndirectedEquiv.has(pairKey)) continue;
      seenUndirectedEquiv.add(pairKey);
      rawEdges.push({
        id: `eq::${pairKey}`,
        source: cls.iri,
        target: eq,
        edgeKind: 'equivalentClass',
        label: '≡',
        selected: false,
      });
    }

    for (const dj of cls.disjointClasses) {
      if (!visibleIris.has(dj) || dj === cls.iri) continue;
      const pairKey = [cls.iri, dj].sort().join('||');
      if (seenUndirectedDisjoint.has(pairKey)) continue;
      seenUndirectedDisjoint.add(pairKey);
      rawEdges.push({
        id: `dj::${pairKey}`,
        source: cls.iri,
        target: dj,
        edgeKind: 'disjointWith',
        label: '⊥',
        selected: false,
      });
    }
  }

  for (const prop of objectProperties) {
    for (const dom of prop.domains) {
      if (!visibleIris.has(dom)) continue;
      for (const rng of prop.ranges) {
        if (!visibleIris.has(rng)) continue;
        rawEdges.push({
          id: `obj::${prop.iri}::${dom}::${rng}`,
          source: dom,
          target: rng,
          edgeKind: 'objectProperty',
          label: prop.curie,
          propertyIri: prop.iri,
          propertyInfo: prop,
          selected: prop.iri === selectedIri,
        });
      }
    }
  }

  // Group self-loops by node IRI and parallel edges by unordered node pair
  const selfLoopsByNode = new Map<string, RawEdge[]>();
  const edgesByPair = new Map<string, RawEdge[]>();

  for (const edge of rawEdges) {
    if (edge.source === edge.target) {
      const list = selfLoopsByNode.get(edge.source) || [];
      list.push(edge);
      selfLoopsByNode.set(edge.source, list);
    } else {
      const pairKey = [edge.source, edge.target].sort().join('||');
      const list = edgesByPair.get(pairKey) || [];
      list.push(edge);
      edgesByPair.set(pairKey, list);
    }
  }

  const edges: WebVowlEdge[] = rawEdges.map((raw) => {
    const isSelfLoop = raw.source === raw.target;
    let selfLoopIndex = 0;
    let selfLoopCount = 0;
    let parallelIndex = 0;
    let parallelCount = 1;
    let curveOffset = 0;

    if (isSelfLoop) {
      const group = selfLoopsByNode.get(raw.source) || [raw];
      selfLoopIndex = group.indexOf(raw);
      selfLoopCount = group.length;
    } else {
      const pairKey = [raw.source, raw.target].sort().join('||');
      const group = edgesByPair.get(pairKey) || [raw];
      parallelIndex = group.indexOf(raw);
      parallelCount = group.length;
      if (parallelCount > 1) {
        const centered = parallelIndex - (parallelCount - 1) / 2;
        curveOffset = centered * PARALLEL_EDGE_STEP;
      }
    }

    return {
      id: raw.id,
      source: raw.source,
      target: raw.target,
      type: 'webvowl',
      selected: raw.selected,
      zIndex: isSelfLoop ? 5 : raw.edgeKind === 'objectProperty' ? 3 : 1,
      data: {
        edgeKind: raw.edgeKind,
        label: raw.label,
        propertyIri: raw.propertyIri,
        propertyInfo: raw.propertyInfo,
        isSelfLoop,
        selfLoopIndex,
        selfLoopCount,
        parallelIndex,
        parallelCount,
        curveOffset,
      },
    };
  });

  return {
    nodes,
    edges,
    visibleIris,
    hiddenClassCount,
    needsInitialLayout:
      visibleClasses.length > 0 && unpositionedIris.length === visibleClasses.length,
    unpositionedIris,
  };
}
