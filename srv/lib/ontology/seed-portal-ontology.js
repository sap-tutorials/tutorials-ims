// srv/lib/ontology/seed-portal-ontology.js
// Idempotent cold-start bootstrap for the canonical developers.sap.com
// Knowledge Graph Ontology (<https://developers.sap.com/kg/ontology/core>) (#3473).
//
// Cold-start fixture rule (#3393): seeds ONLY when OntologyWorkspaces has no
// row for slug = 'core'. Never overwrites admin-curated revisions, diagrams,
// or table mappings.

import { createHash } from 'node:crypto';
import cds from '@sap/cds';
import {
  NS,
  DEFAULT_PREFIXES,
  CORE_ONTOLOGY_IRI,
  PORTAL_ABOX_GRAPH_IRI,
  parseTurtleToModel,
  serializeTurtle,
  computeModelStats,
  validateOntology,
} from './core.js';
import { isHanaDb, syncTboxToHanaKge } from './kge-sync.js';
import { kgOntologySparql } from '../kg-sparql-client.js';

const NAMESPACE = 'com.sap.developers.ims';

/**
 * Canonical developers.sap.com Knowledge Graph Ontology (OWL + SHACL).
 * Mirrors packages/kg/kg-projection.js Sections 1–17, including PR #3482
 * (#3480 SAP Naming Center enrichment on kg:Concept and kg:Product).
 */
