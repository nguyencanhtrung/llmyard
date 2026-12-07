# `llmyard` User Guide

This guide walks through daily workflows for using `llmyard` as a shared, file-first harness across **Claude Code**, **Codex**, and **Antigravity**.

---

## 1. One-Time Machine Setup

The guided installer checks Node.js (`^22.18.0 || >=24.0.0`) & `git`, installs `llmyard` (and optionally `llmtop`), initializes `~/.llmyard`, and configures hooks/writable roots for detected providers:

```bash
curl -fsSL https://raw.githubusercontent.com/nguyencanhtrung/llmyard/main/scripts/install.sh | bash
```

Or manually:

```bash
npm install -g llmyard
llmyard init
```

After initialization, customize your central Yard (`$LLMYARD_HOME`, default `~/.llmyard`):

- **`~/.llmyard/OWNER.md`** *(optional, `<=60` lines)*: cross-project preferences (communication style, standing approvals, rules you never want repeated).
- **`~/.llmyard/yard.yaml`**: configure default `email`, domain `clusters` (each with `rules`, `wiki`, `email`), and attached `projects`.

---

## 2. Attaching a Repository

Run `attach` from the **main checkout** of a Git repository (linked worktrees are refused so every project is anchored once):

```bash
llmyard attach /path/to/my-app --cluster my-cluster --rule git-workflow --wiki /path/to/wiki
```

Commit the updated `CLAUDE.md` and `AGENTS.md` managed blocks (`<!-- llmyard:start/end -->`) to your default branch so every future branch and Git worktree inherits them automatically.

---

## 3. Daily Workflow Across Providers

### Starting or resuming a session
- **Claude Code & Antigravity:** With `SessionStart` hooks enabled (see [README.md](../README.md#hooks-sandbox--scope)), `llmyard resume --path ... --brief` is injected automatically at session start, resume, and after context compaction.
- **Codex (or manual refresh):** Run `llmyard resume --path .` (or ask the agent to run it before work).

### Updating shared state
- **`state/<id>/branches/<branch-key>.md`** *(per-branch handoff, `<=120` lines)*:
  Update in place after agreeing on a plan, after each commit, immediately after any user correction, and before risky or long steps. Keep fixed sections (`task`, `plan`, `done`, `next`, `tried/failed`, `open`) and end with:
  ```text
  head: <short-sha>
  at: <iso-timestamp>
  by: <provider>
  ```
- **`state/<id>/CONTEXT.md`** *(project-wide durable facts, `<=150` lines)*:
  Update individual facts only when a decision becomes project-wide (e.g., on merge or explicit user decision).

---

## 4. Crash, Quota & Compaction Recovery

If a session dies mid-turn (rate-limit/quota exhaustion, `SIGKILL`, closed terminal) or compacts a long conversation:

1. Open a new session with **any** provider in the same checkout or worktree.
2. `llmyard resume --path .` (or `--brief`) recovers from on-disk truth without needing the dead session:
   - `OWNER.md`, `CONTEXT.md`, and `branches/<branch-key>.md` (with `staleness` showing `+ahead/-behind` vs current `HEAD` and whether `state_dir` is writable).
   - Git worktree state (`status`, `diff --stat`, recent commits, in-progress rebase/merge/cherry-pick/bisect markers, and `.git/index.lock` reported without deleting it).
   - Latest session `last_user` and text-only `last_assistant` from `llmtop sessions --cwd <toplevel> --limit 1 --tail --json` (when `llmtop` is installed).
   - Fail-closed secret redaction via `gitleaks stdin --redact` (if `gitleaks` is missing or errors, free-text sections are omitted rather than leaked).

---

## 5. Parallel Git Worktrees & Nested Repos

- **Parallel worktrees:** Each branch maps to its own `branches/<branch-key>.md` file (detached HEAD maps to `detached-<basename>-<sha8>`). Two providers working on two worktrees of the same repo never overwrite each other's handoff.
- **Nested repos & submodules:** If your working directory is inside a nested clone or submodule whose Git common dir differs from the outer attached project, `llmyard` intentionally emits `branch: null` and `handoff: null` so the nested repo never clobbers the outer project's handoff.

---

## 6. Post-Merge Cleanup & Health Checks

1. After merging a branch, promote any durable project-wide fact into `state/<id>/CONTEXT.md` and remove the merged branch handoff:
   ```bash
   llmyard prune          # dry-run: lists orphaned branch handoffs
   llmyard prune --apply  # deletes orphaned handoffs (skips unverifiable checkouts)
   ```
2. Run mechanical diagnostics across the entire Yard anytime:
   ```bash
   llmyard doctor
   ```
   `doctor` checks schema keys, `rule_files`, symlink safety, committed managed blocks on `HEAD`, `state_dir` writability, orphaned handoffs, line budgets (`OWNER.md > 60`, `CONTEXT.md > 150`, `branches/*.md > 120`), and host tools (`git`, `gitleaks`, `wt`, `llmtop`).

---

## 7. Multi-Machine Scope

Automatic crash recovery operates on a single machine (`~/.llmyard`, local Git worktrees, local `llmtop` archives). To continue work on another machine, push an authorized WIP branch via Git and sync `<yard>/` (excluding secrets; scan with `gitleaks` before pushing any private state repo).
