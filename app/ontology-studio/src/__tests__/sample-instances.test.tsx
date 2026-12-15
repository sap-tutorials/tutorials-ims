import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SampleInstancesDrawer from '../components/drawers/SampleInstancesDrawer';
import {
  evaluateShaclConformance,
  parseGovernanceBadge,
} from '../lib/shacl-conformance';
import { useOntologyStore } from '../store/useOntologyStore';
import {
  parseTurtleToModel,
  extractClasses,
  getInheritedProperties,
} from '@tutorials/ontology/rdf-model.js';
import * as api from '../api/ontology-api';

const CONCEPT_TURTLE = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

kg:LearningResource
  a owl:Class, sh:NodeShape ;
  rdfs:label "Learning Resource" ;
  sh:property
    [ a sh:PropertyShape ; sh:path kg:slug ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ] ,
    [ a sh:PropertyShape ; sh:path rdfs:label ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ] .

kg:Tutorial
  a owl:Class, sh:NodeShape ;
  rdfs:label "Tutorial" ;
  rdfs:subClassOf kg:LearningResource ;
  sh:property [ a sh:PropertyShape ; sh:path kg:difficulty ; sh:datatype xsd:string ; sh:minCount 1 ] .

kg:Concept
  a owl:Class, sh:NodeShape ;
  rdfs:label "Concept" ;
  sh:property
    [ a sh:PropertyShape ; sh:path kg:slug ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ] ,
    [ a sh:PropertyShape ; sh:path rdfs:label ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ] ,
    [ a sh:PropertyShape ; sh:path kg:altLabel ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 2 ] ,
    [ a sh:PropertyShape ; sh:path kg:namingRequestId ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:pattern "^[0-9]+(#[0-9]+)?$" ] ,
    [ a sh:PropertyShape ; sh:path kg:nameType ; sh:datatype xsd:string ; sh:in ( "Technology" "Product" ) ] .
