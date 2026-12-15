import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import HanaMappingDrawer from '../components/drawers/HanaMappingDrawer';
import { useOntologyStore } from '../store/useOntologyStore';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
} from '@tutorials/ontology/rdf-model.js';
import * as api from '../api/ontology-api';

const MAPPING_TURTLE = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

kg:Concept a owl:Class ; rdfs:label "Concept" .
kg:Tutorial a owl:Class ; rdfs:label "Tutorial" .
kg:relatedTo a owl:ObjectProperty ; rdfs:label "related to" ; rdfs:domain kg:Concept ; rdfs:range kg:Concept .
kg:altLabel a owl:DatatypeProperty ; rdfs:label "alt label" ; rdfs:domain kg:Concept .
`;

const SEED_MAPPINGS: api.OntologyTableMappingDto[] = [
  {
    ID: 'map-concepts',
    subjectClassIri: 'https://developers.sap.com/kg/Concept',
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.Concepts',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTS',
    keyColumn: 'SLUG',
    valueColumn: 'NAME',
    uriTemplate: 'https://developers.sap.com/kg/concept/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section1',
    notes: 'ACTIVE concepts only.',
  },
  {
    ID: 'map-aliases',
    subjectClassIri: 'https://developers.sap.com/kg/Concept',
    predicateIri: 'https://developers.sap.com/kg/altLabel',
    mappingKind: 'LEFT_JOIN_ENRICHMENT',
    cdsEntityName: 'com.sap.developers.ims.ConceptAliases',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTALIASES',
    keyColumn: 'CONCEPT_ID',
    valueColumn: 'ALIAS',
    uriTemplate: '',
    projectionModule: 'packages/kg/kg-projection.js#Section17',
    notes: 'Synonyms & historical names (#3480).',
  },
  {
    ID: 'map-naming',
    subjectClassIri: 'https://developers.sap.com/kg/Concept',
    predicateIri: 'https://developers.sap.com/kg/namingRequestId',
    mappingKind: 'LEFT_JOIN_ENRICHMENT',
    cdsEntityName: 'com.sap.developers.ims.NamingEntries',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES',
    keyColumn: 'CONCEPT_ID',
    valueColumn: 'REQUESTID',
    uriTemplate: '',
    projectionModule: 'packages/kg/kg-projection.js#Section17',
    notes: 'Public-safe SAP Naming Center metadata (#3480).',
  },
  {
    ID: 'map-tutorials',
    subjectClassIri: 'https://developers.sap.com/kg/Tutorial',
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.Tutorials',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_TUTORIALS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/tutorial/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section2',
    notes: 'LISTED tutorials only.',
  },
];

function seedMappingStore(mode: 'public' | 'sandbox' | 'admin' = 'public') {
  const parsed = parseTurtleToModel(MAPPING_TURTLE);
  useOntologyStore.setState({
    quadStore: parsed.store,
    turtleSource: MAPPING_TURTLE,
    prefixes: parsed.prefixes,
    activeSlug: 'core',
    mode,
    session: {
      authenticated: mode === 'admin',
      canEditOntology: mode === 'admin',
      userId: mode === 'admin' ? 'admin@sap.com' : null,
    },
    classes: extractClasses(parsed.store, parsed.prefixes),
    objectProperties: extractObjectProperties(parsed.store, parsed.prefixes),
    datatypeProperties: extractDatatypeProperties(parsed.store, parsed.prefixes),
    tableMappings: [...SEED_MAPPINGS],
  });
}

describe('HanaMappingDrawer Component (#3473 PR 4)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useOntologyStore.getState().resetForTests();
  });

  it('displays #3480 multi-table enrichment lineage for kg:Concept and toggles to All Workspace Mappings', () => {
    seedMappingStore('public');
    render(
      <HanaMappingDrawer
        open={true}
        classIri="https://developers.sap.com/kg/Concept"
        onClose={vi.fn()}
      />
    );

    // Filtered to kg:Concept (3 tables: Concepts + ConceptAliases + NamingEntries)
    expect(screen.getByTestId('mapping-group-kg:Concept')).toBeTruthy();
    expect(screen.getByTestId('mapping-row-map-concepts')).toBeTruthy();
    expect(screen.getByTestId('mapping-row-map-aliases')).toBeTruthy();
    expect(screen.getByTestId('mapping-row-map-naming')).toBeTruthy();
    expect(screen.queryByTestId('mapping-row-map-tutorials')).toBeNull();
    expect(screen.getByText('Multi-Table Enrichment Lineage')).toBeTruthy();

    // Public viewer has no Admin Add/Edit/Delete buttons
    expect(screen.queryByTestId('add-hana-mapping-btn')).toBeNull();
    expect(screen.queryByTestId('edit-mapping-map-concepts')).toBeNull();

    // Switch to All Mappings
    fireEvent.click(screen.getByTestId('mapping-scope-all'));
    expect(screen.getByTestId('mapping-row-map-tutorials')).toBeTruthy();
  });

  it('allows Admin to introspect non-PII CDS targets, create a mapping, and delete a mapping', async () => {
    seedMappingStore('admin');

    const introspectSpy = vi.spyOn(api, 'fetchIntrospectHanaMappingTargets').mockResolvedValue([
      {
        cdsEntityName: 'com.sap.developers.ims.ConceptEdges',
        hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTEDGES',
        columns: [
          { name: 'ID', type: 'cds.UUID', isKey: true },
          { name: 'source_ID', type: 'cds.String', isKey: false },
          { name: 'target_ID', type: 'cds.String', isKey: false },
        ],
      },
    ]);

    const upsertSpy = vi.spyOn(api, 'upsertTableMappingApi').mockResolvedValue({
      ID: 'map-new-edge',
      subjectClassIri: 'https://developers.sap.com/kg/Concept',
      predicateIri: null,
      mappingKind: 'PRIMARY_TABLE',
      cdsEntityName: 'com.sap.developers.ims.ConceptEdges',
      hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTEDGES',
      keyColumn: 'ID',
      valueColumn: 'SOURCE_ID',
      uriTemplate: '',
      projectionModule: 'packages/kg/kg-projection.js#Section5',
      notes: 'ConceptEdges link table',
    });

    const deleteSpy = vi
      .spyOn(api, 'deleteTableMappingApi')
      .mockResolvedValue({ deleted: true });

    render(
      <HanaMappingDrawer
        open={true}
        classIri="https://developers.sap.com/kg/Concept"
        onClose={vi.fn()}
      />
    );

    // Open Add Mapping editor — triggers introspectHanaMappingTargets on demand
    fireEvent.click(screen.getByTestId('add-hana-mapping-btn'));
    expect(screen.getByTestId('hana-mapping-editor')).toBeTruthy();
    await waitFor(() => {
      expect(introspectSpy).toHaveBeenCalledTimes(1);
    });

    // Select introspected CDS entity (auto-fills HANA table & suggested columns)
    const entitySelect = screen.getByTestId('mapping-cds-entity-select');
    const optEl = document.createElement('ui5-option');
    optEl.dataset.entity = 'com.sap.developers.ims.ConceptEdges';
    fireEvent(
      entitySelect,
      new CustomEvent('change', { detail: { selectedOption: optEl } })
    );

    const hanaInput = screen.getByLabelText('HANA table name') as HTMLElement & { value: string };
    expect(hanaInput.value).toBe('COM_SAP_DEVELOPERS_IMS_CONCEPTEDGES');

    // Submit create mapping
    fireEvent.click(screen.getByTestId('save-hana-mapping-btn'));

    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'core',
          subjectClassIri: 'https://developers.sap.com/kg/Concept',
          cdsEntityName: 'com.sap.developers.ims.ConceptEdges',
          hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTEDGES',
        })
      );
    });

    expect(
      useOntologyStore.getState().tableMappings.some((m) => m.ID === 'map-new-edge')
    ).toBe(true);

    // Delete mapping with inline confirm
    fireEvent.click(screen.getByTestId('delete-mapping-map-new-edge'));
    fireEvent.click(screen.getByTestId('confirm-delete-mapping-map-new-edge'));

    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith('map-new-edge');
    });
    expect(
      useOntologyStore.getState().tableMappings.some((m) => m.ID === 'map-new-edge')
    ).toBe(false);
  });

  it('surfaces Negative notice and inline error if Admin upsertTableMapping fails', async () => {
    seedMappingStore('admin');
    vi.spyOn(api, 'fetchIntrospectHanaMappingTargets').mockResolvedValue([
      {
        cdsEntityName: 'com.sap.developers.ims.Concepts',
        hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTS',
        columns: [{ name: 'slug', type: 'cds.String', isKey: false }],
      },
    ]);
    vi.spyOn(api, 'upsertTableMappingApi').mockRejectedValue(
      new Error('Entity rejected by allowlist')
    );

    render(
      <HanaMappingDrawer
        open={true}
        classIri="https://developers.sap.com/kg/Concept"
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId('edit-mapping-map-concepts'));
    fireEvent.click(screen.getByTestId('save-hana-mapping-btn'));

    await waitFor(() => {
      expect(useOntologyStore.getState().notice?.design).toBe('Negative');
    });
    expect(screen.getByText(/Entity rejected by allowlist/)).toBeTruthy();
  });
});
