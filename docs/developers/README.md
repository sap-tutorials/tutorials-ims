---
title: Developers
description: Building and maintaining the SAP Tutorial Platform — architecture, operations, and reference for platform engineers.
---

# Developers — Building and Maintaining the Platform

You're in the right place if you're a platform engineer working on the tutorials-ims codebase: the CAP backend, AppRouter, Hugo site, build pipeline, deployment, or anything else under `srv/`, `app/`, `hugo/`, `approuter/`, or `scripts/`.

## Start here

- **[Getting Started](getting-started.md)** — local dev setup, folder map, scripts reference, environment variables, hybrid HANA workflow. Read this first if you're new.
- **[Security Review (2026-07)](security-review-2026-07.md)** — quarterly code-and-config security audit, findings, and remediations.

## Architecture

How the platform fits together. Read these when you need to understand a subsystem before changing it.

### Core platform & runtime

- [Runtime Architecture](architecture/runtime.md) — request flow across AppRouter, CAP services, HANA, and WebSocket transport
- [CAP Backend](architecture/cap-backend.md) — services, custom Express endpoints, scheduled jobs (`CronService`), and data model
- [Build Architecture](architecture/build.md) — fetch → parse → Hugo → chunked publish to HANA BLOBs (`ContentFiles` / `ContentCurrent`)
- [Frontend Apps](architecture/frontend-apps.md) — standalone `app/` SPAs (`admin-shell` with 50+ FE components, `analytics-explorer`, `display-app`, `drawings-ui`, `scanner`) and `hugo-apps/` Vue 3 islands
- [Approuter Static Serving](architecture/approuter-static-serving.md) — durable multi-instance static asset serving and convergence
- [CDN / Edge Caching](architecture/cdn-caching.md) — cacheable allow-list and publish-time purge
- [Authentication and Authorization](architecture/authentication.md) — XSUAA, IAS social & OIDC federation, `/sap-oauth` broker, JWT user resolution, scopes
- [`@PersonalData` Cascade](architecture/anonymization-cascade.md) — GDPR right-to-erasure anonymization cascade and audit logging
- [AuthorService](architecture/author-service.md) — author-scoped tutorial operations and ownership enforcement
- [Observability](architecture/observability.md) — metrics module, snapshots, and alerting
- [Scaling Playbook](architecture/scaling-playbook.md) — horizontal scaling constraints, Redis WebSocket adapter, and autoscaling roadmap

### Homepage, discovery & community

- [Developer Portal Homepage](architecture/homepage.md) — verb spine, shelves, events, videos, and SSR architecture
- [Homepage Explainer Popovers](architecture/homepage-explainers.md) — interactive "why it matters" popovers on verb and shelf headers
- [Homepage Personalization](architecture/homepage-personalization.md) — per-user verb reordering, "For you" row, and persona-tag filtering
- [Categories Classifier](architecture/categories-classifier.md) — hybrid embedding + LLM category classification
- [Developer Advocates](architecture/advocates.md) — advocate profiles, photo BLOB serving, and topic/content aggregation
- [Khoros Community Link](architecture/khoros-link.md) — SAP Community profile linking and avatar resolution
- [Tutorial PiP Step Window](architecture/tutorial-pip.md) — Picture-in-Picture pop-out step window for side-by-side tutorial reading

### AI, Joule, validation & Knowledge Graph

- [Joule Chat Architecture](architecture/joule.md) — chat orchestrator, tools, RAG, and step-context grounding
- [Joule Aurora Background](architecture/joule-aurora.md) — aurora mesh background animation
- [Validation Widget](architecture/validation-widget.md) — inline step validation quizzes
- [Free-Text Grader](architecture/free-text-grader.md) — server-side LLM grading for open-ended `[VALIDATE_N]` questions
- [AI-Authored Quizzes](architecture/ai-authored-quizzes.md) — build-time `[AUTOAUTHOR_*]` quiz generation from prose and video transcripts
- [Knowledge Graph](architecture/knowledge-graph.md) — concept extraction, property graph, PageRank, Louvain communities, and `/explore/`
- [HANA KG Engine Access](architecture/hana-kge-access.md) — RDF triple store and SPARQL access patterns on SAP HANA Cloud
- [Cross-Container Integration](architecture/cross-container-integration.md) — reusable HDI↔HDI cross-container playbook (grants, synonyms, `@cds.persistence.exists`)
- [MCP Server Architecture](architecture/mcp-server.md) — hosted Model Context Protocol server (`/mcp/*`, `/mcp-pat/*`, `/mcp-auth/*`, `/mcp-admin/*`)

## Operations

Runbooks and operational references. Read these when you need to deploy, test, rotate credentials, or troubleshoot.

### Deploy, release & topology