export const CORE_PORTAL_ONTOLOGY_TURTLE = `# developers.sap.com Knowledge Graph Core Ontology (OWL 2 + SHACL)
# Canonical TBox for <https://developers.sap.com/kg/tutorials-v3>
# Aligned with packages/kg/kg-projection.js (Sections 1-17) and #3480 SAP Naming Center.

@prefix kg:      <https://developers.sap.com/kg/> .
@prefix owl:     <http://www.w3.org/2002/07/owl#> .
@prefix rdf:     <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs:    <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd:     <http://www.w3.org/2001/XMLSchema#> .
@prefix sh:      <http://www.w3.org/ns/shacl#> .
@prefix skos:    <http://www.w3.org/2004/02/skos/core#> .
@prefix dcterms: <http://purl.org/dc/terms/> .

<https://developers.sap.com/kg/ontology/core>
  a owl:Ontology ;
  rdfs:label "developers.sap.com Knowledge Graph Ontology" ;
  rdfs:comment "Canonical OWL + SHACL schema for the SAP Developers Portal Knowledge Graph, covering first-party tutorials, missions, groups, concepts, SAP Naming Center terminology (#3480), external learning corpora, and developer events." ;
  dcterms:title "developers.sap.com Knowledge Graph Core Ontology" ;
  owl:versionInfo "3.1.0" .

# ── Abstract Base Classes ──────────────────────────────────────────────

kg:LearningResource
  a owl:Class, sh:NodeShape ;
  rdfs:label "Learning Resource" ;
  rdfs:comment "Abstract base class for first-party and external SAP developer learning content projected into the Knowledge Graph." ;
  kg:isAbstract true ;
  sh:property [ a sh:PropertyShape ; sh:path kg:slug ; sh:name "Slug" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 1 ] ,
    [ a sh:PropertyShape ; sh:path rdfs:label ; sh:name "Label" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 2 ] .

kg:TaxonomyTerm
  a owl:Class, sh:NodeShape ;
  rdfs:label "Taxonomy Term" ;
  rdfs:comment "Abstract base class for portal taxonomy facets (software products, browse categories, and tutorial tags)." ;
  kg:isAbstract true ;
  sh:property [ a sh:PropertyShape ; sh:path kg:slug ; sh:name "Slug" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 1 ] ,
    [ a sh:PropertyShape ; sh:path rdfs:label ; sh:name "Label" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 2 ] .

kg:EventEntity
  a owl:Class, sh:NodeShape ;
  rdfs:label "Event Entity" ;
  rdfs:comment "Abstract base class for SAP developer events, Devtoberfest sessions, and SAP TechEd sessions, speakers, and tracks." ;
  kg:isAbstract true ;
  sh:property [ a sh:PropertyShape ; sh:path kg:slug ; sh:name "Slug" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 1 ] ,
    [ a sh:PropertyShape ; sh:path rdfs:label ; sh:name "Label" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 2 ] .

# ── Core Portal Learning Resources ─────────────────────────────────────

kg:Tutorial
  a owl:Class, sh:NodeShape ;
  rdfs:label "Tutorial" ;
  rdfs:comment "Hands-on step-by-step developer tutorial hosted on developers.sap.com." ;
  rdfs:subClassOf kg:LearningResource .

kg:Mission
  a owl:Class, sh:NodeShape ;
  rdfs:label "Mission" ;
  rdfs:comment "Curated sequence or set of tutorials leading to an accomplishment badge." ;
  rdfs:subClassOf kg:LearningResource .

kg:Group
  a owl:Class, sh:NodeShape ;
  rdfs:label "Group" ;
  rdfs:comment "High-level collection of related tutorial missions." ;
  rdfs:subClassOf kg:LearningResource .

# ── External Phase-4 Learning Corpora ──────────────────────────────────

kg:LearningJourney
  a owl:Class, sh:NodeShape ;
  rdfs:label "Learning Journey" ;
  rdfs:comment "Structured SAP Learning Journey from learning.sap.com (Phase 4.1)." ;
  rdfs:subClassOf kg:LearningResource .

kg:DiscoveryMission
  a owl:Class, sh:NodeShape ;
  rdfs:label "Discovery Mission" ;
  rdfs:comment "SAP Discovery Center mission with BTP service bill-of-materials (Phase 4.3)." ;
  rdfs:subClassOf kg:LearningResource ;
  sh:property [ a sh:PropertyShape ; sh:path kg:title ; sh:name "Title" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 3 ] ,
    [ a sh:PropertyShape ; sh:path kg:effortLevel ; sh:name "Effort Level" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 4 ] ,
    [ a sh:PropertyShape ; sh:path kg:categorySlug ; sh:name "Category Slug" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 5 ] .

kg:HelpDoc
  a owl:Class, sh:NodeShape ;
  rdfs:label "Help Documentation" ;
  rdfs:comment "Narrative reference documentation from help.sap.com, cap.cloud.sap, ui5.sap.com, or SAP Architecture Center (Phase 4.7)." ;
  rdfs:subClassOf kg:LearningResource ;
  sh:property [ a sh:PropertyShape ; sh:path kg:title ; sh:name "Title" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 3 ] ,
    [ a sh:PropertyShape ; sh:path kg:source ; sh:name "Source" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 4 ] ,
    [ a sh:PropertyShape ; sh:path kg:product ; sh:name "Product" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 5 ] ,
    [ a sh:PropertyShape ; sh:path kg:url ; sh:name "URL" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 6 ] .

kg:ApiDoc
  a owl:Class, sh:NodeShape ;
  rdfs:label "API Documentation" ;
  rdfs:comment "SAP Business Accelerator Hub API package or specification (Phase 4.5)." ;
  rdfs:subClassOf kg:LearningResource ;
  sh:property [ a sh:PropertyShape ; sh:path kg:title ; sh:name "Title" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 3 ] ,
    [ a sh:PropertyShape ; sh:path kg:category ; sh:name "Category" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 4 ] ,
    [ a sh:PropertyShape ; sh:path kg:apiType ; sh:name "API Type" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 5 ] .

kg:Sample
  a owl:Class, sh:NodeShape ;
  rdfs:label "Code Sample" ;
  rdfs:comment "Official SAP-samples GitHub repository demonstrating a technical pattern (Phase 4.6)." ;
  rdfs:subClassOf kg:LearningResource ;
  sh:property [ a sh:PropertyShape ; sh:path kg:title ; sh:name "Title" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 3 ] ,
    [ a sh:PropertyShape ; sh:path kg:language ; sh:name "Language" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 4 ] ,
    [ a sh:PropertyShape ; sh:path kg:stars ; sh:name "GitHub Stars" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 5 ] .

kg:BlogPost
  a owl:Class, sh:NodeShape ;
  rdfs:label "Blog Post" ;
  rdfs:comment "SAP Community technical blog post linked to Knowledge Graph concepts (Phase 4.2)." ;
  rdfs:subClassOf kg:LearningResource ;
  sh:property [ a sh:PropertyShape ; sh:path kg:title ; sh:name "Title" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 3 ] ,
    [ a sh:PropertyShape ; sh:path kg:author ; sh:name "Author" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 4 ] ,
    [ a sh:PropertyShape ; sh:path kg:postedAt ; sh:name "Posted At" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 5 ] .

kg:Video
  a owl:Class, sh:NodeShape ;
  rdfs:label "Video" ;
  rdfs:comment "SAP Developers YouTube video linked to concepts (Phase 4.4)." ;
  rdfs:subClassOf kg:LearningResource ;
  sh:property [ a sh:PropertyShape ; sh:path kg:title ; sh:name "Title" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 3 ] ,
    [ a sh:PropertyShape ; sh:path kg:channelTitle ; sh:name "Channel Title" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 4 ] ,
    [ a sh:PropertyShape ; sh:path kg:publishedAt ; sh:name "Published At" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 5 ] .

# ── Concepts & SAP Naming Center Enrichment (#3480) ────────────────────

kg:Concept
  a owl:Class, sh:NodeShape ;
  rdfs:label "Concept" ;
  rdfs:comment "Canonical technical concept in the developers.sap.com Knowledge Graph, enriched with public-safe SAP Naming Center terminology metadata (#3480)." ;
  rdfs:subClassOf skos:Concept ;
  sh:property [ a sh:PropertyShape ; sh:path kg:slug ; sh:name "Slug" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 1 ] ,
    [ a sh:PropertyShape ; sh:path kg:name ; sh:name "Name" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 2 ] ,
    [ a sh:PropertyShape ; sh:path rdfs:label ; sh:name "Label" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ; sh:order 3 ] ,
    [ a sh:PropertyShape ; sh:path kg:altLabel ; sh:name "Alternative Label" ; sh:description "ConceptAliases, approved abbreviations, and historical formerlyKnownAs names (#3480)." ; sh:datatype xsd:string ; sh:minCount 0 ; sh:order 4 ] ,
    [ a sh:PropertyShape ; sh:path kg:namingRequestId ; sh:name "Naming Request ID" ; sh:description "Approved SAP Naming Center request identifier (#3480)." ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:pattern "^[0-9]+(#[0-9]+)?$" ; sh:order 5 ] ,
    [ a sh:PropertyShape ; sh:path kg:nameType ; sh:name "Name Type" ; sh:description "SAP Naming Center classification (Software, Service, Technology, AI Agent, Package)." ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 6 ] ,
    [ a sh:PropertyShape ; sh:path kg:productCategory ; sh:name "Product Category" ; sh:description "SAP Naming Center portfolio category (Technology Platform, Analytics, Data Management, etc.)." ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 7 ] ,
    [ a sh:PropertyShape ; sh:path kg:approvedAbbreviation ; sh:name "Approved Abbreviation" ; sh:description "Brand-approved short abbreviation(s) from SAP Naming Center (#3480)." ; sh:datatype xsd:string ; sh:minCount 0 ; sh:order 8 ] .

# ── Taxonomy Terms ─────────────────────────────────────────────────────

kg:Product
  a owl:Class, sh:NodeShape ;
  rdfs:label "Product" ;
  rdfs:comment "SAP software product derived from software-product>* tutorial tags and bridged to canonical Concepts via kg:canonicalConcept (#3480)." ;
  rdfs:subClassOf kg:TaxonomyTerm .

kg:Category
  a owl:Class, sh:NodeShape ;
  rdfs:label "Category" ;
  rdfs:comment "Top-level browse facet category organizing missions and tutorials." ;
  rdfs:subClassOf kg:TaxonomyTerm .

kg:Tag
  a owl:Class, sh:NodeShape ;
  rdfs:label "Tag" ;
  rdfs:comment "Managed tutorial frontmatter tag from the SAP Developers tag taxonomy." ;
  rdfs:subClassOf kg:TaxonomyTerm .

# ── Events, Devtoberfest & SAP TechEd ──────────────────────────────────

kg:CommunityEvent
  a owl:Class, sh:NodeShape ;
  rdfs:label "Community Event" ;
  rdfs:comment "SAP CodeJam, user group meetup, or community developer event (Phase 4.8)." ;
  rdfs:subClassOf kg:EventEntity ;
  sh:property [ a sh:PropertyShape ; sh:path kg:title ; sh:name "Title" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 3 ] ,
    [ a sh:PropertyShape ; sh:path kg:eventType ; sh:name "Event Type" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 4 ] ,
    [ a sh:PropertyShape ; sh:path kg:location ; sh:name "Location" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 5 ] .

kg:DevtoberfestSession
  a owl:Class, sh:NodeShape ;
  rdfs:label "Devtoberfest Session" ;
  rdfs:comment "Devtoberfest educational session linked to concepts and optional hands-on tutorials (#2311)." ;
  rdfs:subClassOf kg:EventEntity ;
  sh:property [ a sh:PropertyShape ; sh:path kg:title ; sh:name "Title" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 3 ] ,
    [ a sh:PropertyShape ; sh:path kg:sessionCode ; sh:name "Session Code" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 4 ] ,
    [ a sh:PropertyShape ; sh:path kg:speakerNames ; sh:name "Speaker Names" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 5 ] ,
    [ a sh:PropertyShape ; sh:path kg:youtubeUrl ; sh:name "YouTube URL" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 6 ] .

kg:TechEdSession
  a owl:Class, sh:NodeShape ;
  rdfs:label "TechEd Session" ;
  rdfs:comment "SAP TechEd session ingested from RainFocus with concept, track, and speaker edges (#2312)." ;
  rdfs:subClassOf kg:EventEntity ;
  sh:property [ a sh:PropertyShape ; sh:path kg:title ; sh:name "Title" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 3 ] ,
    [ a sh:PropertyShape ; sh:path kg:sessionCode ; sh:name "Session Code" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 4 ] ,
    [ a sh:PropertyShape ; sh:path kg:venue ; sh:name "Venue" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 5 ] ,
    [ a sh:PropertyShape ; sh:path kg:room ; sh:name "Room" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 6 ] .

kg:TechEdSpeaker
  a owl:Class, sh:NodeShape ;
  rdfs:label "TechEd Speaker" ;
  rdfs:comment "Speaker presenting one or more SAP TechEd sessions (#2312)." ;
  rdfs:subClassOf kg:EventEntity ;
  sh:property [ a sh:PropertyShape ; sh:path kg:name ; sh:name "Speaker Name" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 3 ] .

kg:TechEdTrack
  a owl:Class, sh:NodeShape ;
  rdfs:label "TechEd Track" ;
  rdfs:comment "Thematic SAP TechEd curriculum track grouping sessions (#2312)." ;
  rdfs:subClassOf kg:EventEntity ;
  sh:property [ a sh:PropertyShape ; sh:path kg:name ; sh:name "Track Name" ; sh:datatype xsd:string ; sh:minCount 0 ; sh:maxCount 1 ; sh:order 3 ] .

# ── Object Properties ──────────────────────────────────────────────────

kg:teaches
  a owl:ObjectProperty ;
  rdfs:label "teaches" ;
  rdfs:comment "Links a Tutorial, DiscoveryMission, or Video to an ACTIVE Concept it teaches." ;
  rdfs:domain [ a owl:Class ; owl:unionOf ( kg:Tutorial kg:DiscoveryMission kg:Video ) ] ;
  rdfs:range kg:Concept .

kg:requires
  a owl:ObjectProperty ;
  rdfs:label "requires" ;
  rdfs:comment "Prerequisite dependency between Concepts or LearningJourneys." ;
  rdfs:domain [ a owl:Class ; owl:unionOf ( kg:Concept kg:LearningJourney ) ] ;
  rdfs:range [ a owl:Class ; owl:unionOf ( kg:Concept kg:LearningJourney ) ] .

kg:journeyPrerequisite
  a owl:ObjectProperty ;
  rdfs:label "journey prerequisite" ;
  rdfs:comment "Ordered prerequisite edge between two SAP Learning Journeys." ;
  rdfs:subPropertyOf kg:requires ;
  rdfs:domain kg:LearningJourney ;
  rdfs:range kg:LearningJourney .

kg:relatedTo
  a owl:ObjectProperty, owl:SymmetricProperty ;
  rdfs:label "related to" ;
  rdfs:comment "Symmetric semantic association between two ACTIVE Concepts." ;
  rdfs:domain kg:Concept ;
  rdfs:range kg:Concept .

kg:extends
  a owl:ObjectProperty ;
  rdfs:label "extends" ;
  rdfs:comment "Indicates that one Tutorial directly builds upon another Tutorial." ;
  rdfs:domain kg:Tutorial ;
  rdfs:range kg:Tutorial .

kg:partOf
  a owl:ObjectProperty ;
  rdfs:label "part of" ;
  rdfs:comment "Structural containment: Tutorial → Mission or Mission → Group." ;
  rdfs:domain [ a owl:Class ; owl:unionOf ( kg:Tutorial kg:Mission ) ] ;
  rdfs:range [ a owl:Class ; owl:unionOf ( kg:Mission kg:Group ) ] .

kg:coCompletedWith
  a owl:ObjectProperty, owl:SymmetricProperty ;
  rdfs:label "co-completed with" ;
  rdfs:comment "K-anonymized (K >= 10) behavioral edge connecting tutorials frequently completed together." ;
  rdfs:domain kg:Tutorial ;
  rdfs:range kg:Tutorial .

kg:taggedWith
  a owl:ObjectProperty ;
  rdfs:label "tagged with" ;
  rdfs:comment "Associates a Tutorial with a managed portal Tag." ;
  rdfs:domain kg:Tutorial ;
  rdfs:range kg:Tag .

kg:aboutProduct
  a owl:ObjectProperty ;
  rdfs:label "about product" ;
  rdfs:comment "Links a Tutorial to a Product extracted from software-product>* tags." ;
  rdfs:domain kg:Tutorial ;
  rdfs:range kg:Product .

kg:inCategory
  a owl:ObjectProperty ;
  rdfs:label "in category" ;
  rdfs:comment "Assigns a Mission to a top-level browse Category." ;
  rdfs:domain kg:Mission ;
  rdfs:range kg:Category .

kg:covers
  a owl:ObjectProperty ;
  rdfs:label "covers" ;
  rdfs:comment "Links a LearningJourney, Sample, CommunityEvent, or TechEdSession to a covered Concept." ;
  rdfs:domain [ a owl:Class ; owl:unionOf ( kg:LearningJourney kg:Sample kg:CommunityEvent kg:TechEdSession ) ] ;
  rdfs:range kg:Concept .

kg:discusses
  a owl:ObjectProperty ;
  rdfs:label "discusses" ;
  rdfs:comment "Links a BlogPost or Video to a Concept it discusses." ;
  rdfs:domain [ a owl:Class ; owl:unionOf ( kg:BlogPost kg:Video ) ] ;
  rdfs:range kg:Concept .

kg:explains
  a owl:ObjectProperty ;
  rdfs:label "explains" ;
  rdfs:comment "Links HelpDoc or ApiDoc narrative documentation to a Concept it explains." ;
  rdfs:domain [ a owl:Class ; owl:unionOf ( kg:HelpDoc kg:ApiDoc ) ] ;
  rdfs:range kg:Concept .

kg:officialReferenceFor
  a owl:ObjectProperty ;
  rdfs:label "official reference for" ;
  rdfs:comment "Links an SAP Business Accelerator Hub ApiDoc to its corresponding Concept." ;
  rdfs:subPropertyOf kg:explains ;
  rdfs:domain kg:ApiDoc ;
  rdfs:range kg:Concept .

kg:embodies
  a owl:ObjectProperty ;
  rdfs:label "embodies" ;
  rdfs:comment "Links an SAP-samples code Sample repository to a Concept it demonstrates." ;
  rdfs:subPropertyOf kg:covers ;
  rdfs:domain kg:Sample ;
  rdfs:range kg:Concept .

kg:presents
  a owl:ObjectProperty ;
  rdfs:label "presents" ;
  rdfs:comment "Links a DevtoberfestSession to a Concept presented in the talk." ;
  rdfs:domain kg:DevtoberfestSession ;
  rdfs:range kg:Concept .

kg:aboutTutorial
  a owl:ObjectProperty ;
  rdfs:label "about tutorial" ;
  rdfs:comment "Bridges a DevtoberfestSession to its companion hands-on Tutorial." ;
  rdfs:domain kg:DevtoberfestSession ;
  rdfs:range kg:Tutorial .

kg:inTrack
  a owl:ObjectProperty ;
  rdfs:label "in track" ;
  rdfs:comment "Assigns an SAP TechEdSession to its TechEdTrack." ;
  rdfs:domain kg:TechEdSession ;
  rdfs:range kg:TechEdTrack .

kg:presentedBy
  a owl:ObjectProperty ;
  rdfs:label "presented by" ;
  rdfs:comment "Links an SAP TechEdSession to a presenting TechEdSpeaker." ;
  rdfs:domain kg:TechEdSession ;
  rdfs:range kg:TechEdSpeaker .

kg:partOfPortfolio
  a owl:ObjectProperty ;
  rdfs:label "part of portfolio" ;
  rdfs:comment "Filtered SAP Naming Center portfolio hierarchy edge between ACTIVE Concepts (excludes generic PORTFOLIO_UMBRELLA_DENYLIST buckets, #3480)." ;
  rdfs:domain kg:Concept ;
  rdfs:range kg:Concept .

kg:canonicalConcept
  a owl:ObjectProperty ;
  rdfs:label "canonical concept" ;
  rdfs:comment "Bridges a software-product><slug> Product IRI to its canonical ACTIVE Concept via Naming Center aliases and slugs (#3480)." ;
  rdfs:domain kg:Product ;
  rdfs:range kg:Concept .

# ── Datatype Properties ────────────────────────────────────────────────

kg:slug
  a owl:DatatypeProperty, owl:FunctionalProperty ;
  rdfs:label "slug" ;
  rdfs:comment "Stable lowercase kebab-case identifier across portal entities." ;
  rdfs:domain [ a owl:Class ; owl:unionOf ( kg:LearningResource kg:Concept kg:TaxonomyTerm kg:EventEntity ) ] ;
  rdfs:range xsd:string .

kg:name
  a owl:DatatypeProperty ;
  rdfs:label "name" ;
  rdfs:comment "Canonical human-readable display name for Concepts, TechEdSpeakers, and TechEdTracks." ;
  rdfs:domain [ a owl:Class ; owl:unionOf ( kg:Concept kg:TechEdSpeaker kg:TechEdTrack ) ] ;
  rdfs:range xsd:string .

kg:title
  a owl:DatatypeProperty ;
  rdfs:label "title" ;
  rdfs:comment "Display title of an external learning resource or event session." ;
  rdfs:domain [ a owl:Class ; owl:unionOf ( kg:LearningResource kg:EventEntity ) ] ;
  rdfs:range xsd:string .

kg:altLabel
  a owl:DatatypeProperty ;
  rdfs:label "alternative label" ;
  rdfs:comment "Public-safe alias, approved abbreviation, or historical former name for a Concept (#3480)." ;
  rdfs:subPropertyOf skos:altLabel ;
  rdfs:domain kg:Concept ;
  rdfs:range xsd:string .

kg:namingRequestId
  a owl:DatatypeProperty, owl:FunctionalProperty ;
  rdfs:label "naming request ID" ;
  rdfs:comment "SAP Naming Center approval request ID linking an ACTIVE Concept to its canonical naming record (#3480)." ;
  rdfs:domain kg:Concept ;
  rdfs:range xsd:string .

kg:nameType
  a owl:DatatypeProperty, owl:FunctionalProperty ;
  rdfs:label "name type" ;
  rdfs:comment "SAP Naming Center classification (e.g. Software, Service, Technology, AI Agent, #3480)." ;
  rdfs:domain kg:Concept ;
  rdfs:range xsd:string .

kg:productCategory
  a owl:DatatypeProperty, owl:FunctionalProperty ;
  rdfs:label "product category" ;
  rdfs:comment "SAP Naming Center product category (e.g. Technology Platform, Analytics, #3480)." ;
  rdfs:domain kg:Concept ;
  rdfs:range xsd:string .

kg:approvedAbbreviation
  a owl:DatatypeProperty ;
  rdfs:label "approved abbreviation" ;
  rdfs:comment "Brand-approved abbreviation(s) emitted from SAP Naming Center (#3480)." ;
  rdfs:domain kg:Concept ;
  rdfs:range xsd:string .

kg:isAbstract
  a owl:DatatypeProperty, owl:FunctionalProperty ;
  rdfs:label "is abstract" ;
  rdfs:comment "Marks an ontology base class as abstract (not directly instantiated in the ABox)." ;
  rdfs:domain owl:Class ;
  rdfs:range xsd:boolean .
`;

