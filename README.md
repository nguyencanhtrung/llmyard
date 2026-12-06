# llmyard

**File-first, multi-project AI coding harness for Claude Code, Codex, Antigravity, and any Markdown-aware coding agent.**

> **Status:** Lean `v0.1` Architecture finalized — implementation starting soon.
> Companion to [`llmtop`](https://github.com/nguyencanhtrung/llmtop) (`llmtop` observes usage & transcripts; `llmyard` orchestrates rules, state, and project routing).

## Why `llmyard`?

- **Multi-project Yard:** One central `yard.yaml` (`$LLMYARD_HOME`, default `~/.llmyard`) routes rules, Git identity, state, and domain wikis across repositories and Git worktrees.
- **Clean code repositories:** All AI state (`CONTEXT.md`, `JOURNAL.md`, `HANDOFF.md`, `memory/`) lives in `<yard>/state/<project-id>/`—never polluting target repos or breaking worktrees.
- **Cluster isolation:** Group projects by domain (`clusters`) so each repository receives only its relevant rules and `wiki` path.
- **Non-destructive attach/detach:** Inserts a small, path-free managed block (`<!-- llmyard:start/end -->`) that works across every worktree via `llmyard resolve --path .`—zero lock-in.

## Documentation

- [Architecture (v0.1)](docs/ARCHITECTURE.md) — Core invariants, Yard layout, `yard.yaml` schema, 5-command CLI surface, and tech stack.

## License

MIT (planned)
