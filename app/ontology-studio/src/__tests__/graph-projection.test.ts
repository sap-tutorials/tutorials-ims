import { describe, it, expect } from 'vitest';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
} from '@tutorials/ontology/rdf-model.js';
import { validateOntology } from '@tutorials/ontology/validator.js';
import {
  computeOneHopNeighbors,
  computeTransitiveSubclasses,
  computeVisibleClassIris,
  placeNewClassesNearNeighbors,
  projectOntologyToGraph,
} from '../lib/graph-projection';
import {
  buildOffsetQuadraticPath,
  buildSelfLoopPath,
} from '../components/canvas/WebVowlEdge';
import type { OntologyDiagramDto } from '../api/ontology-api';

const KG = 'https://developers.sap.com/kg/';

const RICH_ONTOLOGY_TURTLE = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

kg:LearningResource
  a owl:Class, sh:NodeShape ;
  kg:isAbstract true ;
  rdfs:label "Learning Resource" ;
  sh:property [ a sh:PropertyShape ; sh:path kg:slug ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ] .

kg:Tutorial
  a owl:Class, sh:NodeShape ;
  rdfs:subClassOf kg:LearningResource ;
  owl:disjointWith kg:Concept ;
  rdfs:label "Tutorial" .

kg:Mission
  a owl:Class, sh:NodeShape ;
  rdfs:subClassOf kg:LearningResource ;
  rdfs:label "Mission" .

kg:Concept
  a owl:Class, sh:NodeShape ;
  owl:equivalentClass kg:TopicTerm ;
  owl:disjointWith kg:Tutorial ;
  rdfs:label "Concept" .

kg:TopicTerm
  a owl:Class ;
  owl:equivalentClass kg:Concept ;
  rdfs:label "Topic Term" .

kg:TechEdSession
  a owl:Class ;
  rdfs:subClassOf kg:LearningResource ;
  rdfs:label "TechEd Session" .

kg:teaches
  a owl:ObjectProperty ;
  rdfs:label "teaches" ;
  rdfs:domain kg:Tutorial ;
  rdfs:range kg:Concept .

kg:mentions
  a owl:ObjectProperty ;
  rdfs:label "mentions" ;
  rdfs:domain kg:Tutorial ;
  rdfs:range kg:Concept .

kg:requires
  a owl:ObjectProperty ;
  rdfs:label "requires" ;
  rdfs:domain kg:Concept ;
  rdfs:range kg:Concept .

kg:relatedTo
  a owl:ObjectProperty, owl:SymmetricProperty ;
  rdfs:label "related to" ;
  rdfs:domain kg:Concept ;
  rdfs:range kg:Concept .

kg:partOfPortfolio
  a owl:ObjectProperty ;
  rdfs:label "part of portfolio" ;
  rdfs:domain kg:Concept ;
  rdfs:range kg:Concept .