- [Deploy Checklist](operations/deploy-checklist.md) — definitive guarded deploy procedure (`npm run deploy -- --env <dev|qa|prod>`)
- [MTA Deployment](operations/mta-deployment.md) — full deploy runbook for the `tutorials-ims`, `tutorials-mcp`, and `tutorials-sage` MTAs
- [Deployment Topology](operations/deployment.md) — MTA modules, BTP service bindings, and AppRouter route table
- [Branching Strategy](operations/branching-strategy.md) — `DEV` integration branch vs. protected `main` release branch
- [HDI Deploy Checklist](operations/hdi-deploy-checklist.md) — safe HANA HDI schema deployment checklist
- [Draft Integrity Re-enable](operations/draft-integrity-reenable.md) — runbook for verifying HANA `ON DELETE CASCADE` constraints before enabling `draft_admin_integrity`
- [Production Readiness](operations/production-ready.md) — production BTP services and entitlements
- [Runtime Config](operations/runtime-config.md) — DB-backed runtime configuration singletons and feature flags
- [Activity Badges Redirects](operations/activity-badges-redirect.md) — redirect MTA for legacy SAP Community Activity Badges URLs

### Content pipeline, QA & moderation

- [Rebuild Content Workflow](operations/rebuild-content-workflow.md) — `catalog-only`, `slug-targeted`, and `full` rebuild modes + admin auto-trigger
- [Content Rollback](operations/content-rollback.md) — rolling back `ContentManifest` versions via `/content/rollback`
- [QA Channel Bootstrap](operations/qa-channel-bootstrap.md) — author-preview channel (`/tutorials-qa/*`) setup and operation (PR-driven previews on single-repo topics, `*-Contribution` sources for the rest)
- [Notify Workflow Install](operations/notify-workflow-install.md) — installing `notify-tutorials-ims.yml` across `sap-tutorials` source repos
- [Single-Repo Authoring (#1729)](../authors/single-repo-workflow.md) — PR = QA preview, Squash & Merge = production, quiz answers in HANA; rolling out topic-by-topic (see the issue for status)
- [Tutorial Markdown Lint](operations/tutorial-markdown-lint.md) — running and extending `npm run lint:tutorial-markdown`
- [Content Moderation Runbook](operations/content-moderation-runbook.md) — moderating external news, blog, and channel feeds
- [Product Naming Update Plan](operations/product-naming-update-plan.md) — rolling out SAP product and service rename tranches
- [Advocate Export / Import](operations/advocate-export-import.md) — exporting and importing Developer Advocate profiles and photos
- [Devtoberfest Selfie Assets](operations/devtoberfest-selfie-assets.md) — managing Devtoberfest selfie sticker and frame assets

### Auth, identity & access

- [IAS Setup](operations/ias-setup.md) — SAP Cloud Identity Services (IAS) setup and social/corporate IdP federation
- [SAGE IAS Setup](operations/sage-ias-setup.md) — dedicated IAS public PKCE client (`tutorials-sage-identity`) for the SAGE VS Code extension
- [Granite Security Remediation](operations/granite-security-remediation.md) — `sap.default` origin enforcement, `/sap-oauth` broker, and GitHub-OIDC hardening
- [Sign-In SSO Re-Auth Follow-Up](operations/signin-sso-reauth-followup.md) — IdP switching and SSO session edge cases
- [XSUAA Role Collection Assignment](operations/xsuaa-role-collection-assignment.md) — assigning `Tutorials Admin`, `Tutorials Author`, `Tutorials PreRelease`, and other role collections
- [Author Access to Admin UI](operations/author-admin-access.md) — granting scoped admin access to tutorial authors
- [BTP Role Migration](operations/btp-role-migration.md) — inventorying and restoring BTP role-collection assignments across subaccounts
- [Identity Dedup Reconciliation](operations/identity-dedup-reconciliation.md) — reconciling duplicate user identities across auth providers
- [Akamai `.well-known` Forward](operations/akamai-well-known-forward.md) — forwarding `/.well-known/*` discovery endpoints through Akamai
- [Consent CMP Rollback](operations/consent-cmp-rollback.md) — rolling back cookie consent management changes

### Secrets & credential rotation

- [Secrets Tracking](operations/secrets-tracking.md) — tracking credential metadata and owners without storing secret values in HANA
- [Credential Inventory and Policy](operations/credential-inventory-and-policy.md) — read-only secret coverage and daily 21/30-day expiry checks
- [Credential Rotation](operations/credential-rotation.md) — supported rotation commands, approvals, verification, rollback, and recovery
- [Rotate `CONTENT_API_KEY`](operations/rotate-content-api-key.md) — rotating the content publish/rollback bearer token in BTP Credential Store and CI
- [GitHub Dispatch PAT Rotation](operations/github-dispatch-pat-rotation.md) — rotating `GITHUB_DISPATCH_TOKEN` in BTP Credential Store
- [GitHub App Setup](operations/github-app-setup.md) — configuring the `sap-tutorials-builder` GitHub App
- [SMTP Credentials Rotation](operations/smtp-credentials-rotation.md) — rotating outbound mail credentials in BTP Credential Store
- [BTP Destinations (SCI / NGDS)](operations/btp-destinations.md) — destination names and credential rotation
- [Content-Publishing Credential Map](operations/content-publishing-credential-map.md) — DEV/CI content-publishing credential consumers and dependencies
- [Coordinated Credential Rotation](operations/coordinated-credential-rotation.md) — operational gate and readiness criteria for multi-consumer rotation
- [Credential Rotation Progress](operations/credential-rotation-progress.md) — delivery status and acceptance state of rotation adapters
- [Worked Rotation Examples](operations/credential-rotation-examples.md) — multi-store/multi-instance planning, approval, and recovery examples
- [AI Core Lifecycle Contract](operations/credential-aicore-lifecycle.md) — prepared-key lifecycle and recovery contracts for AI Core bindings
- [Execution Approval Renewal](operations/credential-approval-renewal.md) — signed, memory-only renewal of a frozen rotation scope
- [Physical-Resource Leases](operations/credential-resource-leases.md) — native-DB lease ownership and contention handling
- [Runtime Instance Verification](operations/credential-runtime-verification.md) — authenticated cached-material proofs across CF app instances
- [Coordinator Protocol](operations/credential-coordinator-protocol.md) — rotation checkpoints and proof gates
- [Credential Store Adapter](operations/credential-credstore-adapter.md) — BTP Credential Store conditional writes and recovery contract
- [Credential Tracking Adapter](operations/credential-tracking-adapter.md) — durable before-history and metadata reconciliation
- [GitHub Credential Proof](operations/credential-github-proof.md) — OIDC proof, repository-secret adapters, and bounded dispatch verification

### AI, Knowledge Graph & MCP operations

- [Joule Chat Admin Settings](operations/joule-chat-admin-settings.md) — configuring Joule models, RAG, grounding, and tool flags in `/admin-ui/#joule`
- [AI-Author CI Setup](operations/ai-author-ci-setup.md) — configuring AI Core secrets for build-time `[AUTOAUTHOR_*]` quiz generation
- [Phase 4 Code-Check Eval](operations/phase-4-codecheck-eval.md) — evaluating AI code-check grading quality
- [HANA AI Core Embeddings](operations/hana-aicore-embeddings.md) — DB-native `VECTOR_EMBEDDING` via `TUTORIALS_AICORE` remote source and PSE setup
- [KG Concept Operations](operations/kg-concept-operations.md) — publishing, merging, retiring, and curating Knowledge Graph concepts
- [KG Grantor Setup](operations/kg-grantor-setup.md) — cross-container HANA Knowledge Graph Engine grantor service setup
- [MCP Server Operations](operations/mcp-server.md) — operating, monitoring, and toggling the hosted MCP surfaces

### Testing, probing & troubleshooting

- [Testing Guide](operations/testing-guide.md) — unit, hybrid, smoke, and e2e test suites
- [Testing Endpoints](operations/testing-endpoints.md) — canonical UI, OData, REST, MCP, and WebSocket endpoint reference
- [Live Probing](operations/live-probing.md) — verifying fixes against bound services before deploying
- [Load Testing](operations/load-testing.md) — k6 load-testing profiles and benchmarks
- [A/B Comparison Runbook](operations/ab-comparison-runbook.md) — running and evaluating UI experiments
- [Agent Isolation Hooks](operations/agent-isolation-hooks.md) — local git/test hooks that protect workstation stability during AI-agent sessions
- [Scheduler Troubleshooting](operations/scheduler-troubleshooting.md) — recovering wedged CAP 10 outbox/cron jobs and inspecting `JobLastRun`
- [Gameboard PROD Data Troubleshooting](operations/gameboard-prod-data-troubleshooting.md) — diagnosing Devtoberfest gameboard progress discrepancies
- [Dedupe Step Rows](operations/dedupe-step-rows.md) — one-shot repair for duplicate `Steps` rows
- [Migration from IMS](operations/migration-from-ims.md) — legacy Java IMS data migration reference
- [Re-Migration Runbook](operations/re-migration-runbook.md) — re-syncing migrated data from legacy IMS
- [Postmortems](../postmortems/README.md) — blameless incident reviews ([2026-06-05 HDI Data Loss](../postmortems/2026-06-05-hdi-data-loss.md))

## Reference

Deep-dive technical references, gotcha catalogs, and Architecture Decision Records.

### Gotchas & platform conventions

- [`tutorials-ims` Gotchas](reference/tutorials-ims-gotchas.md) — comprehensive catalog of build pipeline, content store, KG flags, and runtime gotchas
- [CAP / CDS Gotchas](reference/cap-cds-gotchas.md) — failure modes in CAP services, CDS models, drafts, audit-logging, and OData
- [HANA / HDI / SQL Gotchas](reference/hana-hdi-gotchas.md) — failure modes in HANA SQL, LOB locators, HDI deploy artifacts, SPARQL, and `hdbgrants`
- [Vue Islands / Hugo / Vite Gotchas](reference/vue-islands-gotchas.md) — failure modes in the Hugo + Vite frontend pipeline
- [Test Hygiene](reference/test-hygiene.md) — scoped unit testing rules, mock patterns, and memory bounds
- [E2E Coverage Pattern](reference/e2e-coverage-pattern.md) — Playwright post-deploy smoke and e2e conventions
- [Key Design Decisions](reference/design-decisions.md) — fast-scan summary of core architectural rules
- [Architecture Decision Records (ADRs)](../decisions/README.md) — single-topic decision records ([0001](../decisions/0001-tutorial-html-in-hana-not-static.md)–[0006](../decisions/0006-authorship-vs-ownership-semantics.md))

### APIs, protocols & caching

- [MCP Server Tool Reference](reference/mcp-server.md) — complete tool, resource, and prompt reference for `/mcp/*`, `/mcp-pat/*`, `/mcp-auth/*`, and `/mcp-admin/*`
- [A2A Agent Consumption Guide](reference/a2a-instructions.md) — JSON-RPC 2.0 Agent-to-Agent protocol specification and skill reference
- [GraphQL API](reference/graphql-api.md) — GraphQL schema and query reference (`/graphql` and `/graphql-pat`)
- [HCQL Protocol Adapter Support](reference/hcql-support.md) — CAP 10.1+ HCQL endpoints (`/hcql/<svc>`) on authenticated services
- [`cds-caching` CDS-DB Store](reference/cds-caching-store.md) — HANA-backed `KeyvCDS` cache store and metrics
- [On-Read Fetch Caching](reference/on-read-fetch-caching.md) — caching patterns for external feeds and on-read resolvers
- [Publish Performance Spike (#2802)](reference/publish-performance-spike-2802.md) — throughput analysis and batching improvements for content publish

### AI, grading & Generative UI

- [AI Skills Catalog](reference/ai-skills-catalog.md) — index of every internal AI capability, its data sources, and feature flags
- [AI-Friendly Consumption](reference/ai-consumption.md) — `llms.txt`, `llms-full.txt`, `sitemap.md`, JSON-LD, and `Content-Signal` headers
- [`@cap-js/ai` Plugin](reference/cap-ai-plugin.md) — RPT-1 ValueList recommendations in Fiori Elements admin apps
- [Grading Context](reference/grading-context.md) — `[GRADING_CONTEXT]` domain-grounding blocks in `rules.vr` (answers themselves live in HANA on single-repo topics — see [Single-Repo Authoring](../authors/single-repo-workflow.md))
- [Challenge Widget Cost Sizing](reference/challenge-widget-cost-sizing.md) — token and cost model for interactive AI challenges
- [Generative UI Research](reference/generative-ui-research.md) — MCP Apps and `json-render` challenge-widget evaluation

### Subsystems, integrations & UI

- [External Channels Subsystem](reference/channels.md) — `Channels` data model, `seed-channels`, `/channels` directory, and verb-lane promotion
- [TechEd Sessions](reference/teched.md) — `TechEd*` entities, RainFocus ingest, and `/build/teched` feed
- [Discovery Center Integration](reference/discovery-center-integration.md) — syncing missions and services from SAP Discovery Center
- [Community Blog RSS Transport](reference/community-rss-transport.md) — fetching and classifying SAP Community blog RSS feeds
- [External Integrations](reference/external-integrations.md) — outbound integrations (GitHub, NGDS, Adobe Analytics, SCI, SMTP, AI Core)
- [Private & Pre-Release Tutorials](reference/private-tutorials-research.md) — `LISTED`, `UNLISTED`, and `ROLE_GATED` (`/tutorials-prerelease/*`) visibility tiers
- [Adding a Verb (Checklist)](reference/adding-a-verb.md) — step-by-step checklist for adding a new homepage verb lane
- [Theme Variants](reference/theme-variants.md) — building Horizon, Joule, Sapphire, and event themes
- [Iframe Allowlist](reference/iframe-allowlist.md) — permitted embed origins in tutorial markdown
- [Cookie & Storage Analysis](reference/cookie-and-storage-analysis.md) — inventory of cookies, `localStorage`, and `sessionStorage` keys
- [Sage Extension Migration](reference/sage-extension-migration.md) — VS Code Sage authoring extension integration and `/author/*` endpoints
