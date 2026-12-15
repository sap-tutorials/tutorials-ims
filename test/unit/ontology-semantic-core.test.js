// test/unit/ontology-semantic-core.test.js
// Unit tests for @tutorials/ontology isomorphic semantic core (#3473):
//   - rdf-model.js (extraction, cycle-safe inheritance, semantic commands)
//   - turtle-serializer.js (deterministic ordering, header comments, prefix order, idempotence)
//   - format-converters.js (bidirectional .ttl / .nt / .jsonld / .owl conversion)
//   - validator.js (Tarjan SCC cycles, disjoint violations, dangling domain/range, SHACL checks)

import { describe, it, expect } from 'vitest';
import {
  NS,
  compactIri,
  validatePrefixesMap,
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
  extractShaclShapes,
  getInheritedProperties,
  applySemanticCommand,
  computeModelStats,
  serializeTurtle,
  serializeNTriples,
  convertRdfFormat,
  validateOntology,
} from '../../srv/lib/ontology/core.js';
import {
  CORE_PORTAL_ONTOLOGY_TURTLE,
  buildCanonicalCoreOntology,
} from '../../srv/lib/ontology/seed-portal-ontology.js';

describe('@tutorials/ontology — canonical developers.sap.com ontology & serializer idempotence', () => {
  it('parses CORE_PORTAL_ONTOLOGY_TURTLE cleanly with zero validation errors', () => {
    const built = buildCanonicalCoreOntology();
    expect(built.validation.valid).toBe(true);
    expect(built.validation.errors).toEqual([]);
    expect(built.stats.classCount).toBe(22); // 3 abstract + 19 concrete classes
    expect(built.stats.objectPropertyCount).toBeGreaterThanOrEqual(20);
    expect(built.stats.datatypePropertyCount).toBeGreaterThanOrEqual(8);
  });

  it('satisfies strict serializer idempotence: serialize(parse(serialize(store))) === serialize(store)', () => {
    const p1 = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);
    expect(p1.parseError).toBeNull();
    const s1 = serializeTurtle(p1.store, { prefixes: p1.prefixes, headerComments: p1.headerComments });
    const p2 = parseTurtleToModel(s1);
    expect(p2.parseError).toBeNull();
    const s2 = serializeTurtle(p2.store, { prefixes: p2.prefixes, headerComments: p2.headerComments });
    expect(s2).toBe(s1);
  });

  it('preserves leading # header comments and author @prefix ordering', () => {
    const sample = `# Custom Header Line 1
# Custom Header Line 2

@prefix custom: <https://example.org/custom/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

custom:Widget a owl:Class ;
  rdfs:label "Widget" .
`;
    const parsed = parseTurtleToModel(sample);
    const out = serializeTurtle(parsed.store, {
      prefixes: parsed.prefixes,
      headerComments: parsed.headerComments,
    });
    expect(out.startsWith('# Custom Header Line 1\n# Custom Header Line 2\n')).toBe(true);
    expect(out.indexOf('@prefix custom:')).toBeLessThan(out.indexOf('@prefix owl:'));
    expect(out.indexOf('@prefix owl:')).toBeLessThan(out.indexOf('@prefix rdfs:'));
  });

  it('models PR #3482 (#3480) Naming Center properties & edges on kg:Concept and kg:Product', () => {
    const { store, prefixes } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);
    const classes = extractClasses(store, prefixes);
    const concept = classes.find((c) => c.iri === `${NS.KG}Concept`);
    expect(concept).toBeDefined();
    expect(concept.superClasses).toContain(`${NS.SKOS}Concept`);

    const propPaths = concept.properties.map((p) => p.pathCurie);
    expect(propPaths).toContain('kg:altLabel');
    expect(propPaths).toContain('kg:namingRequestId');
    expect(propPaths).toContain('kg:nameType');
    expect(propPaths).toContain('kg:productCategory');
    expect(propPaths).toContain('kg:approvedAbbreviation');

    const reqIdShape = concept.shaclProperties.find((p) => p.pathCurie === 'kg:namingRequestId');
    expect(reqIdShape?.pattern).toBe('^[0-9]+(#[0-9]+)?$');

    const objProps = extractObjectProperties(store, prefixes);
    const portfolio = objProps.find((p) => p.curie === 'kg:partOfPortfolio');
    expect(portfolio?.domains).toEqual([`${NS.KG}Concept`]);
    expect(portfolio?.ranges).toEqual([`${NS.KG}Concept`]);

    const canon = objProps.find((p) => p.curie === 'kg:canonicalConcept');
    expect(canon?.domains).toEqual([`${NS.KG}Product`]);
    expect(canon?.ranges).toEqual([`${NS.KG}Concept`]);
  });
});

