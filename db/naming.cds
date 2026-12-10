namespace com.sap.developers.ims;

using { managed, cuid } from '@sap/cds/common';
using { com.sap.developers.ims.Concepts } from './knowledge-graph';

/**
 * SAP Naming Center domain model (issue #3384).
 *
 * Stores all ~11,407 approved entries from the SAP Naming Center export
 * alongside a flattened, indexed lookup table of ~21,000+ term mappings
 * (incorrect terms, historical renames, approved abbreviations, and the
 * curated 27 BAIP / "on SAP platform" tranche rules).
 *
 * Visibility boundary:
 *   - Public surfaces (/concepts/, /build/glossary, anonymous MCP, Joule)
 *     expose ONLY canonicalName, slug, nameType, productCategory,
 *     approvedAbbreviation, descriptors, trademark, definition (sanitized of
 *     internal brand.sap.com URLs), formerlyKnownAs, shortTooltip, and
 *     publicDocsUrl.
 *   - Author / Admin / SAGE surfaces expose all fields, including
 *     usageGuidance, usageNotes, incorrectTermsRaw, namingHistory, brandUrl,
 *     ppmsNumber, translatable, translationNote, and onPriceList.
 *
 * HANA LOB note:
 *   Using bounded String(5000) for definition, usageGuidance, and usageNotes
 *   avoids HANA LOB-locator expiration on standard SELECT queries.
 */

type NamingRuleKind : String(30) enum {
  DEPRECATED_NAME;    // From Naming History ("fully replaced X")
  TRANCHE_RENAME;     // Curated BAIP / "on SAP platform" rules (registry.json)
  INCORRECT_TERM;     // From Incorrect Terms column (e.g., "SAP CAP", "SAP Joule", "SBAIP")
  INCORRECT_PHRASE;   // From Usage Guidance (e.g., "powered by Joule", "SAP-managed Joule")
  APPROVED_ABBR;      // From Approved Abbreviation (e.g., "CAP", "SAP BTP")
  CANONICAL_NAME;     // Exact canonical name match (for hover/autocomplete/casing check)
}

type NamingConfidence : String(15) enum {
  HIGH;        // Safe for 1-click quick-fix in SAGE (unambiguous replacement)
  CONTEXTUAL;  // Needs author judgment (first-mention rule, prose framing, or plain-English collision)
}

@assert.unique.requestId: [requestId]
@assert.unique.slugField: [slug]
entity NamingEntries : cuid, managed {
  // ── Upstream Naming Center Identity (from Excel export) ──
  requestId            : String(32)   @mandatory; // e.g. "16248" or "11252#25635"
  slug                 : String(200)  @mandatory; // kebab-case of canonicalName + collision suffix
  canonicalName        : String(250)  @mandatory; // Exact brand-approved name & casing
  status               : String(20)   default 'Approved';
  nameType             : String(50);              // Software, Service, Package, AI Agent, Technology...
  productCategory      : String(60);              // Technology Platform, Analytics, Data Management...
  industryLob          : String(100);             // Industry / LoB / Technology and Innovation
  relationships        : array of String(100);    // Parsed from semicolon-delimited Relationship column
  descriptors          : String(200);             // e.g. "(none); model; framework"
  approvedAbbreviation : String(200);             // e.g. "CAP"
  trademark            : String(250);             // e.g. "SAP® Business AI Platform"
  approvedDateRaw      : String(40);
  approvedAt           : Timestamp;

  // ── Public-Safe Content (Served on /concepts/, Glossary tooltips, Joule RAG) ──
  definition           : String(5000);            // Cleaned of internal Naming Center URLs for public display
  formerlyKnownAs      : array of String(250);    // Extracted old names from Naming History ("fully replaced X")

  // ── Author / Admin / SAGE-Only Fields (Never exposed on anonymous endpoints) ──
  brandUrl             : String(250);             // https://brand.sap.com/naming-center/requests/<id>
  ppmsNumber           : String(30);
  usageGuidance        : String(5000);
  usageNotes           : String(5000);
  namingHistory        : String(4000);
  incorrectTermsRaw    : String(1000);
  translatable         : Boolean default false;
  translationNote      : String(500);
  onPriceList          : Boolean default false;

  // ── Parsed Machine Rules (Extracted at ingest time for SAGE & Linter) ──
  forbidSapPrefix      : Boolean default false;   // "Do not precede with SAP"
  forbidAbbreviation   : Boolean default false;   // "Do not abbreviate"
  requiresLowercase    : Boolean default false;   // Unbranded lowercase service names

  // ── Editorial Overlay & KG Linkage (Preserved across Excel re-imports!) ──
  isInLocalBundle      : Boolean default false;   // True if included in SAGE fast-local JSON (~2.5k–3.5k rows)
  isGlossaryTerm       : Boolean default false;   // True if emitted to Hugo inline glossary tooltips
  shortTooltip         : String(350);             // Crisp 1-line developer definition for inline tooltips
  publicDocsUrl        : String(500);             // Link to Help Portal / cap.cloud.sap / /concepts/<slug>
  concept              : Association to Concepts; // Links Naming Center entry to KG Concept node
  contentHash          : String(64);              // SHA-256 of upstream columns for delta detection
  ingestBatch          : String(40);
  embedding            : LargeBinary;             // Raw Float32-LE BLOB (SQLite unit-test cosine path)
  embeddingVec         : Vector(1536);            // HANA native REAL_VECTOR for semantic search / Joule RAG

  mappings             : Composition of many NamingTermMappings on mappings.entry = $self;
}

/**
 * Flattened, indexed lookup table for SAGE diagnostics, freshness detector,
 * KG alias resolution, and Joule query expansion.
 */
entity NamingTermMappings : cuid {
  entry                : Association to NamingEntries @mandatory;
  term                 : String(250) @mandatory;  // Case-preserved trigger term (e.g. "SAP CAP", "SAP CPI")
  termLower            : String(250) @mandatory;  // Lowercase indexed key for case-insensitive lookup
  kind                 : NamingRuleKind @mandatory @assert.range;
  replacementText      : String(250);             // What quick-fix inserts (e.g. "CAP" or "SAP Integration Suite")
  firstMentionText     : String(300);             // e.g. "SAP Cloud Application Programming Model (CAP)"
  confidence           : NamingConfidence default 'HIGH' @assert.range;
  caseSensitive        : Boolean default false;   // True for casing-only rules or short acronyms
  ruleSummary          : String(500);             // 1-line explanation shown in VS Code diagnostic
}

/**
 * Audit trail of Naming Center imports (CLI or Admin UI).
 */
entity NamingImportRuns : cuid, managed {
  sourceFilename       : String(255);
  sourceSha256         : String(64);
  totalRows            : Integer;
  insertedCount        : Integer;
  updatedCount         : Integer;
  unchangedCount       : Integer;
  mappingsCount        : Integer;
  initiatedBy          : String(255);
  summaryJson          : String(5000);            // Sample of newly added / newly renamed entries
}