const KG = NS.KG;

/**
 * Five curated Diagram Lenses for the developers.sap.com Knowledge Graph (#3473 §5.3).
 */
export const CORE_DIAGRAM_LENSES = [
  {
    lensKey: 'full',
    name: 'Full developers.sap.com Knowledge Graph',
    description: 'Complete overview of first-party tutorials, concepts, SAP Naming Center enrichment (#3480), external corpora, and events.',
    sortOrder: 10,
    isDefault: true,
    layoutAlgorithm: 'elk-layered',
    positionsJson: JSON.stringify({}),
    viewportJson: JSON.stringify({
      x: 0,
      y: 0,
      zoom: 0.75,
      visibleIris: [
        `${KG}LearningResource`, `${KG}Tutorial`, `${KG}Mission`, `${KG}Group`,
        `${KG}LearningJourney`, `${KG}DiscoveryMission`, `${KG}HelpDoc`, `${KG}ApiDoc`,
        `${KG}Sample`, `${KG}BlogPost`, `${KG}Video`,
        `${KG}Concept`,
        `${KG}TaxonomyTerm`, `${KG}Product`, `${KG}Category`, `${KG}Tag`,
        `${KG}EventEntity`, `${KG}CommunityEvent`, `${KG}DevtoberfestSession`,
        `${KG}TechEdSession`, `${KG}TechEdSpeaker`, `${KG}TechEdTrack`,
      ],
    }),
  },
  {
    lensKey: 'core-learning',
    name: 'Core Tutorials, Missions & Concepts',
    description: 'First-party portal content model: Tutorials, Missions, Groups, Concepts, Tags, Products, and Categories.',
    sortOrder: 20,
    isDefault: false,
    layoutAlgorithm: 'elk-layered',
    positionsJson: JSON.stringify({}),
    viewportJson: JSON.stringify({
      x: 0,
      y: 0,
      zoom: 0.9,
      visibleIris: [
        `${KG}LearningResource`, `${KG}Tutorial`, `${KG}Mission`, `${KG}Group`,
        `${KG}Concept`,
        `${KG}TaxonomyTerm`, `${KG}Product`, `${KG}Category`, `${KG}Tag`,
      ],
    }),
  },
  {
    lensKey: 'external-corpora',
    name: 'External Learning Corpora (Phase 4)',
    description: 'SAP Learning Journeys, Discovery Center Missions, Help Docs, Business Accelerator Hub APIs, Samples, Blogs, and Videos anchored on kg:Concept.',
    sortOrder: 30,
    isDefault: false,
    layoutAlgorithm: 'elk-layered',
    positionsJson: JSON.stringify({}),
    viewportJson: JSON.stringify({
      x: 0,
      y: 0,
      zoom: 0.85,
      visibleIris: [
        `${KG}LearningResource`, `${KG}Concept`,
        `${KG}LearningJourney`, `${KG}DiscoveryMission`, `${KG}HelpDoc`,
        `${KG}ApiDoc`, `${KG}Sample`, `${KG}BlogPost`, `${KG}Video`,
      ],
    }),
  },
  {
    lensKey: 'events',
    name: 'Events, Devtoberfest & SAP TechEd',
    description: 'Developer event graph covering Community Events, Devtoberfest sessions (and tutorial bridges), and SAP TechEd sessions, tracks, and speakers.',
    sortOrder: 40,
    isDefault: false,
    layoutAlgorithm: 'elk-layered',
    positionsJson: JSON.stringify({}),
    viewportJson: JSON.stringify({
      x: 0,
      y: 0,
      zoom: 0.9,
      visibleIris: [
        `${KG}EventEntity`, `${KG}CommunityEvent`, `${KG}DevtoberfestSession`,
        `${KG}TechEdSession`, `${KG}TechEdSpeaker`, `${KG}TechEdTrack`,
        `${KG}Concept`, `${KG}Tutorial`,
      ],
    }),
  },
  {
    lensKey: 'naming-portfolio',
    name: 'Terminology & SAP Portfolio Hierarchy (#3480)',
    description: 'SAP Naming Center terminology enrichment on kg:Concept (altLabel, namingRequestId, approvedAbbreviation), kg:partOfPortfolio hierarchy, and kg:canonicalConcept Product bridges.',
    sortOrder: 50,
    isDefault: false,
    layoutAlgorithm: 'elk-layered',
    positionsJson: JSON.stringify({}),
    viewportJson: JSON.stringify({
      x: 0,
      y: 0,
      zoom: 1.0,
      visibleIris: [
        `${KG}Concept`, `${KG}Product`, `${KG}Tag`, `${KG}Tutorial`, `${KG}TaxonomyTerm`,
      ],
    }),
  },
];