`;

function seedStore() {
  const parsed = parseTurtleToModel(CONCEPT_TURTLE);
  useOntologyStore.setState({
    quadStore: parsed.store,
    turtleSource: CONCEPT_TURTLE,
    prefixes: parsed.prefixes,
    activeSlug: 'core',
    classes: extractClasses(parsed.store, parsed.prefixes),
  });
  return parsed;
}

describe('SHACL ABox Conformance & Governance Badge Parser (#3473 PR 4)', () => {
  it('parseGovernanceBadge parses valid Admin JSON safely and returns null for anonymous/malformed values', () => {
    expect(parseGovernanceBadge(null)).toBeNull();
    expect(parseGovernanceBadge('')).toBeNull();
    expect(parseGovernanceBadge('not-json{')).toBeNull();
    expect(parseGovernanceBadge('{}')).toBeNull();

    const parsed = parseGovernanceBadge(
      JSON.stringify({
        requestId: '16248',
        canonicalName: 'SAP Business Technology Platform',
        nameType: 'Technology',
        productCategory: 'Technology Platform',
        approvedAbbreviation: 'SAP BTP',
        status: 'Approved',
      })
    );
    expect(parsed).toEqual({
      requestId: '16248',
      canonicalName: 'SAP Business Technology Platform',
      nameType: 'Technology',
      productCategory: 'Technology Platform',
      approvedAbbreviation: 'SAP BTP',
      status: 'Approved',
    });
  });

  it('evaluates minCount, maxCount, sh:pattern, sh:in, and distinguishes not-projected properties without false positives', () => {
    const parsed = seedStore();
    const { own, inherited } = getInheritedProperties(
      parsed.store,
      'https://developers.sap.com/kg/Concept',
      parsed.prefixes
    );

    const summary = evaluateShaclConformance({
      classIri: 'https://developers.sap.com/kg/Concept',
      ownProperties: own,
      inheritedProperties: inherited,
      items: [
        // Fully conforming Admin item (all 5 constraints projected via governanceBadge)
        {
          iri: 'https://developers.sap.com/kg/concept/sap-btp',
          slug: 'sap-btp',
          label: 'SAP Business Technology Platform',
          altLabels: ['SAP Cloud Platform', 'SAP BTP'],
          governanceBadge: JSON.stringify({
            requestId: '16248',
            nameType: 'Technology',
            status: 'Approved',
          }),
        },
        // Anonymous item (governanceBadge === null → namingRequestId & nameType are NOT projected, zero false positives!)
        {
          iri: 'https://developers.sap.com/kg/concept/cap',
          slug: 'cap',
          label: 'SAP Cloud Application Programming Model',
          altLabels: ['CAP'],
          governanceBadge: null,
        },
        // Violating item: empty slug (minCount), 3 altLabels (maxCount 2), bad requestId pattern, bad sh:in
        {
          iri: 'https://developers.sap.com/kg/concept/bad',
          slug: '',
          label: 'Broken Concept',
          altLabels: ['A', 'B', 'C'],
          governanceBadge: JSON.stringify({
            requestId: 'INVALID-ID',
            nameType: 'LegacyCategory',
          }),
        },
      ],
    });

    expect(summary.totalInstances).toBe(3);
    expect(summary.conformantCount).toBe(2);
    expect(summary.fullyVerifiedCount).toBe(1);
    expect(summary.partialVerifiedCount).toBe(1);
    expect(summary.violationInstanceCount).toBe(1);
    expect(summary.notProjectedPaths).toEqual(['kg:nameType', 'kg:namingRequestId']);

    expect(summary.results[0].status).toBe('conforming');
    expect(summary.results[1].status).toBe('partial');
    expect(summary.results[1].violationCount).toBe(0);
    expect(summary.results[2].status).toBe('violation');
    expect(summary.results[2].violationCount).toBe(4);
  });

  it('evaluates inherited SHACL constraints from kg:LearningResource on kg:Tutorial and marks kg:difficulty not-projected', () => {
    const parsed = seedStore();
    const { own, inherited } = getInheritedProperties(
      parsed.store,
      'https://developers.sap.com/kg/Tutorial',
      parsed.prefixes
    );

    const summary = evaluateShaclConformance({
      classIri: 'https://developers.sap.com/kg/Tutorial',
      ownProperties: own,
      inheritedProperties: inherited,
      items: [
        {
          iri: 'https://developers.sap.com/kg/tutorial/cap-intro',
          slug: 'cap-intro',
          label: 'Intro to CAP',
          altLabels: [],
          governanceBadge: null,
        },
      ],
    });

    expect(summary.totalConstraints).toBe(3);
    expect(summary.conformantCount).toBe(1);
    expect(summary.notProjectedPaths).toEqual(['kg:difficulty']);
  });
  it('evaluates cumulative parent + child SHACL constraints without shadowing (child datatype-only shape keeps parent minCount/pattern)', () => {
    const inheritTtl = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

kg:LearningResource
  a owl:Class, sh:NodeShape ;
  rdfs:label "Learning Resource" ;
  sh:property [ a sh:PropertyShape ; sh:path kg:slug ; sh:minCount 1 ; sh:maxCount 1 ; sh:pattern "^[a-z0-9-]+$" ] .

kg:Tutorial
  a owl:Class, sh:NodeShape ;
  rdfs:label "Tutorial" ;
  rdfs:subClassOf kg:LearningResource ;
  sh:property [ a sh:PropertyShape ; sh:path kg:slug ; sh:datatype xsd:string ] .
`;
    const parsed = parseTurtleToModel(inheritTtl);
    const classes = extractClasses(parsed.store, parsed.prefixes);

    const summary = evaluateShaclConformance({
      classIri: 'https://developers.sap.com/kg/Tutorial',
      classes,
      items: [
        {
          iri: 'https://developers.sap.com/kg/tutorial/BAD_SLUG',
          slug: 'BAD_SLUG',
          label: 'Bad Slug Tutorial',
          altLabels: [],
          governanceBadge: null,
        },
      ],
    });

    // Parent's sh:pattern "^[a-z0-9-]+$" MUST NOT be shadowed by Tutorial's datatype-only shape!
    expect(summary.violationInstanceCount).toBe(1);
    expect(summary.results[0].status).toBe('violation');
    expect(summary.results[0].checks[0].violations[0]).toContain('sh:pattern');
  });

  it('does not falsely credit slug-fallback label for rdfs:label or kg:name and reports unverifiable when 0 constraints are projected', () => {
    const fallbackTtl = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

kg:Widget
  a owl:Class, sh:NodeShape ;
  rdfs:label "Widget" ;
  sh:property
    [ a sh:PropertyShape ; sh:path kg:name ; sh:minCount 1 ] ,
    [ a sh:PropertyShape ; sh:path rdfs:label ; sh:minCount 1 ] .
`;
    const parsed = parseTurtleToModel(fallbackTtl);
    const classes = extractClasses(parsed.store, parsed.prefixes);

    const summary = evaluateShaclConformance({
      classIri: 'https://developers.sap.com/kg/Widget',
      classes,
      items: [
        {
          iri: 'https://developers.sap.com/kg/widget/raw-slug-only',
          slug: 'raw-slug-only',
          label: 'raw-slug-only', // equals slug fallback!
          altLabels: [],
          governanceBadge: null,
        },
      ],
    });

    expect(summary.fullyVerifiedCount).toBe(0);
    expect(summary.partialVerifiedCount).toBe(0);
    expect(summary.unverifiableCount).toBe(1);
    expect(summary.results[0].status).toBe('unverifiable');
    expect(summary.notProjectedPaths).toEqual(['kg:name', 'rdfs:label']);
  });
});

describe('SampleInstancesDrawer Component (#3473 PR 4)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useOntologyStore.getState().resetForTests();
    seedStore();
  });

  it('fetches and renders HANA KGE items with altLabels, Admin governance badge, and on-demand SHACL conformance check', async () => {
    const spy = vi.spyOn(api, 'fetchPreviewClassInstances').mockResolvedValue({
      classIri: 'https://developers.sap.com/kg/Concept',
      source: 'hana-kge',
      totalReturned: 2,
      items: [
        {
          iri: 'https://developers.sap.com/kg/concept/sap-btp',
          slug: 'sap-btp',
          label: 'SAP Business Technology Platform',
          altLabels: ['SAP Cloud Platform'],
          governanceBadge: JSON.stringify({
            requestId: '16248',
            nameType: 'Technology',
            productCategory: 'Technology Platform',
            approvedAbbreviation: 'SAP BTP',
            status: 'Approved',
          }),
        },
        {
          iri: 'https://developers.sap.com/kg/concept/cap',
          slug: 'cap',
          label: 'CAP',
          altLabels: [],
          governanceBadge: null,
        },
      ],
    });

    render(
      <SampleInstancesDrawer
        open={true}
        classIri="https://developers.sap.com/kg/Concept"
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('sample-instance-sap-btp')).toBeTruthy();
    });

    expect(spy).toHaveBeenCalledWith(
      'core',
      'https://developers.sap.com/kg/Concept',
      15,
      expect.any(AbortSignal)
    );
    expect(screen.getByTestId('sample-source-pill').textContent).toContain('HANA Cloud KGE');
    expect(screen.getByText('SAP Cloud Platform')).toBeTruthy();
    // Admin governance badge rendered ONLY for item with governanceBadge
    expect(screen.getByTestId('governance-badge-sap-btp')).toBeTruthy();
    expect(screen.queryByTestId('governance-badge-cap')).toBeNull();

    // Run on-demand SHACL conformance check — 1 verified + 1 partially checked (not misleadingly "2 / 2 verified")
    fireEvent.click(screen.getByTestId('run-shacl-conformance-btn'));
    expect(screen.getByTestId('shacl-conformance-summary').textContent).toContain(
      '1 verified, 1 partially checked'
    );
    expect(screen.getByTestId('conformance-tag-sap-btp').textContent).toContain(
      'Verified Conforming'
    );
    expect(screen.getByTestId('conformance-tag-cap').textContent).toContain('Partial');
  });

  it('displays Not Verifiable banner (never green N/N conformant) when all constraints are unprojected', async () => {
    const customTtl = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .

kg:OnlyCustom
  a owl:Class, sh:NodeShape ;
  sh:property [ a sh:PropertyShape ; sh:path kg:secretMetric ; sh:minCount 1 ] .
`;
    const parsed = parseTurtleToModel(customTtl);
    useOntologyStore.setState({
      quadStore: parsed.store,
      turtleSource: customTtl,
      prefixes: parsed.prefixes,
      activeSlug: 'core',
      classes: extractClasses(parsed.store, parsed.prefixes),
    });

    vi.spyOn(api, 'fetchPreviewClassInstances').mockResolvedValue({
      classIri: 'https://developers.sap.com/kg/OnlyCustom',
      source: 'cds-fallback',
      totalReturned: 1,
      items: [
        {
          iri: 'https://developers.sap.com/kg/only-custom/item-1',
          slug: 'item-1',
          label: 'Item 1',
          altLabels: [],
          governanceBadge: null,
        },
      ],
    });

    render(
      <SampleInstancesDrawer
        open={true}
        classIri="https://developers.sap.com/kg/OnlyCustom"
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('sample-instance-item-1')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('run-shacl-conformance-btn'));
    const summaryText = screen.getByTestId('shacl-conformance-summary').textContent || '';
    expect(summaryText).toContain('Not verifiable from preview payload');
    expect(summaryText).not.toContain('verified conformant');
    expect(screen.getByTestId('conformance-tag-item-1').textContent).toBe(
      'Not Verifiable in Preview'
    );
  });

  it('renders CDS Local Fallback pill, error state with retry, and empty state cleanly', async () => {
    const spy = vi
      .spyOn(api, 'fetchPreviewClassInstances')
      .mockRejectedValueOnce(new Error('KGE timeout'))
      .mockResolvedValueOnce({
        classIri: 'https://developers.sap.com/kg/Concept',
        source: 'cds-fallback',
        totalReturned: 0,
        items: [],
      });

    render(
      <SampleInstancesDrawer
        open={true}
        classIri="https://developers.sap.com/kg/Concept"
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('sample-instances-error')).toBeTruthy();
    });
    expect(screen.getByText(/KGE timeout/)).toBeTruthy();

    fireEvent.click(screen.getByText('Retry'));
    await waitFor(() => {
      expect(screen.getByTestId('sample-instances-empty')).toBeTruthy();
    });
    expect(screen.getByTestId('sample-source-pill').textContent).toContain('CDS Local Fallback');
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
