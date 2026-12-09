# `llmyard` CLI Reference

All commands print human-readable text by default: a tree layout with one color per category (projects green, clusters magenta, rules yellow) and paths in cyan italic, clickable in terminals that support OSC 8 links. Paths under `$HOME` show as `~`; `llmyard resume` prints compact Markdown. Color is used only when stdout is a TTY; `NO_COLOR` disables it and `FORCE_COLOR` forces it. Pass `--json` to any command for the structured JSON output scripts and agents should parse.

## Exit Codes

- `0`: Command succeeded (or `llmyard resume`, which always exits `0` and prints any error in its output: `# llmyard resume` then `- error: <message>` in Markdown, or `{"error": "..."}` with `--json`).
- `1`: Command error (emits `error: ...` to `stderr`, or `{"error": "..."}` with `--json`), or `llmyard doctor` reported at least one `error` finding.

---

## Strict flags and arguments

Every command accepts only the flags and positional arguments listed under it, plus the global options below (`--json`, `--yard`, `-h`, `-v`). Anything else is rejected, for example `list does not accept --rule` or `resolve accepts at most 1 argument`. `resume` reports such errors in its Markdown output (see Exit Codes).

## Global Options & Environment

| Flag / Env | Description |
| :--- | :--- |
| `--yard <dir>` | Override Yard directory for this invocation |
| `LLMYARD_HOME` | Yard directory (default `~/.llmyard`, may be a symlink) |
| `--json` | Print structured JSON instead of text (all commands) |
| `-h`, `--help` | Show CLI usage summary |
| `-v`, `--version` | Print installed `llmyard` version |

---

## Commands

### `llmyard init [dir]`
Create `<yard>/yard.yaml`, 5 starter rules (`base`, `git-workflow`, `evidence`, `verification`, `review`), and `state/`. Safe to re-run (only creates missing files).

```bash
llmyard init
llmyard init ~/my-yard
```

---

### `llmyard cluster set <name>`
Create or update a domain cluster in `yard.yaml` (preserves comments and untouched fields). Creating a new cluster requires `--create`; without it an unknown name is an error that suggests the closest existing name (edit distance <= 2), e.g. `Cluster "stuido" not found; did you mean "studio"? Pass --create to create it.` `--create` on an existing cluster is a no-op. Validates that every rule in `--rule` / `--add-rule` exists under `<yard>/rules/<name>.md` and that `--wiki` points to an existing directory.

**Options:**
- `--create`: Allow creating the cluster when it does not exist
- `--rule <name>` *(repeatable)*: Replace the cluster's rule list
- `--add-rule <name>` *(repeatable)*: Add a rule to the existing list
- `--rm-rule <name>` *(repeatable)*: Remove a rule from the existing list; errors if the rule is not in it (`Rule "x" is not in the current list (a, b)`). `--add-rule` of a rule already present succeeds
- `--email <addr>` / `--clear-email`: Set or remove cluster `email`
- `--wiki <path>` / `--clear-wiki`: Set (resolved relative to cwd) or remove cluster `wiki`
- `--clear-rules`: Remove all cluster rules

```bash
llmyard cluster set studio --create --rule git-workflow --rule evidence --email dev@example.com
llmyard cluster set studio --add-rule verification
llmyard cluster set studio --rm-rule evidence --clear-wiki
```

---

### `llmyard cluster rm <name>`
Delete an unused cluster from `yard.yaml`. Refuses if any attached project still references it.

```bash
llmyard cluster rm studio
```

---

### `llmyard attach <path>`
Register or update a repository from its main checkout (refuses linked Git worktrees). Creates `state/<id>/`, inserts path-free `<!-- llmyard:start/end -->` managed blocks into enabled provider entrypoints (`CLAUDE.md`, `AGENTS.md`), and sets `git config --local user.email` when an `email` resolves (with `--clear-email` or `--clear-cluster`, `git config` updates if an `email` still resolves, and leaves existing repo-local config untouched if none resolves). Validates that every rule in `--rule` / `--add-rule` exists under `<yard>/rules/<name>.md` and that `--wiki` points to an existing directory.

**Options:**
- `--id <id>`: Custom project ID (default: directory basename)
- `--cluster <name>` / `--clear-cluster`: Assign or clear cluster
- `--rule <name>` *(repeatable)*: Replace project-level `rules`
- `--add-rule <name>` *(repeatable)*: Add a project-level rule
- `--rm-rule <name>` *(repeatable)*: Remove a project-level rule; errors if it is not in the current list
- `--email <addr>` / `--clear-email`: Override or clear project `email`
- `--wiki <path>` / `--clear-wiki`: Override or clear project `wiki`
- `--clear-rules`: Remove all project-level rules

```bash
llmyard attach /path/to/app --cluster studio --rule verification
llmyard attach /path/to/app --add-rule evidence --rm-rule verification
llmyard attach /path/to/app --clear-email --clear-cluster
```

---

