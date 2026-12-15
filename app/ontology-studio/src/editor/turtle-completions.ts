import type * as Monaco from 'monaco-editor';
import type {
  OntologyClassInfo,
  ObjectPropertyInfo,
  DatatypePropertyInfo,
} from '@tutorials/ontology/rdf-model.js';
import { TURTLE_LANGUAGE_ID } from './turtle-language';

export interface CompletionContextData {
  prefixes: Record<string, string>;
  classes: OntologyClassInfo[];
  objectProperties: ObjectPropertyInfo[];
  datatypeProperties: DatatypePropertyInfo[];
}

export interface TurtleCompletionSpec {
  label: string;
  insertText: string;
  detail: string;
  documentation?: string;
  category: 'prefix' | 'class' | 'objectProperty' | 'datatypeProperty' | 'vocab' | 'snippet';
}

const STANDARD_VOCAB_TERMS: Array<{ curie: string; detail: string; doc: string }> = [
  { curie: 'owl:Ontology', detail: 'OWL Ontology header', doc: 'Declares an OWL ontology resource.' },
  { curie: 'owl:Class', detail: 'OWL Class', doc: 'Declares a named OWL class.' },
  { curie: 'owl:ObjectProperty', detail: 'OWL Object Property', doc: 'Links individuals of a domain class to individuals of a range class.' },
  { curie: 'owl:DatatypeProperty', detail: 'OWL Datatype Property', doc: 'Links individuals to XSD/RDF literal values.' },
  { curie: 'owl:SymmetricProperty', detail: 'OWL Symmetric Property', doc: 'If (x p y) then (y p x).' },
  { curie: 'owl:TransitiveProperty', detail: 'OWL Transitive Property', doc: 'If (x p y) and (y p z) then (x p z).' },
  { curie: 'owl:FunctionalProperty', detail: 'OWL Functional Property', doc: 'At most one value per subject.' },
  { curie: 'owl:inverseOf', detail: 'OWL Inverse Property', doc: 'Declares the inverse object property.' },
  { curie: 'owl:equivalentClass', detail: 'OWL Equivalent Class', doc: 'Declares two classes share identical extensions.' },
  { curie: 'owl:disjointWith', detail: 'OWL Disjoint With', doc: 'Declares two classes share no individuals.' },
  { curie: 'owl:versionInfo', detail: 'OWL Version Info', doc: 'Version annotation literal.' },
  { curie: 'rdfs:subClassOf', detail: 'RDFS Superclass', doc: 'Declares class inheritance hierarchy.' },
  { curie: 'rdfs:subPropertyOf', detail: 'RDFS Superproperty', doc: 'Declares property specialization hierarchy.' },
  { curie: 'rdfs:domain', detail: 'RDFS Domain', doc: 'Subject class of a property.' },
  { curie: 'rdfs:range', detail: 'RDFS Range', doc: 'Object class or XSD datatype of a property.' },
  { curie: 'rdfs:label', detail: 'RDFS Label', doc: 'Human-readable display name.' },
  { curie: 'rdfs:comment', detail: 'RDFS Comment', doc: 'Human-readable description.' },
  { curie: 'sh:NodeShape', detail: 'SHACL NodeShape', doc: 'Validates instances of a target class.' },
  { curie: 'sh:PropertyShape', detail: 'SHACL PropertyShape', doc: 'Constraints on a single property path.' },
  { curie: 'sh:targetClass', detail: 'SHACL Target Class', doc: 'Class targeted by a NodeShape.' },
  { curie: 'sh:property', detail: 'SHACL Property Link', doc: 'Attaches a PropertyShape to a NodeShape.' },
  { curie: 'sh:path', detail: 'SHACL Path', doc: 'Predicate IRI constrained by this PropertyShape.' },
  { curie: 'sh:datatype', detail: 'SHACL Datatype', doc: 'Required XSD datatype for literal values.' },
  { curie: 'sh:class', detail: 'SHACL Class', doc: 'Required target class for object values.' },
  { curie: 'sh:minCount', detail: 'SHACL Min Cardinality', doc: 'Minimum occurrences (integer >= 0).' },
  { curie: 'sh:maxCount', detail: 'SHACL Max Cardinality', doc: 'Maximum occurrences (integer >= minCount).' },
  { curie: 'sh:pattern', detail: 'SHACL Regex Pattern', doc: 'Regular expression constraint on string values.' },
  { curie: 'sh:in', detail: 'SHACL Enumeration', doc: 'RDF list of permitted literal values.' },
  { curie: 'sh:order', detail: 'SHACL Display Order', doc: 'Numeric sort order for UI cards.' },
  { curie: 'sh:name', detail: 'SHACL Property Name', doc: 'Display label for a PropertyShape.' },
  { curie: 'sh:description', detail: 'SHACL Description', doc: 'Help text for a PropertyShape.' },
  { curie: 'skos:Concept', detail: 'SKOS Concept', doc: 'SKOS taxonomy concept class.' },
  { curie: 'skos:altLabel', detail: 'SKOS Alternative Label', doc: 'Alternative lexical label / synonym.' },
  { curie: 'xsd:string', detail: 'XSD String', doc: 'Character string literal.' },
  { curie: 'xsd:boolean', detail: 'XSD Boolean', doc: 'Boolean literal (true/false).' },
  { curie: 'xsd:integer', detail: 'XSD Integer', doc: 'Arbitrary-precision integer.' },
  { curie: 'xsd:decimal', detail: 'XSD Decimal', doc: 'Decimal numeric literal.' },
  { curie: 'xsd:date', detail: 'XSD Date', doc: 'ISO-8601 calendar date.' },
  { curie: 'xsd:dateTime', detail: 'XSD DateTime', doc: 'ISO-8601 timestamp.' },
  { curie: 'xsd:anyURI', detail: 'XSD URI', doc: 'RFC 3987 IRI/URI string.' },
];

