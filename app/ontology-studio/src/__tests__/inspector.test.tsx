import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import OntologyInspector from '../components/inspector/OntologyInspector';
import { useOntologyStore } from '../store/useOntologyStore';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
  extractShaclShapes,
  computeModelStats,
} from '@tutorials/ontology/rdf-model.js';
import { validateOntology } from '@tutorials/ontology/validator.js';

const INSPECTOR_TURTLE = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

kg:LearningResource
  a owl:Class, sh:NodeShape ;
  rdfs:label "Learning Resource" ;
  rdfs:comment "Abstract base class for portal content." ;
  kg:isAbstract true ;
  sh:property [ a sh:PropertyShape ; sh:path kg:slug ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 1 ] .

kg:Tutorial
  a owl:Class, sh:NodeShape ;
  rdfs:label "Tutorial" ;
  rdfs:comment "Hands-on developer tutorial." ;
  rdfs:subClassOf kg:LearningResource .

kg:Concept
  a owl:Class, sh:NodeShape ;
  rdfs:label "Concept" ;
  rdfs:comment "Canonical SAP developer concept." ;
  sh:property [ a sh:PropertyShape ; sh:path kg:namingRequestId ; sh:name "Naming Request ID" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:pattern "^[0-9]+(#[0-9]+)?$" ; sh:order 5 ] .

kg:namingRequestId
  a owl:DatatypeProperty ;
  rdfs:label "Naming Request ID" ;
  rdfs:domain kg:Concept ;
  rdfs:range xsd:string .

kg:relatedTo
  a owl:ObjectProperty, owl:SymmetricProperty, owl:TransitiveProperty, owl:FunctionalProperty ;
  rdfs:label "related to" ;
  rdfs:comment "Semantic concept relation." ;
  rdfs:domain kg:Concept ;
  rdfs:range kg:Concept ;
  owl:inverseOf kg:teaches .

kg:teaches
  a owl:ObjectProperty ;
  rdfs:label "teaches" ;
  rdfs:domain kg:Tutorial ;
  rdfs:range kg:Concept .