describe('@tutorials/ontology — inheritance BFS & semantic commands', () => {
  it('computes cycle-safe inherited properties from kg:LearningResource → kg:Tutorial', () => {
    const { store, prefixes } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);
    const { own, inherited } = getInheritedProperties(store, `${NS.KG}Tutorial`, prefixes);
    expect(inherited.map((p) => p.pathCurie)).toContain('kg:slug');
    expect(inherited.map((p) => p.pathCurie)).toContain('rdfs:label');
    expect(inherited.every((p) => p.inheritedFrom === `${NS.KG}LearningResource`)).toBe(true);
    expect(Array.isArray(own)).toBe(true);
  });

  it('applies CREATE_CLASS, ADD_SUBCLASS, UPDATE_SHACL_CONSTRAINT, CREATE_OBJECT_PROPERTY, DELETE_CLASS', () => {
    const { store, prefixes } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);
    const beforeStats = computeModelStats(store);

    applySemanticCommand(store, prefixes, {
      type: 'CREATE_CLASS',
      iri: 'kg:LearningTrack',
      label: 'Learning Track',
      comment: 'Curated multi-mission track',
      superClassIri: 'kg:LearningResource',
    });

    applySemanticCommand(store, prefixes, {
      type: 'UPDATE_SHACL_CONSTRAINT',
      classIri: 'kg:LearningTrack',
      pathIri: 'kg:trackLevel',
      datatypeIri: 'xsd:string',
      minCount: 1,
      maxCount: 1,
      inValues: ['beginner', 'intermediate', 'advanced'],
      order: 10,
    });

    applySemanticCommand(store, prefixes, {
      type: 'CREATE_OBJECT_PROPERTY',
      iri: 'kg:includesMission',
      label: 'includes mission',
      domainIris: ['kg:LearningTrack'],
      rangeIris: ['kg:Mission'],
    });

    const afterAdd = computeModelStats(store);
    expect(afterAdd.classCount).toBe(beforeStats.classCount + 1);
    expect(afterAdd.objectPropertyCount).toBe(beforeStats.objectPropertyCount + 1);

    const shapes = extractShaclShapes(store, prefixes);
    const trackShape = shapes.find((s) => s.curie === 'kg:LearningTrack');
    expect(trackShape?.properties[0]?.inValues).toEqual(['beginner', 'intermediate', 'advanced']);

    // Serialize + re-parse keeps everything valid and idempotent
    const ttl = serializeTurtle(store, { prefixes });
    const reParsed = parseTurtleToModel(ttl);
    expect(reParsed.parseError).toBeNull();
    expect(serializeTurtle(reParsed.store, { prefixes: reParsed.prefixes })).toBe(ttl);

    applySemanticCommand(store, prefixes, { type: 'DELETE_CLASS', iri: 'kg:LearningTrack' });
    const afterDelete = computeModelStats(store);
    expect(afterDelete.classCount).toBe(beforeStats.classCount);
  });

  it('applies ADD/REMOVE_EQUIVALENT_CLASS and ADD/REMOVE_DISJOINT_CLASS commands cleanly', () => {
    const { store, prefixes } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);

    applySemanticCommand(store, prefixes, {
      type: 'ADD_EQUIVALENT_CLASS',
      classIri: 'kg:Tutorial',
      equivalentClassIri: 'kg:Mission',
    });
    applySemanticCommand(store, prefixes, {
      type: 'ADD_DISJOINT_CLASS',
      classIri: 'kg:Tutorial',
      disjointClassIri: 'kg:Concept',
    });

    let tut = extractClasses(store, prefixes).find((c) => c.curie === 'kg:Tutorial');
    expect(tut?.equivalentClasses).toContain('https://developers.sap.com/kg/Mission');
    expect(tut?.disjointClasses).toContain('https://developers.sap.com/kg/Concept');

    applySemanticCommand(store, prefixes, {
      type: 'REMOVE_EQUIVALENT_CLASS',
      classIri: 'kg:Tutorial',
      equivalentClassIri: 'kg:Mission',
    });
    applySemanticCommand(store, prefixes, {
      type: 'REMOVE_DISJOINT_CLASS',
      classIri: 'kg:Tutorial',
      disjointClassIri: 'kg:Concept',
    });

    tut = extractClasses(store, prefixes).find((c) => c.curie === 'kg:Tutorial');
    expect(tut?.equivalentClasses).not.toContain('https://developers.sap.com/kg/Mission');
    expect(tut?.disjointClasses).not.toContain('https://developers.sap.com/kg/Concept');
  });

  it('validates missing IRIs, enforces symmetric idempotence, and removes reverse-direction equiv/disjoint triples', () => {
    const { store, prefixes } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);

    // Missing required IRIs throw TypeError
    expect(() =>
      applySemanticCommand(store, prefixes, { type: 'ADD_EQUIVALENT_CLASS', classIri: 'kg:Tutorial' })
    ).toThrow(TypeError);
    expect(() =>
      applySemanticCommand(store, prefixes, { type: 'REMOVE_EQUIVALENT_CLASS', classIri: 'kg:Tutorial' })
    ).toThrow(TypeError);
    expect(() =>
      applySemanticCommand(store, prefixes, { type: 'ADD_DISJOINT_CLASS', classIri: 'kg:Tutorial' })
    ).toThrow(TypeError);
    expect(() =>
      applySemanticCommand(store, prefixes, { type: 'REMOVE_DISJOINT_CLASS', classIri: 'kg:Tutorial' })
    ).toThrow(TypeError);

    // Adding A ≡ B then reverse B ≡ A is idempotent (no duplicate reverse triple)
    const beforeSize = store.size;
    const add1 = applySemanticCommand(store, prefixes, {
      type: 'ADD_EQUIVALENT_CLASS',
      classIri: 'kg:Tutorial',
      equivalentClassIri: 'kg:Mission',
    });
    expect(add1.mutated).toBe(true);
    const addReverse = applySemanticCommand(store, prefixes, {
      type: 'ADD_EQUIVALENT_CLASS',
      classIri: 'kg:Mission',
      equivalentClassIri: 'kg:Tutorial',
    });
    expect(addReverse.mutated).toBe(false);
    expect(store.size).toBe(beforeSize + 1);

    // Removing via reverse direction (Mission, Tutorial) removes (Tutorial, Mission)
    const remReverse = applySemanticCommand(store, prefixes, {
      type: 'REMOVE_EQUIVALENT_CLASS',
      classIri: 'kg:Mission',
      equivalentClassIri: 'kg:Tutorial',
    });
    expect(remReverse.mutated).toBe(true);
    expect(store.size).toBe(beforeSize);

    // Same symmetric idempotence + reverse removal for owl:disjointWith
    const dj1 = applySemanticCommand(store, prefixes, {
      type: 'ADD_DISJOINT_CLASS',
      classIri: 'kg:Tutorial',
      disjointClassIri: 'kg:Concept',
    });
    expect(dj1.mutated).toBe(true);
    const djRev = applySemanticCommand(store, prefixes, {
      type: 'ADD_DISJOINT_CLASS',
      classIri: 'kg:Concept',
      disjointClassIri: 'kg:Tutorial',
    });
    expect(djRev.mutated).toBe(false);
    expect(store.size).toBe(beforeSize + 1);

    const remDjRev = applySemanticCommand(store, prefixes, {
      type: 'REMOVE_DISJOINT_CLASS',
      classIri: 'kg:Concept',
      disjointClassIri: 'kg:Tutorial',
    });
    expect(remDjRev.mutated).toBe(true);
    expect(store.size).toBe(beforeSize);
  });

  it('UPSERT_OBJECT_PROPERTY updates domains/ranges, clears boolean OWL traits, and clears inverseOf/subPropertyOf', () => {
    const { store, prefixes } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);

    // Create with all boolean traits, inverseOf, and superProperty
    applySemanticCommand(store, prefixes, {
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: 'kg:linkedConcept',
      label: 'linked concept',
      comment: 'Initial comment',
      domainIris: ['kg:Concept', 'kg:Tutorial'],
      rangeIris: ['kg:Concept'],
      superPropertyIri: 'kg:relatedTo',
      inverseOfIri: 'kg:teaches',
      isSymmetric: true,
      isTransitive: true,
      isFunctional: true,
    });

    let prop = extractObjectProperties(store, prefixes).find((p) => p.curie === 'kg:linkedConcept');
    expect(prop?.isSymmetric).toBe(true);
    expect(prop?.isTransitive).toBe(true);
    expect(prop?.isFunctional).toBe(true);
    expect(prop?.inverseOf).toBe(`${NS.KG}teaches`);
    expect(prop?.superProperties).toEqual([`${NS.KG}relatedTo`]);
    expect(prop?.domains).toEqual([`${NS.KG}Concept`, `${NS.KG}Tutorial`]);

    // Now explicitly clear boolean flags, inverseOf, and superProperty via UPSERT_OBJECT_PROPERTY
    applySemanticCommand(store, prefixes, {
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: 'kg:linkedConcept',
      label: 'linked concept updated',
      comment: '',
      domainIris: ['kg:Concept'],
      rangeIris: ['kg:Mission'],
      superPropertyIri: null,
      inverseOfIri: null,
      isSymmetric: false,
      isTransitive: false,
      isFunctional: false,
    });

    prop = extractObjectProperties(store, prefixes).find((p) => p.curie === 'kg:linkedConcept');
    expect(prop?.label).toBe('linked concept updated');
    expect(prop?.comment).toBe('');
    expect(prop?.isSymmetric).toBe(false);
    expect(prop?.isTransitive).toBe(false);
    expect(prop?.isFunctional).toBe(false);
    expect(prop?.inverseOf).toBeNull();
    expect(prop?.superProperties).toEqual([]);
    expect(prop?.domains).toEqual([`${NS.KG}Concept`]);
    expect(prop?.ranges).toEqual([`${NS.KG}Mission`]);

    // Serializer round-trip remains idempotent
    const ttl = serializeTurtle(store, { prefixes });
    const reParsed = parseTurtleToModel(ttl);
    expect(reParsed.parseError).toBeNull();
    expect(serializeTurtle(reParsed.store, { prefixes: reParsed.prefixes })).toBe(ttl);
  });

  it('UPSERT_DATATYPE_PROPERTY clears rangeIri and superPropertyIri when set to null', () => {
    const { store, prefixes } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);

    applySemanticCommand(store, prefixes, {
      type: 'UPSERT_DATATYPE_PROPERTY',
      iri: 'kg:customCode',
      label: 'Custom Code',
      domainIris: ['kg:Concept'],
      rangeIri: 'xsd:string',
      superPropertyIri: 'kg:slug',
      isFunctional: true,
    });

    let dp = extractDatatypeProperties(store, prefixes).find((p) => p.curie === 'kg:customCode');
    expect(dp?.ranges).toEqual([`${NS.XSD}string`]);
    expect(dp?.superProperties).toEqual([`${NS.KG}slug`]);
    expect(dp?.isFunctional).toBe(true);

    applySemanticCommand(store, prefixes, {
      type: 'UPSERT_DATATYPE_PROPERTY',
      iri: 'kg:customCode',
      rangeIri: null,
      superPropertyIri: null,
      isFunctional: false,
    });

    dp = extractDatatypeProperties(store, prefixes).find((p) => p.curie === 'kg:customCode');
    expect(dp?.ranges).toEqual([]);
    expect(dp?.superProperties).toEqual([]);
    expect(dp?.isFunctional).toBe(false);
  });

  it('preserves multi-parent rdfs:subPropertyOf, CREATE_OBJECT_PROPERTY backwards-compat, union-domain clear, and delete cleanup', () => {
    const { store, prefixes } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);

    // 1. Multi-parent rdfs:subPropertyOf via superPropertyIris + additive single superPropertyIri
    applySemanticCommand(store, prefixes, {
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: 'kg:multiParentRel',
      label: 'multi parent rel',
      domainIris: ['kg:Concept', 'kg:Tutorial'],
      rangeIris: ['kg:Concept'],
      superPropertyIris: ['kg:relatedTo', 'kg:requires'],
    });
    let prop = extractObjectProperties(store, prefixes).find((p) => p.curie === 'kg:multiParentRel');
    expect(prop?.superProperties).toEqual([`${NS.KG}relatedTo`, `${NS.KG}requires`]);

    // CREATE_OBJECT_PROPERTY additive backwards-compat: truthy flag (1), empty label doesn't wipe existing,
    // single superPropertyIri adds without wiping existing parents
    applySemanticCommand(store, prefixes, {
      type: 'CREATE_OBJECT_PROPERTY',
      iri: 'kg:multiParentRel',
      label: '',
      isSymmetric: 1,
      superPropertyIri: 'kg:teaches',
    });
    prop = extractObjectProperties(store, prefixes).find((p) => p.curie === 'kg:multiParentRel');
    expect(prop?.label).toBe('multi parent rel');
    expect(prop?.isSymmetric).toBe(true);
    expect(prop?.superProperties).toEqual([
      `${NS.KG}relatedTo`,
      `${NS.KG}requires`,
      `${NS.KG}teaches`,
    ]);

    // 2. Union-domain round-trip through clear and replace leaves zero dangling owl:unionOf blank nodes
    applySemanticCommand(store, prefixes, {
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: 'kg:multiParentRel',
      domainIris: [],
    });
    prop = extractObjectProperties(store, prefixes).find((p) => p.curie === 'kg:multiParentRel');
    expect(prop?.domains).toEqual([]);
    applySemanticCommand(store, prefixes, {
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: 'kg:multiParentRel',
      domainIris: ['kg:Mission', 'kg:Group'],
    });
    prop = extractObjectProperties(store, prefixes).find((p) => p.curie === 'kg:multiParentRel');
    expect(prop?.domains).toEqual([`${NS.KG}Mission`, `${NS.KG}Group`]);

    // 3. DELETE_OBJECT_PROPERTY cleans up incoming owl:inverseOf & rdfs:subPropertyOf references
    applySemanticCommand(store, prefixes, {
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: 'kg:childOfMulti',
      label: 'child of multi',
      superPropertyIris: ['kg:multiParentRel'],
      inverseOfIri: 'kg:multiParentRel',
    });
    applySemanticCommand(store, prefixes, {
      type: 'DELETE_OBJECT_PROPERTY',
      iri: 'kg:multiParentRel',
    });
    const childProp = extractObjectProperties(store, prefixes).find(
      (p) => p.curie === 'kg:childOfMulti'
    );
    expect(childProp?.superProperties).toEqual([]);
    expect(childProp?.inverseOf).toBeNull();

    // 4. DELETE_DATATYPE_PROPERTY with removeShapes: true removes sh:PropertyShape blank nodes across ALL classes
    applySemanticCommand(store, prefixes, {
      type: 'UPSERT_DATATYPE_PROPERTY',
      iri: 'kg:sharedTag',
      label: 'Shared Tag',
      domainIris: ['kg:Concept', 'kg:Tutorial'],
      rangeIri: 'xsd:string',
    });
    applySemanticCommand(store, prefixes, {
      type: 'UPDATE_SHACL_CONSTRAINT',
      classIri: 'kg:Concept',
      pathIri: 'kg:sharedTag',
      datatypeIri: 'xsd:string',
      minCount: 0,
    });
    applySemanticCommand(store, prefixes, {
      type: 'UPDATE_SHACL_CONSTRAINT',
      classIri: 'kg:Tutorial',
      pathIri: 'kg:sharedTag',
      datatypeIri: 'xsd:string',
      minCount: 0,
    });
    applySemanticCommand(store, prefixes, {
      type: 'DELETE_DATATYPE_PROPERTY',
      iri: 'kg:sharedTag',
      removeShapes: true,
    });
    const shapes = extractShaclShapes(store, prefixes);
    expect(
      shapes.some((s) => s.properties.some((p) => p.path === `${NS.KG}sharedTag`))
    ).toBe(false);
  });

  it('preserves typed sh:in RDF literals for xsd:integer and xsd:boolean datatypes', () => {
    const { store, prefixes } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);
    applySemanticCommand(store, prefixes, {
      type: 'UPDATE_SHACL_CONSTRAINT',
      classIri: 'kg:Tutorial',
      pathIri: 'kg:tierNumber',
      datatypeIri: 'xsd:integer',
      inValues: ['1', '2', '3'],
    });
    const ttl = serializeTurtle(store, { prefixes });
    // Typed integer literals serialize cleanly without string quotes
    expect(ttl).toContain('sh:in ( 1 2 3 )');
    const reparsed = parseTurtleToModel(ttl);
    expect(reparsed.parseError).toBeNull();
    const tutShape = extractShaclShapes(reparsed.store, reparsed.prefixes).find(
      (s) => s.curie === 'kg:Tutorial'
    );
    const tierProp = tutShape?.properties.find((p) => p.pathCurie === 'kg:tierNumber');
    expect(tierProp?.inValues).toEqual(['1', '2', '3']);
  });
});

