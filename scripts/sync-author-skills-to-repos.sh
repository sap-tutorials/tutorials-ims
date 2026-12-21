#!/usr/bin/env bash
#
# sync-author-skills-to-repos.sh — distribute AGENTS.md, CLAUDE.md, and
# .claude/skills/<skill>/SKILL.md from this tutorials-ims checkout to
# sap-tutorials repositories so AI coding agents have immediate authoring
# context when working in any tutorial repository.
#
# Differentiates public source repos vs private *-Contribution repos:
#   - Public source repos (<name>, tutorial-repo-template):
#       AGENTS.md (from templates/AGENTS.source.md or AGENTS.single-repo.md)
#       CLAUDE.md (@AGENTS.md)
#       .claude/skills/sap-tutorial-author/SKILL.md
#       .claude/skills/sap-tutorial-branching/SKILL.md
#       .claude/skills/sap-tutorial-freshness-upgrade/SKILL.md
#       .claude/skills/sap-blog-to-tutorial/SKILL.md
#       .claude/skills/sap-architecture-center-to-tutorial/SKILL.md
#       .claude/skills/sap-tutorial-author-onboarding/SKILL.md
#       (Single-repo topics also include sap-tutorial-quiz-and-grading/SKILL.md)
#   - Private QA repos (<name>-Contribution, tutorial-repo-Contribution-template):
#       AGENTS.md (from templates/AGENTS.contribution.md)
#       CLAUDE.md (@AGENTS.md)
#       All source skills above PLUS:
#       .claude/skills/sap-tutorial-quiz-and-grading/SKILL.md
#       .claude/skills/tutorial-qa-to-prod/SKILL.md
#
# Idempotent: compares local git blob SHA (`git hash-object`) against the remote
# file's `.sha` on GitHub and skips unchanged files with zero write calls.
#
# Modes:
#   --dry-run          Preview changes without writing to GitHub
#   --templates        Target tutorial-repo-template + tutorial-repo-Contribution-template
#   --pair <name>      Target both <name> and <name>-Contribution
#   --repo <repo>      Target a specific repo in sap-tutorials (repeatable)
#   --all              Target all active tutorial repos in sap-tutorials
#   --pr               Commit to branch `chore/sync-author-skills` and open a PR
#                      (required for public repos covered by org branch-protection rulesets)
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SKILLS_DIR="${ROOT_DIR}/skills"
TPL_DIR="${ROOT_DIR}/.claude/skills/provision-tutorial-repo/templates"

ORG="sap-tutorials"
 export GH_HOST="github.com"

DRY_RUN=0
PR_MODE=0
ALL_REPOS=0
TEMPLATES_ONLY=0
TARGET_REPOS=()

SOURCE_SKILLS=(
  "sap-tutorial-author"
  "sap-tutorial-branching"
  "sap-tutorial-freshness-upgrade"
  "sap-blog-to-tutorial"
  "sap-architecture-center-to-tutorial"
  "sap-tutorial-author-onboarding"
)

CONTRIB_EXTRA_SKILLS=(
  "sap-tutorial-quiz-and-grading"
  "tutorial-qa-to-prod"
)

usage() {
  cat <<'EOF'
Usage: scripts/sync-author-skills-to-repos.sh [options]

Target selection (at least one required):
  --templates        Sync tutorial-repo-template and tutorial-repo-Contribution-template
  --pair <name>      Sync both <name> and <name>-Contribution
  --repo <repo>      Sync a single repo in sap-tutorials (may be passed multiple times)
  --all              Discover and sync all active tutorial repos in sap-tutorials

Options:
  --pr               Push to branch `chore/sync-author-skills` and open/reuse a PR
                     (recommended for public repos protected by org rulesets)
  --dry-run          Print planned creations/updates without mutating GitHub
  -h, --help         Show this help message
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)   DRY_RUN=1; shift ;;
    --pr)        PR_MODE=1; shift ;;
    --templates) TEMPLATES_ONLY=1; shift ;;
    --all)       ALL_REPOS=1; shift ;;
    --pair)
      [ $# -ge 2 ] || { echo "ERROR: --pair requires a product name" >&2; exit 2; }
      TARGET_REPOS+=("$2" "$2-Contribution")
      shift 2
      ;;
    --repo)
      [ $# -ge 2 ] || { echo "ERROR: --repo requires a repository name" >&2; exit 2; }
      TARGET_REPOS+=("${2#sap-tutorials/}")
      shift 2
      ;;
    -h|--help)   usage; exit 0 ;;
    *)           echo "Unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

