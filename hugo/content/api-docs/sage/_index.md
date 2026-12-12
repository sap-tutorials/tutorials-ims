---
title: SAGE Tutorial Authoring Extension
description: Download, install, and operate the SAGE Visual Studio Code extension for authoring, previewing, validating, and publishing SAP Developer Tutorials.
weight: 45
sageDownload: true
---

> **Want a guided walkthrough with screenshots?** Follow the complete meta tutorial: **[Install and Set Up the Sage Tutorial Authoring Extension](/tutorials/sage-getting-started)**.

## Overview

**SAGE** is the official Visual Studio Code extension for SAP Developer Tutorial authors. It integrates directly with GitHub (`sap-tutorials`) and the Tutorials platform (IMS) so you can manage your tutorials from a single workspace without manual git choreography.

Key capabilities include:

- **Guided Workspace Setup Wizard** — clones your tutorial repositories (one repository per topic, or the QA `-Contribution` plus Production pair for topics not yet migrated to single-repo authoring) and authenticates with GitHub and the Tutorials platform.
- **My Tutorials Sidebar** — combines your assigned tutorials, unpublished drafts, GitHub issues, and active pull requests in one view.
- **In-Editor Live Preview** — renders a high-fidelity preview of your tutorial inside VS Code, including interactive validation questions (`rules.vr`).
- **Real-Time Validation** — checks front matter, IMS tags, image filename casing, and code block formatting on every save and surfaces diagnostics in VS Code's **Problems** panel.
- **Form-Based Front Matter Editor** — search and assign tags, pick a primary tag, and update metadata without hand-editing raw YAML.
- **One-Click QA Preview & Promote to Production** — for single-repo topics, pushes a branch, opens or updates one pull request (which builds the `/tutorials-qa/<slug>` preview) and squash-merges it to publish; for topics not yet migrated, commits to the QA repository and automates the upstream sync and pull request for Production.
- **Quiz Answer Editing** — in single-repo topics the Validation Rules Studio shows and saves the real quiz answers (stored in the platform, not in git).

## Prerequisites

Before installing and running SAGE, make sure you have:

