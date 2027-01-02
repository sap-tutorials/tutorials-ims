# Author Instructions

How to write, preview, and publish tutorials on the SAP Developers tutorial platform.

This document describes the **current** authoring workflow and flags **planned improvements** in §11 below. If you have edit access to a repo under the [`sap-tutorials`](https://github.com/sap-tutorials) GitHub organization, you are the audience.

> [!IMPORTANT]
> **Two authoring models coexist while repos are migrated one at a time ([#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729)).**
> A migrated repo uses the **single-repo model**: one public repo, your PR is the QA preview, and squash-merging it publishes. Every other repo is still on the **legacy dual-repo model** with a private `<topic>-Contribution` companion for QA. Writing the Markdown (§3) is identical in both; the quiz files, the preview, and the publish steps differ. Sections that differ are marked **single-repo** or **legacy dual-repo**. To find out which model you are on, see [Which authoring model is my repo on?](README.md#which-authoring-model-is-my-repo-on). The complete single-repo guide is [single-repo-workflow.md](single-repo-workflow.md).

---

## 1. The big picture

```text
You write Markdown            Platform fetches & rebuilds        Readers see HTML
─────────────────────         ────────────────────────────       ─────────────────
sap-tutorials/<repo>/   ──▶   tutorials-ims CI               ──▶ developers.sap.com
   *.md + images               (fetch → Hugo → publish)            /tutorials/<slug>
```

You never touch the rendering pipeline, the Hugo site, or the database. You write Markdown in a tutorial repo, open a pull request, and after it is merged the platform takes over. In a migrated repo the pull request also gives you a QA preview before you merge.

---

## 2. Where tutorials live

Tutorials are stored in repos under the [`sap-tutorials`](https://github.com/sap-tutorials) GitHub organization. Each repo holds one tutorial set (typically grouped by product or topic). Each tutorial has its own folder under `tutorials/`, and the Markdown file inside it represents one tutorial and becomes one URL on the platform.

Naming convention:

| File | Becomes |
|------|---------|
| `sap-tutorials/abap-core-development/tutorials/abap-cloud-ui-from-interface/abap-cloud-ui-from-interface.md` | `/tutorials/abap-cloud-ui-from-interface` |
| `sap-tutorials/abap-core-development/tutorials/abap-cloud-ui-from-interface/001-find-interface.png` | image referenced from the tutorial |
| `sap-tutorials/abap-core-development/tutorials/abap-cloud-ui-from-interface/rules.vr` | optional quiz file for the tutorial (see below) |

The folder name and Markdown filename (without `.md`) are the **slug** — the public URL segment. Slugs are lowercase letters, digits, and hyphens, and must be unique across the entire `sap-tutorials` org. Use the slug and the tutorial title consistently with the current product names; see [Product and service name changes](product-and-service-name-changes.md) before you name or title a tutorial.

### Quiz / validation files

If your tutorial has a quiz, it lives in a `rules.vr` file with the same slug, and the platform fetches it automatically when the build runs. Where that file lives depends on your repo's authoring model:

- **Single-repo (migrated repos):** `tutorials/<slug>/rules.vr` sits in the same public repo, next to `<slug>.md`, and you change it in the same PR. Correct answers are **not** kept in git on the default branch: choice options are written `[ ]` and answers are the marker `@stored-in-ims`, because the real answers are stored in the platform database. You still mark `[x]` or type a cleartext answer on your PR branch when you add or change one, and an automated commit on the PR moves it into the platform and strips it from the file. The full rules, a "what do I write" table, and the troubleshooting guide are in [single-repo-workflow.md](single-repo-workflow.md).
- **Legacy dual-repo (repos not yet migrated):** `rules.vr` lives only in the parallel private `<repo>-Contribution` repo under the same org, at `tutorials/<slug>/rules.vr`, with cleartext answers.

In either model, set `auto_validation: true` in the tutorial's frontmatter when a `rules.vr` exists. The directives below are written the same way in both models, and apply in all repos.

> [!NOTE]
> In **every** repo (migrated or not), production pages no longer ship correct answers for `single-choice`, `multiple-choice`, `exact-match`, and `alpha-only` questions in the page. The browser sends the learner's answers to the platform, which checks them on the server (no sign-in and no AI call for these types). `ai-judged` answers are graded by the AI grader. The VS Code preview and the QA channel still grade locally where the answer is in the file. See [validation-widget.md](../developers/architecture/validation-widget.md).

You can also have the platform **generate** quiz questions for you at build time with an `[AUTOAUTHOR_*]` directive in `rules.vr` (see the [AUTOAUTHOR live example](https://tutorial-system-dev-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com/tutorials/use-autoauthor-to-generate-quiz-questions)). For new tutorials in a migrated repo this is the recommended starting point, because nothing secret needs to be stored; hand-authored `[VALIDATE_N]` questions remain fully supported:

- `[AUTOAUTHOR_3]` / `[AUTOAUTHOR_ALL]` — generate questions from the step's text (add `:mcq` or `:text` to restrict the type).
- `[AUTOAUTHOR_VIDEO_3 url=https://youtu.be/…]` / `[AUTOAUTHOR_VIDEO_ALL url=https://youtu.be/…]` — generate questions from a **YouTube video's transcript** instead of the step text. Use the per-step form to quiz on the video referenced by one step, or the `_ALL` form for one quiz covering the whole tutorial's video. Add `:mcq` / `:text` the same way.
- `[CHALLENGE_CAPSTONE]` / `[CHALLENGE_3]` / `[CHALLENGE_ALL]` — **opt in** to an interactive `json-render` Challenge Widget (scenario prose + MCQ and/or AI-graded free-text; add `:mcq` or `:text` to restrict the node type). Challenge widgets are strictly opt-in and only generated for tutorials/steps that declare a `[CHALLENGE_*]` directive in `rules.vr`; a tutorial without one never gets a widget. `[CHALLENGE_CAPSTONE]` (the final substantive step) is the cheapest choice.

A hand-authored `[VALIDATE_N]` question for a step always wins over any `[AUTOAUTHOR_*]` directive for that step — the generated questions are opt-in *extra* coverage, never an override. If a video has no captions the generated quiz is simply skipped; your build still succeeds.

#### Hand-authored questions (`[VALIDATE_N]`)

`N` is the 1-based step number (count the `###` headings in the tutorial); keep it in sync when you add, remove, or reorder steps. Each block has a `###Rule`, a `###Question`, and a `###Match`:

```
[VALIDATE_2]
###Rule
single-choice

###Question
Which annotation restricts a CAP service to signed-in users?

###Match
[ ] @restrict
[x] @requires: 'authenticated-user'
[ ] @readonly
[VALIDATE_2]
```

| `###Rule` | Learner sees | `###Match` holds |
|---|---|---|
| `single-choice` | Radio buttons | Options, one marked `[x]` |
| `multiple-choice` | Checkboxes | Options, one or more marked `[x]` |
| `exact-match` | Text box | The expected text (compared case-insensitively) |
| `alpha-only` | Text box | The expected text (the server check ignores everything except letters and digits) |

Several blocks for the same step are allowed. For free-text questions that should be graded by AI instead of exact comparison, add `###Grading` with the value `ai-judged` and put a reference answer under `###Match`; do not combine `ai-judged` with a choice rule. The legacy rule types `regex` and `regex-begins-with` are also routed to the AI grader. Reference answers for AI-graded questions are stored server-side and never sent to the browser.

> [!IMPORTANT]
> **How you write the `[x]` / `###Match` answers depends on your repo's model.** In a **legacy dual-repo** topic you write cleartext answers in the `-Contribution` repo's `rules.vr` and that is all. In a **migrated single-repo** topic you write them on your PR branch, an automated commit moves them into the platform and replaces them with `[ ]` and `@stored-in-ims`, and you leave those markers alone when you only edit wording. Follow [single-repo-workflow.md § Quiz answers and `rules.vr`](single-repo-workflow.md#_4-quiz-answers-and-rules-vr) for the single-repo procedure.

#### AI code check (`[CODECHECK_N]`)

A `[CODECHECK_N]` block lets the reader paste code for step `N` and get structured AI feedback (`pass`, `partial`, or `fail`, with suggestions). `###Goal` is required; `###Language`, `###Hints`, and `###ReferenceSolution` are optional. The reference solution stays server-side and is never sent to the browser. See the [CODECHECK live example](https://developers.sap.com/tutorials/use-codecheck-to-ai-grade-reader-code).

By default a code check shows only a paste box. To let readers upload files instead, opt in explicitly:

```
[CODECHECK_4]
###Goal
Define the Books entity in db/schema.cds and expose it read-only in srv/cat-service.cds.
###Language
cds
###AllowFileUpload
true
###Files
- db/schema.cds (required)
- srv/cat-service.cds (required)
- srv/cat-service.js (optional)
```

- `###AllowFileUpload` (`true`) enables upload of UTF-8 text files with no fixed file list. `###Files` lists up to 5 expected relative paths, each marked `(required)` or `(optional)`, and turns upload on automatically; the reader sees a checklist of expected files.
- The total size of the submission is limited to 20 KB. Uploaded files are scanned with SAP BTP Malware Scanning before grading, and a submission is rejected if the scan cannot be completed.
- Without `###AllowFileUpload` or `###Files` a code check is paste-only, and the server refuses file uploads for it.
- In a single-repo topic, `[CODECHECK_N]` `###ReferenceSolution` bodies are synced to `CodeCheckSpecs` in HANA and rewritten to `@stored-in-ims` on your PR branch (`#3421`), matching `[VALIDATE_N]`. Editing only `###Goal` or `###Hints` later preserves the stored reference solution.

#### Automated step assertions (`[ASSERT_N]`)

`[ASSERT_N]` blocks (types `cmd`, `http`, or `file`) define machine-checkable results for a step; the platform compiles them into the `verify.sh` of the tutorial's downloadable skill. They are optional and unrelated to the reader-facing quiz.

#### Focusing the AI grader on your tutorial's domain

When your tutorial covers specialized material (for example an n8n workflow in Joule Studio), the AI grader can judge submissions more accurately if you tell it what the domain is and what a good answer looks like. Add **one** `[GRADING_CONTEXT]` block to `rules.vr` — it applies to **every** AI-graded question, code-check, and challenge in the whole tutorial:

```
[GRADING_CONTEXT]
###Domain
This tutorial teaches building n8n workflows in Joule Studio. Submissions are
the exported workflow JSON.
###GradingCriteria
A correct workflow starts with a Trigger node, wires nodes through the
connections map (not just placing them), and ends with the action the step
asks for. Node naming is free-form; wiring is not.
###CommonMistakes
Learners often paste disconnected nodes, omit the trigger, or submit a
screenshot's text instead of the exported JSON.
```

All three sub-sections are optional. The text is **guidance for the grader**, not an answer key — do not put the expected answer here (it is not hidden from the model's reasoning and is not covered by answer-leak protection). Grounding only takes effect once a platform admin enables it; until then your block is parsed and stored but has no effect on grading.

---

## 3. Anatomy of a tutorial

> **Live examples** — follow the [Tutorial Authoring mission](https://developers.sap.com/missions/tutorial-authoring) for setup, writing, modern authoring features, validation, and publishing. The [meta tutorial guide](./meta-tutorials.md) lists the main path and supporting references. Published examples include [CODECHECK](https://developers.sap.com/tutorials/use-codecheck-to-ai-grade-reader-code), [free-text grading](https://developers.sap.com/tutorials/use-validate-to-ai-grade-free-text-answers), [AUTOAUTHOR](https://developers.sap.com/tutorials/use-autoauthor-to-generate-quiz-questions), [ASSERT & CHALLENGE](https://developers.sap.com/tutorials/use-assertions-and-challenges), and the [feature cookbook](https://developers.sap.com/tutorials/tutorial-platform-feature-cookbook).

A tutorial Markdown file has three required parts: **frontmatter**, an **introduction**, and **steps**.

### 3.1 Frontmatter

YAML block at the very top of the file, fenced with `---`:

```yaml
---
parser: v2
auto_validation: true
primary_tag: programming-tool>abap-development
tags: [tutorial>beginner, programming-tool>abap-development, software-product>sap-business-technology-platform]
time: 15
author_name: Jane Doe
author_profile: https://github.com/janedoe
---
```

| Field | Required | Notes |
|-------|----------|-------|
| `parser` | Yes | Always `v2` for new tutorials. V1 (`[ACCORDION-BEGIN]` markers) is legacy. |
| `primary_tag` | Yes | One tag from the platform taxonomy — drives categorization. |
| `tags` | Yes | Array. First tag should be `tutorial>beginner`, `tutorial>intermediate`, or `tutorial>advanced`. |
| `time` | Yes | Estimated minutes to complete. Integer. |
| `auto_validation` | No | Set `true` if the tutorial has a `rules.vr` quiz file (in `tutorials/<slug>/` for migrated single-repo topics, in the `-Contribution` repo for legacy dual-repo topics). |
| `author_name`, `author_profile` | Recommended | Shown on the tutorial page. |
| `video` | No | Optional intro video shown as a styled player at the top of the steps. See [§3.2.1 Adding a video](#_3-2-1-adding-a-video). |
| `variables` | No | Array of substituted values — either per-reader (e.g. a workshop group number the reader fills in) or author-fixed (`value:`, optionally `display: false` to hide). The platform substitutes them live throughout the tutorial. See [§3.7 Personalize with variables](#_3-7-personalize-with-variables). |

A canonical taxonomy of allowed `primary_tag` and `tags` values is maintained in the platform's `Tags` entity. To add a new tag or category, see [Center Admin](center-admin.md) § "Import a new tag".

### 3.2 Title and introduction

Immediately after the frontmatter:

```markdown
# Generate your own custom UI Service based on a Business Object Interface
<!-- description -->Business Object Interfaces are provided by SAP in order to release business objects...

## You will learn
- How to generate a custom UI Service based on a C1-released Business Object Interface
- How to identify the authorization objects required to consume it

## Prerequisites
- SAP BTP, ABAP Environment
- A package located in the software component ZLOCAL

---
```

- **`# Title`** (single H1) — the tutorial title.
- **`<!-- description -->...`** — a comment marker followed by the short description shown in catalog pages and search results.
- **`## You will learn`** and **`## Prerequisites`** — H2 sections, conventional and recommended.
- The standalone `---` after Prerequisites separates the introduction from the steps.

> [!NOTE]
> Both sections auto-hide when empty. If a tutorial has no `## Prerequisites`
> content, the Prerequisites section and its tab are omitted entirely (no empty
> heading). Likewise, a tutorial with no steps renders no "Steps" heading or
> tab. This is how you retire a tutorial down to a redirect note: remove the
> Prerequisites bullets and all `###` steps, and keep just an intro paragraph or
> blockquote (e.g. an "out of maintenance" note pointing to the SAP Discovery
> Center). The intro prose still renders; only the empty section chrome is
> dropped.

> [!TIP]
> Only include a single contiguous set of bullet points in the Prerequisites
> section, and don't include any normal paragraphs. Otherwise the rendered
> version may be unpredictable and not what you intend.

To link to another tutorial from the body, **Prerequisites**, or **You will learn**, you can use a bare slug as the link target, for example `[Create a trial account](hana-cloud-mission-trial-2)`; it resolves to `/tutorials/hana-cloud-mission-trial-2`. The target must be a lowercase slug with no slash, dot, or `#`; any other target is left as written. Links inside code fences are never rewritten. To link to a **mission** or **group** instead, use the smart links `:mission[slug]` and `:group[slug]` described in [Content reuse and references](content-reuse-and-references.md).

#### 3.2.1 Adding a video

Many tutorials include a companion video. There are two supported ways to add one; the frontmatter approach is preferred for a single intro video.

**Preferred — `video:` frontmatter.** Add a `video` object to the frontmatter. The platform renders it as a styled, responsive 16:9 player at the top of the **Steps** section:

```yaml
---
parser: v2
primary_tag: products>sap-hana-cloud
tags: [tutorial>beginner, products>sap-hana]
time: 20
author_name: Jane Doe
author_profile: https://github.com/janedoe
video:
  url: https://www.youtube.com/watch?v=6WY70LyLS1c
  title: Create a User Interface with CAP
---
```

| Field | Required | Notes |
|-------|----------|-------|
| `video.url` | Yes | A YouTube watch/short/embed URL (or a bare 11-char YouTube ID), a Vimeo URL, or an openSAP microlearning / SAP video URL. |
| `video.title` | No | Accessible title for the player. Defaults to `Video tutorial`. |

Supported hosts: YouTube (`youtube.com`, `youtu.be`), Vimeo (`vimeo.com`, `player.vimeo.com`), `microlearning.opensap.com`, and the SAP video service. An unrecognized host is ignored (no broken frame) — the build logs a warning naming the slug.

**Also supported — raw HTML in the body.** You can still embed a player inline anywhere in the tutorial (including a `## Video Version` section before the first step) using a raw `<iframe>`:

```markdown
## Video Version

<iframe width="560" height="315" src="https://www.youtube.com/embed/6WY70LyLS1c" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>
```

The iframe host must be on the platform allowlist (same hosts as above) or it is stripped for security. `<video>` elements are also supported. See the platform reference [iframe allowlist](../developers/reference/iframe-allowlist.md).

> [!TIP]
> Don't do both for the same video. If you set `video:` frontmatter, remove any `## Video Version` iframe so the player isn't rendered twice.

### 3.3 Steps (V2 parser)

Each step is a `### H3 heading` followed by content:

```markdown
### Find the released Business Object Interface

1. In the Project Explorer, select **Released Objects** → `USE_IN_CLOUD_DEVELOPMENT`.
2. Right-click on the interface `I_BankTP` and select **Generate ABAP Repository Objects**.

   ![generator wizard](002-start-generator.png)

### Configure the generated artifacts

Continue with the next step...
```

Rules of thumb:

- One H3 per step. Avoid H4/H5 inside a step — they don't render as nested navigation.
- Step titles become the table of contents on the right of the rendered page.
- Step content is plain Markdown: lists, code fences, images, links, bold/italic.
- Inline HTML is escaped for safety. Stick to Markdown.

#### 3.3.1 Step time and optional steps ★ NEW

Add a trailing `{…}` attribute block to a step heading to declare a per-step time estimate
and/or mark the step optional:

```markdown
### Deploy the app {time=5m}

### Enable the trial entitlement {time=2m optional}
```

- `time=<duration>` — `5m`, `90s`, `1h`, or `1h30m` (max 8h). Renders a `⏱ N min` chip on the
  step and contributes to the tutorial's total time (the page's frontmatter `time:` still wins
  when both are set; the parser warns in the build log when the two disagree by more than 25%).
  Readers also see a live "≈ N min left" estimate above the steps once at least half the steps
  declare a time.
- `optional` — renders an "Optional" badge and a "Skip" button next to "Done". **Completing a
  tutorial never requires an optional step** — mark a step optional when it only applies to some
  readers (e.g. "if you don't already have a trial account"). At least one step must stay
  required; a tutorial where every step is optional fails the build.
- The attribute block is stripped before the title is shown or slugged, so adding `{time=5m}`
  to an existing heading is a safe, non-breaking edit — it does not change the step's anchor,
  any `osOverrides` key, or existing readers' progress.
- Unrecognised content in the braces (e.g. `{status: ok}` that isn't step-pacing syntax) is left
  in the title untouched and reported as a lint warning — it never silently disappears.

#### 3.3.2 Interactive checklists ★ NEW

A standard GFM task list inside a step renders as live, checkable checkboxes instead of plain
bullets:

```markdown
- [ ] Create a subaccount
- [ ] Enable the entitlement
- [x] Already have a BTP account (pre-checked — shown checked, doesn't count toward the counter)
```

Each unchecked item becomes a clickable checkbox; a small "x/y" counter above the list tracks
how many the reader has ticked, and the state persists in the reader's browser across reloads.
`[x]` items are rendered checked but excluded from that counter — use them for "already done"
context items, not for things you want the reader to actually tick off. Checking every
toggleable item in a step visually highlights that step's **Done** button, but never marks the
step done automatically — the reader still clicks Done.

### 3.4 Images

Place images alongside the Markdown file in a folder named after the slug:

```text
abap-cloud-ui-from-interface.md
abap-cloud-ui-from-interface/
  001-find-interface.png
  002-start-generator.png
```

Reference them with **relative paths**:

```markdown
![interface](001-find-interface.png)
```

The platform automatically resolves these to `raw.githubusercontent.com` URLs at build time. Do not hardcode `https://github.com/...` URLs.

### 3.5 Option blocks

When a step has variants, wrap each variant in an `OPTION` block. There are two flavors —
generic (per-step tabs) and OS-conditional (driven by a global picker at the top of the tutorial).

#### 3.5.1 Generic option blocks (Java vs Node, JSON vs XML, Cloud vs On-premise)

```markdown
[OPTION BEGIN [JSON]]
...content for the JSON path...
[OPTION END]

[OPTION BEGIN [XML]]
...content for the XML path...
[OPTION END]
```

The platform renders these as a tab strip inside the step. Each step's tabs are independent.

#### 3.5.2 OS-conditional content (Windows vs macOS vs Linux vs BAS) ★ NEW

When the variants are about the *operating system*, the platform automatically detects this and
wires every OS block on the page to a single global picker at the top of the tutorial. The reader
picks their OS once; their choice persists across tutorials.

Use any of these labels — they're all recognized:

| Canonical OS | Recognized labels                                        |
|--------------|----------------------------------------------------------|
| Windows      | `Windows`, `Win`, `Win32`, `Win64`                       |
| macOS        | `macOS`, `MacOS`, `Mac OS`, `Mac`, `OS X`, `Darwin`      |
| Linux        | `Linux`, `Ubuntu`, `Debian`, `Fedora`, `Unix`            |
| BAS          | `BAS`, `Business Application Studio`, `SAP BAS`          |

**Combined labels are fine** — `Mac and Linux` matches both, `Mac & Linux` likewise.

```markdown
[OPTION BEGIN [Windows]]
Open PowerShell and run `cd $HOME\projects`
[OPTION END]

[OPTION BEGIN [Mac and Linux]]
Open a terminal and run `cd ~/projects`
[OPTION END]
```

The reader sees only the variant matching their OS. Their choice persists across tutorials.

**Defaults & detection.** First-time visitors get auto-detected (Windows / macOS / Linux from
the browser; BAS detected when the tutorial is opened from inside Business Application Studio).
After they pick an OS, that choice is remembered.

**Missing variants.** When a step doesn't cover the reader's chosen OS, the platform shows a
placeholder message — "No `<OS>` instructions for this step." — instead of substituting another
OS's content. No automatic closest-match substitution is made. To avoid gaps, include a panel for
every OS you expect readers to use, or omit the group entirely if the step is OS-agnostic.

**Existing OS-tabbed tutorials get the picker for free.** No author migration required — the
heuristic detects OS-flavored OPTION blocks automatically.

**Author override.** If the auto-detection mis-classifies your tabs (e.g. you have a tab named
`Linux` that's actually about a Linux container product, not the OS), add to your frontmatter:

```yaml
osOverrides:
  step-3-deploy-the-app: regular   # force this step's group to NOT be OS-conditional
  step-5-install-cli:    os        # force this step's group to BE OS-conditional
```

The key is the slugified step heading.

#### 3.5.3 AI-assisted OS variants (VS Code) ★ NEW

The Sage VS Code extension can generate the missing OS variants for you. Write your step
for one OS, then ask the extension to "generate OS variants" — it returns translated Windows /
macOS / Linux / BAS blocks you can review and accept inline. See the
[Sage VS Code extension docs](../developers/reference/sage-extension-migration.md) for the workflow.

#### 3.5.4 Synced option tabs ★ NEW

When the same choice (language runtime, account tier, IDE) repeats across multiple steps, add `sync=<key>` to each group's first OPTION block. Readers pick once from the page-level picker bar and every group updates automatically — their preference is also remembered across tutorials.

**Built-in preset keys** (automatically alias common label variants):

| Key | Canonical values | Example aliases |
|---|---|---|
| `runtime` | `Node.js`, `Java` | `Node`, `CAP Node.js`, `CAP Java`, `Spring` → `Java` |
| `account` | `Trial`, `Enterprise` | `Pay-As-You-Go`, `PAYG` → `Enterprise` |
| `ide` | `BAS`, `VS Code` | `Business Application Studio` → `BAS` |

**Usage:**

```markdown
[OPTION BEGIN [Node.js] sync=runtime]
Node.js content here.
[OPTION END]
[OPTION BEGIN [Java] sync=runtime]
Java content here.
[OPTION END]
```

The same `sync=runtime` key must appear on the **first block of every group** in a step. Conflicting keys within one group are a build error.

**Auto-classification (`syncTabs: auto`):**

Add `syncTabs: auto` to your frontmatter to let the build classify groups automatically — useful when you have many steps with the same runtime choice and don't want to annotate each block individually:

```yaml
---
title: My Tutorial
syncTabs: auto
---
```

> **Tip:** `syncTabs: auto` only classifies groups whose labels ALL match one preset's aliases. A group with mixed or unrecognised labels is left as a plain option group. Run `npm run fetch-tutorials -- --dry-run` or inspect the `syncGroups` frontmatter in the generated Hugo content to see which groups were classified.

**Deep links:**

Add `?runtime=Java` (or `?runtime=java` — case-insensitive) to a tutorial URL to pre-select a choice. The selection is persisted for the reader's subsequent visits.

**Custom sync keys:**

Declare a non-preset key in `syncGroups` frontmatter:

```yaml
syncGroups:
  db:
    label: Database
    values: [HANA, PostgreSQL]
```

Then use `sync=db` on OPTION groups with labels from that list.

### Alert callouts

A plain blockquote (`>`) renders as the default blue **Information** callout.
To signal a different kind of emphasis, start the blockquote with a
GitHub-style alert designator on its own first line:

```markdown
> [!TIP]
> Prefer the frontmatter `video:` field over an inline iframe.
```

#### Alert types reference

| Type | Icon | Default title | Collapsible | Notes |
|---|---|---|---|---|
| `> [!NOTE]` | info circle | — | no | General information |
| `> [!TIP]` | lightbulb | — | no | Helpful aside or shortcut |
| `> [!IMPORTANT]` | hint | — | no | Key information the reader must not miss |
| `> [!WARNING]` | alert | — | no | Risk of data loss or unexpected behavior |
| `> [!CAUTION]` | error | — | no | Severe or irreversible risk |
| `> [!DETAILS] Title` | detail-view | — | yes (closed) | Collapsible section; **title is required** |
| `> [!DETAILS+] Title` | detail-view | — | yes (open) | Same as DETAILS but open by default; title required |
| `> [!TROUBLESHOOT] Title` | wrench | — | yes (closed) | Contributes to the auto-generated troubleshooting index at the bottom of the tutorial; title is optional |
| `> [!RESULT]` | checkmark | "You should see" | no | Expected outcome after completing a step |
| `> [!HINT]` | hint | — | yes (closed) | Multiple HINT callouts in the same step get progressive reveal — the second hint unlocks only after the first is opened |
| `> [!SOLUTION]` | complete | — | yes (closed) | Full solution; place at the end of an exercise |

Pick the designator by *intent*, not loudness: use `[!TIP]` for helpful
asides, `[!WARNING]`/`[!CAUTION]` only for genuine risk. An ordinary
"additional note" can stay a plain `>` (blue) or use `[!NOTE]`.

#### Optional titles

Any alert type accepts an optional title on the same line as the designator:

```markdown
> [!NOTE] Important setup step
> This note has a custom heading above its body.
```

`DETAILS` and `DETAILS+` **require** a title. All other types treat the title as optional.

#### Collapsible callouts — open by default (`+`)

Append `+` to make a collapsible callout start in the open state:

```markdown
> [!DETAILS+] Show me the full config
> ```yaml
> key: value
> ```
```

> **Lint warning:** A collapsed callout (`DETAILS`, `HINT`, `SOLUTION`, `TROUBLESHOOT`) that
> contains the step's only command block will trigger a build warning. Move the command block
> outside the callout, or mark the callout open with `+`.

#### RESULT callouts

`RESULT` provides a default title of "You should see" and a checkmark icon. Use it immediately
after the action the reader should verify:

```markdown
> [!RESULT]
> The terminal prints `Build succeeded` and exits with code 0.
```

> **Note:** Automatic verification links (assert-link) are deferred to a follow-up.

#### HINT and SOLUTION callouts

Use `HINT` for progressive nudges inside an exercise. Multiple hints in one step unlock
one-at-a-time so the reader must open the first before the second appears:

```markdown
> [!HINT]
> Look at the `requires` section of `package.json`.

> [!HINT]
> The value you need is `@sap/cds`.

> [!SOLUTION]
> Add `"@sap/cds": "^8"` to your `dependencies`.
```

#### Directive equivalents

Some callout types have an alternative `:::type[Title]` directive syntax — useful when the
body contains complex markdown that would be awkward inside a `>` blockquote:

| Directive | Equivalent blockquote form |
|---|---|
| `:::details[Title]` | `> [!DETAILS] Title` |
| `:::troubleshoot[Title]` | `> [!TROUBLESHOOT] Title` |
| `:::result` | `> [!RESULT]` |
| `:::hint[Optional title]` | `> [!HINT] Optional title` |
| `:::solution[Optional title]` | `> [!SOLUTION] Optional title` |

Example:

```markdown
:::details[Full configuration file]
```yaml
key: value
nested:
  key: value
```
:::
```

#### Inline spoilers

Use `:spoiler[text]` to blur text until the reader clicks it — useful for quiz answers or
reveal-on-demand content:

```markdown
The answer is :spoiler[42].
```

In plain-text contexts (MCP, email) the spoiler is rendered as `||42||`.

#### Plain-text fallback forms

When a tutorial is consumed in a plain-text context (MCP tool, email digest) the platform
renders simplified equivalents:

| Feature | Plain-text form |
|---|---|
| DETAILS / TROUBLESHOOT / HINT / SOLUTION | `**Details: Title**` followed by body |
| Inline spoiler `:spoiler[text]` | `\|\|text\|\|` |

### 3.6 Code blocks

Use fenced code blocks with a language tag. Supported languages include `abap`, `js`, `ts`, `java`, `cds`, `sql`, `bash`, `yaml`, `json`, `xml`, `html`, `css`. CDS code uses dedicated highlighting (see `npm run build:highlight`).

```markdown
\`\`\`cds
entity Books : managed {
  key ID : Integer;
  title  : localized String(111);
}
\`\`\`
```

The platform extends standard fenced code blocks with five additional features described below.

#### 3.6.1 Console blocks

Tag a fence `console`, `shell-session`, or `terminal-session` — or add `{prompt=true}` to any language fence (for example, ```` ```bash {prompt=true} ````) — to enable **prompt/output separation**. Lines starting with a recognised prompt (`$`, `>`, `PS>`, `#`) are commands; all other lines are visually dimmed output. The copy button copies **only the command lines**, with prompts stripped.

Continuation: a command line ending with `\` folds with the next continuation line into one copyable command.

```markdown
\`\`\`console
$ cf login -a https://api.cf.eu10.hana.ondemand.com
API endpoint: https://api.cf.eu10.hana.ondemand.com
$ cf target -s dev
org: myorg  space: dev
\`\`\`
```

Copied text: `cf login -a https://api.cf.eu10.hana.ondemand.com\ncf target -s dev`

Existing `bash` fences **without** `{prompt=true}` are unchanged.

#### 3.6.2 Diff and focus markers

Add trailing comment markers to individual lines to annotate diffs without changing the code itself. The markers are stripped from the rendered display.

| Marker | Effect |
|--------|--------|
| `// [!code ++]` | Line is **added** (green highlight) |
| `// [!code --]` | Line is **removed** (red, struck-through, excluded from copy) |
| `// [!code focus]` | Line is **focused** (non-focused lines dimmed until hover) |
| `// [!code highlight]` | Line is **highlighted** (yellow accent) |

Comment syntax adapts to the language: `//` for JS/TS/Go/Java, `#` for Python/YAML/Bash, `<!--` for HTML/XML.

```markdown
\`\`\`js
function greet(name) { // [!code --]
function greet(name = 'World') { // [!code ++]
  return \`Hello, \${name}!\`
}
\`\`\`
```

Copy default: the **final code** (removed lines excluded, markers stripped). Use `{copy=raw}` to copy source with markers intact, useful for teaching diffs.

#### 3.6.3 Fill-in placeholders

When a tutorial uses values that are **different for every reader but not a personalised variable** (e.g. `<YOUR_SUBACCOUNT_ID>`), opt in to placeholder detection. The platform converts each token into a fillable chip backed by the variables system — filling it once updates every occurrence and the value persists across page refreshes.

**Auto-detect** (recommended):

```yaml
placeholders: auto
```

The parser scans for tokens matching `<YOUR_…>`, `<MY_…>`, or `<THREE_OR_MORE_UPPERCASE_CHARS>`. It skips TypeScript/Java generics such as `Array<T>` or `List<String>`.

**Explicit list** (when auto-detection finds false positives):

```yaml
placeholders:
  - token: <YOUR_SUBACCOUNT_ID>
    label: Your BTP subaccount ID
  - token: <MY_CF_SPACE>
    label: Your Cloud Foundry space name
```

Unfilled placeholders display and copy as the original token text (e.g. `<YOUR_SUBACCOUNT_ID>`).

#### 3.6.4 File tree fences

Tag a fence `tree` to render a directory structure as an accessible, collapsible tree:

```markdown
\`\`\`tree
my-project/
  package.json
  src/
    index.ts
+ srv/
+   cat-service.ts  # new: CAP service handler
~ db/schema.cds     # modified: added new entity
- old-handler.js    # deleted
\`\`\`
```

**Syntax:**
- Indentation (2-space) or standard box-drawing characters (`├──`, `└──`, `│`) indicate hierarchy.
- Trailing `/` marks a folder.
- Leading `+` / `~` / `-` prefixes mark new / modified / deleted items (rendered in green / blue / red).
- `  # text` (two or more spaces then `#`) adds an inline annotation.

The copy button returns the **plain ASCII tree source**.

#### 3.6.5 Walkthroughs (`:::walkthrough`)

A **walkthrough** pairs a code fence with an ordered list of notes. Each note starts with a line range in braces. Clicking or keyboard-navigating a note highlights the corresponding lines in the code.

```markdown
:::walkthrough
\`\`\`js
import cds from '@sap/cds'

const app = cds.connect.to('catalog')
const { Books } = app.entities

app.on('READ', Books, req => {
  return app.read(Books).where({ ID: req.data.ID })
})
\`\`\`

1. {1} Import the CAP SDK
2. {3} Connect to the catalog service
3. {4} Destructure the `Books` entity
4. {6-8} Register a READ handler and return the result
:::
```

**Rules:**
- The body must contain **exactly one** fenced code block followed by a numbered list.
- Each list item must start with `{N}` or `{N-M}` where N and M are 1-based line numbers within the fence.
- Line references out of bounds fail the **build** with `directive/invalid-attr`.

For plain-text consumers (MCP, AI tools), the walkthrough renders as the raw code fence followed by notes prefixed `(lines N–M) `.

---

### 3.7 Personalize with variables

When a tutorial contains a value that is **different for every reader** — most often a workshop group or seat number — declare it as a *variable*. The reader types it once into a field at the top of the page and the platform substitutes it **live** into every marked occurrence: prose, inline code, and copy-pasteable fenced code blocks alike. No more "replace `XXX` everywhere" instructions.

Declare variables in frontmatter under a `variables:` key — one entry per value:

```yaml
variables:
  - name: groupNumber              # identifier + body-token key; must match [A-Za-z][A-Za-z0-9_]*, unique
    label: Your workshop group number   # field label the reader sees
    type: string                   # string | number
    maxLength: 3                   # optional: caps input length + drives validation
    required: true                 # optional: marks the field required
    placeholder: XXX               # optional: shown until the reader types a value
```

Reference a variable anywhere in the body with a `{{var:<name>}}` token — the **same syntax works in all three contexts**:

```markdown
In prose: your group number is {{var:groupNumber}}.
In inline code: your space is `dev-{{var:groupNumber}}`.
```

````markdown
```bash
cf create-space dev-{{var:groupNumber}}
```
````

Optionally pre-fill the value from the reader's identity with a `default` regex (capture group 1 becomes the default):

```yaml
    default:
      from: email                  # one of: email | id | givenName | familyName
      pattern: 'da164-(\d+)@'      # capture group 1 → default value
```

#### Author-fixed values and hidden variables

Sometimes the value is the **same for every reader** but repeated throughout the tutorial — a product name, a release version, a service URL. Set it **once** with `value:` and reference `{{var:<name>}}` everywhere; change it in one place and it updates across the whole tutorial. Add `display: false` so the reader never sees an input for it:

```yaml
variables:
  - name: productVersion
    type: string
    value: "MyApp 2.0"             # author-fixed literal — substituted everywhere
    display: false                 # hidden: no input shown to the reader
```

- `display` is **optional and defaults to `true`** (shown). Only `display: false` hides the input. A hidden variable needs no `label`.
- `value:` overrides a `default:` regex. Precedence for the substituted value is: **`value` → `default` (regex) → what the reader types → empty**.
- A displayed variable (`display: true` or omitted) with a `value:` is **pre-filled** with that value but the reader can still edit it.

Key behaviors:

- **Build-enforced.** A malformed `variables:` block, an invalid `type`, a `default.from` off the allowlist `{email, id, givenName, familyName}`, an uncompilable `default.pattern`, or a `{{var:<name>}}` token referencing an undeclared name is a **hard build failure** — it can never reach readers. (A declared-but-unused variable is a soft warning.)
- **Client-side only.** Substitution happens in the reader's browser; nothing is rendered or stored server-side, so the feature is privacy-clean.
- **Persists + carries over.** A typed value survives a browser restart and carries across the tutorials in a mission **by variable `name`** — use the *same* name across a mission for the same value.
- `placeholder` only sets the greyed-out hint and the pre-substitution text; it is **not** a scan-and-replace target. Only `{{var:<name>}}` tokens are substituted — a bare `XXX` in your text stays `XXX`.

Full worked walkthrough (self-demonstrating): **[Use Variables to Personalize Your Tutorials](https://developers.sap.com/tutorials/use-variables-in-tutorials)** (source: `sap-tutorials/meta-tutorials`).

### 3.8 Directives ★ NEW

Directives are the platform's CommonMark-style structured-content syntax for tutorials. The parser supports a full catalog of concrete directives across five reference guides:

- **[UI Instruction Directives](ui-instruction-directives.md)** — `:menu[...]`, `:kbd[...]` (OS-aware keycaps), `:icon[...]`, `:ui[...]`, and `:ask[...]` (Ask Joule prompt button).
- **[Content Reuse and References](content-reuse-and-references.md)** — `::include[...]` shared snippets, smart reference links (`:tutorial`, `:mission`, `:group`, `:note`, `:help`, `:api`, `:since`), `testedWith` frontmatter, and `::requires[...]` prerequisite cards.
- **[Interactive Playgrounds](interactive-playgrounds.md)** — `:::playground{...}` client-side WebAssembly sandboxes for ABAP Cloud & CDS (`abap`) and SAP Business AI Platform (`cap`, `python`, `platform`, `mesh`), including Jupyter Notebooks (`mode="notebook"`), Interactive CLI Terminal (`mode="terminal"`), CAP REPL (`mode="repl"`), and Full Web IDEs (`/abap-playground/`, `/platform-playground/`).
- **[Rich Media and Tables](rich-media-and-tables.md)** — `:::figure[...]`, inline sized `:image[...]`, `::compare` before/after sliders, hotspot images, `::cast[...]` asciinema terminal recordings, `::diagram[...]` SVGs, and `{.sortable .filterable .sticky}` interactive tables.
- **[Authoring Aids](authoring-aids.md)** — `%% … %%` author notes, `:::qa-only[...]` blocks, and CLI freshness linting.

All directives follow one of three forms:

**Inline directives** (mid-sentence):

```markdown
This feature is available in `:menu[Production]{edition="prod"}` only.
```

A directive spans from the opening `:` through the closing `}`. It has a **name** (kebab-case), an optional **label** in brackets, and optional **attributes** in braces.

**Leaf directives** (standalone, block-level):

```markdown
Some text above.

::code-sample[Download the SDK]{url="https://example.com/sdk.zip" filename="sdk.zip"}

More text below.
```

Leaf directives are alone on a line, prefixed with `::`, and render as a self-contained block.

**Container directives** (wrapping other content):

```markdown
:::details[Click to expand]
This content is hidden until the reader clicks the heading.
More paragraphs and **markdown** all work here.
:::
```

Container directives open with `:::` and close with `:::`. Content between them is Markdown, rendered normally. Nesting uses extra colons — an outer container uses more colons than its inner content:

```markdown
::::compare
Outer container (four colons).

:::figure[Screenshot A]{align="left"}
Inner figure (three colons).
:::

:::figure[Screenshot B]{align="right"}
Another inner figure.
:::
::::
```

**Attribute syntax:**

- **Quoted values:** `key="value"` or `key='value'` — use double or single quotes around values with spaces.
- **Unquoted values:** `key=value` (no spaces in the value itself).
- **Bare flags:** `open` → treated as `open=true`.
- **CSS classes:** `.classname` — shorthand for `class="classname"`. The directive's implementation controls which classes are allowed (you will get a build warning if you use a class not in its allowlist).
- **Element IDs:** `#id` — shorthand for `id="id"`.
- **Duplicate keys:** an error; each key must appear once.

Examples:

```markdown
:::panel[Expandable section]{open .highlight #my-panel}

This is a container with `open=true`, class `highlight`, and id `my-panel`.

:::

:code[JavaScript]{lang="js" theme='dark'}

:::details[Learn more]{class="advanced"}
For advanced users only.
:::
```

**Escaping and safety:**

- Attribute values are **always HTML-escaped** by the framework — you never need to escape manually, and HTML injection through attributes is not possible.
- Directives inside code fences, inline code, indented code blocks, HTML blocks, or YAML frontmatter are **never interpreted** — they render literally as text. This keeps your Markdown safe when it happens to contain colons and braces that look like a directive but aren't.

**Unknown directive names:**

If you use a directive name that isn't registered, the text is left as-is (rendered literally) and you'll see a **lint warning** `directive-unknown` during the build. This warning never stops a build — it's informational only. The intent is to make it safe to write Markdown that *coincidentally* looks like `:something[...]` without risking a hard failure.

---

## 4. The author workflow today

The steps depend on your repo's authoring model (see the note at the top of this page and [Which authoring model is my repo on?](README.md#which-authoring-model-is-my-repo-on)). In both models an org-wide ruleset blocks direct pushes to the default branch of the public repos, so every change goes through a reviewed pull request.

### 4.1 Single-repo (migrated repos)

```text
1. Branch from origin/main in sap-tutorials/<repo> (or use a Git worktree for parallel work / AI agents — do not fork if you have write access)
2. Edit tutorials/<slug>/<slug>.md, images, and rules.vr in the same folder
3. Open ONE PR against main
4. The PR workflow syncs any new quiz answers (git pull after its commit) and posts a
   QA preview link: /tutorials-qa/<slug>  (~90 s)
5. Get ≥ 1 approving review, check the preview, then Squash and merge
6. Merge to main → repo dispatch event → tutorials-ims CI
7. CI re-fetches your tutorial, rebuilds Hugo, publishes to HANA
8. Live at developers.sap.com/tutorials/<your-slug> within a few minutes
```

Details, the `rules.vr` answer rules, and troubleshooting: [single-repo-workflow.md](single-repo-workflow.md).

### 4.2 Legacy dual-repo (repos not yet migrated)

```text
1. Fork or branch in sap-tutorials/<repo>-Contribution (private) — the QA source and the only home of rules.vr
2. Add or edit a .md file under tutorials/ (and rules.vr for quizzes)
3. Commit any new images in the slug-named folder
4. Open a PR against main of the -Contribution repo and merge it → preview at /tutorials-qa/<slug>
5. When the QA preview is good, apply the same change to the public sap-tutorials/<repo> in a second PR
6. Get ≥ 1 approving review on the public PR, then merge (direct pushes to main are blocked — see below)
7. Merge to main → repo dispatch event → tutorials-ims CI
8. CI re-fetches your tutorial, rebuilds Hugo, publishes to HANA
9. Live at developers.sap.com/tutorials/<your-slug> within a few minutes
```

> [!IMPORTANT]
> Since September 2026, an org-wide OSPO ruleset **blocks direct pushes to `main`** on the public repos. Every change —
> even a typo fix — must go through a reviewed pull request. The private `-Contribution` repos are exempt from the review requirement. Full rules and step-by-step
> branch/fork/PR instructions: [branch-protection-and-pull-requests.md](branch-protection-and-pull-requests.md).

The notification step (merge → dispatch) is wired by adding a small workflow file to your tutorial repo — see [tutorial-repo-dispatch.yml](tutorial-repo-dispatch.yml). Org admins typically handle this once per repo; migrated repos get theirs during migration.

---

## 5. Local preview

To see your tutorial render exactly the way it will on production:

```bash
git clone https://github.com/sap-tutorials/tutorials-ims.git
cd tutorials-ims
npm install
npm run fetch-tutorials      # Pulls every tutorial from the org (cached after first run)
npm run dev                  # Hugo dev server at http://localhost:1313
```

Open `http://localhost:1313/tutorials/<your-slug>` to see your page.

To force a re-fetch of just-merged content, delete `.tutorial-cache/<your-slug>.sha` and re-run `npm run fetch-tutorials`. To force a full re-fetch, delete the entire `.tutorial-cache/` directory.

A `GITHUB_TOKEN` environment variable with `repo:read` scope is recommended; without it you may hit GitHub rate limits.

---

## 5.1 Previewing on the QA channel

The QA channel is a deployed author-preview environment separate from production, served at `/tutorials-qa/*` and gated by the `Tutorial.Author` BTP scope. Where its content comes from depends on your repo's authoring model.

- **What it shows**
  - **Single-repo (migrated repos):** the QA page for a tutorial is built **from your pull request branch**. Opening or updating a PR triggers a QA build of the changed tutorial(s), and the PR workflow posts a sticky comment with the `/tutorials-qa/<slug>` link(s) (about 90 seconds). The preview covers up to 20 changed tutorials per PR. See [single-repo-workflow.md](single-repo-workflow.md).
  - **Legacy dual-repo (repos not yet migrated):** only content from your `<repo>-Contribution` repo (the private companion that holds quiz rules and draft tutorial content) is shown. It is not a copy of the production channel.
- **Access requirement** — in both models you must hold the `Tutorial.Author` role collection in the BTP subaccount to *view* QA pages. To request it, post in the **Tutorial Authors** channel in Microsoft Teams or email **[thomas.jung@sap.com](mailto:thomas.jung@sap.com)** — see [Requesting QA channel access](README.md#requesting-qa-channel-access) for what to include. Log out and back in after it is granted, or `/tutorials-qa/*` keeps returning 403.
- **Setup** — the one-time infrastructure setup (CI secrets, dispatch-token distribution, HDI binding, role-collection creation) is documented in [../developers/operations/qa-channel-bootstrap.md](../developers/operations/qa-channel-bootstrap.md). You do not need to repeat this; it is done once per environment.
- **Local dev server** — your local `npm run dev` does **not** use any QA flag. The QA flag (`hugo.qa.toml`) only applies to the deployed QA build. Running locally is always sufficient for layout and step rendering checks.
- **Triggering a QA rebuild**
  - **Single-repo:** push to your PR branch (from a branch or Git worktree in `sap-tutorials/<repo>`, not a fork; fork PRs get no preview and block cleartext `rules.vr` edits).
  - **Legacy dual-repo:** push a change to the `*-Contribution` repo. The same repo-dispatch mechanism used for production fires a QA-specific CI workflow that fetches from `-Contribution` repos only, builds with the QA Hugo config, and publishes to the QA HANA instance.
- **URL pattern** — `https://<approuter>/tutorials-qa/<your-slug>` (requires `Tutorial.Author` scope; access is denied to unauthenticated users).

---

## 6. Pre-submit checklist

Run through this before opening your PR:

- [ ] Frontmatter is valid YAML (no tab characters, no missing quotes around tags with `:`).
- [ ] `parser: v2` is set.
- [ ] `primary_tag`, `tags`, `time`, and the H1 title are present.
- [ ] Tutorial has a `<!-- description -->` line right after the H1.
- [ ] Every step is an `### H3`. No H1/H2 inside the step body.
- [ ] All images referenced in the Markdown exist in the slug-named folder.
- [ ] Image paths are relative, not absolute GitHub URLs.
- [ ] Code fences have a language tag.
- [ ] Inline HTML is avoided (or limited to allowed tags only).
- [ ] If you used `OPTION` blocks, each `BEGIN` has a matching `END`.
- [ ] If you declared `variables:`, every `{{var:<name>}}` token references a declared `name`, and typing a value updates prose, inline code, **and** fenced code blocks (copy-paste one command to confirm your value is baked in).
- [ ] Product and service names follow [Product and service name changes](product-and-service-name-changes.md), and any `<repo>-Contribution` / legacy-only instruction you followed matches your repo's authoring model.
- [ ] If the tutorial has a quiz: `auto_validation: true` is set, each `[VALIDATE_N]` step number matches the current step order, and (single-repo) you left `[ ]` / `@stored-in-ims` untouched unless you meant to change an answer.
- [ ] Tutorial renders cleanly in `npm run dev` with no warnings.

---

## 7. What happens after merge

| Step | Where | Duration |
|------|-------|----------|
| GitHub Action sends repo dispatch | Your tutorial repo | seconds |
| `tutorials-ims` CI checks out, fetches all tutorials (cached) | GitHub Actions runner | ~3 s cached / ~2 min cold |
| Hugo rebuilds the static site | Runner | 5–10 s |
| Delta publish: only changed slugs upload to HANA | CAP backend | 2–4 s |
| LRU cache invalidates; next request serves new content | Production | immediate |

Total: **typically under a minute** for incremental edits, a few minutes for a full rebuild. See [build.md](../developers/architecture/build.md) for details.

If the build fails, the dispatch run will be red in the `tutorials-ims` GitHub Actions tab. Common causes:

- Bad YAML in frontmatter
- Missing image referenced from Markdown
- Unbalanced `OPTION` blocks or HTML tags
- Slug collision with an existing tutorial
- (Single-repo) A tutorial folder name that is not lowercase `[a-z0-9-]`, so no QA preview was started for it

### Single-repo repos: what is different

The table above describes the production publish after merge. In a migrated repo you also get the PR workflow described in [single-repo-workflow.md](single-repo-workflow.md), which starts the QA preview of your PR branch before you merge.

---

## 8. Updating and rolling back

### Quick edits

Open a reviewed PR against `main` of the source repo (direct pushes to `main` are blocked — see [branch-protection-and-pull-requests.md](branch-protection-and-pull-requests.md)). In a migrated single-repo topic, check the QA preview on the PR and **Squash and merge**; in a legacy dual-repo topic, apply the change to the `-Contribution` repo first and then the public repo. Once merged, the pipeline picks it up automatically — no manual step.

### Rollback

Production content is versioned. If a published change is broken, ask a Center Admin to roll back — see [center-admin.md § Content rollback](center-admin.md). Rollback reverts the manifest pointer; you still need to follow up with a corrective PR.

---

## 9. (Reserved)

_This section number is reserved for future use. See §11 for known gaps._

---

## 10. Where to ask for help

| Question type | Where |
|---------------|-------|
| "Is my Markdown structured correctly?" | Open a draft PR; a [repo group owner](repo-group-owners.md) can review a draft PR and flag issues |
| "Why didn't my change appear on production?" | Check the `tutorials-ims` GitHub Actions runs; look for the failed dispatch |
| "How do I add a new tag / category?" | See [Center Admin](center-admin.md) § "Import a new tag" — taxonomy is centrally managed |
| "I need a preview before merging" | Single-repo: open a PR and use the QA preview link in the PR comment ([single-repo-workflow.md](single-repo-workflow.md)). Legacy dual-repo: merge to the `-Contribution` repo and open `/tutorials-qa/<slug>`. Either way, request QA channel access (§5.1) — see [../developers/operations/qa-channel-bootstrap.md](../developers/operations/qa-channel-bootstrap.md) (Tutorial.Author scope required). You can always run locally per §5 |
| "My PR has no QA preview comment", "my push was rejected after the bot commit", "my quiz answers show `[ ]`" | See the troubleshooting table in [single-repo-workflow.md](single-repo-workflow.md#_8-troubleshooting) |
| "`/tutorials-qa/` returns 403" | You need the `Tutorial.Author` role and a fresh login — [Requesting QA channel access](README.md#requesting-qa-channel-access) |
| "Which authoring model is my repo on?" | [README](README.md#which-authoring-model-is-my-repo-on) |
| Anything else | Platform team channel (internal) |

---

## 11. Current status and known gaps

These items summarize what is in place today vs. what remains on the roadmap.

| Area | Current state |
|-----|---------------|
| Editorial review gate | PR review **required** by the OSPO ruleset (≥ 1 approval before merge) — see [branch-protection-and-pull-requests.md](branch-protection-and-pull-requests.md) |
| Approval / sign-off workflow | GitHub PR review + QA channel preview (`/tutorials-qa/*`) before production. Single-repo: the PR is the preview and squash-merge publishes; legacy dual-repo: promotion from `-Contribution` to the public repo |
| Author preview deploys | Dedicated QA channel (`/tutorials-qa/<slug>`): built from the PR branch in single-repo topics, sourced from `*-Contribution` repos in legacy dual-repo topics (§5.1) + in-editor Sage preview |
| VS Code authoring extension | **Shipped** — [Sage VS Code extension](../developers/reference/sage-extension-migration.md) supports setup, authoring, live preview, OS-variant generation, and publishing. Single-repo support (auto-detection, quiz-answer hydrate/save, single-PR QA flow) is merged and ships with the next SAGE release after 2.1.3 |
| Single-repo authoring (#1729) | Rolling out topic by topic — see [single-repo-workflow.md](single-repo-workflow.md) and [#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729) for status |
| Reporting / analytics for authors | Available to platform admins via `/analytics-ui/` and headless PAT APIs; self-service author views are planned |
| Tag taxonomy & bulk import | **Shipped** — bulk CSV/JSON import in `/admin-ui/#tags` plus automated Semaphore tag sync (`/admin-ui/#semaphoreConfig`) |
| Per-tutorial refresh & rollback | Single-slug refresh via `rebuild-content.yml -f slug=<slug>`; manifest rollback via `POST /content/rollback` ([content-rollback.md](../developers/operations/content-rollback.md)) |
| Pre-PR markdown lint | **Shipped** — `npm run lint:tutorial-markdown` ([tutorial-markdown-lint.md](../developers/operations/tutorial-markdown-lint.md)) and [Authoring Aids](authoring-aids.md) |

If any of these items become a blocker for your work, open an issue on the project's GitHub repository.

---

## Reference: related docs

- [build.md](../developers/architecture/build.md) — the full technical pipeline (fetch → parse → Hugo → HANA)
- [hugo-migration.md](../historic/hugo-migration.md) — why Hugo, layout conventions
- [tutorial-repo-dispatch.yml](tutorial-repo-dispatch.yml) — the GitHub Action your repo needs in order to trigger rebuilds
- [repo-group-owners.md](repo-group-owners.md) — for repo owners reviewing your PRs
- [center-admin.md](center-admin.md) — for taxonomy, tag onboarding, and rollback
- [qa-channel-bootstrap.md](../developers/operations/qa-channel-bootstrap.md) — author-preview channel
- [single-repo-workflow.md](single-repo-workflow.md) — authoring in a migrated single-repo topic (PR = QA preview, quiz answers)
- [branch-protection-and-pull-requests.md](branch-protection-and-pull-requests.md) — branches, forks, and PRs under the OSPO ruleset
- [Use Variables to Personalize Your Tutorials](https://developers.sap.com/tutorials/use-variables-in-tutorials) — self-demonstrating walkthrough of the `variables:` feature (§3.7)
