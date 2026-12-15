# AuthorService architecture

> Service path: `/author`. Auth: `@requires: 'Tutorial.Author'`. Source: `srv/author-service.cds`.

## Overview

`AuthorService` is the OData V4 surface for tutorial authors. It exposes a read-only view of the author's own tutorials (`MyTutorials`), the tag taxonomy (`Tags`), branch analytics, and a handful of actions (review/snooze/OS-variant generation/slug-availability check).

The service is consumed by:

- The Sage VS Code extension (primary consumer).
- The admin shell at `/admin-ui/` (indirectly — most admin reads go through `AdminService`).

## Entities

| Entity | Shape | Notes |
|---|---|---|
| `Tutorials` | projection on `Tutorials` (ID, slug, title, primaryTag, status) | Read-only. Lightweight metadata only. |
| `Tags` | projection on `Tags` with virtual `actualTag` | `actualTag` is HANA-native `SUBSTR_AFTER(name, '>')`. |
| `MyTutorials` | projection on `MyTutorialsView` | Filtered to `ownerUserId == req.user.id` by a before-handler. |
| `AnalyticsBranchPerformance` / `AnalyticsBranchTopPick` | aggregated branch analytics | See `srv/analytics-service.cds` for the canonical definition. |

## Actions

| Action | Inputs | Returns | Notes |
|---|---|---|---|
| `reviewTutorial` | `tutorialId : UUID` | `{ reviewedDate, notificationNumber }` | Owner-only. Resets the 4-nag state. |
| `snoozeTutorial` | `tutorialId, days` | `{ notificationDate, notificationNumber }` | Owner-only. Pushes the next nag out. |
| `generateOsVariants` | `sourceMarkdown, sourceOS, targetOSes, context` | `{ variants, model, tokensUsed, requestId }` | Per-user rate-limited (60/hr). |
| `isSlugAvailable` | `slug : String` | `Boolean` | Server-side case-insensitive uniqueness check. UX hint, not a lock. |
| `getNamingBundle` (function) / `lookupNaming` / `auditMarkdownNaming` | `etag` / `query, limit` / `markdown` | Naming bundle (rules + entries, ETag-conditional) / lookup items / diagnostics | SAP Naming Center operations for the SAGE extension (#3384). |
| `generateChallengePreview` | `stepBody, stepNumber, slug, mode` | `{ nodes, referenceAnswers, modelName, ... , errorReason }` | On-demand AI challenge-widget preview for authors (#2441). Challenge widgets are opt-in via `[CHALLENGE_*]` in `rules.vr`. |
| `hydrateRulesVr` | `slug, rulesVrContent` | `{ hydratedContent, foundRules }` | Single-repo (#1729, #3423, #3483). Owner-gated (with `Admin` bypass on `AuthorService`). Fills the sanitized `rules.vr` (`[ ]` + `@stored-in-ims`) back with the real answers from HANA (overlaying pending `StagedRulesVrAnswers` on top of live Production rows) so the author can edit them. 404 if the tutorial slug is unknown; 403 if the caller is neither tutorial owner nor `Admin`. |
| `saveRulesVrAnswers` | `slug, rulesVrContent` | `{ sanitizedContent, savedValidationRules, savedAiSpecs, hadCleartextAnswers }` | Single-repo (#1729, #3423, #3483). Owner-gated (with `Admin` bypass on `AuthorService`). Stages cleartext answers into `StagedRulesVrAnswers` (verifying fingerprints without mutating live Production tables) and returns the sanitized content to write to disk. 404 if unknown slug; 403 if non-owner; 409 on sentinel fingerprint mismatch. |

## SAGE surface: `AuthorSageService`

The SAGE VS Code extension is served by a separate, isolated service `AuthorSageService` (`srv-sage/author-sage-service.cds`, also mounted at `/author`) on the `tutorials-srv-sage` app of the `tutorials-sage` MTA. It is `@requires: 'authenticated-user'` (the SAGE tokens are IAS/SAP-default OAuth tokens that carry no XSUAA scopes) and exposes only what SAGE uses: `MyOwnedTutorials`, `Tags`, `isSlugAvailable`, `reviewTutorial`, `snoozeTutorial`, the Naming Center operations, and `hydrateRulesVr` / `saveRulesVrAnswers`. Same request/response shapes as `AuthorService` for the shared operations. Both `hydrateRulesVr` and `saveRulesVrAnswers` assert that the caller owns the tutorial via `MyTutorialsView` in **all** principal modes (`legacy`, `capture`, `strict`), returning 404 for unknown slugs and 403 otherwise (#3423). Neither exposes `rebuildContent` or other AI features by design.

The same `hydrateRulesVr` / `saveRulesVrAnswers` logic lives in `packages/core/rules-vr-ops.js` (surfaced via `srv/lib/rules-vr-serializer.js`) and is shared by both services.

## #385 PR-3 field renames (2026-06-21)

The `MyTutorials` entity in `AuthorService` underwent renames as part of unifying field names with Sage's expectations. Consumers migrating from the previous schema can use this table:

| Old name (pre-PR-3) | New name (post-PR-3) | Notes |
|---|---|---|
| `ownerName` | `owner` | Pure rename; underlying `TutorialMeta.owner` column unchanged. |
| `lastNotificationDate` | `notificationDate` | Pure rename; applies to `MyTutorials` AND `snoozeTutorial` action return. Underlying `TutorialMeta.lastNotificationDate` column unchanged. |
| `outdated` | _(deleted)_ | Use `daysSinceReview` with a client-side threshold (Sage owns the UX). |
| _(none — new)_ | `repositoryName` | Repo group name from `TutorialRepositories` (#385 PR-1 schema, PR-2 backfill). NULL until backfill runs. |
| _(none — new)_ | `monitored` | Boolean: `true` iff `monitoredStatus === 'ACTIVE'`. |
| _(none — new)_ | `daysSinceReview` | Integer: `DAYS_BETWEEN(reviewedDate, NOW)`. Server-side `$filter`/`$orderby` supported. NULL when `reviewedDate` is NULL. |
| _(none — new on `Tags`)_ | `actualTag` | `Tags` virtual; HANA-native `SUBSTR_AFTER(name, '>')`. Leaf after last `>`. |

### New action: `isSlugAvailable`

`isSlugAvailable(slug : String) returns Boolean` — server-side case-insensitive uniqueness check across all `Tutorials.slug`. Use before creating a new tutorial to surface conflicts to the user; the write-side `@assert.unique.slug` remains the source of truth at insert time.

The check is intentionally a UX hint, not a lock. A benign TOCTOU window exists between the check and a subsequent insert; the write-side constraint catches any race condition.

## Authorization

Service-level `@requires: 'Tutorial.Author'` is the base gate on `AuthorService`. All entities, actions, and read paths require the caller's `req.user.roles['Tutorial.Author']` to be true.

The `MyTutorials` projection additionally filters by `userId == callerUuid` via a `this.before('READ', ...)` handler. Ownership assertions (`assertOwnership` against `MyTutorialsView`, honouring `bestPriority IN (1, 2)` in `capture`/`strict` modes and `1..4` in `legacy` mode) are enforced in handlers (`srv/author-service.js` and `srv-sage/author-sage-service.js`) for `reviewTutorial`, `snoozeTutorial`, `rebuildContent`, `hydrateRulesVr`, and `saveRulesVrAnswers` (#3423).

- **Admins (`Admin` XSUAA scope):** On `AuthorService`, callers holding `Admin` bypass the per-tutorial ownership check on `hydrateRulesVr` and `saveRulesVrAnswers` for support and operational triage. `AuthorSageService` authenticates IAS tokens that carry no XSUAA `Admin` scope, so it enforces `assertOwnership` strictly without an `Admin` bypass.
- **Repository group maintainers:** IMS has no live repository-maintainer membership table (`TutorialRepositories` is legacy/unpopulated; repo write teams live in GitHub). Maintainers who are not attributed on a tutorial (`author_ID`, `TutorialContributors`, or `TutorialMeta.ownerEmail`/`owner`) edit `rules.vr` through the GitHub PR workflow (`tutorial-pr.yml`) or hold the platform `Admin` role on `AuthorService`.
