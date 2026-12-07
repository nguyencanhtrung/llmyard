# llmyard

**File-first, multi-project AI coding harness for Claude Code, Codex, Antigravity, and any Markdown-aware coding agent.**

> **Status:** `v0.2.0` CLI (`Node.js ^22.18.0 || >=24.0.0`) — cross-provider context sharing & crash recovery.
> Part of a clean, UNIX-style companion trio: **`llmyard`** (rules, state & routing) · [`llmtop`](https://github.com/nguyencanhtrung/llmtop) (usage & transcript queries) · **Worktrunk (`wt`)** (fast Git worktrees).

## Why `llmyard`?

- **Multi-project Yard:** One central `yard.yaml` (`$LLMYARD_HOME`, default `~/.llmyard`) routes rules, Git identity, state, and domain wikis across repositories and Git worktrees.
- **Clean code repositories:** All AI state (`OWNER.md`, `CONTEXT.md`, `branches/<branch-key>.md`) lives in `<yard>/`—never polluting target repos or breaking worktrees.
- **Crash recovery & cross-provider handoff:** `llmyard resume --path .` assembles project rules, `OWNER.md`, `CONTEXT.md`, branch handoff, Git worktree state, and `llmtop` session tail with fail-closed Gitleaks redaction.
- **Cluster isolation:** Group projects by domain (`clusters`) so each repository receives only its relevant rules and `wiki` path.
- **Non-destructive attach/detach:** Inserts a small, path-free managed block (`<!-- llmyard:start/end -->`) that works across every worktree via `llmyard resume --path .`—zero lock-in.

## Quickstart

```bash
# 1. Initialize your Yard (defaults to ~/.llmyard or $LLMYARD_HOME)
# Copies 5 starter rules into <yard>/rules/; only base.md is active until listed in a cluster/project `rules:`
llmyard init

# 2. Attach a repository (from its main checkout)
llmyard attach ../my-app --rule git-workflow --rule evidence --rule verification

# 3. Resume context & crash-recovery state from any checkout or Git worktree
llmyard resume --path . [--brief] [--diff] [--json]

# 4. Resolve rules, state_dir, branch, handoff, owner_file, wiki, and email
llmyard resolve --path .

# 5. Clean up orphaned branch handoffs (dry-run by default; pass --apply to delete)
llmyard prune [--older-than 7d] [--apply]

# 6. List configured clusters, available rules, and attached projects
llmyard list

# 7. Run mechanical health checks across the Yard
llmyard doctor

# 8. Detach cleanly when needed (preserves state/<id>/)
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
          "hooks": [{ "type": "command", "command": "llmyard resume --path . --brief" }]
        }
      ]
    }
  }
  ```
- **Sandbox writable roots:** Grant write access to `~/.llmyard/state` in Codex (`sandbox_workspace_write.writable_roots = ["~/.llmyard/state"]` in `~/.codex/config.toml`) or Claude Code (`permissions.additionalDirectories`).
- **Single-machine vs multi-machine:** `llmyard` is designed for single-machine local-first workflows (`~/.llmyard`, local `git`, local `llmtop`). Multi-machine sharing requires syncing `<yard>/` (excluding secrets) or committing durable facts to the repository.

## Requirements & Recommended Tools

Run `llmyard doctor` on a fresh machine to see which tools are installed and what is missing:

- **Required:** **Node.js `^22.18.0 || >=24.0.0`** and **`git`**.
- **Recommended CLIs:**
  - **`gitleaks`** — required if you keep the mandatory secret-scan gate in starter `rules/base.md`.
  - **[`llmtop`](https://github.com/nguyencanhtrung/llmtop)** (`npm i -g llmtop`) — session history, token usage, and raw transcript lookup (`llmtop usage --project <id> --by session --json`, `llmtop show SESSION:LINE`).
  - **Worktrunk (`wt`)** — fast Git worktree creation, switching, and cleanup (`llmyard resolve --path .` works automatically inside any `wt` worktree).
- **Optional agent skills:** `pr` (used by starter `git-workflow.md`; rules fall back when absent). Also useful: `retro`, `grill-me`, `asd-ste100`, and `llm-wiki`.

## Documentation

- [Architecture (v0.1)](docs/ARCHITECTURE.md) — Core invariants, Yard layout, `yard.yaml` schema, CLI surface, and tech stack.

## License

[MIT](LICENSE)
