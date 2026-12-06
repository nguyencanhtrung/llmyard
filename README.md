# llmyard

**File-first, multi-project AI coding harness for Claude Code, Codex, Antigravity, and any Markdown-aware coding agent.**

> **Status:** Architecture Blueprint complete — `v0.1` implementation starting soon.
> Companion to [`llmtop`](https://github.com/nguyencanhtrung/llmtop) (`llmtop` observes usage & transcripts; `llmyard` orchestrates rules, memory, and workflows).

## Why `llmyard`?

- **Multi-project Yard:** Manage rules, project registry, and centralized cross-session state across many repositories and Git worktrees from one place.
- **Multi-provider by design:** Write rules and core skills once; project them to any provider (`claude`, `codex`, `antigravity`, or custom YAML adapters) via `llmyard sync`.
- **Clean code repositories:** All AI state (`CONTEXT.md`, `JOURNAL.md`, `HANDOFF.md`, `memory/`) lives in the Yard—never polluting target repos or breaking worktrees.
- **Multi-vault & Cluster isolation:** Group projects into `clusters` and wire named knowledge vaults (`primary` + read-only `siblings`) without cross-domain context noise.
- **Pluggable Skill Packs:** Bring your own community workflows (such as `/grill-me`, `/retro`, `/to-tickets`, `llm-wiki`) via `skills.yaml`.
- **Non-destructive attach/detach:** Safely attach existing repositories with a delimited managed block and gitignored local bridge—zero lock-in.

## Documentation

- [Architecture Blueprint (v0.1)](docs/ARCHITECTURE.md) — Core invariants, Yard layout, multi-vault clusters, CLI surface, tech stack ADR, and roadmap.

## License

MIT (planned)