if [ "$TEMPLATES_ONLY" -eq 1 ]; then
  TARGET_REPOS+=("tutorial-repo-template" "tutorial-repo-Contribution-template")
fi

if [ "$ALL_REPOS" -eq 1 ]; then
  echo "==> Discovering active repositories in ${ORG}..."
  mapfile -t DISCOVERED < <(
    gh api --paginate "orgs/${ORG}/repos?per_page=100" \
      --jq '.[] | select(.archived == false and .fork == false) | .name'
  )
  for r in "${DISCOVERED[@]}"; do
    case "$r" in
      tutorials-ims|tutorial-ci|tutorial-snippets|sandbox|sandbox-Contribution|btp-onboarding|btp-onboarding-Contribution|sapcommunity|.github)
        continue
        ;;
      *)
        TARGET_REPOS+=("$r")
        ;;
    esac
  done
fi

if [ "${#TARGET_REPOS[@]}" -eq 0 ]; then
  echo "ERROR: No target repositories specified. Pass --templates, --pair <name>, --repo <repo>, or --all." >&2
  usage
  exit 2
fi

# Verify local template and skill files exist before touching GitHub
for f in "${TPL_DIR}/AGENTS.source.md" "${TPL_DIR}/AGENTS.single-repo.md" "${TPL_DIR}/AGENTS.contribution.md" "${TPL_DIR}/CLAUDE.md"; do
  [ -f "$f" ] || { echo "ERROR: Missing template file: $f" >&2; exit 1; }
done
for s in "${SOURCE_SKILLS[@]}" "${CONTRIB_EXTRA_SKILLS[@]}"; do
  [ -f "${SKILLS_DIR}/${s}/SKILL.md" ] || { echo "ERROR: Missing skill file: ${SKILLS_DIR}/${s}/SKILL.md" >&2; exit 1; }
done

is_contrib_repo() {
  local repo="$1"
  case "$repo" in
    *-Contribution|tutorial-repo-Contribution-template) return 0 ;;
    *) return 1 ;;
  esac
}

