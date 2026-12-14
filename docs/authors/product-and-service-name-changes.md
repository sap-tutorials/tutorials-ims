---
title: Product and Service Name Changes — Tranches 1 and 2
description: Approved names and usage guidance for authors updating SAP Developers content.
---

# Product and service name changes: Tranches 1 and 2

> [!WARNING]
> **Do not take these new names live until the end of February 2027.** Both tranches are approved for planning and preparation, but authors must **not** publish the new names to live public content on Developers.sap.com until the end of February 2027. You may stage updates in draft branches, pull requests, or QA previews, but hold merging and production publication until then.

**Status: approved — hold live publication until the end of February 2027.** Both tranches were confirmed approved by the platform owner on 3 December 2026, with public go-live deferred until the end of February 2027. Use the names below when preparing updates, and do not take them live before the end of February 2027.

<a href="/tutorials-ims/downloads/product-and-service-name-changes.docx" download>Download the Word version</a> for sharing with authors. The [Markdown source for this page](https://github.com/sap-tutorials/tutorials-ims/blob/DEV/docs/authors/product-and-service-name-changes.md) is maintained in GitHub; the Word document was updated on 14 December 2026 to reflect the end-of-February 2027 go-live hold.

**Source:** `BTP_BAIP_names.xlsx`, tabs **Tranche 1** and **Tranche 2**, supplied on 3 December 2026. This guide covers all 27 entries: 16 in Tranche 1 and 11 in Tranche 2. Other workbook tabs are outside this guide. Naming links below lead to the [SAP Naming Center request](https://brand.sap.com/naming-center/requests/10022) and may require SAP access.

The new parent name in every entry is **SAP Business AI Platform**. Many individual names deliberately use **on SAP platform**, with lowercase **platform**. Keep that wording; substituting the parent name inside a service name changes the approved name. The two tabs do not contain a separate general-purpose naming rule for every occurrence of “BTP” or a launch date; for Developers.sap.com, do not take the new names live until the end of February 2027.

## What authors should update

Review titles, summaries, introductions, prerequisites, instructions, tables, link text, captions, alternative text, descriptions, and quiz wording. This applies to tutorials, missions, groups, topic pages, product pages, event pages, profiles, and any other content you maintain on Developers.sap.com. Review diagrams, screenshots, video descriptions, transcripts, and downloadable documents too.

Use the full name at first mention in body text. Use a shorter form only where the entry's guidance allows it and the meaning stays clear. Preserve distinctions between a runtime and an environment, and between hyperscaler, private cloud, and partner-managed variants.

For instructions that quote an actual screen, menu, service tile, command, or technical identifier, keep the text readers must use. If the interface still shows an old name, explain the difference in surrounding prose. Change a link's visible label when needed, and check that its destination still works. A naming change by itself does not require changing URLs, tutorial filenames, repository names, package names, API fields, service offerings, or executable examples.

## Tranche 1: approved names

The row column refers to the original worksheet. Names marked with an asterisk apply an explicit editorial instruction in its **New Name** cell; the instruction itself is not part of the name.

| Row | Previous name | Name to use |
| --- | --- | --- |
| 2 | OAuth 2.0 on SAP BTP | [OAuth 2.0 service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23198) |
| 3 | Object Store on SAP BTP | [Object Store service on SAP platform](https://brand.sap.com/naming-center/requests/10022) |
| 4 | PostgreSQL on SAP BTP, hyperscaler option | [PostgreSQL on SAP platform, hyperscaler option](https://brand.sap.com/naming-center/requests/10022#23205) * |
| 5 | Redis on SAP BTP | [Redis service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23203) |
| 6 | Redis on SAP BTP, hyperscaler option | [Redis service on SAP platform, hyperscaler option](https://brand.sap.com/naming-center/requests/10022#23206) |
| 7 | SAP Alert Notification service for SAP BTP | [SAP alert notification service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23175) * |
| 8 | SAP Application Logging service for SAP BTP | [SAP Application Logging service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23178) |
| 9 | SAP BTP, Cloud Foundry runtime | [Cloud Foundry runtime on SAP platform](https://brand.sap.com/naming-center/requests/10022#23210) |
| 10 | SAP BTP, Kyma runtime | [Kyma runtime on SAP platform](https://brand.sap.com/naming-center/requests/10022#23211) * |
| 11 | SAP Cloud Management service for SAP BTP | [SAP Cloud Management service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23230) |
| 12 | SAP HANA service for SAP BTP | [SAP HANA service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23213) |
| 13 | SAP HTML5 Application Repository service for SAP BTP | [SAP HTML5 Application Repository service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23232) |
| 14 | SAP Monitoring service for SAP BTP | [SAP Monitoring service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23236) |
| 15 | SAP Solution Lifecycle Management service for SAP BTP | [SAP Solution Lifecycle Management service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23226) |
| 16 | SAP Usage Data Management service for SAP BTP | [SAP Usage Data Management service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23227) |
| 17 | Dynatrace Agent Activation for SAP BTP | [Dynatrace Agent Activation service on SAP platform](https://brand.sap.com/naming-center/requests/10022#23196) |

### Short forms and usage

| Entry | Subsequent mentions and other guidance |
| --- | --- |
| OAuth 2.0 | “OAuth 2.0 service” or “service.” Cockpit/catalog tile: “OAuth 2.0.” Do not add SAP at the beginning or abbreviate as OA 2.0. |
| Object Store | “Object Store service” or “service.” Cockpit/catalog tile: “Object Store.” Do not add SAP at the beginning or abbreviate as OSS. |
| PostgreSQL hyperscaler option | “Hyperscaler option” or “option” in context; lowercase “hyperscaler option” in body text. Do not add SAP at the beginning. The approved full name omits “service.” |
| Redis | “Redis service,” “Redis,” or “service.” Cockpit/catalog tile: “Redis.” Do not add SAP at the beginning or abbreviate as RS. |
| Redis hyperscaler option | “Hyperscaler option” or “option” in context; lowercase “hyperscaler option” in body text. Do not add SAP at the beginning. The full name includes “service.” |
| Alert notification | “Alert notification service” or “service” in context. Keep “service” when using the product name; use lowercase “alert notification service” within prose. Do not abbreviate as SAP ANS. |
| Application Logging | “Application logging service” or “service” in context. Keep “service” in the product name; do not abbreviate as SAP ALS. |
| Cloud Foundry runtime | Keep “runtime” after Cloud Foundry. Lowercase “runtime” in body text. Do not abbreviate as CF runtime or CFR. This entry does not prescribe an additional short name. |
| Kyma runtime | Keep “runtime” after Kyma. Lowercase “runtime” in body text. Cockpit/catalog tile: “Kyma Runtime.” Do not add SAP at the beginning or abbreviate as KRS. Apply the explicit instruction to remove “service”; see the source clarification below. |
| Cloud Management | “Cloud management service” or “service” in context. Keep “service” in the full name. Cockpit/catalog tile: “Cloud Management Service.” Do not abbreviate as SAP CMS or SCMS. |
| SAP HANA service | “Service” after first mention. Keep “service” when using the product name. This entry refers to the SAP HANA service; it does not rename SAP HANA or SAP HANA Cloud. |
| HTML5 Application Repository | “Service” in context. Keep “service” when using the product name; do not abbreviate as SAP HTML5 ARS. |
| Monitoring | “Monitoring service” or “service” in context. Keep “service” in the full name; do not abbreviate as SAP MS or SMS. |
| Solution Lifecycle Management | “Solution lifecycle management service” or “service” in context. Keep “service” when using the product name; do not abbreviate as SAP SLMS or SSLMS. |
| Usage Data Management | “Usage data management service” or “service” in context. Keep “service” when using the product name; do not abbreviate as SAP UDMS or SUDMS. |
| Dynatrace Agent Activation | “Dynatrace Agent Activation service” or “service.” Cockpit/UI tile: “Dynatrace Agent Activation.” Do not abbreviate as DAAS or DAA. |

The quoted short forms above may begin with a capital letter for readability in the table. In body text, follow the worksheet's lowercase common-word guidance. Title case is permitted where required by the UI; a cockpit short name is not automatically a short name for an unrelated article heading.

## Tranche 2: approved names

For the two PostgreSQL entries, the worksheet separates the **New Name** from the descriptor **service** required at first mention. Both forms are shown.

| Row | Previous name | Name to use |
| --- | --- | --- |
| 2 | SAP BTP Administrator's Guide | [SAP Business AI Platform Administration Guide](https://brand.sap.com/naming-center/requests/10022#26380) |
| 3 | SAP BTP Developer's Guide | [SAP Business AI Platform Developer's Guide](https://brand.sap.com/naming-center/requests/10022#25634) |
| 4 | SAP BTP, Cloud Foundry environment | [Cloud Foundry environment on SAP platform](https://brand.sap.com/naming-center/requests/10022#23207) |
| 5 | SAP BTP, Kyma runtime, private cloud edition | [Kyma runtime on SAP platform, private cloud edition](https://brand.sap.com/naming-center/requests/10022#27407) |
| 6 | SAP BTP, partner-managed edition | [SAP platform, partner-managed edition](https://brand.sap.com/naming-center/requests/10022#23190) |
| 7 | MCP server for SAP BTP administration | [MCP server for SAP platform](https://brand.sap.com/naming-center/requests/10022#27341) |
| 8 | PostgreSQL on SAP BTP | [PostgreSQL on SAP platform](https://brand.sap.com/naming-center/requests/10022#23200). First mention: **PostgreSQL service on SAP platform**. |
| 9 | PostgreSQL on SAP BTP for partners | [PostgreSQL on SAP platform, partner-managed edition](https://brand.sap.com/naming-center/requests/10022#23204). First mention: **PostgreSQL service on SAP platform, partner-managed edition**. |
| 10 | SAP Alert Notification service for SAP BTP, partner-managed edition | [SAP alert notification service on SAP platform, partner-managed edition](https://brand.sap.com/naming-center/requests/10022#23176) |
| 11 | business notifications option for SAP Alert Notification service for SAP BTP | [business notifications option for SAP alert notification service on SAP platform](https://brand.sap.com/naming-center/requests/10022#25223) |
| 12 | multi-cloud foundation for SAP BTP | [multi-cloud foundation for SAP platform](https://brand.sap.com/naming-center/requests/10022#23331) |

### Short forms and usage

| Entry | Subsequent mentions and other guidance |
| --- | --- |
| Administration Guide | “Administration guide” or “guide.” Do not abbreviate as SAP BAIP Admin Guide, SAP BAIP AG, or SBAIPAG. |
| Developer's Guide | “Developer's guide” or “guide.” Keep the apostrophe. Do not abbreviate as SAP BAIP Developer's Guide, SAP BAIP DG, or SBAIPDG. |
| Cloud Foundry environment | “Cloud Foundry environment” or “environment” in context. Place “environment” directly after Cloud Foundry. Do not add SAP at the beginning or abbreviate as CFE. |
| Kyma private cloud edition | “Kyma runtime” in context. Lowercase “runtime” and “private cloud edition” in body text; retain the edition when necessary to distinguish variants. Do not abbreviate the edition as PCE. The worksheet also permits “service” as a generic subsequent reference. |
| Partner-managed platform edition | In body text, “partner-managed edition of SAP platform”; then “partner-managed edition” or “edition.” Lowercase “platform” and “partner-managed edition.” Do not abbreviate as SAPP PME or SAPP PM edition. |
| MCP server | “MCP server” or “server.” Spell out **Model Context Protocol** early in the content. Lowercase “server” and “platform.” Do not abbreviate further as MCPS for SAPP. |
| PostgreSQL | After the first mention with “service,” use “PostgreSQL service,” “PostgreSQL,” or “service” in context. Cockpit/UI tile: “PostgreSQL.” Preserve the spelling and word order; do not abbreviate as PSQL. |
| PostgreSQL partner-managed edition | After the first mention with “service,” use “PostgreSQL service,” “PostgreSQL,” or “service” in context. Cockpit/UI tile: “PostgreSQL for Partners.” Retain the edition where needed to distinguish variants. A price-list capacity form is “PostgreSQL on SAP platform, partner-managed edition (20 GB).” |
| Alert notification partner-managed edition | “Alert notification service” or “service” in context. Keep “service” when using the product name. Lowercase the common words, and do not abbreviate the name or edition. |
| Business notifications option | “Business notifications option” or “option” in context. Lowercase the common words in body text. Do not abbreviate as BNO or abbreviate the associated service. |
| Multi-cloud foundation | “Multi-cloud foundation” or “foundation.” Lowercase “multi-cloud foundation” and “platform” in body text. |

## Capitalization, translation, and source clarifications

Use the capitalization in the approved names. Keep “service,” “runtime,” “environment,” “platform,” “hyperscaler option,” and edition wording lowercase in body text unless the term begins a sentence. Where the worksheet explicitly permits title case for a UI tile, follow that UI convention. Preserve embedded names such as **SAP**, **Cloud Foundry**, **Kyma**, **PostgreSQL**, **Redis**, and **Dynatrace**.

All 27 entries are marked translatable. The worksheet says to translate the name **except the SAP brand, third-party brands, and embedded product names**. Use the approved localized terminology; do not translate technical identifiers.

The workbook includes editorial residue. This guide handles it as follows:

- **Tranche 1, row 4:** the New Name says “remove service - name change.” The name shown here is **PostgreSQL on SAP platform, hyperscaler option**. This does not remove the first-mention descriptor from the distinct PostgreSQL entries in Tranche 2.
- **Tranche 1, row 7:** the New Name says “change to lowercase - name change.” Use **SAP alert notification service on SAP platform**. Older capitalized examples remain in the definition and usage cells; use the new capitalization for author prose.
- **Tranche 1, row 10:** the New Name says “remove service - do name change.” Use **Kyma runtime on SAP platform**. The usage cell retains “service” wording and an open question about a tile name. The explicit removal instruction governs the full name; quote an actual UI tile as it appears and refer unresolved tile wording to the naming owner.
- **Tranche 2, row 7:** the usage cell labels the exact new name “MCP server for SAP platform” as incorrect. This is inconsistent with its New Name cell. Use the New Name shown in this guide; request a correction to the example from the naming owner.
- **Tranche 2, row 9:** an “incorrect spelling” list includes the correct spelling “PostgreSQL.” Preserve **PostgreSQL** as shown in the approved name and first-mention example.
- **Alert notification clients:** Tranche 1 retains old client-name examples. GitHub identifiers such as `alert-notification-node`, `alert-notification-java`, and `alert-notification-python` remain literal identifiers. Describe the client using the updated service name in prose; confirm any formal client product name with its owner.

These are source clarifications, not indications that the tranches are awaiting approval. The naming owner should reconcile the contradictory examples in the workbook/Naming Center.

## Checking names with platform tools

The platform keeps a searchable copy of the SAP Naming Center catalog (canonical names, approved abbreviations, public definitions, and historical renames; #3384). It is broader than the 27 entries above, which remain the authoritative guidance for the BTP and SAP Business AI Platform renames. Use the tools below as a lookup aid, not a replacement for the Naming Center.

| Tool | Who can use it | What it does |
| --- | --- | --- |
| `lookupNaming` action on `AuthorService` (`/author`) | Authors (`Tutorial.Author`) | Looks up a term and returns the canonical name and author-facing guidance |
| `auditMarkdownNaming` action on `AuthorService` | Authors (`Tutorial.Author`) | Takes tutorial Markdown and returns naming diagnostics for outdated terms, skipping protected ranges such as code |
| `getNamingBundle` function on `AuthorService` | Authors (`Tutorial.Author`) | Returns the naming rule bundle, with ETag support, for editor tooling |
| `lookup_sap_term` MCP tool on `/mcp/search` | Anyone (public) | Returns public-safe entries only; author-only guidance is never exposed |
| `GET /build/glossary` | Anyone (public) | Glossary feed that merges the site glossary with public-safe Naming Center entries |

Joule's tutorial search also maps a query that is exactly a known older name to the current canonical name.

Center admins refresh the catalog with the `importNamingWorkbook` action on `AdminService` (upload a Naming Center `.xlsx` export; supports dry run) or, from a workstation, `npm run seed-naming` (dry run by default; `-- --commit` to apply). The importer is idempotent and keyed on the Naming Center request ID, so curated overlay fields survive re-imports. The `linkNamingToConcepts` action links catalog entries to platform concepts. For the content-wide rollout plan across all page families, see the [product naming update plan](../developers/operations/product-naming-update-plan.md).

## Author review checklist

1. Identify the entry and variant your content describes, and use its approved full name at first mention.
2. Review all reader-visible text, metadata, quizzes, links, and media in your content. Use permitted short forms consistently.
3. Check quoted screen labels and runnable instructions against the product. Preserve working technical identifiers and existing public URLs.
4. For tutorial changes, edit the upstream repository, follow the [normal pull request process](branch-protection-and-pull-requests.md), and [preview the tutorial](writing-tutorials.md) (in a [single-repo](single-repo-workflow.md) topic the PR itself gives you the QA preview). Remember `rules.vr` quiz wording: in a migrated repo edit question and option text only and leave `[ ]` and `@stored-in-ims` as they are. **Do not merge or publish the new names live until the end of February 2027** — keep changes in draft PRs or QA previews until then. For other pages, stage the change with the page or catalog owner through its normal editorial workflow and hold live release until the end of February 2027.
5. Ask a reviewer to check the product variant, capitalization, first mention, and instructions. Once the names go live at the end of February 2027, verify the public page and its linked assets after publication. Record any historical or externally controlled wording that must remain, with a reason.

## Message authors can share

> Tranche 1 and Tranche 2 of the product and service naming changes are approved, **but do not take the new names live until the end of February 2027**. Please use the naming guide to prepare and stage updates to the Developers.sap.com content you own—including titles, descriptions, body text, link labels, quizzes, and media—and hold merging or publishing them to live public pages until the end of February 2027. When preparing your updates, use the full name at first mention and the permitted short forms afterward, keep the approved “on SAP platform” wording, and preserve working URLs, commands, and technical identifiers. The naming guide lists all 27 entries and explains the few inconsistent examples in the source spreadsheet.