`;

function parseFixture(turtle = RICH_ONTOLOGY_TURTLE) {
  const parsed = parseTurtleToModel(turtle);
  const classes = extractClasses(parsed.store, parsed.prefixes);
  const objectProperties = extractObjectProperties(parsed.store, parsed.prefixes);
  const diagnostics = validateOntology({
    store: parsed.store,
    prefixes: parsed.prefixes,
    turtleSource: turtle,
  });
  return { ...parsed, classes, objectProperties, diagnostics };
}

describe('Graph Projection & WebVOWL Edge Geometry (#3473 PR 3)', () => {
  it('projects all 4 WebVOWL edge kinds, deduplicates undirected equiv/disjoint, and separates multi-edges & self-loops', () => {
    const fx = parseFixture();
    const projected = projectOntologyToGraph({
      quadStore: fx.store,
      classes: fx.classes,
      objectProperties: fx.objectProperties,
      prefixes: fx.prefixes,
      layoutMap: {},
      diagnostics: fx.diagnostics,
      activeDiagram: undefined,
      expandedIris: [],
      selectedIri: null,
    });

    expect(projected.nodes).toHaveLength(6);
    expect(projected.needsInitialLayout).toBe(true);

    const byKind = (kind: string) =>
      projected.edges.filter((e) => e.data?.edgeKind === kind);

    // 3 subClassOf edges: Tutorial, Mission, TechEdSession → LearningResource
    expect(byKind('subClassOf')).toHaveLength(3);

    // Undirected deduplication: Concept ≡ TopicTerm & Concept ⊥ Tutorial emitted once each
    expect(byKind('equivalentClass')).toHaveLength(1);
    expect(byKind('disjointWith')).toHaveLength(1);

    // 3 self-loops on kg:Concept (requires, relatedTo, partOfPortfolio)
    const conceptSelfLoops = projected.edges.filter(
      (e) => e.source === `${KG}Concept` && e.target === `${KG}Concept`
    );
    expect(conceptSelfLoops).toHaveLength(3);
    expect(conceptSelfLoops.map((e) => e.data?.selfLoopIndex).sort()).toEqual([0, 1, 2]);
    expect(conceptSelfLoops.every((e) => e.data?.isSelfLoop && e.data?.selfLoopCount === 3)).toBe(
      true
    );

    // Verify self-loop SVG geometry fans outward with distinct non-overlapping label positions
    const loopPositions = conceptSelfLoops.map((e) =>
      buildSelfLoopPath({
        nodeX: 200,
        nodeY: 200,
        nodeWidth: 272,
        nodeHeight: 140,
        loopIndex: e.data?.selfLoopIndex ?? 0,
      })
    );
    expect(loopPositions[0].labelX).toBeLessThan(loopPositions[1].labelX);
    expect(loopPositions[1].labelX).toBeLessThan(loopPositions[2].labelX);

    // Parallel edges between Tutorial and Concept: teaches, mentions, and disjointWith = 3 edges
    const tutConceptEdges = projected.edges.filter(
      (e) =>
        (e.source === `${KG}Tutorial` && e.target === `${KG}Concept`) ||
        (e.source === `${KG}Concept` && e.target === `${KG}Tutorial`)
    );
    expect(tutConceptEdges).toHaveLength(3);
    const offsets = tutConceptEdges.map((e) => e.data?.curveOffset ?? 0).sort((a, b) => a - b);
    expect(offsets[0]).toBeLessThan(0);
    expect(offsets[1]).toBe(0);
    expect(offsets[2]).toBeGreaterThan(0);

    // Verify quadratic Bezier offset separates label midpoints
    const midNeg = buildOffsetQuadraticPath({
      sourceX: 0,
      sourceY: 0,
      targetX: 300,
      targetY: 0,
      curveOffset: offsets[0],
    });
    const midPos = buildOffsetQuadraticPath({
      sourceX: 0,
      sourceY: 0,
      targetX: 300,
      targetY: 0,
      curveOffset: offsets[2],
    });
    expect(midNeg.labelY).not.toBe(midPos.labelY);
  });

  it('filters visible classes by active diagram lens and supports progressive disclosure', () => {
    const fx = parseFixture();
    const namingLens: OntologyDiagramDto = {
      ID: 'd-naming',
      lensKey: 'naming-portfolio',
      name: 'Naming & Portfolio',
      description: null,
      sortOrder: 50,
      isDefault: false,
      layoutAlgorithm: 'elk-layered',
      positionsJson: '{}',
      viewportJson: JSON.stringify({
        visibleIris: [`${KG}Concept`],
      }),
    };

    const visibleDefault = computeVisibleClassIris(fx.classes, namingLens, []);
    expect([...visibleDefault]).toEqual([`${KG}Concept`]);

    // 1-hop neighbors of Concept: Tutorial (teaches, mentions, disjoint), TopicTerm (equiv)
    const neighbors = computeOneHopNeighbors(`${KG}Concept`, fx.classes, fx.objectProperties);
    expect(neighbors).toEqual([`${KG}TopicTerm`, `${KG}Tutorial`]);

    // Transitive subclasses of LearningResource (cycle-safe)
    const subclasses = computeTransitiveSubclasses(`${KG}LearningResource`, fx.classes);
    expect(subclasses).toEqual([`${KG}Mission`, `${KG}TechEdSession`, `${KG}Tutorial`]);

    const expanded = computeVisibleClassIris(fx.classes, namingLens, neighbors);
    expect(expanded.has(`${KG}Concept`)).toBe(true);
    expect(expanded.has(`${KG}Tutorial`)).toBe(true);
    expect(expanded.has(`${KG}TopicTerm`)).toBe(true);
    expect(expanded.has(`${KG}TechEdSession`)).toBe(false);
  });

  it('handles subclass cycles safely in computeTransitiveSubclasses without infinite loops', () => {
    const cyclicTurtle = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
kg:A a owl:Class ; rdfs:subClassOf kg:B .
kg:B a owl:Class ; rdfs:subClassOf kg:A .
`;
    const fx = parseFixture(cyclicTurtle);
    expect(computeTransitiveSubclasses(`${KG}A`, fx.classes)).toEqual([`${KG}B`]);
  });

  it('places newly added classes near connected neighbors while preserving all existing layoutMap coordinates', () => {
    const fx = parseFixture();
    const existingLayout = {
      [`${KG}LearningResource`]: { x: 400, y: 80, pinned: true, collapsed: false },
      [`${KG}Concept`]: { x: 820, y: 310, pinned: true, showInherited: true },
    };

    const { layoutMap, addedIris } = placeNewClassesNearNeighbors(
      existingLayout,
      fx.classes,
      fx.objectProperties
    );

    // Existing coordinates preserved verbatim
    expect(layoutMap[`${KG}LearningResource`]).toEqual({
      x: 400,
      y: 80,
      pinned: true,
      collapsed: false,
    });
    expect(layoutMap[`${KG}Concept`]).toEqual({
      x: 820,
      y: 310,
      pinned: true,
      showInherited: true,
    });

    // Newly added subclasses placed below LearningResource (y > 80)
    expect(addedIris).toContain(`${KG}Tutorial`);
    expect(layoutMap[`${KG}Tutorial`].y).toBe(80 + 190);
    expect(layoutMap[`${KG}TopicTerm`].x).toBe(820 + 330);
  });
});
