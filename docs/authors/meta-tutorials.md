# Meta Tutorials — the tutorials that teach you to write tutorials

Start with the [Tutorial Authoring mission](https://developers.sap.com/tutorials/mission-tutorial-authoring).
The published tutorials live in [sap-tutorials/meta-tutorials](https://github.com/sap-tutorials/meta-tutorials/tree/main/tutorials)
and are available at `https://developers.sap.com/tutorials/<slug>`.

Where drafts live depends on whether the repo has migrated to the
[single-repo model](single-repo-workflow.md) (see [Which authoring model is my repo on?](README.md#which-authoring-model-is-my-repo-on)).
In a **migrated** repo, draft changes are a pull request against `sap-tutorials/meta-tutorials`; the PR
branch is previewed at `/tutorials-qa/<slug>`. While `meta-tutorials` is **not yet migrated**, draft
changes live in the matching [meta-tutorials-Contribution repository](https://github.com/sap-tutorials/meta-tutorials-Contribution/tree/main/tutorials).
The QA author-preview channel at `/tutorials-qa/<slug>` uses the same rendering
pipeline before a change is promoted to production. QA access requires the
`Tutorial.Author` scope; see [Requesting QA channel access](README.md#requesting-qa-channel-access)
and [QA Channel Bootstrap](../developers/operations/qa-channel-bootstrap.md).
Public tutorial pages can be read without QA access.

## Recommended path

Use VS Code with Sage for new authoring work. Follow the main path below from
orientation through maintenance. The supporting and legacy references at the
end are for specific needs and sit outside the mission's completion path.

The modern feature tutorials use BTP and CAP scenarios to demonstrate syntax.
You can inspect the rendered examples and adapt their Markdown without setting
up those products. Product accounts and tools are needed only when you choose
to execute an example scenario.

### 1. Orientation

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [The Big Picture on Tutorials](https://developers.sap.com/tutorials/docs-tutorial-0-big-picture-2022) | 30 min | The purpose of tutorials, author responsibilities, and the authoring process. |

### 2. Set up your machine

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [Configure your machine for Tutorial Authoring](https://developers.sap.com/tutorials/docs-tutorial-1-getting-started-newv2) | 30 min | Plan your work and prepare the local authoring environment. |
| [Install and Set Up the Sage Tutorial Authoring Extension](https://developers.sap.com/tutorials/sage-getting-started) | 30 min | Install Sage, run its setup wizard, and use authoring, preview, and publishing features. |

### 3. Write and update a tutorial

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [Create a Tutorial](https://developers.sap.com/tutorials/docs-tutorial-2-writing-tutorial-newv2) | 15 min | Create a tutorial from scratch. |
| [Tutorial Platform Feature Cookbook](https://developers.sap.com/tutorials/tutorial-platform-feature-cookbook) | 20 min | Explore OS variants, option blocks, branches, skippable steps, diagrams, code tabs, glossary tooltips, and image viewing after learning the basic structure. |
| [Update an Existing Tutorial (v2 parser)](https://developers.sap.com/tutorials/docs-tutorial-2a-updating-tutorialv2) | 5 min | Update a published tutorial. |
| [Use Variables to Personalize Your Tutorials](https://developers.sap.com/tutorials/use-variables-in-tutorials) | 15 min | Substitute each reader's values throughout prose and code. |
| [Examples of Markdown Syntax for v2 Parser](https://developers.sap.com/tutorials/v2-example-tutorial) | 10 min | Consult examples of the basic tutorial Markdown structure and validation syntax. |

### 4. Modern authoring features

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [UI Instruction Directives](https://developers.sap.com/tutorials/directive-ui-instructions) | 15 min | Style menu paths, controls, icons, keyboard shortcuts, and follow-up questions consistently. |
| [Code Block Enhancements](https://developers.sap.com/tutorials/directive-code-blocks) | 10 min | Use console blocks, diff markers, placeholders, file trees, and code walkthroughs. |
| [Tutorial Callout Enhancements](https://developers.sap.com/tutorials/directive-callouts) | 10 min | Add collapsible troubleshooting, hints, solutions, results, and inline spoilers. Keep the [Alert Callout Reference](https://developers.sap.com/tutorials/tutorial-callout-reference) open as a visual reference. |
| [Synced Option Tabs](https://developers.sap.com/tutorials/directive-synced-option-tabs) | 10 min | Remember the reader's choice across option groups and steps. |
| [Rich Media and Tables](https://developers.sap.com/tutorials/directive-rich-media) | 30 min | Use figures, comparisons, diagrams, hotspots, screencasts, and interactive tables. |
| [Content Reuse and References](https://developers.sap.com/tutorials/directive-content-reuse) | 20 min | Reuse snippets and add smart links, tested versions, and prerequisite cards. |

### 5. Add validation and AI features

The AI tutorials are published publicly. Their authoring and grading features
require the relevant platform settings to be enabled; each tutorial describes
its prerequisites. Begin with the rules-file fundamentals.

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [Add Validation to a Tutorial (v2 parser)](https://developers.sap.com/tutorials/docs-tutorial-3-adding-validationv2) | 10 min | Write rules and add validation to tutorial steps. |
| [Use AI-graded VALIDATE for free-text answers](https://developers.sap.com/tutorials/use-validate-to-ai-grade-free-text-answers) | 10 min | Judge open-ended answers against a reference answer. |
| [Use CODECHECK to AI-grade reader code](https://developers.sap.com/tutorials/use-codecheck-to-ai-grade-reader-code) | 15 min | Grade code against a stated goal and reference solution. |
| [Use AUTOAUTHOR to generate quiz questions](https://developers.sap.com/tutorials/use-autoauthor-to-generate-quiz-questions) | 15 min | Generate questions at build time from step content or video transcripts. |

### 6. Publish, organize, and maintain

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [Use Authoring Aids to Annotate and Review Tutorials](https://developers.sap.com/tutorials/directive-authoring-aids) | 10 min | Prepare a review with author notes, QA-only blocks, and CLI freshness checks before publishing. |
| [Publish a Tutorial to Production (v2 parser)](https://developers.sap.com/tutorials/docs-tutorial-4-publishing-production-newv2) | 5 min | Promote reviewed source through the contribution and production repositories (legacy dual-repo). In a migrated single-repo topic, publishing is a squash-merge of your PR; see [Single-repo authoring](single-repo-workflow.md). |
| [Groups and Missions](https://developers.sap.com/tutorials/docs-tutorial-5-create-groupv2) | 10 min | Compose and request a mission or group. |
| [Delete a Tutorial from QA (v2 parser)](https://developers.sap.com/tutorials/docs-tutorial-6-delete-tutorialv2) | 5 min | Remove an unpublished tutorial from QA (legacy dual-repo: deletes from the `-Contribution` repo). |
| [Introduction to the Tutorial Dashboard](https://developers.sap.com/tutorials/tutorial-dashboard-intro) | 10 min | Monitor tutorial ownership and lifecycle. |

## Supporting references

These references are available when relevant to your work and do not add
requirements to the main authoring path.

| Reference | Time | When to use it |
| --- | --- | --- |
| [Alert Callout Reference](https://developers.sap.com/tutorials/tutorial-callout-reference) | 10 min | Compare alert appearances alongside Tutorial Callout Enhancements. |
| [Create a new tutorial using the DITA CMS (v2 parser)](https://developers.sap.com/tutorials/docs-tutorial-6-dita-markdownv2) | 30 min | For UA information developers authoring from the DITA CMS. |
| [Upload Files to FCMS for Developer Downloads](https://developers.sap.com/tutorials/fcms-upload-file) | 10 min | For authors supplying downloadable files through FCMS. |

## Legacy references

The older VS Code tutorial is explicitly deprecated in its source. Both Atom
helper tutorials document older editor workflows. Use Sage for current work;
retain these links for maintaining or understanding older workflows.

| Reference | Time |
| --- | --- |
| [Use Visual Studio Code to Author Tutorials](https://developers.sap.com/tutorials/vscode-getting-started) | 10 min |
| [Prepare Atom Editor for Individual Repos (v2 parser)](https://developers.sap.com/tutorials/update-tutorial-helperv2) | 10 min |
| [Prepare Atom Editor for Individual Repos (original parser)](https://developers.sap.com/tutorials/update-tutorial-helper) | 10 min |

## Publication and maintenance

The public source inventory contained 29 tutorials when audited on 2026-12-03:
23 in the main path above and six supporting or legacy references. The seven
directive tutorials were published in [meta-tutorials#15](https://github.com/sap-tutorials/meta-tutorials/pull/15).
The former QA-only availability and AI-restoration notices are obsolete.

> **Note on the publishing tutorials.** The tutorials in section 6 that describe promoting content between a
> `-Contribution` repo and the public repo describe the legacy dual-repo workflow. They still apply to topic
> repos that have not migrated; for migrated repos use [Single-repo authoring](single-repo-workflow.md).
> Updating those tutorials for the single-repo model is tracked in #1729.

Tutorial source and the mission catalog have separate owners. Change Markdown
in the upstream repository. Edit the mission's groups, ordering, and completion
items through the admin catalog, then let the catalog rebuild publish the pages.
See [Rebuild Content Workflow](../developers/operations/rebuild-content-workflow.md).

## Related

- [Writing tutorials](./writing-tutorials.md) — the current source, preview, and publishing workflow.
- [Single-repo authoring](./single-repo-workflow.md) — PR-as-QA-preview workflow and quiz answer handling for migrated repos.
- [Repo / group owners](./repo-group-owners.md) — reviewing PRs and managing tutorial repositories.
- [QA Channel Bootstrap](../developers/operations/qa-channel-bootstrap.md) — the draft preview channel.
- [Sage VS Code extension](../developers/reference/sage-extension-migration.md) — author-time linting and preview.