/**
 * Public-safe HANA CDS relational-to-KG lineage mappings for the core ontology.
 * Mirrors packages/kg/kg-projection.js Sections 1–17. Never references PII
 * tables or author-only NamingEntries columns (#3384/#3480).
 */
export const CORE_TABLE_MAPPINGS = [
  // Concept + #3480 multi-table enrichment
  {
    subjectClassIri: `${KG}Concept`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.Concepts',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTS',
    keyColumn: 'SLUG',
    valueColumn: 'NAME',
    uriTemplate: 'https://developers.sap.com/kg/concept/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section1',
    notes: 'Only rows with status = ACTIVE are projected into the ABox graph; VETOED/MERGED/RETIRED concepts are filtered out.',
  },
  {
    subjectClassIri: `${KG}Concept`,
    predicateIri: `${KG}altLabel`,
    mappingKind: 'LEFT_JOIN_ENRICHMENT',
    cdsEntityName: 'com.sap.developers.ims.ConceptAliases',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTALIASES',
    keyColumn: 'CONCEPT_ID',
    valueColumn: 'ALIAS',
    uriTemplate: 'https://developers.sap.com/kg/concept/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section17',
    notes: 'Deduplicated case-insensitively with NamingEntries.approvedAbbreviation and formerlyKnownAs (#3480).',
  },
  {
    subjectClassIri: `${KG}Concept`,
    predicateIri: `${KG}namingRequestId`,
    mappingKind: 'LEFT_JOIN_ENRICHMENT',
    cdsEntityName: 'com.sap.developers.ims.NamingEntries',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES',
    keyColumn: 'CONCEPT_ID',
    valueColumn: 'REQUESTID, NAMETYPE, PRODUCTCATEGORY, APPROVEDABBREVIATION',
    uriTemplate: 'https://developers.sap.com/kg/concept/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section17',
    notes: 'Strictly public-safe Naming Center columns only (status = Approved, concept_ID IS NOT NULL). Author-only governance fields are excluded per #3384/#3480.',
  },
  {
    subjectClassIri: `${KG}Concept`,
    predicateIri: `${KG}partOfPortfolio`,
    mappingKind: 'JOIN_EDGE',
    cdsEntityName: 'com.sap.developers.ims.NamingEntries',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES',
    keyColumn: 'CONCEPT_ID',
    valueColumn: 'RELATIONSHIPS',
    uriTemplate: 'https://developers.sap.com/kg/concept/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section17',
    notes: 'Emitted when both endpoints resolve to linked ACTIVE Concepts and the relationship token is not in PORTFOLIO_UMBRELLA_DENYLIST (#3480).',
  },
  {
    subjectClassIri: `${KG}Concept`,
    predicateIri: `${KG}requires`,
    mappingKind: 'JOIN_EDGE',
    cdsEntityName: 'com.sap.developers.ims.ConceptEdges',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CONCEPTEDGES',
    keyColumn: 'SOURCE_ID',
    valueColumn: 'TARGET_ID',
    uriTemplate: 'https://developers.sap.com/kg/concept/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section3',
    notes: 'Filtered to ACTIVE ConceptEdges where both source and target Concepts are ACTIVE.',
  },
  // Core learning resources
  {
    subjectClassIri: `${KG}Tutorial`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.Tutorials',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_TUTORIALS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/tutorial/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section4',
    notes: 'Emits rdf:type kg:Tutorial, kg:slug, rdfs:label, plus partOf, taggedWith, and aboutProduct edges.',
  },
  {
    subjectClassIri: `${KG}Tutorial`,
    predicateIri: `${KG}teaches`,
    mappingKind: 'JOIN_EDGE',
    cdsEntityName: 'com.sap.developers.ims.TutorialConceptLinks',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_TUTORIALCONCEPTLINKS',
    keyColumn: 'TUTORIAL_ID',
    valueColumn: 'CONCEPT_ID',
    uriTemplate: 'https://developers.sap.com/kg/tutorial/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section2',
    notes: 'Projects predicate=teaches links gated to ACTIVE Concepts (and predicate=extends for Tutorial→Tutorial).',
  },
  {
    subjectClassIri: `${KG}Mission`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.Missions',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_MISSIONS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/mission/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section5',
    notes: 'Emits mission nodes, Group containment (partOf), and MissionCategories (inCategory).',
  },
  {
    subjectClassIri: `${KG}Group`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.Groups',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_GROUPS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/group/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section5',
    notes: 'High-level mission groupings projected from Groups.',
  },
  // Taxonomy
  {
    subjectClassIri: `${KG}Tag`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.Tags',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_TAGS',
    keyColumn: 'NAME',
    valueColumn: 'LABEL',
    uriTemplate: 'https://developers.sap.com/kg/tag/{name}',
    projectionModule: 'packages/kg/kg-projection.js#Section4',
    notes: 'Tag slugs with special characters (e.g. >) are RFC 3986 percent-encoded via iriEscapeSegment.',
  },
  {
    subjectClassIri: `${KG}Product`,
    predicateIri: null,
    mappingKind: 'LEFT_JOIN_ENRICHMENT',
    cdsEntityName: 'com.sap.developers.ims.Tags',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_TAGS',
    keyColumn: 'NAME',
    valueColumn: 'LABEL',
    uriTemplate: 'https://developers.sap.com/kg/product/{productSlug}',
    projectionModule: 'packages/kg/kg-projection.js#Section4',
    notes: 'Derived from tutorial tags matching ^software-product>(.+)$ and bridged to kg:Concept via kg:canonicalConcept (#3480).',
  },
  {
    subjectClassIri: `${KG}Category`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.Categories',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_CATEGORIES',
    keyColumn: 'SLUG',
    valueColumn: 'LABEL',
    uriTemplate: 'https://developers.sap.com/kg/category/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section5',
    notes: 'Browse taxonomy categories linked to Missions via MissionCategories.',
  },
  // External Phase-4 corpora
  {
    subjectClassIri: `${KG}LearningJourney`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.LearningJourneys',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_LEARNINGJOURNEYS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/learning-journey/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section7',
    notes: 'TTL-gated via isWithinTTL("learning-journey", lastSeenAt).',
  },
  {
    subjectClassIri: `${KG}BlogPost`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.BlogPosts',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_BLOGPOSTS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/blog-post/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section8',
    notes: 'TTL-gated SAP Community blog posts with kg:discusses edges.',
  },
  {
    subjectClassIri: `${KG}DiscoveryMission`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.DiscoveryMissions',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_DISCOVERYMISSIONS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/discovery-mission/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section9',
    notes: 'TTL-gated SAP Discovery Center missions with kg:teaches edges.',
  },
  {
    subjectClassIri: `${KG}Video`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.Videos',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_VIDEOS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/video/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section10',
    notes: 'TTL-gated SAP Developers YouTube videos.',
  },
  {
    subjectClassIri: `${KG}ApiDoc`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.ApiDocs',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_APIDOCS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/api-doc/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section11',
    notes: 'TTL-gated SAP Business Accelerator Hub API docs.',
  },
  {
    subjectClassIri: `${KG}Sample`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.Samples',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_SAMPLES',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/sample/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section12',
    notes: 'TTL-gated SAP-samples GitHub repositories.',
  },
  {
    subjectClassIri: `${KG}HelpDoc`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.HelpDocs',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_HELPDOCS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/help-doc/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section13',
    notes: 'TTL-gated SAP Help / CAP / UI5 / Architecture Center docs (LOB-safe projection excludes description).',
  },
  // Events & TechEd
  {
    subjectClassIri: `${KG}CommunityEvent`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.CommunityEvents',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_COMMUNITYEVENTS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/community-event/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section14',
    notes: 'Date-aware TTL (endDate + 30-day grace).',
  },
  {
    subjectClassIri: `${KG}DevtoberfestSession`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.DevtoberfestSessions',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_DEVTOBERFESTSESSIONS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/devtoberfest-session/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section15',
    notes: 'Bridges to kg:Tutorial via kg:aboutTutorial when activityTaskType = TUTORIAL.',
  },
  {
    subjectClassIri: `${KG}TechEdSession`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.TechEdSessions',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_TECHEDSESSIONS',
    keyColumn: 'SLUG',
    valueColumn: 'TITLE',
    uriTemplate: 'https://developers.sap.com/kg/teched-session/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section16',
    notes: 'Ingested from RainFocus; date-aware TTL (scheduledEnd + 30-day grace).',
  },
  {
    subjectClassIri: `${KG}TechEdSpeaker`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.TechEdSpeakers',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_TECHEDSPEAKERS',
    keyColumn: 'SLUG',
    valueColumn: 'NAME',
    uriTemplate: 'https://developers.sap.com/kg/teched-speaker/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section16',
    notes: 'Emitted only when referenced by at least one TTL-visible TechEdSession.',
  },
  {
    subjectClassIri: `${KG}TechEdTrack`,
    predicateIri: null,
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: 'com.sap.developers.ims.external.TechEdTracks',
    hanaTableName: 'COM_SAP_DEVELOPERS_IMS_EXTERNAL_TECHEDTRACKS',
    keyColumn: 'SLUG',
    valueColumn: 'NAME',
    uriTemplate: 'https://developers.sap.com/kg/teched-track/{slug}',
    projectionModule: 'packages/kg/kg-projection.js#Section16',
    notes: 'Emitted only when referenced by at least one TTL-visible TechEdSession.',
  },
];