describe('@tutorials/ontology — format converters (.ttl, .nt, .jsonld, .owl)', () => {
  const miniTtl = `@prefix kg:   <https://developers.sap.com/kg/> .
@prefix owl:  <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd:  <http://www.w3.org/2001/XMLSchema#> .

kg:Concept a owl:Class ;
  rdfs:label "Concept" ;
  rdfs:comment "Core KG concept" .

kg:teaches a owl:ObjectProperty ;
  rdfs:label "teaches" ;
  rdfs:domain kg:Tutorial ;
  rdfs:range kg:Concept .
`;

  it('round-trips Turtle → N-Triples → Turtle', () => {
    const nt = convertRdfFormat(miniTtl, 'ttl', 'nt');
    expect(nt).toContain('<https://developers.sap.com/kg/Concept> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://www.w3.org/2002/07/owl#Class> .');
    const backTtl = convertRdfFormat(nt, 'nt', 'ttl');
    const p = parseTurtleToModel(backTtl);
    expect(p.parseError).toBeNull();
    expect(p.store.size).toBe(parseTurtleToModel(miniTtl).store.size);
  });

  it('round-trips Turtle → JSON-LD → Turtle', () => {
    const jsonld = convertRdfFormat(miniTtl, 'ttl', 'jsonld');
    const parsedJson = JSON.parse(jsonld);
    expect(Array.isArray(parsedJson['@graph'])).toBe(true);
    const backTtl = convertRdfFormat(jsonld, 'jsonld', 'ttl');
    const p = parseTurtleToModel(backTtl);
    expect(p.parseError).toBeNull();
    expect(p.store.size).toBe(parseTurtleToModel(miniTtl).store.size);
  });

  it('round-trips Turtle → RDF/XML (.owl) → Turtle', () => {
    const owlXml = convertRdfFormat(miniTtl, 'ttl', 'owl');
    expect(owlXml).toContain('<rdf:RDF');
    expect(owlXml).toContain('rdf:about="https://developers.sap.com/kg/Concept"');
    const backTtl = convertRdfFormat(owlXml, 'owl', 'ttl');
    const p = parseTurtleToModel(backTtl);
    expect(p.parseError).toBeNull();
    expect(p.store.size).toBe(parseTurtleToModel(miniTtl).store.size);
  });

  it('serializeNTriples emits sorted valid N-Triples lines', () => {
    const { store } = parseTurtleToModel(miniTtl);
    const nt = serializeNTriples(store);
    const lines = nt.split('\n');
    expect(lines.length).toBe(store.size);
    expect([...lines].sort()).toEqual(lines);
  });
});

