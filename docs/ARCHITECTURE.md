# `llmyard` — Architecture (v0.1)

## 1. Purpose & Core Invariants

`llmyard` is a **file-first, multi-project AI coding harness** designed as a companion to [`llmtop`](https://github.com/nguyencanhtrung/llmtop).

1. **Multi-project Yard only:** Every repository attaches to one central **Yard**, discovered via `$LLMYARD_HOME` (default `~/.llmyard`, may be a symlink).
2. **File-first, zero daemon/DB:** The CLI owns only what it computes or writes (`yard.yaml`, path-to-project resolution via Git, ordered `rule_files`, managed blocks, `git config --local user.email`, `state_dir`, `wiki`). Everything else is plain Markdown convention.
3. **Clean code repositories:** All AI state lives outside target repositories in `<yard>/state/<project-id>/` so repositories stay clean and Git worktrees share one continuous state.

## 2. Yard Layout (v0.1)

Only three paths are normative to the CLI:

```text
<yard>/
├── yard.yaml               # Single config + project registry file
├── rules/
│   ├── base.md             # Required; always included first
│   └── <name>.md           # Included when listed in rules:
└── state/<project-id>/     # Created on attach; contents follow Markdown conventions
```

## 3. `yard.yaml` Schema & Merge Rules

A single `yard.yaml` holds both configuration and the project registry. The CLI edits it via the `yaml` Document API (preserving comments) with atomic temp-write + `rename`.

- **Yard keys:** `{version, providers, email, clusters, projects}`
- **Cluster keys:** `{rules, wiki, email}`
- **Project keys:** `{id, path, cluster, rules, wiki, email}` (unknown keys fail `doctor`)
- **Merge rule:** `rule_files = dedupe([base] + cluster.rules + project.rules)`; scalar fields (`wiki`, `email`) resolve closest-wins (`project → cluster → yard`).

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
If `llmyard` is installed, run `llmyard resolve --path .` and read its `rule_files` and `state_dir/CONTEXT.md` before work. This repository's own instructions take precedence.
<!-- llmyard:end -->
```

Because the block carries no local paths and `resolve` uses `git rev-parse --git-common-dir`, it works inside any Git worktree automatically. `detach` removes the managed block and `yard.yaml` entry while preserving `state/<id>/`.

## 5. CLI Surface (JSON output by default)

| Command | Behavior |
| :--- | :--- |
| `llmyard init [dir]` | Create `yard.yaml`, 5 starter rules (`base`, `git-workflow`, `evidence`, `verification`, `review`), and `state/` |
| `llmyard attach <path> [--id X] [--cluster C] [--rule R]... [--email E] [--wiki W]` | Idempotently register repo, insert managed block, set `user.email`, create `state/<id>/` (refuses linked worktrees; run on main checkout) |
| `llmyard detach <path\|id>` | Remove managed block and `yard.yaml` entry; keep `state/<id>/` |
| `llmyard resolve [<id> \| --path <dir>]` | Resolve repo or worktree via `--git-common-dir` (fallback: path prefix) |
| `llmyard list` | List configured `clusters`, available `rules`, and attached `projects` |
| `llmyard doctor` | Validate schema + unknown keys, paths, `rule_files`, managed blocks, `user.email`, `state_dir`, `wiki`, and host tools; exit non-zero on error |

`resolve` output (8 keys):

```json
{
  "id": "flight-control",
  "path": "/abs/flight-control",
  "cwd": "/abs/worktrees/flight-control/fix-x",
  "cluster": "robotics",
  "rule_files": ["/yard/rules/base.md", "/yard/rules/simulation.md", "/yard/rules/flight-control.md"],
  "state_dir": "/yard/state/flight-control",
  "wiki": "/path/to/knowledge/robotics",
  "email": "dev@example.com"
}
```

## 6. Non-Normative Markdown Conventions

The CLI does not parse or enforce these files; agents and skills manage them by convention:

- `state/<id>/CONTEXT.md` (current snapshot & index), `JOURNAL.md` (append-only), `HANDOFF.md` (single-slot baton), `memory/*.md`, `specs/`
- `rules/review.md` (review-only standards; omitted from `rules:` so it is not auto-loaded during implementation)
- Optional `steering/` and `templates/` directories referenced by rules on demand

## 7. Tech Stack & Distribution

- **Runtime & Language:** Node.js `^22.18.0 || >=24.0.0`, TypeScript (`erasableSyntaxOnly`, compiled via `tsc` to `dist/*.js`), **≤1 runtime dependency (`yaml`)**, `node:*` built-ins, `git` CLI subprocesses, atomic writes.
- **Distribution:** npm (`npm i -g llmyard` / `npx llmyard`) published via GitHub Actions OIDC Trusted Publishing with provenance and no `postinstall` script.

## 8. Deferred (v0.2+, trigger-driven)

- `sync` + core Markdown skills (`orient`, `checkpoint`, `handoff`, `adopt`) when >1 provider needs skill directory syncing
- `wiki` siblings when a project needs >1 vault; custom provider YAML at provider #4
- Lockfile on concurrent writes; CI cold-start gate on per-prompt hooks; `llmyard mcp` (lazy `import()`) when requested
- Session/transcript search, compaction digest, and retro-map belong to `llmtop`