/**
 * Build the canonical serialized Turtle + metrics for the seeded core ontology.
 */
export function buildCanonicalCoreOntology() {
  const { store, prefixes, headerComments, parseError } = parseTurtleToModel(CORE_PORTAL_ONTOLOGY_TURTLE);
  if (parseError) {
    throw new Error(`Canonical core ontology Turtle failed to parse: ${parseError.message}`);
  }
  const canonicalTurtle = serializeTurtle(store, { prefixes, headerComments });
  const stats = computeModelStats(store);
  const validation = validateOntology({ store, prefixes, turtleSource: canonicalTurtle });
  const contentHash = createHash('sha256').update(canonicalTurtle, 'utf8').digest('hex');
  return {
    store,
    turtleSource: canonicalTurtle,
    prefixes,
    stats,
    validation,
    contentHash,
  };
}

/**
 * Cold-start idempotent seeder for the canonical `core` ontology workspace,
 * its initial revision, 5 curated Diagram Lenses, and HANA table mappings.
 *
 * @param {object} [dbOverride] — Optional CDS db service (defaults to cds.db)
 * @returns {Promise<{ seeded: boolean, skipped?: boolean, workspaceId?: string, stats?: object }>}
 */
export async function seedPortalOntology(dbOverride) {
  const db = dbOverride || cds.db;
  if (!db) return { seeded: false, skipped: true };

  const {
    OntologyWorkspaces,
    OntologyRevisions,
    OntologyDiagrams,
    OntologyTableMappings,
  } = cds.entities(NAMESPACE);

  if (!OntologyWorkspaces) {
    return { seeded: false, skipped: true };
  }

  const existing = await db.run(
    // slug-canonical: sentinel
    SELECT.one.from(OntologyWorkspaces).columns('ID', 'tboxGraphIri').where({ slug: 'core' })
  );
  if (existing) {
    // Non-destructive KGE self-heal (#3503): if CDS was previously seeded when
    // HANA KGE bootstrap failed (e.g. AUTOCOMMIT DDL ON), restore the missing
    // or empty TBox named graph from the latest persisted OntologyRevisions
    // snapshot. Never overwrites a populated TBox graph or any CDS rows.
    //
    // Note: HANA Cloud KGE returns HTTP 200 `{"head":{},"boolean":false}` for
    // `ASK { GRAPH <missing> { ?s ?p ?o } }` instead of raising "Object does
    // not exist or is inaccessible" (unlike `FROM <missing>` in SELECT), so we
    // must inspect the ASK boolean result as well as catching missing-object
    // errors.
    const tboxIri = existing.tboxGraphIri || CORE_ONTOLOGY_IRI;
    if (isHanaDb(db) && tboxIri) {
      const log = cds.log('portal-ontology');
      let needsHeal = false;
      try {
        const probeRes = await kgOntologySparql({
          db,
          sparql: `ASK { GRAPH <${tboxIri}> { ?s ?p ?o } }`,
          acceptMime: 'application/sparql-results+json',
          isUpdate: false,
        });
        if (typeof probeRes?.response === 'string' && probeRes.response.trim()) {
          try {
            const parsedProbe = JSON.parse(probeRes.response);
            if (parsedProbe?.boolean === false) {
              needsHeal = true;
            } else if (parsedProbe?.boolean !== true) {
              log.warn('[portal-ontology] KGE TBox ASK probe returned unexpected payload; skipping self-heal');
            }
          } catch {
            log.warn('[portal-ontology] KGE TBox ASK probe returned unparseable JSON; skipping self-heal');
          }
        }
      } catch (probeErr) {
        if (/Object does not exist or is inaccessible/i.test(probeErr?.message || '')) {
          needsHeal = true;
        } else {
          log.warn(`[portal-ontology] KGE TBox existence probe failed (non-fatal): ${probeErr?.message || probeErr}`);
        }
      }

      if (needsHeal) {
        const latestRev = await db.run(
          SELECT.one
            .from(OntologyRevisions)
            .columns('revisionNumber', 'turtleSource')
            .where({ workspace_ID: existing.ID })
            .orderBy('revisionNumber desc')
        );
        if (latestRev?.turtleSource) {
          const parsed = parseTurtleToModel(latestRev.turtleSource);
          if (!parsed.parseError && parsed.store && parsed.store.size > 0) {
            const healRes = await syncTboxToHanaKge({
              db,
              graphIri: tboxIri,
              store: parsed.store,
              log,
            });
            return {
              seeded: false,
              skipped: true,
              healedKge: healRes.synced,
              workspaceId: existing.ID,
            };
          }
        }
      }
    }
    return { seeded: false, skipped: true, workspaceId: existing.ID };
  }

  const { store, turtleSource, prefixes, stats, validation, contentHash } = buildCanonicalCoreOntology();
  const workspaceId = cds.utils.uuid();

  await db.run(
    INSERT.into(OntologyWorkspaces).entries({
      ID: workspaceId,
      slug: 'core',
      title: 'developers.sap.com Knowledge Graph Ontology',
      description:
        'Canonical OWL 2 + SHACL ontology for the SAP Developers Portal Knowledge Graph, including first-party tutorials, missions, groups, concepts, SAP Naming Center enrichment (#3480), external corpora, and events.',
      ontologyIri: CORE_ONTOLOGY_IRI,
      tboxGraphIri: CORE_ONTOLOGY_IRI,
      aboxGraphIri: PORTAL_ABOX_GRAPH_IRI,
      defaultPrefix: 'kg',
      defaultNamespace: NS.KG,
      prefixesJson: JSON.stringify(prefixes || DEFAULT_PREFIXES),
      isSystemSeeded: true,
      isPublic: true,
      currentRevision: 1,
      classCount: stats.classCount,
      propertyCount: stats.propertyCount,
      tripleCount: stats.tripleCount,
      validationErrors: validation.errors.length,
    })
  );

  await db.run(
    INSERT.into(OntologyRevisions).entries({
      ID: cds.utils.uuid(),
      workspace_ID: workspaceId,
      revisionNumber: 1,
      turtleSource,
      commitMessage: 'Initial canonical developers.sap.com Knowledge Graph Ontology (with #3480 SAP Naming Center schema)',
      contentHash,
      tripleCount: stats.tripleCount,
    })
  );

  await db.run(
    INSERT.into(OntologyDiagrams).entries(
      CORE_DIAGRAM_LENSES.map((lens) => ({
        ID: cds.utils.uuid(),
        workspace_ID: workspaceId,
        ...lens,
      }))
    )
  );

  await db.run(
    INSERT.into(OntologyTableMappings).entries(
      CORE_TABLE_MAPPINGS.map((m) => ({
        ID: cds.utils.uuid(),
        workspace_ID: workspaceId,
        ...m,
      }))
    )
  );

  // Sync canonical TBox triples into HANA KGE (<https://developers.sap.com/kg/ontology/core>)
  // on cold-start seed so public SPARQL queries work immediately before any admin edit (#3473).
  const kgeSync = await syncTboxToHanaKge({
    db,
    graphIri: CORE_ONTOLOGY_IRI,
    store,
    log: cds.log('portal-ontology'),
  });

  return { seeded: true, workspaceId, stats, syncedToKge: kgeSync.synced };
}