describe('@tutorials/ontology — OWL & SHACL validator', () => {
  it('detects OWL_SUBCLASS_CYCLE via Tarjan SCC', () => {
    const ttl = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

kg:A a owl:Class ; rdfs:label "A" ; rdfs:subClassOf kg:B .
kg:B a owl:Class ; rdfs:label "B" ; rdfs:subClassOf kg:C .
kg:C a owl:Class ; rdfs:label "C" ; rdfs:subClassOf kg:A .
`;
    const result = validateOntology({ turtleSource: ttl });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.code === 'OWL_SUBCLASS_CYCLE')).toBe(true);
  });

  it('detects OWL_SUBPROP_CYCLE via Tarjan SCC', () => {
    const ttl = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

kg:p1 a owl:ObjectProperty ; rdfs:label "p1" ; rdfs:subPropertyOf kg:p2 .
kg:p2 a owl:ObjectProperty ; rdfs:label "p2" ; rdfs:subPropertyOf kg:p1 .
`;
    const result = validateOntology({ turtleSource: ttl });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.code === 'OWL_SUBPROP_CYCLE')).toBe(true);
  });

  it('detects OWL_DISJOINT_VIOLATION', () => {
    const ttl = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

kg:ParentA a owl:Class ; rdfs:label "A" ; owl:disjointWith kg:ParentB .
kg:ParentB a owl:Class ; rdfs:label "B" .
kg:BadChild a owl:Class ; rdfs:label "Bad" ; rdfs:subClassOf kg:ParentA, kg:ParentB .
`;
    const result = validateOntology({ turtleSource: ttl });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.code === 'OWL_DISJOINT_VIOLATION')).toBe(true);
  });

  it('detects SHACL_INVALID_CARDINALITY, SHACL_INVALID_DATATYPE, OWL_DANGLING_DOMAIN_RANGE, and OWL_MISSING_LABEL', () => {
    const ttl = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .

kg:Broken a owl:Class, sh:NodeShape ;
  sh:property [ a sh:PropertyShape ; sh:path kg:count ; sh:minCount 5 ; sh:maxCount 2 ; sh:datatype kg:NotAnXsdType ] .

kg:edge a owl:ObjectProperty ;
  rdfs:label "edge" ;
  rdfs:domain kg:Broken ;
  rdfs:range kg:UndeclaredTarget .
`;
    const result = validateOntology({ turtleSource: ttl });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.code === 'SHACL_INVALID_CARDINALITY')).toBe(true);
    expect(result.errors.some((e) => e.code === 'SHACL_INVALID_DATATYPE')).toBe(true);
    expect(result.warnings.some((w) => w.code === 'OWL_DANGLING_DOMAIN_RANGE')).toBe(true);
    expect(result.infos.some((i) => i.code === 'OWL_MISSING_LABEL')).toBe(true);
  });

  it('reports RDF_UNDECLARED_PREFIX on missing prefix declaration', () => {
    const ttl = `unknown:Thing a <http://www.w3.org/2002/07/owl#Class> .`;
    const result = validateOntology({ turtleSource: ttl });
    expect(result.valid).toBe(false);
    expect(result.errors[0].code).toBe('RDF_UNDECLARED_PREFIX');
  });

  it('preserves blank-node cycles without dropping triples in serializeTurtle', () => {
    const ttl = `@prefix ex: <https://example.org/> .
_:a ex:next _:b .
_:b ex:next _:a .
`;
    const p1 = parseTurtleToModel(ttl);
    expect(p1.store.size).toBe(2);
    const out = serializeTurtle(p1.store, { prefixes: p1.prefixes });
    const p2 = parseTurtleToModel(out);
    expect(p2.parseError).toBeNull();
    expect(p2.store.size).toBe(2);
  });

  it('rejects hostile prefix keys/values and trailing dots in compactIri', () => {
    expect(() => validatePrefixesMap({ 'bad>key': 'https://example.org/' })).toThrow(TypeError);
    expect(() => validatePrefixesMap({ ex: 'https://example.org/>\n@prefix evil: <urn:x>' })).toThrow(TypeError);
    expect(compactIri('https://developers.sap.com/kg/foo.', { kg: NS.KG })).toBe('<https://developers.sap.com/kg/foo.>');
  });

  it('skolemizes blank nodes into deterministic IRIs when skolemBaseIri is provided', () => {
    const { store } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);
    const nt = serializeNTriples(store, { skolemBaseIri: 'https://developers.sap.com/kg/ontology/core' });
    expect(nt).not.toMatch(/(?:^|\s)_:/m);
    expect(nt).toContain('<https://developers.sap.com/kg/ontology/core#_bn_1>');
  });
});
