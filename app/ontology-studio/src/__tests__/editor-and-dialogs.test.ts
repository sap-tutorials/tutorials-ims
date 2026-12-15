import { describe, it, expect } from 'vitest';
import { computeMinimalLineEdit, applyLineRangeEdit } from '../lib/line-diff';
import { findSubjectLine } from '../editor/turtle-language';
import { buildTurtleCompletions } from '../editor/turtle-completions';
import { validatePrefixRows } from '../components/PrefixManagerDialog';
import { detectFormatFromFilename } from '../components/StudioShellBar';
import { ontologyValidationClient } from '../lib/validation-client';
import { DEFAULT_PREFIXES } from '@tutorials/ontology/constants.js';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
} from '@tutorials/ontology/rdf-model.js';

describe('Line diff utility (loop-free Monaco executeEdits)', () => {
  it('returns null when texts are identical', () => {
    expect(computeMinimalLineEdit('a\nb\nc', 'a\nb\nc')).toBeNull();
  });

  it('computes minimal single-line replacement preserving surrounding lines', () => {
    const prev = '@prefix kg: <https://developers.sap.com/kg/> .\nkg:A a owl:Class .\nkg:B a owl:Class .';
    const next = '@prefix kg: <https://developers.sap.com/kg/> .\nkg:A a owl:Class ; rdfs:label "A" .\nkg:B a owl:Class .';
    const edit = computeMinimalLineEdit(prev, next);
    expect(edit).not.toBeNull();
    expect(edit?.startLineNumber).toBe(2);
    expect(edit?.endLineNumber).toBe(2);
    expect(applyLineRangeEdit(prev, edit)).toBe(next);
  });

  it('handles pure insertion and pure deletion round-trips cleanly', () => {
    const base = 'line1\nline2\nline3';
    const inserted = 'line1\nline2\naddedA\naddedB\nline3';
    expect(applyLineRangeEdit(base, computeMinimalLineEdit(base, inserted))).toBe(inserted);

    const deleted = 'line1\nline3';
    expect(applyLineRangeEdit(base, computeMinimalLineEdit(base, deleted))).toBe(deleted);
  });
});

describe('Turtle language helpers & live IRI/prefix autocomplete', () => {
  const sample = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

kg:Concept
  a owl:Class ;
  rdfs:label "Concept" .

kg:partOfPortfolio
  a owl:ObjectProperty ;
  rdfs:label "part of portfolio" ;
  rdfs:domain kg:Concept ;
  rdfs:range kg:Concept .

kg:altLabel
  a owl:DatatypeProperty ;
  rdfs:label "altLabel" ;
  rdfs:domain kg:Concept ;
  rdfs:range xsd:string .
`;

  it('finds exact 1-based line numbers for CURIE subject blocks', () => {
    expect(findSubjectLine(sample, 'kg:Concept')).toBe(6);
    expect(findSubjectLine(sample, 'kg:partOfPortfolio')).toBe(10);
    expect(findSubjectLine(sample, 'kg:Missing')).toBe(1);
  });

  it('builds live completions from prefixes, parsed classes, properties, and OWL/SHACL vocabulary', () => {
    const parsed = parseTurtleToModel(sample);
    const items = buildTurtleCompletions(
      {
        prefixes: parsed.prefixes,
        classes: extractClasses(parsed.store, parsed.prefixes),
        objectProperties: extractObjectProperties(parsed.store, parsed.prefixes),
        datatypeProperties: extractDatatypeProperties(parsed.store, parsed.prefixes),
      },
      'kg:'
    );

    const labels = items.map((i) => i.label);
    expect(labels).toContain('kg:');
    expect(labels).toContain('kg:Concept');
    expect(labels).toContain('kg:partOfPortfolio');
    expect(labels).toContain('kg:altLabel');

    const shaclItems = buildTurtleCompletions(
      {
        prefixes: { ...DEFAULT_PREFIXES },
        classes: [],
        objectProperties: [],
        datatypeProperties: [],
      },
      'sh:min'
    );
    expect(shaclItems.map((i) => i.label)).toContain('sh:minCount');
  });
});

describe('Prefix Manager validation & RDF format detection', () => {
  it('validates prefix rows using @tutorials/ontology validatePrefixesMap rules', () => {
    const ok = validatePrefixRows([
      { id: '1', prefix: 'kg', namespaceIri: 'https://developers.sap.com/kg/' },
      { id: '2', prefix: 'owl', namespaceIri: 'http://www.w3.org/2002/07/owl#' },
    ]);
    expect(ok.valid).toBe(true);
    expect(ok.prefixes).toEqual({
      kg: 'https://developers.sap.com/kg/',
      owl: 'http://www.w3.org/2002/07/owl#',
    });

    const dup = validatePrefixRows([
      { id: '1', prefix: 'kg', namespaceIri: 'https://developers.sap.com/kg/' },
      { id: '2', prefix: 'kg', namespaceIri: 'https://other.sap.com/' },
    ]);
    expect(dup.valid).toBe(false);
    expect(dup.error).toMatch(/Duplicate prefix/i);

    const badIri = validatePrefixRows([
      { id: '1', prefix: 'kg', namespaceIri: 'not a valid iri' },
    ]);
    expect(badIri.valid).toBe(false);
    expect(badIri.error).toMatch(/Invalid namespace IRI/i);

    const badKey = validatePrefixRows([
      { id: '1', prefix: '9bad', namespaceIri: 'https://developers.sap.com/kg/' },
    ]);
    expect(badKey.valid).toBe(false);
  });

  it('detects RDF formats from filenames accurately', () => {
    expect(detectFormatFromFilename('core.ttl')).toBe('ttl');
    expect(detectFormatFromFilename('core.owl')).toBe('owl');
    expect(detectFormatFromFilename('core.rdf')).toBe('owl');
    expect(detectFormatFromFilename('core.jsonld')).toBe('jsonld');
    expect(detectFormatFromFilename('core.nt')).toBe('nt');
  });

  it('runs OWL/SHACL validation through ontologyValidationClient', async () => {
    const cyclic = `
@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

kg:A a owl:Class ; rdfs:label "A" ; rdfs:subClassOf kg:B .
kg:B a owl:Class ; rdfs:label "B" ; rdfs:subClassOf kg:A .
`;
    const res = await ontologyValidationClient.validate(cyclic);
    expect(res.parseError).toBeNull();
    expect(res.diagnostics.valid).toBe(false);
    expect(res.diagnostics.errors.some((e) => e.code === 'OWL_SUBCLASS_CYCLE')).toBe(true);
  });
});
