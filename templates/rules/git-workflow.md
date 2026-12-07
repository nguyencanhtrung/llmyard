# Git & Delivery Workflow

## Issue-First & Acceptance Criteria
- For non-trivial changes, create or reference an issue before creating a worktree: state what the change does and list verifiable acceptance criteria (AC) in concise, unambiguous prose (`asd-ste100` style).
- Check off each AC only with observed evidence; do not merge until every AC is checked.
- Trivial direct edits (e.g. typos) do not require an issue unless requested.

## Worktree Placement
- Place linked Git worktrees at `~/worktrees/<project-id>/<worktree-name>` (`/` in branch names replaced with `-`), unless a cluster or project rule overrides it.
- Prefer Worktrunk (`wt`) when installed (`wt -C <main> switch --create <branch>`), or `git -C <main> worktree add -b <branch> ~/worktrees/<project-id>/<worktree-name> <base>`.
- Never place worktrees inside a repo checkout, inside `<yard>/`, or in `/tmp/`.
- Register only the main checkout with `llmyard attach`; linked worktrees resolve automatically via `llmyard resolve --path .`.

## Pull / Merge Requests
- Author PR/MR descriptions with the `/pr` skill when installed, linking the issue and summarizing verified AC evidence.

## Post-Merge Cleanup (after authorized merge into `main`)
Run from the **primary checkout** only after confirming the merge is on `main` (and `origin/main` when a remote exists) and linked worktrees are clean:
1. Remove linked worktree(s): `wt -C <main> remove <branch>` or `git -C <main> worktree remove <path>` (never `--force` on dirty worktrees), then `git -C <main> worktree prune`.
2. Delete local branch: `git -C <main> branch -d <branch>` (use `-D` only after confirming a squash/rebase merge on the remote).
3. Delete remote branch (if pushed and not auto-deleted): `git -C <main> push origin --delete <branch>` and `git -C <main> fetch origin --prune`.
4. Fast-forward primary checkout (when clean on `main`): `git -C <main> pull --ff-only`.

## Guardrails
- Clean up only the just-merged branch; never delete `main`, unmerged branches, dirty worktrees without approval, or unrelated worktrees.