is_single_repo() {
  local repo="$1" def_branch="$2"
  if gh api "repos/${ORG}/${repo}/contents/.github/workflows/tutorial-pr.yml?ref=${def_branch}" >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

# Compute the git blob SHA-1 of a local file normalized to LF line endings
# so Windows CRLF checkouts match the LF bytes uploaded to GitHub.
local_blob_sha() {
  tr -d '\r' < "$1" | git hash-object --stdin
}

# Fetch the remote git blob SHA-1 of a path at a ref, or empty string on 404.
remote_blob_sha() {
  local repo="$1" remote_path="$2" branch="$3" out
  if out="$(gh api "repos/${ORG}/${repo}/contents/${remote_path}?ref=${branch}" --jq '.sha // empty' 2>/dev/null)"; then
    printf '%s' "$out"
  fi
}

# Put a single file into a repo on a target branch if its git blob SHA differs.
# Sets SYNC_CHANGED=1 if a file was created or updated (or would be in dry-run).
put_file_if_changed() {
  local repo="$1"
  local branch="$2"
  local remote_path="$3"
  local local_file="$4"
  local commit_msg="$5"

  local local_sha
  local_sha="$(local_blob_sha "$local_file")"

  local remote_sha
  remote_sha="$(remote_blob_sha "$repo" "$remote_path" "$branch")"

  if [ "$local_sha" = "$remote_sha" ]; then
    echo "   [skip]   ${remote_path} (up-to-date: ${local_sha:0:8})"
    return 0
  fi

  local action="create"
  [ -n "$remote_sha" ] && action="update"
  SYNC_CHANGED=1

  if [ "$DRY_RUN" -eq 1 ]; then
    echo "   [dry-${action}] ${remote_path} (local=${local_sha:0:8}, remote=${remote_sha:0:8})"
    return 0
  fi

  local b64 payload_file
  b64="$(tr -d '\r' < "$local_file" | base64 | tr -d '\r\n')"
  payload_file="$(mktemp)"

  if [ -n "$remote_sha" ]; then
    printf '{"message":"%s","branch":"%s","sha":"%s","content":"%s"}' \
      "$commit_msg" "$branch" "$remote_sha" "$b64" > "$payload_file"
  else
    printf '{"message":"%s","branch":"%s","content":"%s"}' \
      "$commit_msg" "$branch" "$b64" > "$payload_file"
  fi

  gh api --method PUT "repos/${ORG}/${repo}/contents/${remote_path}" \
    --input "$payload_file" --jq '.commit.sha' >/dev/null
  rm -f "$payload_file"
  echo "   [${action}] ${remote_path} -> ${local_sha:0:8}"
}

sync_one_repo() {
  local repo="$1"
  local def_branch
  def_branch="$(gh api "repos/${ORG}/${repo}" --jq '.default_branch' 2>/dev/null || true)"
  if [ -z "$def_branch" ]; then
    echo "WARN: Repository ${ORG}/${repo} not found or inaccessible — skipping." >&2
    return 0
  fi

  local kind="source"
  local agents_tpl="${TPL_DIR}/AGENTS.source.md"
  local skills=("${SOURCE_SKILLS[@]}")
  if is_contrib_repo "$repo"; then
    kind="contribution"
    agents_tpl="${TPL_DIR}/AGENTS.contribution.md"
    skills+=("${CONTRIB_EXTRA_SKILLS[@]}")
  elif is_single_repo "$repo" "$def_branch"; then
    kind="single-repo"
    agents_tpl="${TPL_DIR}/AGENTS.single-repo.md"
    skills+=("sap-tutorial-quiz-and-grading")
  fi

  local target_branch="$def_branch"
  local pr_branch="chore/sync-author-skills"

  echo "==> Syncing ${ORG}/${repo} (kind=${kind}, default=${def_branch}, mode=$([ "$PR_MODE" -eq 1 ] && echo pr || echo direct))"

  # First check if ANY file differs against default branch before creating a PR branch
  local needs_update=0
  local check_paths=("AGENTS.md" "CLAUDE.md")
  local check_files=("$agents_tpl" "${TPL_DIR}/CLAUDE.md")
  for s in "${skills[@]}"; do
    check_paths+=(".claude/skills/${s}/SKILL.md")
    check_files+=("${SKILLS_DIR}/${s}/SKILL.md")
  done

  local i
  for i in "${!check_paths[@]}"; do
    local l_sha r_sha
    l_sha="$(local_blob_sha "${check_files[$i]}")"
    r_sha="$(remote_blob_sha "$repo" "${check_paths[$i]}" "$def_branch")"
    if [ "$l_sha" != "$r_sha" ]; then
      needs_update=1
      break
    fi
  done

  if [ "$needs_update" -eq 0 ]; then
    echo "   All ${#check_paths[@]} files already match ${def_branch}. Nothing to do."
    return 0
  fi

  if [ "$PR_MODE" -eq 1 ]; then
    target_branch="$pr_branch"
    if [ "$DRY_RUN" -eq 0 ]; then
      local base_sha
      base_sha="$(gh api "repos/${ORG}/${repo}/git/ref/heads/${def_branch}" --jq '.object.sha')"
      if ! gh api "repos/${ORG}/${repo}/git/ref/heads/${pr_branch}" >/dev/null 2>&1; then
        gh api --method POST "repos/${ORG}/${repo}/git/refs" \
          -f ref="refs/heads/${pr_branch}" -f sha="$base_sha" >/dev/null
      fi
    fi
  fi

  SYNC_CHANGED=0
  for i in "${!check_paths[@]}"; do
    put_file_if_changed "$repo" "$target_branch" "${check_paths[$i]}" "${check_files[$i]}" \
      "chore(skills): sync ${check_paths[$i]} from tutorials-ims"
  done

  if [ "$PR_MODE" -eq 1 ] && [ "$SYNC_CHANGED" -eq 1 ] && [ "$DRY_RUN" -eq 0 ]; then
    local existing_pr
    existing_pr="$(gh pr list --repo "${ORG}/${repo}" --head "$pr_branch" --base "$def_branch" --json url --jq '.[0].url // empty')"
    if [ -n "$existing_pr" ]; then
      echo "   PR already open: ${existing_pr}"
    else
      local pr_url
      pr_url="$(gh pr create --repo "${ORG}/${repo}" --base "$def_branch" --head "$pr_branch" \
        --title "chore(skills): sync AI tutorial authoring skills from tutorials-ims" \
        --body "Syncs \`AGENTS.md\`, \`CLAUDE.md\`, and \`.claude/skills/\` from \`sap-tutorials/tutorials-ims/skills/\` so AI coding agents have up-to-date SAP tutorial authoring directives, validation rules, and naming guidance.")"
      echo "   Opened PR: ${pr_url}"
    fi
  fi
}

for r in "${TARGET_REPOS[@]}"; do
  sync_one_repo "$r"
done