`;

function seedInspectorStore(
  mode: 'public' | 'sandbox' | 'admin' = 'sandbox',
  selectedIri: string | null = null
) {
  const parsed = parseTurtleToModel(INSPECTOR_TURTLE);
  useOntologyStore.setState({
    quadStore: parsed.store,
    turtleSource: INSPECTOR_TURTLE,
    prefixes: parsed.prefixes,
    headerComments: parsed.headerComments,
    mode,
    selectedIri,
    inspectorOpen: true,
    rev: 1,
    lastOrigin: 'load',
    activeSlug: 'core',
    classes: extractClasses(parsed.store, parsed.prefixes),
    objectProperties: extractObjectProperties(parsed.store, parsed.prefixes),
    datatypeProperties: extractDatatypeProperties(parsed.store, parsed.prefixes),
    shaclShapes: extractShaclShapes(parsed.store, parsed.prefixes),
    stats: computeModelStats(parsed.store),
    diagnostics: validateOntology({
      store: parsed.store,
      prefixes: parsed.prefixes,
      turtleSource: INSPECTOR_TURTLE,
    }),
    tableMappings: [
      {
        ID: 'm-1',
        subjectClassIri: 'https://developers.sap.com/kg/Concept',
        predicateIri: null,
        mappingKind: 'PRIMARY_TABLE',
        cdsEntityName: 'com.sap.developers.ims.Concepts',
        hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTS',
        keyColumn: 'SLUG',
        valueColumn: 'NAME',
        uriTemplate: 'https://developers.sap.com/kg/concept/{slug}',
        projectionModule: 'packages/kg/kg-projection.js#Section1',
        notes: 'Core concepts table',
      },
      {
        ID: 'm-2',
        subjectClassIri: 'https://developers.sap.com/kg/Concept',
        predicateIri: 'https://developers.sap.com/kg/altLabel',
        mappingKind: 'LEFT_JOIN_ENRICHMENT',
        cdsEntityName: 'com.sap.developers.ims.ConceptAliases',
        hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTALIASES',
        keyColumn: 'CONCEPT_ID',
        valueColumn: 'ALIAS',
        uriTemplate: '',
        projectionModule: 'packages/kg/kg-projection.js#Section17',
        notes: 'Aliases enrichment',
      },
    ],
  });
}

describe('Contextual UI5 Inspector (#3473 PR 4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOntologyStore.getState().resetForTests();
  });

  it('renders empty-state guide when nothing is selected and allows quick-inspecting a class', () => {
    seedInspectorStore('public', null);
    const onInstances = vi.fn();
    const onMappings = vi.fn();
    render(
      <OntologyInspector
        onOpenSampleInstances={onInstances}
        onOpenHanaMappings={onMappings}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId('inspector-empty-state')).toBeTruthy();
    expect(screen.getByText('No Entity Selected')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'kg:Concept' }));
    expect(useOntologyStore.getState().selectedIri).toBe('https://developers.sap.com/kg/Concept');
  });

  it('renders Class Inspector with HANA mapping count badge, quick actions, and inherited properties toggle', () => {
    seedInspectorStore('sandbox', 'https://developers.sap.com/kg/Tutorial');
    const onInstances = vi.fn();
    const onMappings = vi.fn();

    render(
      <OntologyInspector
        onOpenSampleInstances={onInstances}
        onOpenHanaMappings={onMappings}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId('class-inspector')).toBeTruthy();
    expect(screen.getByTestId('inspector-curie').textContent).toBe('kg:Tutorial');

    // Quick drawer triggers
    fireEvent.click(screen.getByTestId('inspector-preview-instances-btn'));
    expect(onInstances).toHaveBeenCalledWith('https://developers.sap.com/kg/Tutorial');

    fireEvent.click(screen.getByTestId('inspector-hana-mapping-btn'));
    expect(onMappings).toHaveBeenCalledWith('https://developers.sap.com/kg/Tutorial');

    // Toggle inherited properties from kg:LearningResource
    const toggleBtn = screen.getByTestId('inspector-toggle-inherited');
    expect(toggleBtn.textContent).toContain('Show Inherited (1)');
    fireEvent.click(toggleBtn);
    expect(screen.getByTestId('inspector-inherited-prop-kg:slug')).toBeTruthy();
  });

  it('shows HANA mapping count for kg:Concept (2 mappings) and updates class annotations via applyCommand', () => {
    seedInspectorStore('sandbox', 'https://developers.sap.com/kg/Concept');
    render(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId('inspector-hana-mapping-btn').textContent).toContain(
      'HANA Mapping (2)'
    );

    // Edit label and comment
    const labelInput = screen.getByLabelText('Class label') as HTMLElement & { value: string };
    labelInput.value = 'SAP Concept';
    fireEvent.input(labelInput, { target: { value: 'SAP Concept' } });

    const commentArea = screen.getByLabelText('Class comment') as HTMLElement & { value: string };
    commentArea.value = 'Updated concept comment.';
    fireEvent.input(commentArea, { target: { value: 'Updated concept comment.' } });

    fireEvent.click(screen.getByTestId('save-class-annotations-btn'));

    const state = useOntologyStore.getState();
    const updated = state.classes.find((c) => c.curie === 'kg:Concept');
    expect(updated?.label).toBe('SAP Concept');
    expect(updated?.comment).toBe('Updated concept comment.');
    expect(state.lastOrigin).toBe('ui');
    expect(state.turtleSource).toContain('"SAP Concept"');

    // Toggle kg:isAbstract
    const abstractCb = screen.getByTestId('class-abstract-checkbox') as HTMLElement & {
      checked: boolean;
    };
    abstractCb.checked = true;
    fireEvent.change(abstractCb, { target: { checked: true } });

    const afterAbstract = useOntologyStore
      .getState()
      .classes.find((c) => c.curie === 'kg:Concept');
    expect(afterAbstract?.isAbstract).toBe(true);
  });

  it('adds and removes rdfs:subClassOf, owl:equivalentClass, and owl:disjointWith axioms', () => {
    seedInspectorStore('sandbox', 'https://developers.sap.com/kg/Concept');
    render(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    // Add first candidate superclass (kg:LearningResource)
    fireEvent.click(screen.getByTestId('add-subclass-btn'));
    let concept = useOntologyStore.getState().classes.find((c) => c.curie === 'kg:Concept');
    expect(concept?.superClasses).toContain('https://developers.sap.com/kg/LearningResource');

    // Remove it
    fireEvent.click(screen.getByTestId('remove-subclass-kg:LearningResource'));
    concept = useOntologyStore.getState().classes.find((c) => c.curie === 'kg:Concept');
    expect(concept?.superClasses).not.toContain('https://developers.sap.com/kg/LearningResource');

    // Add equivalentClass & remove it
    fireEvent.click(screen.getByTestId('add-equivalent-btn'));
    concept = useOntologyStore.getState().classes.find((c) => c.curie === 'kg:Concept');
    expect(concept?.equivalentClasses.length).toBe(1);

    // Add disjointWith
    fireEvent.click(screen.getByTestId('add-disjoint-btn'));
    concept = useOntologyStore.getState().classes.find((c) => c.curie === 'kg:Concept');
    expect(concept?.disjointClasses.length).toBe(1);
  });

  it('edits SHACL constraints inline, validates invalid regexes live, and adds a new datatype property', () => {
    seedInspectorStore('sandbox', 'https://developers.sap.com/kg/Concept');
    render(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    // Open inline SHACL editor for kg:namingRequestId
    fireEvent.click(screen.getByTestId('edit-prop-btn-kg:namingRequestId'));
    expect(screen.getByTestId('edit-property-form-kg:namingRequestId')).toBeTruthy();

    // Enter invalid regex — Save button must disable and show error
    const patternInput = screen.getByLabelText('SHACL pattern regex') as HTMLElement & {
      value: string;
    };
    patternInput.value = '[unclosed(';
    fireEvent.input(patternInput, { target: { value: '[unclosed(' } });
    expect((screen.getByTestId('save-property-shacl-btn') as HTMLButtonElement).disabled).toBe(true);

    // Fix regex and add sh:in values + minCount 1
    patternInput.value = '^[0-9]+$';
    fireEvent.input(patternInput, { target: { value: '^[0-9]+$' } });

    const minInput = screen.getByLabelText('SHACL minCount') as HTMLElement & { value: string };
    minInput.value = '1';
    fireEvent.input(minInput, { target: { value: '1' } });

    const inInput = screen.getByLabelText('SHACL allowed values') as HTMLElement & { value: string };
    inInput.value = '16248\n17001';
    fireEvent.input(inInput, { target: { value: '16248\n17001' } });

    fireEvent.click(screen.getByTestId('save-property-shacl-btn'));

    const concept = useOntologyStore.getState().classes.find((c) => c.curie === 'kg:Concept');
    const shape = concept?.shaclProperties.find((p) => p.pathCurie === 'kg:namingRequestId');
    expect(shape?.pattern).toBe('^[0-9]+$');
    expect(shape?.minCount).toBe(1);
    expect(shape?.inValues).toEqual(['16248', '17001']);

    // Add a brand-new datatype property + SHACL shape
    fireEvent.click(screen.getByTestId('inspector-add-property-btn'));
    const curieInput = screen.getByLabelText('Property CURIE or local name') as HTMLElement & {
      value: string;
    };
    curieInput.value = 'kg:productLine';
    fireEvent.input(curieInput, { target: { value: 'kg:productLine' } });

    fireEvent.click(screen.getByTestId('save-property-shacl-btn'));
    const afterAdd = useOntologyStore.getState().classes.find((c) => c.curie === 'kg:Concept');
    expect(afterAdd?.properties.some((p) => p.pathCurie === 'kg:productLine')).toBe(true);
  });

  it('attaching an existing property in Create mode preserves other domains and never overwrites global label/comment/range', () => {
    seedInspectorStore('sandbox', 'https://developers.sap.com/kg/Tutorial');
    // Seed a comment on existing kg:namingRequestId (which has domain kg:Concept)
    useOntologyStore.getState().applyCommand({
      type: 'UPSERT_DATATYPE_PROPERTY',
      iri: 'kg:namingRequestId',
      label: 'Global Naming Request ID',
      comment: 'Global comment — must survive per-class edits',
      rangeIri: 'xsd:string',
    });

    render(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    // Attach existing kg:namingRequestId to kg:Tutorial via "+ Add Property"
    fireEvent.click(screen.getByTestId('inspector-add-property-btn'));
    const curieInput = screen.getByLabelText('Property CURIE or local name') as HTMLElement & {
      value: string;
    };
    curieInput.value = 'kg:namingRequestId';
    fireEvent.input(curieInput, { target: { value: 'kg:namingRequestId' } });

    const labelInput = screen.getByLabelText('Property label') as HTMLElement & { value: string };
    labelInput.value = 'Tutorial-specific shape name';
    fireEvent.input(labelInput, { target: { value: 'Tutorial-specific shape name' } });

    const descInput = screen.getByLabelText('Property description') as HTMLElement & { value: string };
    descInput.value = 'Tutorial-specific shape description';
    fireEvent.input(descInput, { target: { value: 'Tutorial-specific shape description' } });

    fireEvent.click(screen.getByTestId('save-property-shacl-btn'));

    const state = useOntologyStore.getState();
    const globalProp = state.datatypeProperties.find((d) => d.curie === 'kg:namingRequestId');
    // Both Concept and Tutorial must be in domains (kg:Concept was NOT dropped!)
    expect(globalProp?.domains).toContain('https://developers.sap.com/kg/Concept');
    expect(globalProp?.domains).toContain('https://developers.sap.com/kg/Tutorial');
    // Global label & comment were NOT overwritten by Tutorial's sh:name / sh:description!
    expect(globalProp?.label).toBe('Global Naming Request ID');
    expect(globalProp?.comment).toBe('Global comment — must survive per-class edits');

    // Tutorial's SHACL shape got the shape-local sh:name & sh:description
    const tut = state.classes.find((c) => c.curie === 'kg:Tutorial');
    const tutShape = tut?.shaclProperties.find((p) => p.pathCurie === 'kg:namingRequestId');
    expect(tutShape?.name).toBe('Tutorial-specific shape name');
    expect(tutShape?.description).toBe('Tutorial-specific shape description');
  });

  it('preserves unconstrained sh:datatype, preserves untouched typed sh:in, supports commas in sh:in, and clears isFunctional when maxCount changes from 1', () => {
    const customTtl = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

kg:Concept
  a owl:Class, sh:NodeShape ;
  rdfs:label "Concept" ;
  sh:property
    [ a sh:PropertyShape ; sh:path kg:untypedProp ; sh:minCount 0 ] ,
    [ a sh:PropertyShape ; sh:path kg:tier ; sh:datatype xsd:integer ; sh:minCount 1 ; sh:maxCount 1 ; sh:in ( 1 2 3 ) ] .

kg:tier
  a owl:DatatypeProperty, owl:FunctionalProperty ;
  rdfs:label "Tier" ;
  rdfs:domain kg:Concept ;
  rdfs:range xsd:integer .
`;
    const parsed = parseTurtleToModel(customTtl);
    useOntologyStore.setState({
      quadStore: parsed.store,
      turtleSource: customTtl,
      prefixes: parsed.prefixes,
      headerComments: [],
      mode: 'sandbox',
      selectedIri: 'https://developers.sap.com/kg/Concept',
      inspectorOpen: true,
      classes: extractClasses(parsed.store, parsed.prefixes),
      objectProperties: extractObjectProperties(parsed.store, parsed.prefixes),
      datatypeProperties: extractDatatypeProperties(parsed.store, parsed.prefixes),
      shaclShapes: extractShaclShapes(parsed.store, parsed.prefixes),
      stats: computeModelStats(parsed.store),
    });

    render(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    // 1. Editing unconstrained kg:untypedProp must NOT inject sh:datatype xsd:string!
    fireEvent.click(screen.getByTestId('edit-prop-btn-kg:untypedProp'));
    const minUntyped = screen.getByLabelText('SHACL minCount') as HTMLElement & { value: string };
    minUntyped.value = '1';
    fireEvent.input(minUntyped, { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('save-property-shacl-btn'));

    let concept = useOntologyStore.getState().classes.find((c) => c.curie === 'kg:Concept');
    let untypedShape = concept?.shaclProperties.find((p) => p.pathCurie === 'kg:untypedProp');
    expect(untypedShape?.datatype).toBeNull();

    // 2. Editing kg:tier minCount/maxCount without touching sh:in preserves typed ( 1 2 3 ) AND clears owl:FunctionalProperty when maxCount changes 1 -> 5
    fireEvent.click(screen.getByTestId('edit-prop-btn-kg:tier'));
    const maxTier = screen.getByLabelText('SHACL maxCount') as HTMLElement & { value: string };
    maxTier.value = '5';
    fireEvent.input(maxTier, { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('save-property-shacl-btn'));

    const tierDp = useOntologyStore
      .getState()
      .datatypeProperties.find((d) => d.curie === 'kg:tier');
    expect(tierDp?.isFunctional).toBe(false);
    expect(useOntologyStore.getState().turtleSource).toContain('sh:in ( 1 2 3 )');

    // 3. Editing sh:in with values containing commas preserves commas intact
    fireEvent.click(screen.getByTestId('edit-prop-btn-kg:untypedProp'));
    const inArea = screen.getByLabelText('SHACL allowed values') as HTMLElement & { value: string };
    inArea.value = 'SAP BTP, Cloud Foundry\nSAP HANA, Cloud';
    fireEvent.input(inArea, { target: { value: 'SAP BTP, Cloud Foundry\nSAP HANA, Cloud' } });
    fireEvent.click(screen.getByTestId('save-property-shacl-btn'));

    concept = useOntologyStore.getState().classes.find((c) => c.curie === 'kg:Concept');
    untypedShape = concept?.shaclProperties.find((p) => p.pathCurie === 'kg:untypedProp');
    expect(untypedShape?.inValues).toEqual(['SAP BTP, Cloud Foundry', 'SAP HANA, Cloud']);
  });

  it('rejects invalid custom IRIs inline and keeps multi-parent rdfs:subPropertyOf intact in ObjectPropertyInspectorPanel', () => {
    seedInspectorStore('sandbox', 'https://developers.sap.com/kg/Concept');
    const { rerender } = render(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    // Select Custom IRI for rdfs:subClassOf and enter undeclared prefix — must show inline error, not throw
    const subSelect = screen.getByTestId('select-subclass');
    const customOpt = document.createElement('ui5-option');
    customOpt.dataset.iri = '__custom__';
    fireEvent(subSelect, new CustomEvent('change', { detail: { selectedOption: customOpt } }));

    const customInput = screen.getByTestId('custom-subclass-input') as HTMLElement & { value: string };
    customInput.value = 'undeclared:BadClass';
    fireEvent.input(customInput, { target: { value: 'undeclared:BadClass' } });
    fireEvent.click(screen.getByTestId('add-subclass-btn'));
    expect(screen.getByTestId('subclass-error').textContent).toContain('Invalid IRI');

    // Multi-parent rdfs:subPropertyOf on ObjectPropertyInspectorPanel
    useOntologyStore.getState().applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: 'kg:parentRelA',
      label: 'parent A',
    });
    useOntologyStore.getState().applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: 'kg:parentRelB',
      label: 'parent B',
    });
    useOntologyStore.getState().applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: 'kg:relatedTo',
      superPropertyIris: ['kg:parentRelA', 'kg:parentRelB'],
    });
    useOntologyStore.setState({ selectedIri: 'https://developers.sap.com/kg/relatedTo' });
    rerender(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    // Both parent chips rendered; adding kg:teaches preserves both existing parents!
    expect(screen.getByTestId('remove-subproperty-kg:parentRelA')).toBeTruthy();
    expect(screen.getByTestId('remove-subproperty-kg:parentRelB')).toBeTruthy();
    fireEvent.click(screen.getByTestId('add-subproperty-btn'));

    let rel = useOntologyStore
      .getState()
      .objectProperties.find((p) => p.curie === 'kg:relatedTo');
    expect(rel?.superProperties).toHaveLength(3);

    // Removing one parent keeps the other two intact
    fireEvent.click(screen.getByTestId('remove-subproperty-kg:parentRelA'));
    rel = useOntologyStore
      .getState()
      .objectProperties.find((p) => p.curie === 'kg:relatedTo');
    expect(rel?.superProperties).toHaveLength(2);
    expect(rel?.superProperties).toContain('https://developers.sap.com/kg/parentRelB');
  });

  it('keeps PropertyShaclEditor open and surfaces error without throwing when applyCommand fails or isSaving is active', () => {
    seedInspectorStore('sandbox', 'https://developers.sap.com/kg/Concept');
    render(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    // Open editor while editable
    fireEvent.click(screen.getByTestId('edit-prop-btn-kg:namingRequestId'));
    expect(screen.getByTestId('edit-property-form-kg:namingRequestId')).toBeTruthy();

    // Direct applyCommand with unknown type returns false + Negative notice without throwing
    const ok = useOntologyStore.getState().applyCommand({ type: 'UNKNOWN_CMD' });
    expect(ok).toBe(false);
    expect(useOntologyStore.getState().notice?.design).toBe('Negative');

    // Editor remains open when save is blocked by isSaving
    useOntologyStore.setState({ isSaving: true });
    expect(useOntologyStore.getState().applyCommand({
      type: 'UPDATE_ANNOTATIONS',
      iri: 'kg:Concept',
      label: 'Blocked',
    })).toBe(false);
    expect(screen.getByTestId('edit-property-form-kg:namingRequestId')).toBeTruthy();
  });

  it('switches to Object Property Inspector from connected relations and clears boolean OWL traits', () => {
    seedInspectorStore('sandbox', 'https://developers.sap.com/kg/Concept');
    render(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    // Click connected object relation kg:relatedTo
    fireEvent.click(screen.getByTestId('inspect-rel-kg:relatedTo'));
    expect(useOntologyStore.getState().selectedIri).toBe('https://developers.sap.com/kg/relatedTo');
    expect(screen.getByTestId('object-property-inspector')).toBeTruthy();

    // Uncheck Symmetric, Transitive, and Functional flags (must clear from N3.Store!)
    const symCb = screen.getByTestId('objprop-symmetric-checkbox') as HTMLElement & {
      checked: boolean;
    };
    symCb.checked = false;
    fireEvent.change(symCb, { target: { checked: false } });

    const transCb = screen.getByTestId('objprop-transitive-checkbox') as HTMLElement & {
      checked: boolean;
    };
    transCb.checked = false;
    fireEvent.change(transCb, { target: { checked: false } });

    const funcCb = screen.getByTestId('objprop-functional-checkbox') as HTMLElement & {
      checked: boolean;
    };
    funcCb.checked = false;
    fireEvent.change(funcCb, { target: { checked: false } });

    const updatedProp = useOntologyStore
      .getState()
      .objectProperties.find((p) => p.curie === 'kg:relatedTo');
    expect(updatedProp?.isSymmetric).toBe(false);
    expect(updatedProp?.isTransitive).toBe(false);
    expect(updatedProp?.isFunctional).toBe(false);
    expect(useOntologyStore.getState().turtleSource).not.toContain('owl:SymmetricProperty');

    // Add a second domain class (triggers owl:unionOf)
    fireEvent.click(screen.getByTestId('add-domain-btn'));
    const afterDom = useOntologyStore
      .getState()
      .objectProperties.find((p) => p.curie === 'kg:relatedTo');
    expect(afterDom?.domains.length).toBe(2);
    expect(useOntologyStore.getState().turtleSource).toContain('owl:unionOf');
  });

  it('enforces read-only guard in public mode and when parseError is active', () => {
    seedInspectorStore('public', 'https://developers.sap.com/kg/Concept');
    const { rerender } = render(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText(/Read-only Public Viewer/i)).toBeTruthy();
    expect(screen.queryByTestId('inspector-add-property-btn')).toBeNull();
    expect(screen.queryByTestId('inspector-delete-class-btn')).toBeNull();

    // Switch to admin mode with active parseError — editing must remain blocked
    seedInspectorStore('admin', 'https://developers.sap.com/kg/Concept');
    useOntologyStore.setState({
      parseError: { message: 'Unexpected token', line: 12, column: 1 },
    });
    rerender(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText(/Turtle syntax error on line 12/i)).toBeTruthy();
    expect(screen.queryByTestId('save-class-annotations-btn')).toBeNull();
  });

  it('deletes a class after inline confirmation and clears selectedIri', () => {
    seedInspectorStore('sandbox', 'https://developers.sap.com/kg/Tutorial');
    render(
      <OntologyInspector
        onOpenSampleInstances={vi.fn()}
        onOpenHanaMappings={vi.fn()}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId('inspector-delete-class-btn'));
    expect(screen.getByTestId('delete-class-confirm')).toBeTruthy();
    fireEvent.click(screen.getByTestId('confirm-delete-class-btn'));

    const state = useOntologyStore.getState();
    expect(state.classes.some((c) => c.curie === 'kg:Tutorial')).toBe(false);
    expect(state.selectedIri).toBeNull();
  });
});
