# Skills

This folder publishes AI skills in the layout expected by the
[SAP AI Skills Library](https://github.com/SAP/ai-skills-library) so they can be
registered there and installed into Claude Code, Codex, Cursor, OpenCode, and
other agents via the `skills` CLI.

The library is a **registry**, not a code host: skill code stays here, in this
public repository, and is registered by opening a
["Register a New Skill"](https://github.com/SAP/ai-skills-library/issues/new?template=new-skill.yml)
issue that points at this repo. MCP servers are registered the same way — a
`SKILL.md` documents how to install/run the server.

## Layout

```
skills/
  <slug>/
    SKILL.md   # frontmatter: name + description (drives AI trigger matching)
```

## Published skills

### Platform & content consumption

| Slug | What it does |
|---|---|
| [`sap-tutorials-content`](sap-tutorials-content/SKILL.md) | Read SAP developer tutorial content from the public developers.sap.com API — clean Markdown (`.md`), HTML/JSON, catalog/taxonomy/TechEd/channels feeds, signed provenance, installable skill bundles, search, and a ready-made anonymous MCP endpoint. Read-only, no auth. |
| [`sap-developers-mcp`](sap-developers-mcp/SKILL.md) | Connect any MCP client (Claude Code/Desktop, Joule Work Desktop/Studio, Cursor, OpenCode) to the SAP Developers hosted MCP server — anonymous read-only search/steps/missions/events/channels/TechEd/knowledge-graph, plus authenticated personal progress via PAT or OAuth 2.1 (native RFC 7591 DCR + IAS `mcp-remote` fallback). |
| [`whats-new`](whats-new/SKILL.md) | Build/refresh a "What's New" digest from recently merged PRs across one or more GitHub repos. Self-contained (`gh`-based); works in any repo. |
| [`graphify`](graphify/SKILL.md) | Turn any folder (code, docs, papers, images) into a navigable knowledge graph with community detection and an audit trail. Wraps the third-party `graphifyy` package by [@safishamsi](https://github.com/safishamsi) (attribution preserved in the skill). |

### Tutorial authoring & repository operations

| Slug | What it does |
|---|---|
| [`sap-tutorial-author`](sap-tutorial-author/SKILL.md) | Write, modernize, and lint SAP developer tutorials (`parser: v2`). Covers frontmatter & live `/build/tags` validation, step pacing (`{time=5m optional}`), UI directives (`:ui`, `:menu`, `:kbd`, `:icon`, `:ask`), callouts (`[!NOTE]`, `[!RESULT]`, `[!HINT]`, `[!SOLUTION]`, `[!TROUBLESHOOT]`), code blocks (`console`, `tree`, diff/focus, `:::walkthrough`), smart links (`:tutorial`, `::requires`, `::include`), rich media (`:::figure`, `::compare`, hotspots, `::cast`, `::diagram`, sortable tables), variables/placeholders, and pre-PR lint checks. |
| [`sap-tutorial-quiz-and-grading`](sap-tutorial-quiz-and-grading/SKILL.md) | Author and maintain `rules.vr` validation files in `sap-tutorials/<repo>` (single-repo topics; answers are kept in the platform via `@stored-in-ims`) or `sap-tutorials/<repo>-Contribution` (topics not yet migrated) - single/multiple-choice quizzes, AI-graded free-text answers (`###Grading: ai-judged`), build-time `[AUTOAUTHOR_*]` & `[AUTOAUTHOR_VIDEO_*]`, domain `[GRADING_CONTEXT]`, `[CODECHECK_N]` code grading, and `[ASSERT_N]` executable verification specs (which power downloadable `verify.sh` skill bundles). |
| [`sap-tutorial-branching`](sap-tutorial-branching/SKILL.md) | Design and author multi-path tutorials and missions — choosing between OS-conditional `[OPTION BEGIN]` blocks (`osOverrides`), Synced Option Tabs (`sync=runtime\|account\|ide`, `syncTabs: auto`, custom `syncGroups`), in-tutorial `[BRANCH_BEGIN ...]` groups, step skip-runs (`skipIf`), and branched missions. |
| [`sap-tutorial-freshness-upgrade`](sap-tutorial-freshness-upgrade/SKILL.md) | Audit and upgrade existing tutorials for technical freshness, deprecated CLI flags (`cf` v8, `@sap/cds` 7–10, `npm`), CAP 10 breaking changes, `testedWith` declarations, provenance confidence, SAP Naming Center verification (`lookup_sap_term` / `/build/glossary`), and the 27 approved SAP product/service name changes (Tranches 1 & 2). |
| [`sap-blog-to-tutorial`](sap-blog-to-tutorial/SKILL.md) | Convert an existing online blog post (SAP Community, Medium, Dev.to, GitHub Pages, or local HTML/Markdown) and its images into a `parser: v2` SAP developer tutorial with localized images, semantic directives, verified `/build/tags`, optional `rules.vr`, and a single-repo PR. |
| [`sap-architecture-center-to-tutorial`](sap-architecture-center-to-tutorial/SKILL.md) | Import and adapt an SAP Architecture Center item (`architecture.learning.sap.com` / `SAP/architecture-center` `dev` branch) into a hands-on `parser: v2` tutorial — converting Docusaurus MDX/admonitions, acquiring or exporting `.drawio` diagrams as accessible `::diagram` SVGs/PNGs, translating architectural flows into timed steps, and opening a PR with source attribution. |
| [`sap-tutorial-author-onboarding`](sap-tutorial-author-onboarding/SKILL.md) | Interactive step-by-step onboarding coach for new SAP Developers tutorial authors grounded in [`mission-tutorial-authoring`](https://developers.sap.com/tutorials/mission-tutorial-authoring) (6 groups, 25 tutorials) — GitHub access, `Tutorials Author` BTP role, Git/VS Code/worktrees, SAGE setup, first tutorial & `rules.vr`, QA preview, and PR publish. |
| [`tutorial-qa-to-prod`](tutorial-qa-to-prod/SKILL.md) | Legacy dual-repo only: promote a QA-previewed tutorial from `sap-tutorials/<product>-Contribution` (`/tutorials-qa/<slug>`) to the canonical `sap-tutorials/Tutorials` PROD repo via `gh api`, with drift & authoring-aid guards and cross-linked PRs. For migrated single-repo topics the PR is the QA preview and squash-merge publishes. |

## Distributing author skills to `sap-tutorials/*` repositories

When tutorial authors work in a product repo (`sap-tutorials/<product>` or
`sap-tutorials/<product>-Contribution`), their AI coding agent is rooted in that
repo rather than `tutorials-ims`. To make the authoring skills immediately
visible without N-repo maintenance drift, use a **3-tier distribution model**
(mirroring how `tutorial-ci` caller workflows and `notify-*.yml` are rolled out):

1. **Template + Rollout (`AGENTS.md` + `.claude/skills/` in `tutorial-repo-template` & `tutorial-repo-Contribution-template`):**
   - Include a concise root `AGENTS.md` (and `@AGENTS.md` in `CLAUDE.md`) plus
     the author skills in `sap-tutorials/tutorial-repo-template` (public source:
     `sap-tutorial-author`, `sap-tutorial-branching`, `sap-tutorial-freshness-upgrade`,
     `sap-blog-to-tutorial`, `sap-architecture-center-to-tutorial`,
     `sap-tutorial-author-onboarding`; single-repo topics also include
     `sap-tutorial-quiz-and-grading`)
     and `sap-tutorials/tutorial-repo-Contribution-template` (adds
     `sap-tutorial-quiz-and-grading` and `tutorial-qa-to-prod`).
   - `.claude/skills/provision-tutorial-repo/provision.sh` calls
     `scripts/sync-author-skills-to-repos.sh --pair <name>` so every newly
     provisioned repo pair gets these files automatically.
   - To preview or roll out updates to the templates or existing repos:
     ```bash
     # Dry-run against the two org template repos:
     bash scripts/sync-author-skills-to-repos.sh --templates --dry-run

     # Sync a single product repo pair (opens PRs if --pr is passed):
     bash scripts/sync-author-skills-to-repos.sh --pair btp-adai --pr

     # Roll out across all active tutorial repos in sap-tutorials:
     bash scripts/sync-author-skills-to-repos.sh --all --pr
     ```
2. **Global CLI install (SAP AI Skills Library / `skills` CLI):**
   - Authors working across many repos can install the skills once into their
     user-level agent profile (`~/.claude/skills/`) from this repository.
3. **IDE & CLI injection (`SAGE` VS Code extension + `sap-devs`):**
   - The SAGE extension and `sap-devs inject` can refresh local workspace skills
     automatically from `tutorials-ims/skills/`.

## Registering these with the SAP AI Skills Library

1. Confirm this repository is public on github.com (it is).
2. Confirm each skill has `skills/<slug>/SKILL.md` with `name` + `description`
   frontmatter (they do), author info (repo README / package.json), and a
   LICENSE (this repo is Apache-2.0).
3. Open a [Register a New Skill](https://github.com/SAP/ai-skills-library/issues/new?template=new-skill.yml)
   issue with this repo URL and a one-line description per skill:
   - `graphify — any input → knowledge graph → clustered communities → HTML + JSON + audit report`
   - `whats-new — build a "What's New" digest from recently merged PRs across GitHub repos`
   - `sap-tutorials-content — read SAP tutorial content (Markdown, HTML/JSON, provenance, skill bundles, search, MCP) from developers.sap.com`
   - `sap-developers-mcp — connect an MCP client to the SAP Developers hosted MCP server (anonymous + PAT/OAuth DCR)`
   - `sap-tutorial-author — write, modernize, and lint SAP developer tutorials (v2 parser, directives, callouts, walkthroughs, /build/tags)`
   - `sap-tutorial-quiz-and-grading — author rules.vr quizzes, AI-judged free-text answers, [AUTOAUTHOR_*], [GRADING_CONTEXT], [CODECHECK_N], and [ASSERT_N]`
   - `sap-tutorial-branching — design multi-path SAP tutorials and missions (OS variants, synced tabs, [BRANCH_BEGIN], skipIf)`
   - `sap-tutorial-freshness-upgrade — audit and upgrade SAP tutorials for CLI deprecations, CAP 10, testedWith, SAP Naming Center, and Tranche 1 & 2 product naming`
   - `sap-blog-to-tutorial — convert an online blog post (SAP Community, Medium, Dev.to, etc.) with images into a parser: v2 SAP developer tutorial with localized images and verified /build/tags`
   - `sap-architecture-center-to-tutorial — import and adapt an SAP Architecture Center item (ref-arch, golden-path, north-star, agent) with exported .drawio diagrams into a hands-on parser: v2 SAP developer tutorial`
   - `sap-tutorial-author-onboarding — interactive step-by-step onboarding coach for new SAP tutorial authors following mission-tutorial-authoring (access, Git/VS Code/worktrees, SAGE, first tutorial, rules.vr, QA preview, PR publish)`
   - `tutorial-qa-to-prod — promote a QA-previewed tutorial from <product>-Contribution to sap-tutorials/Tutorials with cross-linked PRs`

## Notes

- These skills are **independent of the tutorials platform build** — this folder
  is inert to the Hugo/CAP build and exists only for skills-registry discovery.
- Contributions to the library require Apache-2.0 licensing and DCO sign-off on
  the first PR; see the library's `CONTRIBUTING.md`.
