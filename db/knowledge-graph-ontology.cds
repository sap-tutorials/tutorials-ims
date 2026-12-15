namespace com.sap.developers.ims;

using { cuid, managed } from '@sap/cds/common';

/**
 * SAP HANA Knowledge Graph — Ontology Viewer & Editor persistence model (#3473).
 *
 * Stores TBox workspaces, canonical Turtle revisions, diagram lens layouts,
 * and HANA CDS relational-to-KG mappings. Kept completely separate from the
 * ABox named graph (<https://developers.sap.com/kg/tutorials-v3>), which
 * packages/kg/kg-graph-rebuild.js clears nightly.
 *
 * All entities carry `@cds.autoexpose: false` so they are never accidentally
 * auto-exposed on public services; access goes strictly through the typed
 * KnowledgeGraphService ontology functions/actions.
 */
type OntologyMappingKind : String(30) enum {
  PRIMARY_TABLE;
  LEFT_JOIN_ENRICHMENT;
  JOIN_EDGE;
}

@cds.autoexpose: false
@assert.unique.slug: [slug]
@assert.unique.tboxGraphIri: [tboxGraphIri]
entity OntologyWorkspaces : cuid, managed {
  slug              : String(80)  @mandatory;             // 'core', 'staging-ktt', ...
  title             : String(160);
  description       : String(1000);
  ontologyIri       : String(500);                        // 'https://developers.sap.com/kg/ontology/core'
  tboxGraphIri      : String(500) @mandatory;             // 'https://developers.sap.com/kg/ontology/core'
  aboxGraphIri      : String(500);                        // 'https://developers.sap.com/kg/tutorials-v3'
  defaultPrefix     : String(40)  default 'kg';
  defaultNamespace  : String(500) default 'https://developers.sap.com/kg/';
  prefixesJson      : String(4000);                       // JSON object { prefix: namespaceIri }
  isSystemSeeded    : Boolean default false;              // true for 'core' (blocks accidental delete)
  isPublic          : Boolean default true;               // visible in anonymous Public Viewer
  currentRevision   : Integer default 1;
  classCount        : Integer default 0;
  propertyCount     : Integer default 0;
  tripleCount       : Integer default 0;
  validationErrors  : Integer default 0;

  revisions         : Composition of many OntologyRevisions     on revisions.workspace = $self;
  diagrams          : Composition of many OntologyDiagrams      on diagrams.workspace = $self;
  tableMappings     : Composition of many OntologyTableMappings on tableMappings.workspace = $self;
}

@cds.autoexpose: false
@assert.unique.workspaceRevision: [workspace, revisionNumber]
entity OntologyRevisions : cuid, managed {
  workspace         : Association to OntologyWorkspaces @assert.notNull;
  revisionNumber    : Integer @mandatory;
  turtleSource      : LargeString;                        // Canonical deterministic .ttl
  commitMessage     : String(500);
  contentHash       : String(64);                         // SHA-256 hex
  tripleCount       : Integer;
}

@cds.autoexpose: false
entity OntologyDiagrams : cuid, managed {
  workspace         : Association to OntologyWorkspaces @assert.notNull;
  lensKey           : String(60);                         // 'full' | 'core-learning' | 'external-corpora' | 'events' | 'naming-portfolio'
  name              : String(120);
  description       : String(500);
  sortOrder         : Integer default 10;
  isDefault         : Boolean default false;
  layoutAlgorithm   : String(30) default 'elk-layered';   // 'elk-layered' | 'd3-force' | 'manual'
  positionsJson     : LargeString;                        // JSON: { [iri]: { x, y, pinned, collapsed, showInherited } }
  viewportJson      : String(2000);                       // JSON: { x, y, zoom, visibleIris: string[] }
}

@cds.autoexpose: false
entity OntologyTableMappings : cuid, managed {
  workspace         : Association to OntologyWorkspaces @assert.notNull;
  subjectClassIri   : String(500);                        // 'https://developers.sap.com/kg/Concept'
  predicateIri      : String(500);                        // null = class root mapping; IRI = property/edge mapping
  mappingKind       : OntologyMappingKind default 'PRIMARY_TABLE';
  cdsEntityName     : String(200);                        // 'com.sap.developers.ims.Concepts'
  hanaTableName     : String(200);                        // 'COM_SAP_DEVELOPERS_IMS_CONCEPTS'
  keyColumn         : String(120);                        // 'SLUG'
  valueColumn       : String(200);                        // 'NAME' / join column expression
  uriTemplate       : String(500);                        // 'https://developers.sap.com/kg/concept/{slug}'
  projectionModule  : String(200);                        // 'packages/kg/kg-projection.js#Section17'
  notes             : String(500);                        // Public-safe explanation of filter/TTL/denylist rules
}