/**
 * Pure builder for Turtle completion items — directly unit-testable without a
 * real Monaco DOM instance.
 */
export function buildTurtleCompletions(
  ctx: CompletionContextData,
  typedToken = ''
): TurtleCompletionSpec[] {
  const items: TurtleCompletionSpec[] = [];
  const seen = new Set<string>();
  const prefixFilter = typedToken.toLowerCase();

  const pushUnique = (item: TurtleCompletionSpec) => {
    if (seen.has(item.label)) return;
    if (prefixFilter && !item.label.toLowerCase().includes(prefixFilter)) return;
    seen.add(item.label);
    items.push(item);
  };

  // 1. Declared @prefix namespaces
  for (const [prefix, ns] of Object.entries(ctx.prefixes || {})) {
    pushUnique({
      label: `${prefix}:`,
      insertText: `${prefix}:`,
      detail: `Prefix → <${ns}>`,
      documentation: `Namespace URI: ${ns}`,
      category: 'prefix',
    });
  }

  // 2. Live classes from quadStore
  for (const cls of ctx.classes) {
    pushUnique({
      label: cls.curie,
      insertText: cls.curie,
      detail: `owl:Class — ${cls.label}`,
      documentation: cls.comment || cls.iri,
      category: 'class',
    });
  }

  // 3. Live object properties from quadStore
  for (const prop of ctx.objectProperties) {
    pushUnique({
      label: prop.curie,
      insertText: prop.curie,
      detail: `owl:ObjectProperty — ${prop.label}`,
      documentation: prop.comment || prop.iri,
      category: 'objectProperty',
    });
  }

  // 4. Live datatype properties from quadStore
  for (const prop of ctx.datatypeProperties) {
    pushUnique({
      label: prop.curie,
      insertText: prop.curie,
      detail: `owl:DatatypeProperty — ${prop.label}`,
      documentation: prop.comment || prop.iri,
      category: 'datatypeProperty',
    });
  }

  // 5. Standard OWL / RDFS / SHACL / SKOS / XSD terms
  for (const term of STANDARD_VOCAB_TERMS) {
    pushUnique({
      label: term.curie,
      insertText: term.curie,
      detail: term.detail,
      documentation: term.doc,
      category: 'vocab',
    });
  }

  // 6. Authoring snippets
  const snippets: TurtleCompletionSpec[] = [
    {
      label: '@prefix',
      insertText: '@prefix ${1:ns}: <${2:https://developers.sap.com/kg/}> .',
      detail: 'Declare Turtle namespace prefix',
      category: 'snippet',
    },
    {
      label: 'owl:Class block',
      insertText:
        '${1:kg:NewClass}\n  a owl:Class, sh:NodeShape ;\n  rdfs:label "${2:New Class}" ;\n  rdfs:comment "${3:Description}" ;\n  rdfs:subClassOf ${4:kg:LearningResource} .',
      detail: 'Snippet: OWL Class + SHACL NodeShape',
      category: 'snippet',
    },
    {
      label: 'sh:PropertyShape block',
      insertText:
        '[ a sh:PropertyShape ; sh:path ${1:kg:slug} ; sh:name "${2:Slug}" ; sh:datatype ${3:xsd:string} ; sh:minCount ${4:0} ; sh:maxCount ${5:1} ; sh:order ${6:1} ]',
      detail: 'Snippet: Inline SHACL PropertyShape',
      category: 'snippet',
    },
  ];
  for (const s of snippets) pushUnique(s);

  return items;
}

export function registerTurtleCompletionProvider(
  monaco: typeof Monaco,
  getContext: () => CompletionContextData
): Monaco.IDisposable {
  const kindMap: Record<TurtleCompletionSpec['category'], Monaco.languages.CompletionItemKind> = {
    prefix: monaco.languages.CompletionItemKind.Module,
    class: monaco.languages.CompletionItemKind.Class,
    objectProperty: monaco.languages.CompletionItemKind.Reference,
    datatypeProperty: monaco.languages.CompletionItemKind.Property,
    vocab: monaco.languages.CompletionItemKind.Keyword,
    snippet: monaco.languages.CompletionItemKind.Snippet,
  };

  return monaco.languages.registerCompletionItemProvider(TURTLE_LANGUAGE_ID, {
    triggerCharacters: [':', '@', '<'],
    provideCompletionItems(model, position) {
      const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const tokenMatch = /([@A-Za-z0-9_.:-]*)$/.exec(linePrefix);
      const typed = tokenMatch ? tokenMatch[1] : '';
      const startColumn = position.column - typed.length;

      const range: Monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn,
        endColumn: position.column,
      };

      const specs = buildTurtleCompletions(getContext(), typed);
      return {
        suggestions: specs.map((spec) => ({
          label: spec.label,
          kind: kindMap[spec.category],
          detail: spec.detail,
          documentation: spec.documentation,
          insertText: spec.insertText,
          insertTextRules:
            spec.category === 'snippet'
              ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
              : undefined,
          range,
        })),
      };
    },
  });
}
