# Git & Delivery Workflow

## Must
- Before creating a branch or worktree for multi-file changes, link an issue or record `issue:` and `## AC` in the branch handoff.
- Worktrees only at `~/worktrees/<project-id>/<branch-with-slashes-as-dashes>`; `wt` default path fails (set `worktree-path` or use `git worktree add`).
- The PR/MR links the issue with AC evidence; merge only when every AC is checked.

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
Run from the **primary checkout** only after confirming the merge is on `<default>` (and `origin/<default>` when a remote exists) and linked worktrees are clean:
1. Remove linked worktree(s): `wt -C <main> remove <branch>` or `git -C <main> worktree remove <path>` (never `--force` on dirty worktrees), then `git -C <main> worktree prune`.
2. Delete local branch: `git -C <main> branch -d <branch>` (use `-D` only after confirming a squash/rebase merge on the remote).
3. Delete remote branch only with explicit authorization (if pushed and not auto-deleted): `git -C <main> push origin --delete <branch>` and `git -C <main> fetch origin --prune`.
4. Promote durable facts from the branch handoff into `state_dir/CONTEXT.md`, remove the merged branch handoff (or run `llmyard prune --apply`), and fast-forward primary checkout (when clean on `<default>`): `git -C <main> pull --ff-only`.

## Guardrails
- Clean up only the just-merged branch. Never delete the default branch or unrelated worktrees. Delete unmerged branches or dirty worktrees only with explicit approval.
