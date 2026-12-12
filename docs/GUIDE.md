# `llmyard` User Guide

This guide walks through daily workflows for using `llmyard` as a shared, file-first harness across **Claude Code**, **Codex**, and **Antigravity**. For every command flag and option, see the [CLI Reference](COMMANDS.md); for how the Yard, clusters, rules, wikis, Git email, and external state fit together, see [Core Concepts](CONCEPTS.md).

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

- **`~/.llmyard/OWNER.md`** *(optional, see [External State](CONCEPTS.md#6-external-state--managed-block))*: cross-project preferences (communication style, standing approvals, rules you never want repeated).
- **`~/.llmyard/yard.yaml`** or via CLI: configure Yard defaults (`llmyard yard set` / `llmyard yard rm`), domain [clusters](CONCEPTS.md#2-cluster-clustersname) (`llmyard cluster create` / `set` / `rm` / `delete`), and attached `projects` (`llmyard project set` / `rm` / `mv`, `llmyard sync`) — see [CLI Reference](COMMANDS.md).

---

## 2. Hooks & Sandbox Setup

`scripts/install.sh` configures these automatically; for manual setup:

- **Claude Code `SessionStart` hook (`~/.claude/settings.json`):**
  ```json
  {
    "hooks": {
      "SessionStart": [
        {
          "matcher": "startup|resume|compact",
          "hooks": [{ "type": "command", "command": "llmyard resume --path \"${CLAUDE_PROJECT_DIR:-.}\" --brief" }]
        }
      ]
    }
  }
  ```
- **Antigravity `SessionStart` hook (`~/.gemini/config/hooks.json`):**
  Wrap `llmyard resume --path "$cwd" --brief` in a small script that reads the hook JSON from `stdin` (`cwd` / `workspacePaths[0]`) and emits `{"injectSteps":[{"systemMessage":{"systemMessage": ...}}]}` (or `{}` on error), then register it:
  ```json
  {
    "llmyard": {
      "SessionStart": [
        {
          "type": "command",
          "command": "node ~/.gemini/config/hooks/llmyard-resume.mjs",
          "timeout": 10
        }
      ]
    }
  }
  ```
- **Sandbox writable roots:** Because `state_dir` lives outside the repo, grant write access to `~/.llmyard/state` in Codex (`sandbox_workspace_write.writable_roots = ["~/.llmyard/state"]` in `~/.codex/config.toml`) and Claude Code (`permissions.additionalDirectories`).

---

## 3. Attaching & Updating a Repository

Run `attach` from the **main checkout** of a Git repository (linked worktrees are refused so every project is anchored once):

```bash
llmyard attach /path/to/my-app --cluster my-cluster --rule git-workflow --wiki /path/to/wiki
```

Use `llmyard project set <id|path> ...` (or re-run `llmyard attach <path> ...`) to add rules or update `cluster`, `wiki`, and `email` while preserving untouched fields. Use `llmyard project rm <id|path> --cluster` to detach the project from its cluster (drops cluster defaults while keeping project overrides, falling back to Yard defaults; repo-local `git config --local user.email` is left unchanged if no email resolves), or `--rules`, `--wiki`, and `--email` to drop project overrides (see [Core Concepts](CONCEPTS.md#5-wiki--git-email-closest-wins-inheritance)).

Commit the updated `CLAUDE.md` and `AGENTS.md` managed blocks (`<!-- llmyard:start/end -->`) to your default branch so every future branch and Git worktree inherits them automatically.

### Shared repositories (entrypoints not committed)

If you cannot commit `CLAUDE.md` or `AGENTS.md` to a shared team repository:

1. **Hide them locally in `$GIT_COMMON_DIR/info/exclude`** (shared across the main checkout and all linked worktrees without touching `.gitignore`):
   ```bash
   printf 'AGENTS.md\nCLAUDE.md\n' >> "$(git rev-parse --git-common-dir)/info/exclude"
   ```
2. **Sync linked worktrees:** `llmyard sync` automatically upserts managed blocks onto ignored, untracked entrypoints in existing linked worktrees (and `llmyard doctor` suppresses `managed_block_uncommitted` for ignored untracked entrypoints while checking worktrees for `managed_block_worktree_missing`).
3. **Auto-sync new worktrees:** Add a local `post-checkout` hook in `$(git rev-parse --git-common-dir)/hooks/post-checkout` (`chmod +x`):
   ```sh
   #!/bin/sh
   command -v llmyard >/dev/null && llmyard sync --path . >/dev/null 2>&1 || true
   ```
   *(If the team repo overrides `core.hooksPath`, e.g., Husky/Lefthook, add the same command to your personal `~/.config/worktrunk/config.toml` `post-create` hook instead of committing `.config/wt.toml`.)*
4. **Caveats:**
   - `git clean -X` / `-x` deletes ignored files (including any local notes inside them); re-run `llmyard sync` to restore the managed block.
   - Claude Code and Antigravity receive `llmyard resume` via their global `SessionStart` hooks in every worktree; **Codex** relies on `AGENTS.md` in the worktree (or an optional global fallback in `~/.codex/AGENTS.md`).

---

## 4. Daily Workflow Across Providers

### Starting or resuming a session
- **Claude Code & Antigravity:** With `SessionStart` hooks enabled (see [Hooks & Sandbox Setup](#2-hooks--sandbox-setup)), `llmyard resume --path ... --brief` is injected automatically at session start, resume, and after context compaction.
- **Codex (or manual refresh):** Run `llmyard resume --path .` (or ask the agent to run it before work).
- **Managed block & `## Must`:** The repo's `<!-- llmyard:start/end -->` block instructs agents to run `llmyard resume --path .` at session start, after context compaction, and after creating or switching a branch or worktree, obey its `## Must` lines, and read full `rule_files` before tasks they govern. In linked worktrees, `resume` also prints a `gate:` reminder if the branch handoff lacks an `issue:` line or `## AC` section.

### Updating shared state
- **`state/<id>/branches/<branch-key>.md`** *(per-branch handoff)*:
  Update in place after agreeing on a plan, after each commit, immediately after any user correction, and before risky or long steps. Optionally start with an `issue:` line and a `## AC` checklist (checked only with observed evidence), keep fixed sections (`task`, `plan`, `done`, `next`, `tried/failed`, `open`), and end with:
  ```text
  head: <short-sha>
  at: <iso-timestamp>
  by: <provider>
  ```
- **`state/<id>/CONTEXT.md`** *(project-wide durable facts)*:
  Update individual facts only when a decision becomes project-wide (e.g., on merge or explicit user decision).

---

## 5. Crash, Quota & Compaction Recovery

If a session dies mid-turn (rate-limit/quota exhaustion, `SIGKILL`, closed terminal) or compacts a long conversation:

1. Open a new session with **any** provider in the same checkout or worktree.
2. `llmyard resume --path .` (or `--brief`) recovers from on-disk truth without needing the dead session:
   - `OWNER.md`, `CONTEXT.md`, and `branches/<branch-key>.md` (with `staleness` showing `+ahead/-behind` vs current `HEAD` and whether `state_dir` is writable).
   - Git worktree state (`status`, `diff --stat`, recent commits, in-progress rebase/merge/cherry-pick/bisect markers, and `.git/index.lock` reported without deleting it).
   - Latest session `last_user` and text-only `last_assistant` from `llmtop sessions --cwd <toplevel> --limit 1 --tail --json` (when `llmtop` is installed).
   - Fail-closed secret redaction via `gitleaks stdin --redact` (if `gitleaks` is missing or errors, handoff, `CONTEXT.md` and `OWNER.md` text is replaced with a `[REDACTED: gitleaks unavailable]` or `[REDACTED: gitleaks scan error]` placeholder rather than leaked).

---

## 6. Parallel Git Worktrees & Nested Repos

- **Parallel worktrees:** Each branch maps to its own `branches/<branch-key>.md` file (detached HEAD maps to `detached-<basename>-<sha8>`). Two providers working on two worktrees of the same repo never overwrite each other's handoff.
- **Nested repos & submodules:** If your working directory is inside a nested clone or submodule whose Git common dir differs from the outer attached project, `llmyard` intentionally emits `branch: null` and `handoff: null` so the nested repo never clobbers the outer project's handoff.

---

## 7. Post-Merge Cleanup & Health Checks

1. After merging a branch, promote any durable project-wide fact into `state/<id>/CONTEXT.md` and remove the merged branch handoff:
   ```bash
   llmyard prune          # dry-run: lists orphaned branch handoffs
   llmyard prune --apply  # deletes orphaned handoffs (skips unverifiable checkouts)
   ```
2. Run mechanical diagnostics across the entire Yard anytime:
   ```bash
   llmyard doctor
   ```
   `doctor` checks schema keys, `rule_files` (including `## Must` sections via `rule_missing_must`), symlink safety, committed managed blocks on `HEAD`, `state_dir` writability, orphaned handoffs, line budgets (`OWNER.md > 60`, `CONTEXT.md > 150`, `branches/*.md > 120`), and host tools (`git`, `gitleaks`, `wt`, `llmtop`), and provider hook/writable-root setup (`~/.claude`, `~/.gemini`, `~/.codex`). Findings include a `fix:` hint when a concrete remedy exists.

---

## 8. Multi-Machine Scope

Automatic crash recovery operates on a single machine (`~/.llmyard`, local Git worktrees, local `llmtop` archives). To continue work on another machine, push an authorized WIP branch via Git and sync `<yard>/` (excluding secrets; scan with `gitleaks` before pushing any private state repo).