### `llmyard detach <id|root-path>`
Remove managed blocks and the project's entry in `yard.yaml` while preserving `state/<id>/`. The argument must be a registered project id or a path that canonically equals a registered project's root; a path inside a project is rejected (`Path is inside project "<id>"; pass "<id>" or its root path`). The output lists each entrypoint file it edited (block removed, other content kept) or deleted (nothing else remained), and states that the repo-local git `user.email` was left unchanged (JSON: `removed_blocks`, `deleted_files`).

**Options:**
- `--dry-run`: Report what would be edited or deleted; changes nothing (not even `yard.yaml`)

```bash
llmyard detach my-app --dry-run
llmyard detach /path/to/app
llmyard detach my-app
```

---

### `llmyard resolve [<id> | --path <dir>]`
Resolve project routing (`id`, `path`, `cwd`, `cluster`, `rule_files`, `missing_rule_files`, `state_dir`, `wiki`, `email`, `branch`, `handoff`, `owner_file`). Works from any linked Git worktree via `git rev-parse --git-common-dir`. Rule files that do not exist are listed in `rule_files` and also in `missing_rule_files`; text output marks them `(missing)` and `resume` adds a warning line. Takes one optional `<id>` or `--path <dir>` (not both).

```bash
llmyard resolve --path .
llmyard resolve my-app
```

---

### `llmyard resume [--path <dir>]`
Assemble a bounded crash-recovery and context-sharing packet combining `resolve`, `OWNER.md`, `CONTEXT.md`, `branches/<branch-key>.md` (with `+ahead/-behind` staleness and `state_dir` writability check), Git worktree state, `llmtop sessions` tail, and fail-closed `gitleaks stdin --redact` (without `gitleaks`, handoff/CONTEXT/OWNER text is replaced by a `[REDACTED: ...]` placeholder). It does not modify the repo or `yard.yaml`; its only write is a short-lived probe file in `state_dir` to check writability. Always exits `0` (with Git-only fallback if unregistered).

**Options:**
- `--path <dir>`: Target directory (default: `.`)
- `--brief`: Compact ~55-line Markdown packet (ideal for `SessionStart` hooks)
- `--diff`: Include capped staged/unstaged diff hunks
- `--json`: Output structured JSON

```bash
llmyard resume --path . --brief
llmyard resume --path . --diff
llmyard resume --path . --json
```

---

### `llmyard prune [<id> | --path <dir>]`
Inspect `state/<id>/branches/*.md` and report orphaned branch handoffs (where no active local branch or worktree maps to `<branch-key>`). Defaults to dry-run; fails closed when a checkout is missing or unverifiable.

**Options:**
- `--older-than <Nd>`: Only mark orphans whose file mtime is at least `N` days old (e.g. `14d`)
- `--apply`: Delete orphaned files

```bash
llmyard prune
llmyard prune my-app --older-than 7d --apply
```

---

### `llmyard list`
List configured `clusters` with the properties set on each (`rules`, `email`, `wiki`), available `rules` in `<yard>/rules/`, and attached `projects`. Each project shows only the properties set on the project itself: `rules` marked `+` (they add to `base` and the cluster's rules), and `email`/`wiki` marked `(overrides <cluster>)` when they replace a different cluster value. Values a project inherits are shown under its cluster, not repeated; run `llmyard resolve <id>` for the effective result. With `--json`, `email` (yard-level, or `null`) and `providers` (effective list) are included, `clusters` stays a list of names, `cluster_configs` maps each name to its properties, and each project entry carries its own `rules`/`email`/`wiki` when set.

```bash
llmyard list
```

```
◆ Yard  ~/.llmyard
  ├─ email      me@example.com
  └─ providers  claude, codex, antigravity
▸ Rules (3)
  ├─ base
  ├─ evidence
  └─ git-workflow
▸ Clusters (1)
  └─ studio
     ├─ rules  git-workflow, evidence
     └─ email  dev@example.com
▸ Projects (2)
  ├─ my-app @studio  ~/code/my-app
  │  ├─ rules  + verification
  │  └─ email  me@example.com (overrides studio)
  └─ tools           ~/code/tools
```

---

### `llmyard doctor`
Run mechanical health checks (they do not modify the repo or `yard.yaml`; the only write is a short-lived probe file in each `state_dir`) across `yard.yaml`, rule files, symlinks, committed managed blocks on `HEAD`, `state_dir` writability, orphaned branch handoffs, external state line budgets (see [Core Concepts](CONCEPTS.md#6-external-state--managed-block)), and host tools (`git`, `gitleaks`, `wt`, `llmtop`). Exits `1` when any `error` finding is reported. Unknown top-level keys and unknown providers in `yard.yaml` are reported as warnings: read commands (`resolve`, `resume`, `list`, `prune` dry-run, `doctor`) keep working, while writes (`attach`, `detach`, `cluster set/rm`, `prune --apply`) refuse until fixed. A missing `gitleaks` is reported with its consequence (resume redacts handoff/CONTEXT/OWNER).

```bash
llmyard doctor
```

```
✓ Yard OK  ~/.llmyard
▸ Tools  git ✓  gitleaks ✓  wt ✓  llmtop ✓
▸ Findings (0)  none
```
