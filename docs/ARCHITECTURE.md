# `llmyard` — Architecture (v0.2)

## 1. Purpose & Core Invariants

`llmyard` is a **file-first, multi-project AI coding harness** designed as a companion to [`llmtop`](https://github.com/nguyencanhtrung/llmtop).

1. **Multi-project Yard only:** Every repository attaches to one central **Yard**, discovered via `$LLMYARD_HOME` (default `~/.llmyard`, may be a symlink).
2. **File-first, zero daemon/DB:** The CLI owns only what it computes or writes (`yard.yaml`, path-to-project resolution via Git, ordered `rule_files`, managed blocks, `git config --local user.email`, `state_dir`, `wiki`). Everything else is plain Markdown convention.
3. **Clean code repositories:** All AI state lives outside target repositories in `<yard>/state/<project-id>/` so repositories stay clean and Git worktrees share one continuous state.

## 2. Yard Layout (v0.2)

```text
<yard>/
├── yard.yaml                              # Single config + project registry file
├── OWNER.md                               # Optional; user-level preferences
├── rules/
│   ├── base.md                            # Required; always included first
│   └── <name>.md                          # Included when listed in rules:
└── state/
    ├── <project-id>/
    │   ├── CONTEXT.md                     # Optional; durable project snapshot
    │   └── branches/<branch-key>.md       # Optional; active branch/worktree handoff
    └── .archive/                          # Optional; archived state from detach --archive
        └── <project-id>-<timestamp>/
```

## 3. `yard.yaml` Schema & Merge Rules

A single `yard.yaml` holds both configuration and the project registry. The CLI edits it via the `yaml` Document API (preserving comments) with atomic temp-write + `rename`.

- **Yard keys:** `{version, providers, email, clusters, projects}`
- **Cluster keys:** `{rules, wiki, email}`
- **Project keys:** `{id, path, cluster, rules, wiki, email}` (unknown keys fail `doctor`)
- **Merge rule:** See [Core Concepts](CONCEPTS.md#4-rules-yardrulesnamemd) and [Wiki & Email](CONCEPTS.md#5-wiki--git-email-closest-wins-inheritance) for `rule_files`, `wiki`, and `email` resolution.

```yaml
version: 1
providers: [claude, codex, antigravity]   # claude -> CLAUDE.md, codex/antigravity -> AGENTS.md
email: dev@example.com

clusters:
  connectivity:
    rules: [protocol-review]
    wiki: /path/to/knowledge/connectivity
    email: work@corp.example.com
  robotics:
    rules: [simulation]
    wiki: /path/to/knowledge/robotics

projects:
  - id: flight-control
    path: ../flight-control
    cluster: robotics
    rules: [flight-control]
  - id: studio-web
    path: ../studio-web
    rules: [frontend]
    email: oss@example.com
```

## 4. Repository Attachment & Worktrees

`llmyard` uses **no `HUB.md` bridge file**. `attach` inserts a committable, path-free managed block into each enabled provider's entrypoint, configures `git config --local user.email` from the resolved `email`, and ensures `state/<id>/` exists:

```markdown
<!-- llmyard:start -->
Run `llmyard resume --path .` at session start, after context compaction, and after creating or switching a branch or worktree (if missing, run `git status` and `git log -5` and report that `llmyard` is unavailable). Obey its `## Must` lines, read the full `rule_files` before tasks they govern, and update its `handoff` file after the plan is agreed, after each commit, after each user correction, and before risky or long steps. This repository's own instructions take precedence.
<!-- llmyard:end -->
```

Because the block carries no local paths and `resolve` uses `git rev-parse --git-common-dir`, it works inside any Git worktree automatically. `detach` removes the managed block and `yard.yaml` entry while preserving `state/<id>/`.

## 5. CLI Surface & `resolve` Contract

All CLI commands (`init`, `yard set/rm`, `cluster create/set/rm/delete`, `attach`, `project set/rm/mv`, `sync`, `detach`, `resolve`, `resume`, `prune`, `list`, `doctor`) print human-readable text by default (`resume` prints compact Markdown) and structured JSON with `--json`. See [CLI Reference](COMMANDS.md) for flags and examples.

`resolve --json` output (11 keys):

```json
{
  "id": "flight-control",
  "path": "/abs/flight-control",
  "cwd": "/abs/worktrees/flight-control/fix-x",
  "cluster": "robotics",
  "rule_files": ["/yard/rules/base.md", "/yard/rules/simulation.md", "/yard/rules/flight-control.md"],
  "state_dir": "/yard/state/flight-control",
  "wiki": "/path/to/knowledge/robotics",
  "email": "dev@example.com",
  "branch": "fix/x",
  "handoff": "/yard/state/flight-control/branches/fix__x.md",
  "owner_file": "/yard/OWNER.md"
}
```

## 6. Cross-Provider Context Sharing & Crash Recovery

- **Branch isolation (`branches/<branch-key>.md`):** Parallel worktrees never clobber each other's handoff. `branchKeyFor` maps `/` to `__`, detached worktrees to `detached-<worktree-basename>-<sha8>`, and disambiguates collisions with an 8-char SHA-256 suffix. Nested repos or submodules inside an attached project resolve with `branch: null` and `handoff: null` so they do not share or clobber the outer project's branch handoffs.
- **Fail-closed redaction:** `llmyard resume` pipes free-text fields (`owner`, `context`, `handoff`, `diff_hunks`, `llmtop.session.title`, `llmtop.tail`) through `gitleaks stdin --redact`. If `gitleaks` is missing, errors, or flags a leak, those fields are redacted fail-closed.
- **Provider hooks, sandbox & scope:** See [User Guide — Hooks & Sandbox Setup](GUIDE.md#2-hooks--sandbox-setup) and [Multi-Machine Scope](GUIDE.md#8-multi-machine-scope).

## 7. Non-Normative Markdown Conventions

The CLI does not parse or enforce these files; agents and skills manage them by convention:

- Optional state files: `JOURNAL.md` (append-only), `memory/*.md`, `specs/`
- Task-triggered rules (`rules/review.md`, `rules/release.md`): attached via `rules:` with a 1-line trigger in `## Must` and read in full only when their task applies
- Optional `steering/` and `templates/` directories referenced by rules on demand

## 8. Tech Stack & Distribution

- **Runtime & Language:** Node.js `^22.18.0 || >=24.0.0`, TypeScript (`erasableSyntaxOnly`, compiled via `tsc` to `dist/*.js`), **≤1 runtime dependency (`yaml`)**, `node:*` built-ins, `git` CLI subprocesses, atomic writes.
- **Distribution:** npm (`npm i -g llmyard` / `npx llmyard`) published via GitHub Actions OIDC Trusted Publishing with provenance and no `postinstall` script.

## 9. Deferred (v0.2+, trigger-driven)

- Core Markdown skills (`orient`, `checkpoint`, `handoff`, `adopt`) when >1 provider needs skill directory syncing
- `wiki` siblings when a project needs >1 vault; custom provider YAML at provider #4
- Lockfile on concurrent writes; CI cold-start gate on per-prompt hooks; `llmyard mcp` (lazy `import()`) when requested
- Session/transcript search, compaction digest, and retro-map belong to `llmtop`
