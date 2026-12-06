# `llmyard` — Architecture Blueprint (v0.1)

## 1. Positioning & Core Invariants

`llmyard` is a **file-first, multi-project AI coding harness** designed as a companion to [`llmtop`](https://github.com/nguyencanhtrung/llmtop):

- **`llmtop`** observes and analyzes usage, cost, and session transcripts.
- **`llmyard`** orchestrates rules, cross-session memory, multi-provider adapters, and knowledge routing across repositories.

### Core Invariants

1. **Multi-project Yard only:** Every repository is attached to a central **Yard** (even when starting with a single project). Keeping one mental model and one code path avoids dual-mode complexity.
2. **File-first CLI Core (+ optional MCP later):** All state, rules, and memory live as plain Markdown and YAML files on disk. No background daemon or database is required. An optional `llmyard mcp` subcommand will wrap the same core via lazy `import()`.
3. **Directory layout & JSON output are the long-term contract:** The Yard directory structure, JSON Schemas, and `--json` CLI output are frozen as the stable contract from `v0.1` onward (with golden fixtures), enabling future language ports without breaking user state.
4. **Code repositories stay clean:** AI state, session memory, and plans never pollute target code repositories or break Git worktrees.

---

## 2. Separation of Rules, Steering, Operational Memory, and Source-Backed Wiki

`llmyard` strictly separates four distinct kinds of information so they never duplicate or contradict each other:

| Layer | Purpose | Ownership & Location | Precedence / Retrieval |
| :--- | :--- | :--- | :--- |
| **Rules & Coding Standards** (`rules/`, `CODING_STANDARDS.md`) | **Prescriptive** behavior (how agents *should* act, verify, commit, review) | Canonical Markdown files in `<yard>/rules/`, `<yard>/CODING_STANDARDS.md`, plus cluster/project overrides | 4-level precedence: `Project > Cluster > Yard > Global`. **Implementation vs. Review split:** `CODING_STANDARDS.md` is loaded only during code/test review to keep implementation context lean. |
| **Steering & Templates** (`steering/`, `templates/`) | On-demand governance workflows (e.g., promoting research/course notes into shared rules only on explicit approval) and shared brand/doc templates | `<yard>/steering/` and `<yard>/templates/` | Loaded strictly on demand when the workflow triggers; never auto-loaded into coding context. |
| **Operational Memory** (`memory/`) | **Descriptive** project facts, gotchas, and environment notes | `<yard>/state/<project-id>/memory/` | Map-first fixed retrieval budget (`INDEX.md` → bounded topic sections) |
| **Source-Backed Wiki** (`wikis:`) | Deep domain knowledge compiled from `raw/` primary sources (specs, papers, PDFs) | External or embedded vaults declared in `yard.yaml` (compatible with `llm-wiki`) | Isolated per cluster/project via `primary` and read-only `siblings` (`wiki-siblings:`) |

### Multi-Vault & Cluster Isolation

Real-world workspaces often span unrelated domains (for example, `connectivity`, `robotics`, and `web-apps`), each with multiple repositories sharing a domain wiki. Loading every wiki everywhere causes context pollution.

- **`wikis:`** in `yard.yaml` registers named vaults (external paths or embedded `./wiki/...`).
- **`clusters:`** in `yard.yaml` optionally groups projects by domain, product, or team, assigning shared `rules` and `wiki` (`primary` + read-only `siblings`).
- **`projects.yaml`** attaches repositories to a `cluster` and may override or extend `rules` and `wiki` at the project level.
- Small setups with 1–3 repos can omit `clusters:` and attach `wiki:` directly to a project.

---

## 3. Canonical Yard Layout & Clean Project Repos

### Yard Directory Layout

```text
<yard>/
├── yard.yaml                   # Yard settings, enabled providers, defaults (git, evidence, labels), wikis, clusters
├── projects.yaml               # Registered repositories (id, path, cluster, kind, rules, optional git/labels/wiki)
├── OWNER.md                    # Shared working agreement with the owner (hard ceiling: 60 lines)
├── CODING_STANDARDS.md         # Shared review-only coding & test standards (loaded during review, not implementation)
├── providers/                  # Declarative Provider Adapters (YAML)
│   ├── claude.yaml
│   ├── codex.yaml
│   ├── antigravity.yaml
│   └── <custom>.yaml           # User-defined providers without modifying CLI source code
├── rules/                      # Canonical behavioral rules written once
│   ├── base.md                 # Always active (core defaults & mandatory secret-scan gates)
│   ├── git-workflow.md         # Worktree placement & post-merge cleanup
│   ├── evidence.md             # Generated verification artifacts stay outside Git
│   ├── verification.md         # Pre-flight, worktree import checks, UI & numerical evidence
│   └── ...                     # Composable domain modules (frontend.md, readme.md, etc.)
├── steering/                   # Governance & promotion workflows (loaded on demand, e.g. knowledge.md)
├── templates/                  # Optional shared brand, README, or document templates
├── inbox/                      # Optional (v0.2+ when wikis are configured): shared intake before routing to a cluster wiki
├── skills/                     # 4 minimal built-in core skills: orient, checkpoint, handoff, adopt
├── skills.yaml                 # Pluggable Skill Packs (Git URL / tarball pinned by tag or commit)
└── state/                      # 100% centralized AI memory (backed up in Yard's own private Git repo)
    └── <project-id>/
        ├── CONTEXT.md          # Declarative snapshot, rewrite-in-place, <=150 lines, <!-- since: YYYY-MM-DD -->
        ├── JOURNAL.md          # Append-only single-line log (decision | completed | pivot | friction | ...)
        ├── HANDOFF.md          # Single-slot baton for paused investigations; orient reads and deletes it
        ├── memory/             # Operational facts + INDEX.md (Map-first fixed budget)
        └── specs/              # Optional multi-session mission specs (SPEC / ROADMAP / LEDGER)
```

### Example `yard.yaml` and `projects.yaml`

Machine-checkable policies (`git`, `evidence`, `labels`) inherit along **`Project > Cluster > Yard`** so every repository automatically gets consistent commit identity, worktree paths, secret-scan gates, and issue/PR labels without copy-pasting prose:

```yaml
# <yard>/yard.yaml
version: 1
providers:
  enabled: [claude, codex, antigravity]

defaults:
  git:
    email: dev@example.com
    name: Dev User                          # optional
    worktree_template: "~/worktrees/{{ project_id }}/{{ branch | sanitize }}"  # centralized outside Yard; avoids scattered folders & collisions; overridable per cluster
    secret_scan: gitleaks                   # mandatory pre-commit & pre-push gate
  evidence:
    outside_git: true                       # store traces/screenshots/logs outside checkout
  labels: [bug, feat, refactor, docs, ops]  # shared issue/PR/MR label taxonomy
  staleness:
    in_progress_days: 7
    awaiting_review_days: 3
    planning_days: 14

wikis:
  connectivity: /path/to/knowledge/connectivity
  robotics: /path/to/knowledge/robotics
  apps: ./wiki/apps

clusters:
  connectivity:
    rules: [protocol-review]
    git:
      email: work@corp.example.com          # cluster-level commit identity override
    labels: [protocol, 3gpp]                # merged with or overrides defaults.labels
    wiki:
      primary: connectivity
  robotics:
    rules: [simulation]
    wiki:
      primary: robotics
      siblings: [connectivity]
  apps:
    rules: [frontend, evidence, verification]
    wiki:
      primary: apps
```

```yaml
# <yard>/projects.yaml
version: 1
projects:
  - id: flight-control
    path: ../flight-control
    cluster: robotics                       # single cluster, or use `clusters: [robotics, connectivity]`
    kind: app
    role: development                       # development | task-worktree | standalone-ci | integration-pin
    legacy_paths:                           # historical paths preserved for session/retro resolution
      - ../legacy/flight-control
    review:
      host: gitlab                          # github | gitlab
      reviewer: review-code
      code_areas: docs/code-areas.yaml
    checks:
      - when: "before local CI run"
        run: "use a standalone clone (not a worktree) with dependencies initialized"
      - when: "merge"
        run: "CI pipeline green at exact head"

  - id: studio-web
    path: ../studio-web
    clusters: [apps]
    kind: app
    git:
      email: oss@example.com                # project-level commit identity override
    labels: [ui, a11y]
    wiki:
      siblings: [robotics]
```

### Target Project Repository Hygiene

- Target repositories contain **zero** AI state (`CONTEXT.md`, `JOURNAL.md`, task folders, or evidence artifacts).
- Git worktrees created for a project resolve to the exact same `<yard>/state/<project-id>/` directory via `git rev-parse --git-common-dir` and `git worktree list --porcelain -z`. Deleting a merged worktree never loses memory.
- Backing up the entire Yard is a single `git push` on the Yard's own private Git repository.

### Working Modes (Yard Mode vs. Direct Mode)

Users can start an agent session from **either** location without losing rules, memory, or wiki context:

- **Yard Mode (standing in `<yard>/`):** Ideal for cross-project coordination, switching between multiple repositories, and cluster-wide retrospectives. The agent resolves any registered target via `llmyard resolve <project-id> --json`.
- **Direct Mode (standing in `<project>/` or `~/worktrees/<project-id>/<branch>/`):** Ideal for focused deep coding or running multiple parallel worktrees/Herdr panes. The attached `HUB.md` bridge and `llmyard resolve --path . --json` automatically pull in the project's rules, centralized state, and cluster wiki.

---

## 4. Non-Destructive 2-Layer Migration

Adopting `llmyard` on existing repositories is strictly non-destructive:

1. **Layer 1 — Mechanical Attach (`llmyard attach <path>`):**
   - Never overwrites existing `CLAUDE.md`, `AGENTS.md`, or custom instructions.
   - Inserts a small, delimited managed block (`<!-- llmyard:start --> ... <!-- llmyard:end -->`) pointing to a gitignored local bridge file (`HUB.md`).
   - Teammates not using `llmyard` are unaffected, and existing project instructions automatically retain `project` override precedence.
   - `llmyard detach <path>` removes the managed block and local bridge cleanly (zero lock-in).
2. **Layer 2 — Semantic Adoption (`/yard-adopt`, optional):**
   - An interactive skill that reads legacy `CLAUDE.md`, `AGENTS.md`, or `.claudart/` files, classifies entries into project overrides, `OWNER.md`, shared `rules/`, or `memory/`, and presents a diff/plan for explicit user approval before writing anything.

---

## 5. Multi-Provider Adapter Model

Instead of duplicating rule trees and skill folders per tool, `llmyard` maintains one canonical source in `<yard>/` and projects it via **declarative YAML/JSON provider adapters** in `providers/*.yaml`.

Each adapter declares:

- `id`: provider identifier (e.g., `claude`, `codex`, `antigravity`, `cursor`, `opencode`).
- `entrypoint`: target filename in repositories/worktrees (e.g., `CLAUDE.md`, `AGENTS.md`).
- `skills_dir`: where the provider discovers skills.
- `invoke_syntax`: command prefix convention (e.g., `/`, `$`).
- `transcript_source`: optional default transcript directory for fallback discovery.
- `link`: `symlink` (default on POSIX) with optional `junction` / `copy` fallback for native Windows.

`llmyard sync` generates thin shims and symlinks for all enabled providers and installs/updates pluggable Skill Packs declared in `skills.yaml` (pinned by Git tag or commit SHA).

---

## 6. CLI Command Surface

| Command | Purpose |
| :--- | :--- |
| `llmyard init [dir]` | Initialize a new Yard with minimal canonical layout and default provider adapters |
| `llmyard attach <path>` / `detach <path>` | Non-destructively attach or detach a repository/worktree, and apply repo-local `git config --local user.email` (and `user.name` when set) from the resolved policy |
| `llmyard resolve [<id> \| --path <dir>] --json` | Resolve project & Git worktree identity, returning `state_dir`, `clusters`, `role`, `legacy_paths`, ordered `rules`, `coding_standards` paths, merged `git` policy (`email`, `worktree_template`, `secret_scan`), `labels`, `checks`, `review`, and `wiki` (`primary` + `siblings`) |
| `llmyard sync` | Project canonical rules, core skills, `wiki-siblings:`, and `skills.yaml` packs to enabled providers |
| `llmyard doctor [--baseline <file>] [--json]` | Read-only mechanical health check: schema validation, broken links, line ceilings (`OWNER.md`, `CONTEXT.md`), staleness thresholds, bridge drift, local `git config --local user.email` vs resolved policy, worktree placement, `CODING_STANDARDS.md`/`steering/` references, wiki index presence, and baseline-aware reporting (*new* vs *known* findings) |
| `llmyard sessions <list\|digest\|retro-map> [<project> \| --cluster <name>] --json` | Query sessions via `llmtop --json` (or minimal fallback), extract compaction-safe `digest` (verbatim user inputs + compaction summaries), or export `retro-map` (clusters, projects, and `legacy_paths`) |
| `llmyard mcp` *(v0.2+)* | Expose the same core over MCP via lazy `import()` without affecting CLI cold-start |

---

## 7. Session Discovery & `llmtop` Integration

- **Loose coupling via CLI:** When `llmtop` is available in `PATH`, `llmyard sessions` invokes `llmtop ... --json` as a subprocess (checking version compatibility). `llmyard` **never** imports `llmtop`'s internal `./src/*` modules.
- **Minimal fallback:** When `llmtop` is not installed, `llmyard` falls back to listing transcript files by `cwd` and `mtime` using provider adapter metadata—and prompts the user to install `llmtop` for FTS5 search, cost analytics, and deleted-worktree recovery. It intentionally avoids building a second token/cost parser.
- **Compaction-safe `digest` contract:** `llmyard sessions digest` extracts every prior compaction summary plus **verbatim user inputs** across all input channels (typed messages, attachments, queued messages sent mid-run, and prompt answers) so `checkpoint`, `handoff`, and `/retro` never lose user corrections after context compaction.
- **`retro-map` export:** `llmyard sessions retro-map --json` emits a cluster/project mapping combining current checkouts and `legacy_paths` so `/retro` and `llmtop` can trace cross-project history even after repositories are moved or renamed.

---

## 8. Tech Stack, Distribution & Reversal Triggers (ADR)

### Tech Stack

- **Runtime:** Node.js `>=22.18` (planned bump to `>=24` around Q2 2027 ahead of Node 22 EOL on 2027-04-30). No `node:sqlite` dependency.
- **Language:** TypeScript using `erasableSyntaxOnly`, compiled via `tsc` to `dist/*.js` before publishing (no bundler; raw `.ts` is not shipped).
- **Dependencies:** Single runtime dependency: [`yaml`](https://www.npmjs.com/package/yaml). Everything else uses `node:*` built-ins (`util.parseArgs`, atomic `fs` temp-write + `rename` with lockfile, `node:test`, `child_process.execFile("git")`).
- **Git & Worktrees:** Always invoke the `git` CLI (`git worktree list --porcelain -z`, `rev-parse --git-common-dir`) rather than pure-language Git libraries, ensuring full worktree fidelity.
- **Performance Gate:** Target `<80 ms` cold-start for hook and `orient` commands, enforced by a CI benchmark check.

### Distribution

- **Primary channel:** npm (`npm i -g llmyard` / `npx llmyard@latest init`) published via GitHub Actions **Trusted Publishing (OIDC)** with provenance, and **no `postinstall` script**.
- **Secondary channel:** `install.sh` (sharing the user-local Node bootstrap pattern with `llmtop`).
- **Skill Packs:** Distributed via Git URL or tarball pinned in `skills.yaml`, never tied to npm.

### Reversal Triggers

| Measurable Trigger | Action |
| :--- | :--- |
| `p95` cold-start of hook commands exceeds `150 ms` after lazy imports and compile cache, or per-prompt hooks are needed | Extract the hot hook path into a small Go binary distributed via `optionalDependencies`; keep the TypeScript core. |
| `>=20%` of issues/feedback come from environments without Node or blocking npm | Ship a single binary (evaluate Node SEA → Bun `--compile` → or port to Go against the frozen layout spec and golden fixtures). |
| Material native Windows demand (outside WSL) | Add `link: junction \| copy` mode in provider adapters without changing the core language. |
| `llmtop` leaves Node.js or is archived | Re-evaluate Go against the frozen spec and golden fixtures. |
| Runtime dependencies exceed 5 or a supply-chain incident occurs | Audit, prune, or vendor dependencies back to `<=1`. |
| MCP becomes the primary interface over CLI | Keep TypeScript; split `@llmyard/mcp` only if SDK weight bloats the CLI package. |

---

## 9. Delivery Roadmap

1. **v0.1 (MVP Core):** Yard layout specification, JSON Schemas, golden fixtures, CLI core (`init`, `attach`, `detach`, `resolve`, `sync`, baseline-aware `doctor`), multi-cluster/role/`legacy_paths`/conditional `checks` & `review` support, and built-in adapters (`claude`, `codex`, `antigravity`).
2. **v0.2 (Ecosystem & Dogfooding):** `llmtop` session adapter, compaction-safe `digest` + `retro-map`, optional shared `inbox/`, `skills.yaml` pack sync, 4 core skills (`orient`, `checkpoint`, `handoff`, `adopt`), and dogfooding on a real multi-project studio hub.
3. **v0.3+ (Extensibility):** `llmyard mcp` (lazy import) and community provider adapters (`cursor`, `opencode`, `copilot`, etc.).
