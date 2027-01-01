# Meta Tutorials — the tutorials that teach you to write tutorials

Start with the [Tutorial Authoring mission](https://developers.sap.com/tutorials/mission-tutorial-authoring).
The published source Markdown and `rules.vr` files live in [sap-tutorials/meta-tutorials](https://github.com/sap-tutorials/meta-tutorials/tree/main/tutorials)
and are served at `https://developers.sap.com/tutorials/<slug>`.

`sap-tutorials/meta-tutorials` uses the [Single-Repo Authoring Workflow](single-repo-workflow.md):
opening or updating a pull request against `sap-tutorials/meta-tutorials` automatically syncs any new quiz or CodeCheck answers (`@stored-in-ims`) and builds a QA preview at `https://developers.sap.com/tutorials-qa/<slug>`; squash-merging to `main` publishes to production.

Opening `/tutorials-qa/<slug>` requires the `Tutorial.Author` scope (`Tutorials Author` role collection); see [Requesting QA channel access](README.md#requesting-qa-channel-access) and [QA Channel Bootstrap](../developers/operations/qa-channel-bootstrap.md). Public tutorial pages can be read without QA access.

## Recommended path (2027 curriculum)

Use Visual Studio Code with the [SAGE Tutorial Authoring Extension](https://developers.sap.com/api-docs/sage/) for authoring work. Follow the six groups below in order from orientation through ongoing lifecycle maintenance.

The feature tutorials use SAP Business Technology Platform and SAP Cloud Application Programming Model (CAP) scenarios to demonstrate syntax in realistic context. You can inspect the rendered examples and adapt their Markdown without provisioning product accounts unless you choose to execute an example scenario.

### 1. Orientation

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [Understand the SAP Developers Tutorial Platform](https://developers.sap.com/tutorials/authoring-big-picture) | 20 min | Platform architecture, Tutorials vs. Groups vs. Missions, Single-Repo authoring, human + AI/MCP consumption surfaces, taxonomy, and author commitments. |

### 2. Set up your machine

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [Set Up Access, Git, and Your Tutorial Authoring Workspace](https://developers.sap.com/tutorials/authoring-workspace-setup) | 20 min | Register with OSPO, request `Tutorials Author` QA access, navigate Single-Repo topic layouts, and configure Git and VS Code. |
| [Install and Set Up the Sage Tutorial Authoring Extension](https://developers.sap.com/tutorials/sage-getting-started) | 25 min | Install SAGE from `/api-docs/sage/`, run workspace setup, sign in, and use live preview, Front Matter Studio, and Graphical `rules.vr` Studio. |
| [Author, Record, and Validate Tutorials with Sage's AI & Visual Studios](https://developers.sap.com/tutorials/sage-agentic-authoring-and-studios) | 30 min | Use AI authoring skills, MCP servers, `#sage_*` LM tools, Live Step Recorder, Visual Hotspot Studio, Learner Friction Heatmap, and KG Radar. |

### 3. Write and update a tutorial

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [Create and Structure a New Tutorial](https://developers.sap.com/tutorials/authoring-create-tutorial) | 20 min | Design a unique lowercase slug, author v2 frontmatter, introduction, timed steps, checklists, and single-PR `rules.vr` quizzes. |
| [Copy-Paste Starter Template and v2 Syntax Cheat Sheet](https://developers.sap.com/tutorials/authoring-starter-template) | 15 min | Copy-pasteable `parser: v2` and `rules.vr` templates with an interactive frontmatter walkthrough and directive reference table. |
| [Tutorial Platform Feature Cookbook](https://developers.sap.com/tutorials/tutorial-platform-feature-cookbook) | 20 min | Explore OS-conditional blocks, generic tabs, `[BRANCH_BEGIN]` forks, `skipIf` skip-runs, Mermaid diagrams, codetabs, glossary tooltips, and image lightbox. |
| [Use Variables to Personalize Your Tutorials](https://developers.sap.com/tutorials/use-variables-in-tutorials) | 15 min | Substitute per-reader values (`{{var:name}}`), identity regex defaults, mission carry-over, and author-fixed hidden variables (`value:`, `display: false`). |
| [Update, Modernize, and Rename Existing Tutorials](https://developers.sap.com/tutorials/authoring-update-tutorial) | 20 min | Apply fresh-clone hygiene, `rules.vr` fingerprint safety, `testedWith` + CLI freshness checks, and approved SAP product and service naming. |

### 4. Modern authoring features

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [UI Instruction Directives](https://developers.sap.com/tutorials/directive-ui-instructions) | 15 min | Style menu paths (`:menu`), controls (`:ui`), icons (`:icon`), OS-adaptive shortcuts (`:kbd`), and Joule prompts (`:ask`). |
| [Code Block Enhancements](https://developers.sap.com/tutorials/directive-code-blocks) | 10 min | Use `console` / `{prompt=true}` fences, diff and focus markers, `placeholders: auto`, `tree` fences, and `:::walkthrough`. |
| [Tutorial Callout Enhancements](https://developers.sap.com/tutorials/directive-callouts) | 10 min | Use semantic alerts, Horizon color/icon conventions, collapsible `DETAILS` / `TROUBLESHOOT` / `HINT` / `SOLUTION` / `RESULT`, and inline `:spoiler`. |
| [Synced Option Tabs](https://developers.sap.com/tutorials/directive-synced-option-tabs) | 10 min | Synchronize `runtime`, `account`, `ide`, and custom `syncGroups` choices across steps with URL deep-linking. |
| [Rich Media and Tables](https://developers.sap.com/tutorials/directive-rich-media) | 30 min | Group figures (`:::figure`), compare screenshots (`::compare`), embed dark-aware SVG diagrams (`::diagram`), hotspots, `.cast` recordings, and `{.sortable .filterable .sticky}` tables. |
| [Content Reuse and References](https://developers.sap.com/tutorials/directive-content-reuse) | 20 min | Reuse `_snippets/` via `::include`, link with `:tutorial` / `:mission` / `:note` / `:help` / `:api` / `:since`, declare `testedWith`, and render `::requires` cards. |
| [Embed Interactive ABAP Cloud and CDS Playgrounds](https://developers.sap.com/tutorials/directive-abap-playground) | 20 min | Embed runnable ABAP Cloud (`2611`/`2702`), ABAP SQL (`/DMO/*`), multi-file CDS View Entities (`entity="..."`), Managed RAP, and ABAP Unit (`unit=true`) playgrounds with 1-click `/abap-playground/` Web IDE handoff. |
| [Embed Interactive SAP Business AI Platform Playgrounds](https://developers.sap.com/tutorials/directive-platform-playground) | 25 min | Embed client-side WebAssembly CAP OData V4, CAP REPL (`mode="repl"`), Python & Jupyter Notebooks (`mode="notebook"`), Platform Simulator & CLI Terminal (`mode="terminal"`), and Virtual Platform Mesh (`runtime="mesh"`) playgrounds. |

### 5. Add validation and AI features

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [Add Quizzes and Server-Side Validation (rules.vr)](https://developers.sap.com/tutorials/authoring-validation-rules) | 15 min | Author `single-choice`, `multiple-choice`, `exact-match`, and `alpha-only` checks, multiple questions per step, and `@stored-in-ims` single-repo answer sync. |
| [Use AI-graded [VALIDATE_N] for free-text answers](https://developers.sap.com/tutorials/use-validate-to-ai-grade-free-text-answers) | 10 min | Grade open-ended conceptual explanations with `###Grading: ai-judged` and `[GRADING_CONTEXT]`. |
| [Use [CODECHECK_N] to AI-grade your reader's code](https://developers.sap.com/tutorials/use-codecheck-to-ai-grade-reader-code) | 15 min | Grade pasted or malware-scanned uploaded code against `###Goal` and HANA-stored `###ReferenceSolution` (`@stored-in-ims`). |
| [Use [AUTOAUTHOR_*] to generate quiz questions at build time](https://developers.sap.com/tutorials/use-autoauthor-to-generate-quiz-questions) | 15 min | Synthesize cached quizzes at build time from step prose or YouTube video captions. |
| [Add Executable Step Assertions ([ASSERT_N]) and Interactive Challenges ([CHALLENGE_*])](https://developers.sap.com/tutorials/use-assertions-and-challenges) | 15 min | Compile `file` / `cmd` / `http` assertions into downloadable `/tutorials/<slug>/skill` `verify.sh` bundles, add `[GRADING_CONTEXT]`, and opt in to `json-render` Challenge Widgets. |

### 6. Publish, organize, and maintain

| Tutorial | Time | What you'll learn |
| --- | --- | --- |
| [Use Authoring Aids to Annotate and Review Tutorials](https://developers.sap.com/tutorials/directive-authoring-aids) | 10 min | Annotate drafts with `%%` author notes, `:::qa-only` blocks, and CLI freshness lint rules before publishing. |
| [Preview on QA, Review, and Publish to Production](https://developers.sap.com/tutorials/authoring-publish-tutorial) | 15 min | Navigate Single-Repo PR QA previews, `sap-tutorials-bot` answer sync (`git pull --rebase`), OSPO review rules, and Squash & Merge publishing. |
| [Organize Tutorials into Groups, Missions, and Visibility Tiers](https://developers.sap.com/tutorials/authoring-groups-and-missions) | 15 min | Design Groups, Missions, Branched Missions, rollup completions, and `LISTED` / `UNLISTED` / `ROLE_GATED` (`/tutorials-prerelease/*`) visibility. |
| [Manage Tutorial Reviews, Freshness, and Learner Feedback](https://developers.sap.com/tutorials/authoring-lifecycle-and-feedback) | 15 min | Manage 120/180-day reviews in SAGE, inspect Learner Friction Heatmaps & Signed Provenance, and send blind email replies to opted-in feedback. |
| [Abandon a Draft, Move, or Retire a Tutorial Safely](https://developers.sap.com/tutorials/authoring-retire-tutorial) | 10 min | Close draft PRs, soft-deprecate vs. hard-retire published slugs with `301` redirects, and move slugs across repos with zero downtime. |

## Supporting references

| Reference | Time | When to use it |
| --- | --- | --- |
| [Upload Files to FCMS for Developer Downloads](https://developers.sap.com/tutorials/fcms-upload-file) | 10 min | For product teams supplying downloadable packages via SAP FCMS and DSRT. |

## Publication and maintenance

The `sap-tutorials/meta-tutorials` inventory contains **28** active tutorials: **27** in the six groups of the `tutorial-authoring` mission above plus **1** supporting reference (`fcms-upload-file`). Legacy pre-migration slugs (`docs-tutorial-*`, `v2-example-tutorial`, `tutorial-dashboard-intro`, `tutorial-callout-reference`, `vscode-getting-started`, and `update-tutorial-helper*`) have been retired with `301` redirects to their modern replacements.

Tutorial source and the mission catalog have separate owners:
- Change tutorial Markdown, images, and `rules.vr` via a pull request in [`sap-tutorials/meta-tutorials`](https://github.com/sap-tutorials/meta-tutorials).
- Edit the mission's groups, ordering, and metadata through batch curation (`npm run admin:curate` `curate_missions_and_groups`) or `/admin-ui/`, which triggers a catalog rebuild automatically. See [Rebuild Content Workflow](../developers/operations/rebuild-content-workflow.md).

## Related

- [Writing tutorials](./writing-tutorials.md) — full Markdown, frontmatter, directive, and `rules.vr` reference.
- [Interactive playgrounds](./interactive-playgrounds.md) — authoring ABAP Cloud and SAP Business AI Platform `:::playground` blocks.
- [Single-repo authoring](./single-repo-workflow.md) — PR-as-QA-preview workflow and `@stored-in-ims` answer handling.
- [Product and service name changes](./product-and-service-name-changes.md) — approved SAP product and service names and Naming Center lookup tools.
- [Repo / group owners](./repo-group-owners.md) — reviewing PRs and managing tutorial repositories.
- [Center Admin](./center-admin.md) — catalog curation, visibility tiers, redirects, and platform operations.
