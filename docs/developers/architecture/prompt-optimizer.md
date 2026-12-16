# SAP Developers Prompt Optimizer Architecture

The **`developers.sap.com` Prompt Optimizer** (`/prompt-optimizer/`, static bundle at `/prompt-optimizer-ui/*`, CAP API at `/prompt-optimizer-api/*`, and Hosted MCP tools on `/mcp/search`, `/mcp-pat/api`, `/mcp-auth/api`) transforms rough, underspecified SAP developer ideas into structured, Clean-Core-compliant, canonically named prompts — including a dedicated 4-step intent-based guided flow for **SAP Joule Studio** (issue [#3477](https://github.com/sap-tutorials/tutorials-ims/issues/3477)).

---

## 1. Dual-Tier Access & Security Posture

Following the portal invariant that **no anonymous endpoint triggers an unbounded AI Core LLM completion**, the Prompt Optimizer exposes two tiers across both the Web UI and Hosted MCP:

| Tier | Surfaces | Auth & Rate Limit | Capabilities |
| :--- | :--- | :--- | :--- |
| **Anonymous Public Tier (0 LLM tokens)** | `/prompt-optimizer/`, `GET /prompt-optimizer-api/session()`, `GET /prompt-optimizer-api/catalog()`, `POST /prompt-optimizer-api/analyze`, MCP `/mcp/search` → `analyze_and_ground_sap_prompt` | Anonymous (`authenticationType: "none"`), IP-rate-limited (30 req/min/IP via `srv/lib/rate-limit/shared-limiter.js` `kg:rl:*`) | Full split-pane workbench, Starter Prompt Gallery, instant auto-detection, SAP Naming Center + Tranches 1 & 2 linter, HANA DB-native KG & tutorial grounding, 4-step Joule Studio Wizard, and deterministic 5-section Markdown/XML + Joule Dual Bundle compilation. |
| **Authenticated AI Synthesis Tier** | `POST /prompt-optimizer-api/optimize`, MCP `/mcp-pat/api` & `/mcp-auth/api` → `optimize_sap_prompt` | XSUAA / IAS OAuth / PAT (`read` or `write` scope — zero DB mutations), 30 req/hr/user via shared `kg:rl:*` limiter | Forced tool-call LLM synthesis (`submitOptimizedPrompt`), contextual gap-filling, pedagogical `"Why This Was Added"` rationales, optional Developer Memory (`#3476`) stack preference injection, and Stage 5 post-verification. |

Session detection probes `/auth/user` first and `/prompt-optimizer-api/session()` second so anonymous visitors never encounter an XSUAA login interstitial. Clicking **Sign In & Optimize with SAP AI** persists the in-progress draft (including Joule Studio wizard state) into `sessionStorage` (`sap-prompt-optimizer-draft-v1`) across the `/signin` redirect.

---

## 2. Five-Stage Grounding & Compilation Pipeline

Shared across Web UI and Hosted MCP (`srv/lib/prompt-optimizer/pipeline.js`):

1. **Stage 1 — Input Guard & Secret Redactor (`input-guard.js`)**: Bounds prompt to 1–8,000 characters, strips invisible/control characters via `packages/core/memory-guardrails.js#sanitizeMemoryText`, and redacts private keys, JWTs, PATs, GitHub tokens, cloud/AI keys, Bearer headers, credentialed URIs, BTP service key secrets, and internal `*.sap.corp` hostnames (returning `redactions[]` notices).
2. **Stage 2 — Public-Safe SAP Naming Center & Tranches 1 & 2 Resolver (`naming-grounder.js`)**: Combines live `NamingEntries` / `NamingTermMappings` (`auditMarkdownNaming`) with `scripts/product-naming/registry.json` (27 approved renames) and legacy renames while respecting protected code ranges.
3. **Stage 3 — HANA DB-Native `TUTORIALS_AICORE` Vector + KG Retriever (`kg-retriever.js`)**:
   - **HANA (`#2810` forward rule):** Runs single-round-trip parameterized raw `db.run()` SQL using `VECTOR_EMBEDDING(CAST(? AS NVARCHAR(5000)), 'QUERY', 'text-embedding-3-small.1', TUTORIALS_AICORE)` + `COSINE_SIMILARITY` over `COM_SAP_DEVELOPERS_IMS_CONCEPTS` and `COM_SAP_DEVELOPERS_IMS_TUTORIALEMBEDDING` joined to `COM_SAP_DEVELOPERS_IMS_TUTORIALS`. Never mixes HANA BLOBs with metadata in CDS QL.
   - **SQLite / Fail-Open Fallback:** Uses `computeKgSignal()` (`packages/kg/search-kg-signal.js`) + lexical search over `Concepts`, `ConceptEdges` (`requires`/`relatedTo`), `TutorialConceptLinks`, `Tutorials`, and published `Missions`.
   - **Optional Developer Memory (`#3476`):** For signed-in callers opting in when `ChatSettings.memoryEnabled` is ON, loads active `DeveloperMemories` via `srv/lib/memory/memory-store.js#listActiveMemories`.
4. **Stage 4 — Compiler (`blueprint-compiler.js` / `llm-synthesizer.js`)**:
   - **Blueprint Mode (0 LLM):** Deterministic 5-section Markdown + Anthropic-style XML compiler (`<context>`, `<sap_grounding>`, `<constraints>`, `<deliverables>`, `<verification>`), `{{VARIABLE}}` extraction, and Joule Studio Dual Bundle compiler (`joule-studio-templates.js`).
   - **AI Synthesis Mode:** Uses `@sap-ai-sdk/orchestration` `OrchestrationClient` with forced tool-call `submitOptimizedPrompt` and `resolveChatLlmSettings({ useCase: 'reasoning' })` (reusing the proven `srv/lib/code-check-llm.js` pattern with zero net-new SDK dependencies — evaluated against HANA `AI_CORE_REQUEST`, which does not yet provide forced JSON-schema tool-call validation or `ChatSettings` dynamic model parity). Degrades gracefully to `blueprint-fallback` if AI Core is unavailable.
5. **Stage 5 — Deterministic Post-Verifier & 0–100 Scorer (`verifier-scorer.js`)**:
   - Re-audits synthesized Markdown, XML, and Joule Studio bundle fields against SAP Naming Center rules and **auto-replaces any leaked deprecated SAP term**.
   - Intersects `groundedFrom[]` slugs strictly against the Stage 3 DB allowlist (`allowedSlugs`) so **zero hallucinated slugs or URLs** can survive.
   - Computes a deterministic 0–100 `qualityScore` across 4 sub-scores (25 pts each): `terminologyHygiene`, `knowledgeGrounding`, `architecturalConstraints`, and `actionabilityAndVariables`.

---

## 3. Visibility & Governance Boundaries (`#3384` / `#3480`)

- **Naming Center Sanitization:** All diagnostics pass through `projectPublicNamingDiagnostic()`, explicitly stripping every `EXCLUDED_NAMING_COLUMNS` field (`brandUrl`, `ppmsNumber`, `usageGuidance`, `usageNotes`, `namingHistory`, `incorrectTermsRaw`, `translatable`, `translationNote`, `onPriceList`, `embedding`, `embeddingVec`, `contentHash`, `ingestBatch`) and author-only `ruleSummary`.
- **Published-Only Content Grounding:** `Concepts` filter to `status = 'ACTIVE' AND publishedAt IS NOT NULL` (excluding `VETOED`/`RETIRED`/`MERGED`); `Tutorials` exclude `UNLISTED`, `ROLE_GATED`, `DELETED`, `ARCHIVED`, and `INACTIVE`; `Missions` require `published = true` and `status = 'ACTIVE'`.
- **Feature Flag:** Gated by `PROMPT_OPTIMIZER_ENABLED` (`ImsConfig` key `flag.promptOptimizer.enabled`, registered in `packages/core/feature-flags/registry.js`, default `false` in PROD; toggle live via `/admin-ui/`).

---

## 4. Dedicated 4-Step SAP Joule Studio Guided Flow

When **Target Runtime** is set to `joule-studio`, the left pane activates a 4-step `@ui5/webcomponents-fiori` `Wizard`:

1. **Step 1 — Solution Classifier:** Interactive 3-question recommender mapping use cases to `joule-skill`, `ai-agent`, `agent-extension`, or `n8n-workflow`.
2. **Step 2 — Outcome, Persona & Triggers:** Solution Name, auto-normalized `snake_case` Identifier, Business Outcome, SAP Reference Business Architecture domain, Target Persona, 3+ Positive Trigger Utterances, and Negative Intents.
3. **Step 3 — Tools, Grounding & Connectivity:** SAP Build Action Project, CAP OData V4 Service, MCP Server (`@cap-js/mcp`), SAP Integration Suite iFlow, SAP Task Center; Knowledge Grounding (`SAP BTP Document Grounding`, `SAP HANA Cloud Knowledge Graph & Vector Engine`, or `None`); Authentication (`Principal Propagation` vs `Technical User` + `{{BTP_DESTINATION_NAME}}`).
4. **Step 4 — Guardrails, HITL & Output:** Mandatory pre-call key validation gate, SAP Task Center HITL approval threshold (`{{APPROVAL_THRESHOLD_EUR}}`), Pre-/Post-Processing hooks, and structured response contract.

Compiles a **Dual Output Bundle**:
- **Tab 1 — Intent-Based Build Prompt** ready to paste into Next-Gen `Joule Work / <> Develop`.
- **Tab 2 — Copy-Ready Runtime Agent & Skill Configuration Pack** with per-field 1-click copy cards (`Name` & `Identifier`, routing `Description` checked by `lintJouleRoutingDescription`, `Expertise`, `Instructions`, `Additional Context`, and `Skill/Hook/MCP Binding Checklist`).

---

## 5. Standalone Frontend & Dual-MTA Hosted MCP Topology

- **Standalone SPA (`app/prompt-optimizer/`):** React 19 + `@ui5/webcomponents-react@2.29.1` + Zustand 5 + Vite 6 (`base: '/prompt-optimizer-ui/'`, `assetsInlineLimit: 0` for AppRouter CSP `font-src 'self'`, single `ui5` chunk in `manualChunks`). Local revision history (`max 30` snapshots, zero server PII) lives in browser `IndexedDB` (`src/lib/history-db.ts`).
- **1-Click Joule Handoff:** Uses `window.joule.openWithPrefill({ text, focus: 'input' })` from `/js/joule.js`, falling back to bounded `/?joule=open&joule_prompt=...` + clipboard copy.
- **Dual-MTA Hosted MCP:**
  - Main MTA (`tutorials-ims`, `.deploy/mta.yaml`): serves `/prompt-optimizer/`, `/prompt-optimizer-api/*`, anonymous `/mcp/search` (`analyze_and_ground_sap_prompt`), PAT `/mcp-pat/api` (`optimize_sap_prompt` — allows both `read` and `write` PATs), and curated prompt `srv/mcp/prompts/optimize_sap_prompt.md`.
  - MCP MTA (`tutorials-mcp`, `mta-mcp.yaml`): serves OAuth `/mcp-auth/api` (`McpDeveloperService.optimize_sap_prompt`), forwarding to `MainDeveloperService.optimizeSapPromptFor` (`@requires: 'InternalWrite'`, supporting both `actingSapId` and `PROVIDER_PRINCIPAL_MODE` `actingOwnerId` + `actorToken`) because `tutorials-srv-mcp` intentionally does not bind `tutorials-aicore`.
