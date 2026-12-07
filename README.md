# llmyard

**File-first, multi-project AI coding harness for Claude Code, Codex, Antigravity, and any Markdown-aware coding agent.**

> **Status:** `v0.1.0` CLI core implemented (`Node.js >=22.18`).
> Part of a clean, UNIX-style companion trio: **`llmyard`** (rules, state & routing) · [`llmtop`](https://github.com/nguyencanhtrung/llmtop) (usage & transcript queries) · **Worktrunk (`wt`)** (fast Git worktrees).

## Why `llmyard`?

- **Multi-project Yard:** One central `yard.yaml` (`$LLMYARD_HOME`, default `~/.llmyard`) routes rules, Git identity, state, and domain wikis across repositories and Git worktrees.
- **Clean code repositories:** All AI state (`CONTEXT.md`, `JOURNAL.md`, `HANDOFF.md`, `memory/`) lives in `<yard>/state/<project-id>/`—never polluting target repos or breaking worktrees.
- **Cluster isolation:** Group projects by domain (`clusters`) so each repository receives only its relevant rules and `wiki` path.
- **Non-destructive attach/detach:** Inserts a small, path-free managed block (`<!-- llmyard:start/end -->`) that works across every worktree via `llmyard resolve --path .`—zero lock-in.

## Quickstart

```bash
# 1. Initialize your Yard (defaults to ~/.llmyard or $LLMYARD_HOME)
# Ships 5 concise starter rules: base, git-workflow, evidence, verification, and review-only review
llmyard init

# 2. Attach a repository (from its main checkout)
llmyard attach ../my-app --cluster apps --rule frontend

# 3. Resolve rules, state_dir, wiki, and email from any checkout or Git worktree
llmyard resolve --path .

# 4. Run mechanical health checks across the Yard
llmyard doctor

# 5. Detach cleanly when needed (preserves state/<id>/)
llmyard detach my-app
```

## Companion Tools

`llmyard` intentionally stays small and composes with specialized tools rather than duplicating them:

- **[`llmtop`](https://github.com/nguyencanhtrung/llmtop)** — Query session history, token usage, and raw archived transcript records (`llmtop usage --project <id> --by session --json`, `llmtop show SESSION:LINE`).
- **Worktrunk (`wt`)** — Create, switch, merge, and clean up Git worktrees quickly. Any worktree created by `wt` resolves back to its main project's rules and `state_dir` automatically via `llmyard resolve --path .`.

## Documentation

- [Architecture (v0.1)](docs/ARCHITECTURE.md) — Core invariants, Yard layout, `yard.yaml` schema, 5-command CLI surface, and tech stack.

## License

[MIT](LICENSE)
