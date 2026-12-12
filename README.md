<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nguyencanhtrung/llmyard/main/docs/assets/llmyard-brand/svg/llmyard-lockup-reversed.svg">
  <img alt="llmyard" src="https://raw.githubusercontent.com/nguyencanhtrung/llmyard/main/docs/assets/llmyard-brand/svg/llmyard-lockup.svg" width="320">
</picture>

**File-first, multi-project AI coding harness for Claude Code, Codex and Antigravity**

[Quickstart](#quickstart) · [Features](#features) · [Concepts](docs/CONCEPTS.md) · [Guide](docs/GUIDE.md) · [Commands](docs/COMMANDS.md) · [Architecture](docs/ARCHITECTURE.md)

[![npm](https://img.shields.io/npm/v/llmyard?color=blue)](https://www.npmjs.com/package/llmyard)
[![Node.js](https://img.shields.io/badge/node-22.18%2B%20%7C%2024%2B-blue)](https://github.com/nguyencanhtrung/llmyard/blob/main/package.json)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-blue)](#quickstart)
[![License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/nguyencanhtrung/llmyard/blob/main/LICENSE)

</div>

## Features

- **Multi-project Yard & domain clusters.** Route `rule_files`, `wiki`, and repo-local `user.email` from one central `yard.yaml` (`$LLMYARD_HOME`, default `~/.llmyard`).
- **Scope-split external state.** Keep `OWNER.md`, project-wide `CONTEXT.md`, and per-branch `branches/<branch-key>.md` outside target repositories so repos stay clean.
- **Crash, quota & compaction recovery (`llmyard resume`).** Always-exit-0 bounded packet (`~150` lines default, `~55` `--brief`) combining Yard state, bidirectional staleness (`+ahead/-behind` vs `HEAD`), Git plumbing that never modifies the repo or `yard.yaml`, lock/rebase detection, `llmtop` session tail, and fail-closed `gitleaks stdin --redact` redaction.
- **Parallel worktree & nested repo safety.** Collision-free branch keys (`detached-<basename>-<sha8>` for detached HEAD) isolate concurrent worktrees; nested clones and submodules emit `handoff: null` so they never clobber an outer project's handoff.
- **Orphan cleanup & mechanical diagnostics (`prune` / `doctor`).** `llmyard prune` defaults to dry-run and fails closed when checkouts are unverifiable; `llmyard doctor` validates schema keys, symlink containment, committed managed blocks, `state_dir` writability, line budgets, and host tools.
- **Guided cross-provider onboarding.** One-command `scripts/install.sh` checks Node.js/Git, installs `llmyard` (and optionally `llmtop`), initializes `~/.llmyard`, and idempotently configures `SessionStart` hooks and sandbox writable roots.

See [Core Concepts](docs/CONCEPTS.md) for how Yard, clusters, rules, wikis, email, and state fit together.

## Quickstart

Requires **Node.js `^22.18.0 || >=24.0.0`** and **`git`**.

```bash
npm install -g llmyard
llmyard init
llmyard attach /path/to/my-app --rules git-workflow,evidence,verification
```

On a fresh machine without Node.js/npm (or to also configure `SessionStart` hooks and sandbox writable roots interactively), run the guided installer:

```bash
curl -fsSL https://raw.githubusercontent.com/nguyencanhtrung/llmyard/main/scripts/install.sh | bash
```

Or try without installing globally:

```bash
npx llmyard doctor
```

For manual `SessionStart` hook snippets (Claude Code, Antigravity) and sandbox writable-root config (Codex, Claude Code), see [User Guide — Hooks & Sandbox Setup](docs/GUIDE.md#2-hooks--sandbox-setup).

## CLI

See [docs/COMMANDS.md](docs/COMMANDS.md) for the full command reference, flags, and examples.

```bash
llmyard init
llmyard yard set --email yard@example.com --providers claude,codex
llmyard cluster create studio --rules git-workflow,evidence --email dev@example.com
llmyard attach ../my-app --cluster studio --rule verification
llmyard project set my-app --rule evidence
llmyard project mv my-app --id my-app-v2
llmyard sync --dry-run
llmyard resume --path . [--brief] [--diff] [--json]
llmyard decide "<title>" --why "..." [--area <x>] [--paths <glob,...>]
llmyard decisions [--area <x>] [--all] [--full] [--json]
llmyard detach my-app-v2 --dry-run --archive
llmyard doctor
llmyard list --json          # any command: --json for machine-readable output
```

## Companion Tools

Run `llmyard doctor` on a fresh machine to see which tools are installed and what is missing:

- **Required:** **Node.js `^22.18.0 || >=24.0.0`** and **`git`**.
- **Recommended CLIs:**
  - **`gitleaks`** — used for fail-closed redaction in `llmyard resume` and the secret-scan gate in starter `rules/base.md`. Without it, `resume` replaces the handoff, `CONTEXT.md` and `OWNER.md` text with a `[REDACTED: gitleaks unavailable]` placeholder.
  - **[`llmtop`](https://github.com/nguyencanhtrung/llmtop)** (`npm i -g llmtop`) — usage analytics and `llmtop sessions --cwd <path> --limit 1 --tail --json` for crash-recovery transcript tails.
  - **Worktrunk (`wt`)** — fast Git worktree creation, switching, and cleanup (`llmyard resolve --path .` works automatically inside any `wt` worktree).
- **Optional agent skills:** `pr`, `retro`, `grill-me`, `asd-ste100`, and `llm-wiki`.

## Documentation

- [CLI Reference](docs/COMMANDS.md) — Complete list of commands, flags, exit codes, and short examples.
- [Core Concepts](docs/CONCEPTS.md) — Yard, clusters, projects, rules merging, multi-wiki inheritance, Git email, and external state.
- [User Guide](docs/GUIDE.md) — Daily workflows, crash/quota recovery, parallel worktrees, and post-merge cleanup.
- [Architecture (v0.2)](docs/ARCHITECTURE.md) — Core invariants, Yard layout, `yard.yaml` schema, and tech stack.

## License

[MIT](LICENSE)
