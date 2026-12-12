# Git & Delivery Workflow

## Must
- Run preflight before branching for multi-file work (real issue with AC), before /pr (clean, committed and pushed), and before merge.
- Worktrees only at `~/worktrees/<project-id>/<branch-with-slashes-as-dashes>`; `wt` default path fails (set `worktree-path` or use `git worktree add`).
- Merge only with independent PASS on HEAD with zero open findings and every linked issue AC met, verified and checked [x] with evidence. Run Post-Merge Cleanup.

## Issue-First & Acceptance Criteria
- Before creating a branch or worktree for a multi-file change, verify an existing issue on the project host with a checklist of testable acceptance criteria. Create or edit issues only with user authorization. If unavailable, stop and report the missing issue or criteria. Record the issue link under `issue:` and copy the checklist under `## AC` in the branch handoff. A handoff alone cannot satisfy this requirement. Promote durable facts to `CONTEXT.md` on merge.

## Preflight
- Run `llmyard preflight branch <issue>` before multi-file branching, `llmyard preflight pr <issue> <target>` before opening and `llmyard preflight merge <issue> <request>` immediately before merge. Use numeric IDs. Stop if a check fails. Until a version with preflight is installed, perform the same checks manually and report that limitation.
- Use a standalone `Closes #<issue>` line and one `AC 1: <evidence>` line per criterion in issue order in the PR/MR description. After independent review passes and all findings are resolved, record the exact line printed by the merge check in a PR comment or MR note. The author may relay the verdict. No separate account or platform approval is required. Record a later failure as `Independent review: FAIL` until a fresh review passes.

## Worktree Placement
- Place linked Git worktrees at `~/worktrees/<project-id>/<worktree-name>` (`/` in branch names replaced with `-`), unless a cluster or project rule overrides it.
- Prefer Worktrunk (`wt -C <main> switch --create <branch>`) only if its `worktree-path` resolves to the path above (e.g. `worktree-path = "~/worktrees/{{ repo }}/{{ branch | sanitize }}"`); otherwise use `git -C <main> worktree add -b <branch> ~/worktrees/<project-id>/<worktree-name> <base>`.
- Never place worktrees inside a repo checkout, inside `<yard>/`, or in `/tmp/`.
- Register only the main checkout with `llmyard attach`; linked worktrees resolve automatically via `llmyard resolve --path .`.

## Pull / Merge Requests
- Before invoking /pr or opening a PR/MR, verify the issue and AC, a clean working tree (including untracked files), and at least one proposed commit with a nonempty diff against the current target. Confirm the pushed source tip matches local HEAD before opening. Stop on any failed or unavailable check.
- Author PR/MR descriptions with the `/pr` skill when installed, linking the issue and summarizing verified AC evidence.

## Before Merge
- Compare the PR/MR against the full AC list in the linked issue. Complete and verify each criterion, record its evidence in the PR/MR and confirm it is checked [x] in the issue and any mirrored checklists. Missing, skipped, unchecked or unverified criteria block merge. Never drop a criterion to clear this check.
- Have a reviewer who did not implement the change review the full proposed diff, tests and AC evidence. Record the verdict and reviewed source commit SHA in the PR/MR. Require an explicit PASS with zero unresolved findings. Self-review and passing CI alone do not qualify.
- Immediately before merging, recheck the AC and compare the current PR/MR head SHA with the reviewed SHA. If the SHA, proposed diff or AC changed, reverify the AC and obtain a fresh independent PASS. If either check cannot be confirmed, stop and report the blocker. Merge still requires explicit user authorization.

## Post-Merge Cleanup (after authorized merge into `<default>`)
Authorization to merge into `<default>` (PR/MR or local) counts as the explicit authorization `base` requires to delete the merged branch locally and on `origin` (unless asked to keep it; delete-only push needs no gitleaks scan). Do not rely on `gh pr merge --delete-branch` while a linked worktree holds the branch (it aborts before deleting the remote branch); `glab mr merge --remove-source-branch` deletes server-side. From the **primary checkout** on clean `<default>`, check **all preconditions before step 1** (if any precondition or step fails, stop and report — never skip cleanup silently):
- If a remote exists: run `git -C <main> fetch origin --prune` and confirm `<branch>`'s exact tip SHA is merged via `gh pr view <n> --json state,headRefOid` (`MERGED`), `glab mr view <n> -F json` (`merged`, `sha`), `git -C <main> merge-base --is-ancestor <branch> origin/<default>`, or `git -C <main> diff --quiet <branch> origin/<default>` (local squash); both `git -C <main> rev-parse <branch>` and `git -C <main> ls-remote origin refs/heads/<branch>` (if listed) must match that SHA. If no remote exists, confirm via local `<default>` (or `git -C <main> diff --quiet <branch> <default>`).
- Linked worktree(s) for `<branch>` must be clean.
1. If `origin/<branch>` is still listed: run `git -C <main> push --force-with-lease=<branch>:<sha> origin --delete <branch>`, then `git -C <main> fetch origin --prune` and `git -C <main> pull --ff-only`. (Without remote deletion needed, still run `pull --ff-only` if a remote exists.)
2. Remove linked worktree(s): `wt -C <main> remove --foreground --no-delete-branch <branch>` or `git -C <main> worktree remove <path>` (never `--force` on dirty worktrees), then `git -C <main> worktree prune`.
3. Delete local branch: `git -C <main> branch -d <branch>` (use `-D` only when squash/rebase-merged and tip SHA matched above).
4. Promote durable facts from the branch handoff into `state_dir/CONTEXT.md` and remove only the just-merged branch handoff.
Verify `git -C <main> branch -a`, `git -C <main> worktree list`, and the branch handoff path are clear of `<branch>`.

## Guardrails
- Clean up only the just-merged branch. Never delete the default branch or unrelated worktrees. Delete unmerged branches or dirty worktrees only with explicit approval.

## Design Decisions
- When a session agrees on a cross-session architectural or design choice, record it via `llmyard decide "<title>" --why "..."` (and before committing, check whether the diff implements a design choice that has not been recorded yet).
- Handoff backstop: you can jot `- D: <title>` in the branch handoff; the next `llmyard resume` checks `decisions/` and surfaces any unrecorded `D:` lines so nothing is forgotten across providers or branches.
