---
title: Your Profile Page
description: Manage learning preferences, link your SAP Community profile, view completions, and mint Personal Access Tokens on /me/.
---

# Your profile page

The `/me/` page shows three main sections:

1. **Learning Preferences** — your branching preferences (`role`, `deployment`, `cloud`) and your SAP Community profile link.
2. **Recent Activity** — a timeline of your 10 most recent tutorial, group, mission, and event completions.
3. **All Completions** — a sortable and filterable list of every tutorial you've finished.

Each section can be collapsed independently; your collapsed/expanded state survives a refresh (saved per-device in your browser).

## Linking your SAP Community profile

Inside **Learning Preferences**, look for "SAP Community profile". Paste either your numeric community ID (e.g. `123456`) or your community login slug (e.g. `j_doe`), then click "Link profile".

Once linked, your community avatar replaces the initials in the top-right of every tutorial page, and a "View community profile ↗" link appears in the user menu.

> **You need at least one public post on community.sap.com** for the link to resolve. The lookup uses the anonymous search API, which only knows about users who have authored a message.

To unlink, click "Unlink" on the linked chip. You can re-link any time.

## Personal Access Tokens (`/me/tokens/`)

If you hold the **Tutorials MCP Users** (or **Tutorials Admin**) role collection, you can manage Personal Access Tokens at `/me/tokens/` for programmatic access to the [MCP server](mcp-quickstart.md) and [API surfaces](api-consumption.md). Tokens are shown once at creation time and can be revoked at any time from the same page.
