# Git & Delivery Workflow

## Must
- Before creating a branch or worktree for multi-file changes, link an issue or record `issue:` and `## AC` in the branch handoff.
- Worktrees only at `~/worktrees/<project-id>/<branch-with-slashes-as-dashes>`; `wt` default path fails (set `worktree-path` or use `git worktree add`).
- The PR/MR links the issue with AC evidence; merge only when every AC is checked, then complete Post-Merge Cleanup (worktree, local, remote, prune).

## Issue-First & Acceptance Criteria
- For changes beyond one file or one obvious fix, reference an existing issue (create one only with user authorization) before creating a branch or worktree; record `issue:` and/or verifiable `## AC` (`asd-ste100` style when available) in the branch handoff, not in `state_dir/CONTEXT.md`. Promote durable facts to `CONTEXT.md` on merge.

## Worktree Placement
- Place linked Git worktrees at `~/worktrees/<project-id>/<worktree-name>` (`/` in branch names replaced with `-`), unless a cluster or project rule overrides it.
- Prefer Worktrunk (`wt -C <main> switch --create <branch>`) only if its `worktree-path` resolves to the path above (e.g. `worktree-path = "~/worktrees/{{ repo }}/{{ branch | sanitize }}"`); otherwise use `git -C <main> worktree add -b <branch> ~/worktrees/<project-id>/<worktree-name> <base>`.
- Never place worktrees inside a repo checkout, inside `<yard>/`, or in `/tmp/`.
- Register only the main checkout with `llmyard attach`; linked worktrees resolve automatically via `llmyard resolve --path .`.

## Pull / Merge Requests
- Author PR/MR descriptions with the `/pr` skill when installed, linking the issue and summarizing verified AC evidence.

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
