# Branch Protection & Pull Requests for Authors

**Why this page exists:** In September 2026, SAP's Open Source Program Office (OSPO) applied an
organization-wide branch-protection ruleset to the repositories in the
[`sap-tutorials`](https://github.com/sap-tutorials) GitHub organization. On the **public source
repos** you **cannot push directly to the default branch** (`main` or `master`). Every change —
even a one-line typo fix — goes through a **pull request** that must be **reviewed and approved**
before it can be merged.

> [!IMPORTANT]
> **Which model is your repo on?** Topic repos are migrating from the legacy dual-repo model to the
> [single-repo model](single-repo-workflow.md) (#1729). The review rules in §1–§8 apply to the default
> branch of every **public** repo in both models. What differs is the QA side. On **migrated
> (single-repo) repos** there is no `-Contribution` repo: your PR *is* the QA preview and squash-merging
> it publishes to production (§10). On **repos not yet migrated (legacy dual-repo)**, the private
> `*-Contribution` (QA) repos are exempt from this ruleset (since 2026-12-07), so you can merge your own
> PRs there with no second reviewer (§9).

If you used to `git push` straight to `main`, this page is the new workflow you must follow. It
explains the concepts (branches, forks, pull requests), the exact rules OSPO enforces, and gives
you step-by-step instructions for both the web UI and the command line.

> [!IMPORTANT]
> This changes *how* you get content in, not *what* you write or *what happens after merge*. Once
> your PR is merged, the publish pipeline behaves exactly as before — see
> [writing-tutorials.md](writing-tutorials.md) §7 "What happens after merge".

---

## 1. The rules, in one table

These are the actual rules enforced by the org ruleset **"Protect default branch (org-wide)"**
(id `23601554`), applied to the **default branch** of the **public** repos in `sap-tutorials` (plus a
few private non-Contribution repos such as `sandbox` and the templates). The `*-Contribution` repos
are **not** in its target list (legacy dual-repo model only; migrated topics have their `-Contribution`
repo archived). Verified live via the GitHub API / org audit log on 2026-12-07.

| Rule | What it means for you |
|------|-----------------------|
| **No direct pushes** | You cannot `git push` to `main`/`master`. The push is rejected. All changes arrive via pull request. |
| **Pull request required** | Every change to the default branch must go through a PR. |
| **≥ 1 approving review** | A PR needs **at least one approval** from someone other than the author before it can merge. |
| **Last push needs another approver** | The most recent push must be approved by someone other than the person who pushed it. Added 2026-11-13. |
| **Review threads must be resolved** | All review conversations must be resolved before merge. |
| **Stale reviews dismissed on push** | If you push new commits *after* getting an approval, that approval is **cleared** and you must be re-approved. |
| **Extra approval for unattributed changes** | If a commit's author can't be matched to a GitHub identity (e.g. a bad `user.email`), the PR needs an **additional** approval. Set your git identity correctly to avoid this — see §7. |
| **No force-pushes** | `git push --force` to the default branch is blocked (`non_fast_forward`). |
| **No branch deletion** | The default branch cannot be deleted. |
| **Bypass** | The only bypass is **organization admins** (mode: always). Repo admins and everyone else have none — nobody else can push directly. |

**What is NOT required** (so you don't over-think it): code-owner review is *not* mandated.
All three merge methods (**merge**, **squash**, **rebase**) are allowed by the **org ruleset**. On
**migrated single-repo topics** the repo setting additionally restricts merging to **squash only**
(see §10).

> [!NOTE]
> The rule targets `~DEFAULT_BRANCH`, so it protects whatever the repo's default branch is named.
> Most tutorial repos use `main`; a few older ones (e.g. `Tutorials`) still use `master`. The
> protection applies either way. This guide writes `main` — substitute `master` where your repo
> uses it. Check with `git remote show origin | grep "HEAD branch"`.

---

## 2. Concepts you need (branch, fork, pull request)

If these terms are already second nature, skip to §4.

### 2.1 Branch

A **branch** is a parallel line of work inside a repository. The **default branch** (`main`) is the
"official" version that the tutorial platform publishes from. When you create a branch, you get an
isolated copy of the files where you can commit freely without touching `main`.

```text
main:     A───B───C           ← protected, publishes to developers.sap.com
                   \
your-branch:        D───E      ← your work-in-progress, safe to push
```

You do your editing on **your branch**, then propose merging it back into `main` via a pull request.

### 2.2 Fork

A **fork** is your *personal copy of the entire repository* under your own GitHub account
(`your-username/abap-core-development`). It's a separate repo that remembers where it came from
("upstream"). You push branches to your fork, then open a PR **from your fork into the upstream
`sap-tutorials` repo**.

**Do you need a fork?** **No, if you have write access — move away from forks.** Forks add extra remote-sync complexity with no benefit, and on migrated single-repo topics fork PRs lose automatic QA previews and `rules.vr` answer sync.

| Your situation | Use | Why |
|----------------|-----|-----|
| You have **write (push) access** to the `sap-tutorials` repo (all SAP-internal authors & AI agents) | **Branch directly in the repo** (§4) — or **Git worktrees** (§4.3) for parallel work / parallel AI agents | Simpler, zero fork sync overhead, and required for single-repo QA previews + `rules.vr` answer sync. You still cannot push to `main`, only to your own branch. |
| You are an **external contributor** with no write access | **Fork** (§5, Markdown-only on single-repo topics) | You can't create branches in a repo you can't push to. Fork, branch in your fork, PR upstream. |
| Not sure | Try §4; if `git push` to a new branch is rejected with a permissions error, use §5 | — |

Both paths end at the same place: **a pull request into the protected `main`.**

### 2.3 Pull request (PR)

A **pull request** is a proposal: "please merge the commits on *my branch* into *your `main`*." It's
where review happens — a reviewer reads the diff, comments, and clicks **Approve**. Once the PR has
the required approval and passes any checks, it can be **merged**, which is the *only* way changes
now reach `main`.

---

## 3. The new workflow at a glance

```text
OLD (no longer possible)              NEW (required)
────────────────────────             ──────────────────────────────────────
edit on main                         1. branch off main  (or fork, then branch)
git commit                           2. edit + commit on the branch
git push origin main   ✗ REJECTED    3. push the branch  (to repo or your fork)
                                     4. open a pull request → main
                                     5. get ≥ 1 approval
                                     6. merge the PR   ← this reaches main
                                     7. pipeline publishes (unchanged)
```

---

## 4. Step by step — you HAVE write access (branch in the repo)

Use this if you can push to the `sap-tutorials` repo (most SAP-internal authors and repo group
owners).

### 4.1 Command line

```bash
# 1. Clone (once) and move into the repo
git clone https://github.com/sap-tutorials/abap-core-development.git
cd abap-core-development

# 2. Make sure you start from the latest main
git checkout main
git pull origin main

# 3. Create a branch — name it after your change
git checkout -b fix/typo-in-abap-cloud-ui

# 4. Edit your .md files / add images, then stage and commit
git add tutorials/abap-cloud-ui-from-interface.md
git commit -m "Fix broken image path in abap-cloud-ui-from-interface"

# 5. Push YOUR BRANCH (never main)
git push -u origin fix/typo-in-abap-cloud-ui

# 6. Open the PR (gh CLI). --base main --head is your branch (implied by -u above)
gh pr create --base main \
  --title "Fix broken image path in abap-cloud-ui-from-interface" \
  --body  "Corrects a relative image path that 404'd on the published page."
```

`gh pr create` prints the PR URL. Share it, or wait for a reviewer to pick it up.

### 4.2 Web UI (no local git)

You can do the whole thing in the browser — good for quick text edits:

1. Browse to the file on `github.com/sap-tutorials/<repo>`.
2. Click the **pencil (Edit)** icon.
3. Make your edit.
4. Click **Commit changes…**. GitHub will not let you commit to `main`; it offers
   **"Create a new branch for this commit and start a pull request."** Leave that selected, name
   the branch, and click **Propose changes**.
5. On the next screen, click **Create pull request**.

That's the same result as the CLI path — a branch plus a PR into `main`.

### 4.3 Parallel work with Git worktrees (human & AI agents)

If you work on multiple tutorials at once — or run parallel AI coding agents against the same repository — use **Git worktrees** from one direct clone of `sap-tutorials/<repo>` instead of forks or extra clones:

```bash
# From your primary clone of sap-tutorials/<repo>
git fetch origin
git worktree add --no-track ../wt-abap-cloud-ui/<repo> -b fix/typo-in-abap-cloud-ui origin/main
cd ../wt-abap-cloud-ui/<repo>

# Edit, commit, push to origin (sap-tutorials/<repo>), and open a PR
git push -u origin fix/typo-in-abap-cloud-ui
gh pr create --base main --title "Fix broken image path in abap-cloud-ui-from-interface"

# After your PR is merged, remove the local worktree and branch
cd ../../<repo>
git worktree remove ../wt-abap-cloud-ui/<repo>
git branch -D fix/typo-in-abap-cloud-ui
git fetch --prune
```

Because every linked worktree pushes directly to `origin` (`sap-tutorials/<repo>`), GitHub treats it identically to a regular same-repo branch — QA previews, `rules.vr` answer sync, and `git pull --rebase` after bot commits all work end-to-end. Remember to branch from `origin/main` with `--no-track` (do not run `git checkout main` inside a linked worktree while `main` is checked out in the primary clone), and push with `git push -u origin <branch>`.

---

## 5. Step by step — external contributors without write access (fork + PR)

Use this **only** if you are an external community contributor or `git push` to a new branch fails with a
`403`/permission error. SAP-internal authors with write access should use §4 (branches or Git worktrees) instead of forks. On migrated single-repo topics, fork PRs are **Markdown-only** — `Fork PR Guard` fails the PR check if any changed `rules.vr` contains cleartext answers.

```bash
# 1. Fork via the CLI (or click "Fork" on the repo page in the browser)
gh repo fork sap-tutorials/abap-core-development --clone
cd abap-core-development

# gh sets up two remotes for you:
#   origin   → your fork          (you can push here)
#   upstream → sap-tutorials/...  (you open PRs against this; read-only to you)

# 2. Start from an up-to-date main
git checkout main
git pull upstream main

# 3. Branch, edit, commit
git checkout -b add/new-hana-tutorial
git add tutorials/my-new-tutorial.md tutorials/my-new-tutorial/
git commit -m "Add tutorial: my-new-tutorial"

# 4. Push the branch to YOUR FORK (origin)
git push -u origin add/new-hana-tutorial

# 5. Open the PR from your fork into upstream main
gh pr create --repo sap-tutorials/abap-core-development \
  --base main --head <your-github-username>:add/new-hana-tutorial \
  --title "Add tutorial: my-new-tutorial" \
  --body  "New beginner tutorial for SAP HANA Cloud."
```

**Keeping your fork current** (do this before starting new work, so you branch from fresh code):

```bash
git checkout main
git pull upstream main       # pull the org's latest
git push origin main         # update your fork's main to match
```

---

## 6. Getting your PR approved and merged

1. **Request a review.** In the PR page, under **Reviewers**, request your
   [repo group owner](repo-group-owners.md), or ask in the platform team channel. A reviewer must
   click **Approve** — your own review does not count toward the required approval.
2. **Address feedback.** If the reviewer requests changes, commit them on the **same branch** and
   push again. The PR updates automatically.
   - ⚠️ **Pushing after an approval clears that approval** (the "dismiss stale reviews" rule). You'll
     need the reviewer to approve again. Batch your fixes to minimize round-trips.
3. **Merge.** Once you have ≥ 1 approval (and any checks are green), click **Merge pull request**
   (or `gh pr merge --squash`). Squash keeps the history tidy; on legacy repos any of the three methods
   is allowed, on migrated single-repo topics only squash is enabled.
4. **Delete the branch.** GitHub offers a **Delete branch** button after merge — safe to click; it
   only removes your feature branch, never `main`. (Migrated single-repo topics delete merged branches
   automatically.)
5. **Publish is automatic.** Merging to `main` fires the repo-dispatch pipeline. Your tutorial is
   live in a minute or two — see [writing-tutorials.md](writing-tutorials.md) §7.
6. **Migrated repos only:** a PR *is* the QA preview — see §10 for what the PR workflow does on every push.

---

## 7. Avoiding the "unattributed changes" extra-approval trap

The ruleset requires an **extra approval** when a commit's author can't be attributed to a GitHub
account. This almost always means your local git identity doesn't match your GitHub email. Fix it
once:

```bash
git config --global user.name  "Your Name"
git config --global user.email "your-github-email@example.com"   # must match a verified GitHub email
```

Use the email listed under **GitHub → Settings → Emails** (or your `@users.noreply.github.com`
address). If a PR already shows "unverified"/unattributed commits, re-committing with the correct
identity and re-pushing clears it; otherwise you'll simply need a second approver.

---

## 8. Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `! [remote rejected] main -> main (protected branch hook declined)` | You tried to push directly to `main`. | Push a **branch** instead (§4/§5) and open a PR. |
| `remote: Permission to sap-tutorials/<repo>.git denied` on `git push` | No write access to the repo. | Use the **fork** workflow (§5). |
| PR says **"Merging is blocked — review required"** | No approving review yet. | Request a reviewer (§6.1); your own approval doesn't count. |
| Your approval vanished after you pushed a fix | "Dismiss stale reviews on push" is on. | Re-request approval; batch changes next time. |
| PR wants a **second** approval unexpectedly | Commit is unattributed. | Fix git identity (§7); re-approval or a second approver clears it. |
| `git push --force` rejected | Force-push to a protected branch is blocked. | Don't force-push shared branches; if you must rewrite, do it on your **feature** branch before others pull it. |
| I'm a repo admin — can't I just bypass? | Only **org admins** can bypass the ruleset. | No. Repo admins use PRs like everyone else. |
| PR in a `*-Contribution` repo demands a review | The repo should be exempt — it was likely re-added to the ruleset's target list. | Tell the platform team; an org owner fixes it (§9, "How is the exemption maintained?"). |
| My fork PR has no QA preview comment (migrated repos) | The PR workflow only runs for same-repo branches. | If you have write access, move away from forks and push a branch (or Git worktree) to `sap-tutorials/<repo>`. For an external contributor, ask a maintainer to push the branch to the repo (§10). |
| "Fork PR Guard (Block Cleartext rules.vr)" failed on my PR | Fork PR added cleartext `[x]` / `###Match` / `###ReferenceSolution` in `rules.vr`. | Re-open from a same-repo branch/worktree (internal authors), or revert cleartext `rules.vr` edits and keep the fork PR Markdown-only (external contributors) (§10). |
| `git push` rejected after the bot added a commit (migrated repos) | `sap-tutorials-bot` pushed a quiz-answer sync commit to your PR branch. | `git pull --rebase`, then push again (§10). |

---

## 9. FAQ

**Do I need this for the `-Contribution` (QA) repos too?**
*Legacy dual-repo model only (repos not yet migrated).* **No review is required there.** The private
`*-Contribution` repos are not covered by the org
ruleset (since 2026-12-07), so you can open a PR and merge it yourself without a second approver.
Branches and PRs are still the recommended workflow — QA preview works as described in
[writing-tutorials.md](writing-tutorials.md) §5.1. The review requirement applies only when you
promote the tutorial to the **public** repo (see the `tutorial-qa-to-prod` flow). Once a topic is
migrated its `-Contribution` repo is **archived (read-only)**: do not open PRs there, use the public
repo as described in §10.

**How is the exemption maintained?**
*Legacy dual-repo model only.* The org ruleset targets an **explicit list of repository IDs**, not a name pattern. A repo is
exempt simply because its ID is not in the list. When a new `*-Contribution` repo is created, do
**not** add it to the ruleset. Only an org owner can view or edit the ruleset
(**Org settings → Rules → Rulesets**, or `gh api orgs/sap-tutorials/rulesets/23601554`). History:
the review count was raised from 0 to 1 on 2026-11-12 and last-push approval added on 2026-11-13,
which is when self-merge stopped working; the Contribution repos were removed from the list on
2026-12-07. `integration-Contribution` additionally has its own repo-level ruleset
(`ghc-5-default-and-release-branches`, 0 required reviews).

**Can I still make quick typo fixes?**
Yes — the fastest path is the **web-UI edit** (§4.2). GitHub auto-creates the branch and PR for you;
you still need one approval.

**Who approves my PR?**
Your [repo group owner](repo-group-owners.md) is the default reviewer. For cross-cutting or platform
changes, ask in the platform team channel.

**Does the merge method matter?**
Not for the org rules — merge, squash, and rebase are all allowed. **Squash** is recommended to keep one
clean commit per change, and is the **only** method enabled on migrated single-repo topics (§10).

**Where do I see the rule itself?**
[github.com/sap-tutorials/&lt;repo&gt;/rules](https://github.com/sap-tutorials) → the repo's
**Settings → Rules** (read-only for non-admins), or the branch-protection banner shown on a blocked
push.

---

## 10. Single-repo (migrated) topic repos

Applies to topic repos that have been migrated to the [single-repo model](single-repo-workflow.md)
(#1729). To tell whether yours is one: it contains `.github/workflows/tutorial-pr.yml`, and its
`<repo>-Contribution` companion is archived. Current rollout status is tracked in #1729.

**A PR is the QA preview; squash-and-merge is production.**

| Topic | Behaviour on a migrated repo |
|-------|------------------------------|
| QA preview | The **Tutorial PR (QA Preview & Quiz Answer Sync)** workflow runs when a PR that touches `tutorials/**` is opened, updated, or reopened. It builds `/tutorials-qa/<slug>` straight from the PR branch and posts or updates one sticky PR comment with the preview link(s) (about 90 seconds). Viewing `/tutorials-qa/*` still needs the `Tutorial.Author` scope. |
| Slug limits | A PR touching 1 to 20 tutorials gets a QA build; a PR touching more than 20, or a slug with characters other than lowercase letters, digits, and `-`, gets no QA dispatch. |
| Merge method | **Squash and merge only.** Merge commits and rebase merges are disabled in the repo settings. |
| Branch cleanup | Head branches are **deleted automatically** after merge. |
| Review | The same org ruleset rules as the public repos in §1 (≥ 1 approval, last-push approval, no direct pushes). |
| Bot sync commit | If your PR adds a new quiz question or changes an answer, the workflow stores the answer in the platform and pushes a commit `chore(rules): sync quiz answers to HANA and strip cleartext (#1729)` to **your PR branch** as `sap-tutorials-bot`. Run `git pull` before your next push. The commit is a new push to the PR, so — as with any push — it may dismiss an existing approval; ask the reviewer to re-approve if that happens. |
| Git worktrees | **Fully supported.** Linked worktrees created from a direct clone of `sap-tutorials/<repo>` push same-repo branches, so QA preview, bot `rules.vr` sync, and `git pull --rebase` work end-to-end — ideal for parallel work and parallel AI agents. Branch from `origin/main` with `--no-track` (not `git checkout main` inside a linked worktree), push with `git push -u origin <branch>`, and remove the worktree after merge. |
| Fork PRs | **Not recommended for internal authors; Markdown-only for external contributors.** Fork PRs get **no QA preview and no answer sync** (forks have no access to repo secrets), and the `Fork PR Guard` job **fails the PR check** if any changed `rules.vr` contains cleartext `[x]`, `###Match`, or `###ReferenceSolution` answers (#3449; reviewers must not merge a red fork PR, and repos may enforce it as a required status check). Authors with write access should use same-repo branches or Git worktrees instead of forks. |
| Clones | After a repo's history is compacted during migration, do a **one-time fresh clone** (`rm -rf <repo>`, then clone again); old clones have unrelated history. Contributor credits are preserved by the platform. |

> [!NOTE]
> Cleartext quiz answers you type on a PR branch can remain in that branch's history. Squash-merging
> removes them from the default branch.

**Operator note (migration only).** Compacting a repo's history rewrites the default branch, which the
org ruleset blocks for everyone except organization admins. The migration therefore needs a temporary
Org Admin bypass for that one step. See the playbook in #1729 and
[Notify workflow installer](../developers/operations/notify-workflow-install.md) for the workflow and
repo-settings tooling (`--only pr`, `--enforce-squash`).

---

## Reference: related docs

- [single-repo-workflow.md](single-repo-workflow.md) — the canonical guide to authoring in a migrated single-repo topic
- [writing-tutorials.md](writing-tutorials.md) — authoring workflow, local preview, what happens after merge (§4 there now points here)
- [repo-group-owners.md](repo-group-owners.md) — for the people who review and approve your PRs
- [tutorial-repo-dispatch.yml](tutorial-repo-dispatch.yml) — the Action that triggers a rebuild once your PR is merged
- [GitHub Docs: About pull requests](https://docs.github.com/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/about-pull-requests)
- [GitHub Docs: About rulesets](https://docs.github.com/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)
