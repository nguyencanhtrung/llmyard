<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nguyencanhtrung/llmyard/main/docs/assets/llmyard-brand/svg/llmyard-lockup-reversed.svg">
  <img alt="llmyard" src="https://raw.githubusercontent.com/nguyencanhtrung/llmyard/main/docs/assets/llmyard-brand/svg/llmyard-lockup.svg" width="320">
</picture>

**File-first, multi-project AI coding harness for Claude Code, Codex and Antigravity**

[Quickstart](#quickstart) · [Features](#features) · [Guide](docs/GUIDE.md) · [How it works](#how-it-works) · [CLI](#cli) · [Hooks & Sandbox](#hooks-sandbox--scope) · [Architecture](docs/ARCHITECTURE.md)

[![npm](https://img.shields.io/npm/v/llmyard?color=blue)](https://www.npmjs.com/package/llmyard)
[![Node.js](https://img.shields.io/badge/node-22.18%2B%20%7C%2024%2B-blue)](https://github.com/nguyencanhtrung/llmyard/blob/main/package.json)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-blue)](#quickstart)
[![License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/nguyencanhtrung/llmyard/blob/main/LICENSE)

</div>

## Why `llmyard`?

- **Multi-project Yard.** One central `yard.yaml` (`$LLMYARD_HOME`, default `~/.llmyard`) routes rules, Git identity, state, and domain wikis across repositories and Git worktrees.
- **Clean code repositories.** All AI state (`OWNER.md`, `CONTEXT.md`, `branches/<branch-key>.md`) lives in `<yard>/`—never polluting target repos or breaking worktrees.
- **Crash recovery & cross-provider handoff.** `llmyard resume --path .` assembles project rules, `OWNER.md`, `CONTEXT.md`, branch handoff, Git worktree state, and `llmtop` session tail with fail-closed Gitleaks redaction.
- **Cluster isolation.** Group projects by domain (`clusters`) so each repository receives only its relevant rules and `wiki` path.
- **Non-destructive attach/detach.** Inserts a small, path-free managed block (`<!-- llmyard:start/end -->`) that works across every worktree via `llmyard resume --path .`—zero lock-in.

## Quickstart

Requires **Node.js `^22.18.0 || >=24.0.0`** and **`git`**.

```bash
npm install -g llmyard
llmyard init
llmyard attach /path/to/my-app --rule git-workflow --rule evidence --rule verification
```

On a fresh machine without Node.js/npm (or to also configure `SessionStart` hooks and sandbox writable roots interactively), run the guided installer:

```bash
curl -fsSL https://raw.githubusercontent.com/nguyencanhtrung/llmyard/main/scripts/install.sh | bash
```

Or try without installing globally:

```bash
npx llmyard doctor
```

## How it works

1. **Central Yard (`~/.llmyard`):** Stores `yard.yaml` (config + project registry), `OWNER.md` (optional cross-project user preferences), `rules/` (`base.md` + optional domain rules), and `state/<project-id>/`.
2. **Scope-split state:**
   - `state/<id>/CONTEXT.md` — durable project-wide facts (`<=150` lines).
   - `state/<id>/branches/<branch-key>.md` — active branch handoff (`<=120` lines), isolated per branch/worktree so parallel worktrees never clobber each other.
3. **Recovery-on-Resume:** When switching providers (Claude Code ↔ Codex ↔ Antigravity) or recovering from quota/crash/compaction, `llmyard resume --path .` aggregates Yard state, Git worktree status, and the latest [`llmtop`](https://github.com/nguyencanhtrung/llmtop) session tail into a bounded packet, redacted fail-closed via `gitleaks stdin --redact`.

## Features

- **Multi-project Yard & domain clusters.** Route `rule_files` (`dedupe([base] + cluster.rules + project.rules)`), `wiki`, and repo-local `user.email` (closest-wins `project → cluster → yard`) from one central `yard.yaml`.
- **Scope-split external state.** Keep `OWNER.md` (`<=60` lines), project-wide `CONTEXT.md` (`<=150` lines), and per-branch `branches/<branch-key>.md` (`<=120` lines) outside target code repositories.
- **Crash, quota & compaction recovery (`llmyard resume`).** Always-exit-0 bounded packet (`~150` lines default, `~55` `--brief`) combining Yard state, bidirectional staleness (`+ahead/-behind` vs `HEAD`), strictly read-only Git plumbing (never touches `.git/index`), `.git/index.lock` & in-progress rebase/merge detection, `llmtop` session tail, and fail-closed `gitleaks stdin --redact` redaction.
- **Parallel worktree & nested repo safety.** Collision-free branch keys (`detached-<basename>-<sha8>` for detached HEAD) isolate concurrent worktrees; nested clones and submodules emit `handoff: null` so they never clobber an outer project's handoff.
- **Orphan cleanup & mechanical diagnostics (`prune` / `doctor`).** `llmyard prune` defaults to dry-run and fails closed when checkouts are unverifiable; `llmyard doctor` checks schema keys, symlink containment, committed managed blocks on `HEAD`, `state_dir` writability, line budgets, and host tools.
- **Cross-provider onboarding.** Guided 1-command `scripts/install.sh` checks Node.js/Git, installs `llmyard` (and optionally `llmtop`), initializes `~/.llmyard`, and idempotently configures `SessionStart` hooks (Claude Code, Antigravity) and sandbox writable roots (Codex, Claude Code).

## CLI

```bash
# Initialize your Yard (defaults to ~/.llmyard or $LLMYARD_HOME)
llmyard init

# Attach a repository from its main checkout
llmyard attach ../my-app --rule git-workflow --rule evidence --rule verification

# Assemble context & crash-recovery packet from any checkout or Git worktree
llmyard resume --path . [--brief] [--diff] [--json]

# Resolve rules, state_dir, branch, handoff, owner_file, wiki, and email
llmyard resolve --path .

# Clean up orphaned branch handoffs (dry-run by default; pass --apply to delete)
llmyard prune [--older-than 7d] [--apply]

# List configured clusters, available rules, and attached projects
llmyard list

# Run mechanical health checks across the Yard and host tools
llmyard doctor

# Detach cleanly when needed (preserves state/<id>/)
llmyard detach my-app
```

## Hooks, Sandbox & Scope

- **Claude `SessionStart` hook (`~/.claude/settings.json`):**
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
- **Sandbox writable roots:** Grant write access to `~/.llmyard/state` in Codex (`sandbox_workspace_write.writable_roots = ["~/.llmyard/state"]` in `~/.codex/config.toml`) and Claude Code (`permissions.additionalDirectories`).
- **Single-machine vs multi-machine:** `llmyard` is designed for single-machine local-first workflows (`~/.llmyard`, local `git`, local `llmtop`). Multi-machine sharing requires syncing `<yard>/` (excluding secrets) or committing durable facts to the repository.

## Companion Tools

Run `llmyard doctor` on a fresh machine to see which tools are installed and what is missing:

- **Required:** **Node.js `^22.18.0 || >=24.0.0`** and **`git`**.
- **Recommended CLIs:**
  - **`gitleaks`** — used for fail-closed redaction in `llmyard resume` and the secret-scan gate in starter `rules/base.md`.
  - **[`llmtop`](https://github.com/nguyencanhtrung/llmtop)** (`npm i -g llmtop`) — usage analytics and `llmtop sessions --cwd <path> --limit 1 --tail --json` for crash-recovery transcript tails.
  - **Worktrunk (`wt`)** — fast Git worktree creation, switching, and cleanup (`llmyard resolve --path .` works automatically inside any `wt` worktree).
- **Optional agent skills:** `pr`, `retro`, `grill-me`, `asd-ste100`, and `llm-wiki`.

## Documentation

- [User Guide](docs/GUIDE.md) — Daily workflows, crash/quota recovery, parallel worktrees, and post-merge cleanup.
- [Architecture (v0.2)](docs/ARCHITECTURE.md) — Core invariants, Yard layout, `yard.yaml` schema, CLI surface, and tech stack.

## License

[MIT](LICENSE)
