---
title: Your Profile Page
description: Manage learning preferences, link your SAP Community profile, view completions, and mint Personal Access Tokens on /me/.
---

# Your profile page

The `/me/` page shows these sections:

1. **Learning Preferences** - your branching preferences (`role`, `deployment`, `cloud`) and your SAP Community profile link.
2. **Recent Activity** - a timeline of your 10 most recent tutorial, group, mission, and event completions.
3. **All Completions** - a sortable and filterable list of every tutorial you've finished.
4. **API Tokens** - a link to [Personal Access Tokens](#personal-access-tokens-me-tokens).
5. **Merge history from another account** - a link to [account merge](#merging-history-from-another-account).

Each section can be collapsed independently; your collapsed/expanded state survives a refresh (saved per-device in your browser).

## Linking your SAP Community profile

Inside **Learning Preferences**, look for "SAP Community profile". Paste either your numeric community ID (e.g. `123456`) or your community login slug (e.g. `j_doe`), then click "Link profile".

Once linked, your community avatar replaces the initials in the top-right of every tutorial page, and a "View community profile ↗" link appears in the user menu.

> **You need at least one public post on community.sap.com** for the link to resolve. The lookup uses the anonymous search API, which only knows about users who have authored a message.

To unlink, click "Unlink" on the linked chip. You can re-link any time.

## Merging history from another account

Each sign-in provider (SAP ID, GitHub, Google, Hugging Face, LinkedIn) creates its own account, and the same email address does not automatically join them. If you learned under another account, open `/me/merge/` (linked from the profile page) to move that account's completions and progress into the one you're signed in as:

1. Enter the email address of the other account and choose **Send verification email**.
2. Open the link in that email **while signed in as the account you want to keep**. The link expires after 30 minutes.
3. Choose **Confirm merge**. The merge is permanent and cannot be undone.

The response is the same whether or not the other account exists, and requests are rate-limited.

## Personal Access Tokens (`/me/tokens/`)

If you hold the **Tutorials MCP Users** (or **Tutorials Admin**) role collection, you can manage Personal Access Tokens at `/me/tokens/` for programmatic access to the [MCP server](mcp-quickstart.md) and [API surfaces](api-consumption.md). Tokens are shown once at creation time and can be revoked at any time from the same page.