1. **[Visual Studio Code](https://code.visualstudio.com/)** (Stable build for macOS or Windows) installed on your machine.
2. A personal **[GitHub](https://github.com/)** account with membership in the `sap-tutorials` organization.
3. **Content Author (`Tutorial.Author`)** access on the SAP Developers Tutorials platform (required both to download the `.vsix` above and to sign in from the extension).

## Installation Instructions

The SAGE extension is distributed as a `.vsix` package that you install directly into Visual Studio Code:

1. **Download the `.vsix` package** from the **[Download SAGE Extension](#download)** card at the top of this page (sign-in with an Author account is required).
2. Open **Visual Studio Code**.
3. Open the Command Palette via **View > Command Palette...** (or press `Ctrl+Shift+P` on Windows/Linux, `Cmd+Shift+P` on macOS).
4. Type `VSIX` and select **Extensions: Install from VSIX...**.
5. In the file dialog, select the `sage-tutorial-extension-<version>.vsix` file you downloaded and click **Install**.
6. Once installation finishes, click the **Sage owl icon** in the VS Code Activity Bar on the left side of the window to open the SAGE sidebar.

Alternatively, you can install the downloaded `.vsix` from a terminal using the VS Code CLI:

```bash
code --install-extension sage-tutorial-extension-<version>.vsix
```

## First-Time Workspace Setup

When you open the SAGE sidebar for the first time, click **Setup Workspace** (after VS Code finishes initializing extensions in the status bar) and follow the wizard steps:

### 1. Choose Your SAGE Directory

Select or create a local folder (for example, `sap-tutorials`) where SAGE will clone your tutorial repositories and store workspace metadata.

> **Tip:** On managed machines where `Documents` syncs automatically with OneDrive, pick a directory outside `Documents` (such as `C:\projects\sap-tutorials` or `~/projects/sap-tutorials`) to avoid syncing large git repositories.

### 2. Select Repository Groups

Each tutorial product area (repository group) lives in a public repository `<group>`. Topics that have **not yet moved** to single-repo authoring also have a private QA repository (`<group>-Contribution`). SAGE detects which model a group uses: a clone of `<group>` that contains `.github/workflows/tutorial-pr.yml`, a group listed in the `sage.singleRepoGroups` setting, or a `<group>` clone without a `<group>-Contribution` clone. Select the repository group(s) you author in and click **Next**. See [Single-repo authoring](https://github.com/sap-tutorials/tutorials-ims/blob/main/docs/authors/single-repo-workflow.md) for what changes.

### 3. Sign In to GitHub & the Tutorials Platform

1. Click **Sign in to GitHub** and approve the browser OAuth prompt with your tutorial-authoring GitHub account.
2. Click **Sign in to IMS** to authenticate with your SAP account via OAuth 2.0 + PKCE and allow the browser to redirect back to VS Code (`vscode://sap-tutorials.sage-tutorial-extension/oauth/callback`).

### 4. Complete Setup & Initialize Session

1. Click **Complete Setup**. SAGE will clone the repository for each selected group. For topics not yet migrated it also forks the Production repository (if needed) and clones the QA (`-Contribution`) repository.
2. Once cloning finishes, **completely close and reopen VS Code**.
3. Open the SAGE sidebar and click **Initialize your Sage session** if prompted. SAGE will load your assigned tutorials, issues, and pull requests into three sidebar panels: **My Tutorials**, **My GitHub Issues**, and **My Pull Requests**.

## Operating SAGE

### My Tutorials View

Each item in **My Tutorials** displays the tutorial's slug (or title — click the **ABC** button in the panel header to toggle) along with its lifecycle status (**In Production**, **Needs Review**, **New - Unpublished**).

- **Left-click** a tutorial to open its Markdown file in the editor.
- **Right-click** a tutorial to open the context menu:
  - **Preview** — opens the live preview panel inside VS Code
  - **QA Preview** — opens the tutorial on `/tutorials-qa/<slug>` in your browser (single-repo topics: after your pull request has built it)
  - **Edit Front Matter** — opens the visual YAML front matter editor
  - **Edit Validation Rules** — opens or creates `rules.vr` (single-repo topics: the studio fills in the real answers from the platform and saves only the `@stored-in-ims` placeholder to disk)
  - **Reveal in Explorer** — highlights the tutorial folder in the VS Code file tree
  - **Commit to QA** — stages, commits, and pushes changes to the `-Contribution` repo (topics not yet migrated)
  - **Promote QA to Production** — single-repo topics: pushes a `tutorial/<slug>-update` branch, opens or updates the single pull request, and offers **Open QA Preview** and **Squash & Merge to Prod**; topics not yet migrated: syncs your Production fork and opens a pull request
  - **Mark as Reviewed** — records a freshness review timestamp for the tutorial

### In-Editor Live Preview

1. Right-click a tutorial in **My Tutorials** and select **Preview**, or run **Sage: Preview Current File** from the Command Palette.
2. Review step formatting, callouts, images, and interactive validation questions side-by-side with your Markdown source.
3. Click **Reset Preview** at the top of the preview panel to reset validation question state while testing.

### Real-Time Validation & Problems Panel

Every time you save (`Ctrl+S` / `Cmd+S`), SAGE validates your tutorial and reports issues in VS Code's **Problems** panel (**View > Problems**), including:

- Missing required front matter fields
- Unknown or invalid tags
- Image filename case mismatches (which cause broken images on case-sensitive Linux servers)
- Code blocks with blank lines adjacent to fence markers

Click any diagnostic in the **Problems** panel to jump straight to the offending line.

### Editing Front Matter

1. Right-click the tutorial in **My Tutorials** and choose **Edit Front Matter**.
2. Search the cached tag catalog to add tags, click a tag to set it as `primary_tag`, and adjust `time`, `author_name`, or `author_profile`.
3. Click **Save** to write the updated YAML front matter back to the Markdown file.

### Committing to QA & Promoting to Production

**Single-repo topics.** Run **Promote QA to Production** on the tutorial. SAGE syncs your quiz answers to the platform, pushes the branch, and opens or updates one pull request on `sap-tutorials/<group>`. The pull request builds the QA preview (`/tutorials-qa/<slug>`, about 90 seconds; a comment with the link is posted on the PR). When it looks right, use **Squash & Merge to Prod**. This needs a SAGE version that includes single-repo support (the release after 2.1.3).

**Topics not yet migrated (legacy dual-repo).**

1. **Commit to QA:** Right-click the tutorial and select **Commit to QA**. Choose the modified files (Markdown, images, `rules.vr`), check **Automatically sync** to push immediately, and click **Commit Changes**.
2. **Promote QA to Production:** Once verified in QA, right-click the tutorial and select **Promote QA to Production**. SAGE syncs your Production fork with upstream, copies the tutorial files from `-Contribution` to your fork, commits, and opens a pull request against the canonical Production repository for curator review.

## Learn More

For a complete step-by-step walkthrough with screenshots and validation checks, take the dedicated tutorial:

- **[Install and Set Up the Sage Tutorial Authoring Extension](/tutorials/sage-getting-started)**
