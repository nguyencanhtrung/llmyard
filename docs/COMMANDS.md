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
| `-h`, `--help` | Show the global usage summary, or help for one command (`llmyard <cmd> [sub] --help`, same as `llmyard help <cmd> [sub]`). Takes precedence over all validation; nothing is executed |
| `-v`, `--version` | Print installed `llmyard` version |

---

## Commands

### `llmyard init [dir]`
Create `<yard>/yard.yaml`, 9 starter rules (`base`, `git-workflow`, `evidence`, `verification`, `review`, `release`, `frontend`, `orchestration`, `docs`), and `state/`. Safe to re-run (only creates missing files).

```bash
llmyard init
llmyard init ~/my-yard
```

---

### `llmyard yard set`
Update Yard-level `email` and/or `providers` in `yard.yaml`. Setting `--email` automatically syncs `git config --local user.email` on attached repos that inherit Yard email (no project or cluster email override). Adding `--provider` / `--providers` merges into the current effective provider list and prints a reminder to run `llmyard sync` to update managed blocks across attached repos.

**Options:**
- `--email <addr>`: Set Yard default `email`
- `--provider <name>` *(repeatable)*: Add a provider (`claude`, `codex`, `antigravity`)
- `--providers <a,b,...>`: Add comma-separated providers

```bash
llmyard yard set --email me@example.com
llmyard yard set --providers claude,codex
```

---

### `llmyard yard rm`
Remove Yard-level `email` and/or specific `providers` from `yard.yaml`. Requires at least one flag. Refuses to remove the last remaining enabled provider.

**Options:**
- `--email`: Remove Yard default `email` (leaves existing repo-local git `user.email` untouched)
- `--provider <name>` *(repeatable)*: Remove a provider from the effective list
- `--providers <a,b,...>`: Remove comma-separated providers

```bash
llmyard yard rm --provider antigravity
llmyard yard rm --email
```

---

### `llmyard cluster create <name>`
Create a new domain cluster in `yard.yaml` (preserves comments). Fails if a cluster with that name already exists. Validates that every rule exists under `<yard>/rules/<name>.md` and that `--wiki` points to an existing directory.

**Options:**
- `--rule <name>` *(repeatable)*: Add a rule
- `--rules <a,b,...>`: Add comma-separated rules (quote `"a, b"` if spaces are included)
- `--email <addr>`: Set cluster `email`
- `--wiki <path>`: Set cluster `wiki` (resolved relative to cwd)

```bash
llmyard cluster create studio --rules git-workflow,evidence --email dev@example.com
```

---

### `llmyard cluster set <name>`
Update an existing domain cluster in `yard.yaml` (preserves comments and untouched fields). An unknown name is an error that suggests the closest existing name (edit distance <= 2), e.g. `Cluster "stuido" not found; did you mean "studio"? Use "llmyard cluster create stuido" to create it.` `--rule` and `--rules` merge/dedup into existing rules. Updating `--email` automatically syncs `git config --local user.email` on attached member repos that do not override `email`.

**Options:**
- `--rule <name>` *(repeatable)*: Add a rule (merged with existing)
- `--rules <a,b,...>`: Add comma-separated rules (merged with existing)
- `--email <addr>`: Set cluster `email`
- `--wiki <path>`: Set cluster `wiki` (resolved relative to cwd)

```bash
llmyard cluster set studio --rule verification
llmyard cluster set studio --rules evidence,review --email team@example.com
```

---

### `llmyard cluster rm <name>`
Remove one or more properties from an existing cluster in `yard.yaml`. Requires at least one property flag (otherwise errors and points to `llmyard cluster delete`). Removing a specific rule errors if it is not in the current list (`Rule "x" is not in the current list (a, b)`), and succeeds even if `<yard>/rules/x.md` was already deleted from disk. Removing `--email` automatically syncs `git config --local user.email` on attached member repos without a project `email` override when a Yard-level fallback `email` exists.

**Options:**
- `--rule <name>` *(repeatable)*: Remove a rule
- `--rules [<a,b,...>]`: Remove specific comma-separated rules, or pass `--rules` with no value to remove all rules
- `--email`: Remove cluster `email`
- `--wiki`: Remove cluster `wiki`

```bash
llmyard cluster rm studio --rule evidence --wiki
llmyard cluster rm studio --rules
```

---

### `llmyard cluster delete <name>`
Delete an unused cluster from `yard.yaml`. Refuses if any attached project still references it.

```bash
llmyard cluster delete studio
```

---

### `llmyard attach <path>`
Register or update a repository from its main checkout (refuses linked Git worktrees). Creates `state/<id>/`, inserts path-free `<!-- llmyard:start/end -->` managed blocks into enabled provider entrypoints (`CLAUDE.md`, `AGENTS.md`), and sets `git config --local user.email` when an `email` resolves. Validates that every rule exists under `<yard>/rules/<name>.md` and that `--wiki` points to an existing directory. `--rule` and `--rules` merge/dedup into existing rules when re-running `attach`.

**Options:**
- `--id <id>`: Custom project ID (default: directory basename)
- `--cluster <name>`: Assign cluster
- `--rule <name>` *(repeatable)*: Add a project-level rule (merged with existing)
- `--rules <a,b,...>`: Add comma-separated project-level rules (merged with existing)
- `--email <addr>`: Override project `email`
- `--wiki <path>`: Override project `wiki`

```bash
llmyard attach /path/to/app --cluster studio --rules verification,evidence
```

---

### `llmyard project set <id|root-path>`
Update properties of an already-attached project by registered `id` or exact canonical root `path` (a path inside a project is rejected). `--rule` and `--rules` merge/dedup into existing rules. Updates `git config --local user.email` when `--email` or `--cluster` is passed and an `email` resolves.

**Options:**
- `--cluster <name>`: Assign cluster
- `--rule <name>` *(repeatable)*: Add a project-level rule (merged with existing)
- `--rules <a,b,...>`: Add comma-separated project-level rules (merged with existing)
- `--email <addr>`: Override project `email`
- `--wiki <path>`: Override project `wiki`

```bash
llmyard project set app --rules evidence,verification --email me@example.com
llmyard project set /path/to/app --cluster studio
```

---

### `llmyard project rm <id|root-path>`
Remove one or more properties from an already-attached project by registered `id` or exact canonical root `path`. Requires at least one property flag (otherwise errors and points to `llmyard detach`). When `--email` or `--cluster` is removed, `git config --local user.email` updates if an `email` still resolves from cluster/yard, and leaves existing repo-local config untouched if none resolves.

**Options:**
- `--cluster`: Remove cluster assignment
- `--rule <name>` *(repeatable)*: Remove a project-level rule
- `--rules [<a,b,...>]`: Remove specific comma-separated rules, or pass `--rules` with no value to remove all project-level rules
- `--email`: Remove project `email` override
- `--wiki`: Remove project `wiki` override

```bash
llmyard project rm app --rule verification --email
llmyard project rm app --rules --cluster
```

---

### `llmyard project mv <id|root-path>`
Rename a project's `id` (updating `yard.yaml` and moving `state/<old-id>/` to `state/<new-id>/`) and/or update its registered repository `path`. Refuses if `state/<new-id>/` already exists, if `--path` is a linked Git worktree, or if `--path` is already registered to another project. Updates `git config --local user.email` when `--path` changes and an email resolves.

**Options:**
- `--id <new-id>`: New project ID
- `--path <new-path>`: New repository root path

```bash
llmyard project mv app --id my-app
llmyard project mv my-app --path /new/location/my-app
```

---

### `llmyard sync [<id> | --path <dir>]`
Sync enabled/disabled provider managed blocks (`<!-- llmyard:start/end -->`) and `git config --local user.email` across all attached repositories (or one project by `<id>` or `--path <dir>`). Safely skips disabled entrypoints whose symlink target is shared with an enabled provider (e.g., `CLAUDE.md -> AGENTS.md`). For linked Git worktrees, `sync` also updates entrypoints that are untracked and ignored by Git (via `.git/info/exclude` or `.gitignore`), never touching tracked files or writing through symlinks pointing outside the worktree. Isolates errors per repo and worktree and exits `1` if any failed.

**Options:**
- `--path <dir>`: Target a single project by directory/worktree path
- `--dry-run`: Preview changes without modifying any files or git config

```bash
llmyard sync --dry-run
llmyard sync
llmyard sync my-app
```

---

### `llmyard detach <id|root-path>`
Remove managed blocks and the project's entry in `yard.yaml` while preserving `state/<id>/` (or archiving it to `state/.archive/<id>-<timestamp>/` with `--archive`). The argument must be a registered project id or a path that canonically equals a registered project's root; a path inside a project is rejected (`Path is inside project "<id>"; pass "<id>" or its root path`). Also removes managed blocks from ignored, untracked entrypoints in linked Git worktrees (`worktrees_removed_blocks`). The output lists each entrypoint file it edited (block removed, other content kept) or deleted (nothing else remained), and states that the repo-local git `user.email` was left unchanged (JSON: `removed_blocks`, `deleted_files`, `worktrees_removed_blocks`, `state_preserved`, `state_archived`).

**Options:**
- `--dry-run`: Report what would be edited, deleted, or archived; changes nothing
- `--archive`: Move `state/<id>/` into `state/.archive/<id>-<timestamp>/` instead of keeping it in `state/<id>/`

```bash
llmyard detach my-app --dry-run
llmyard detach my-app --archive
llmyard detach /path/to/app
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

In Markdown output (both normal and `--brief`), when the project resolves and has existing rule files, `resume` prints a `## Must` digest directly after the header bullets (before `## Branch Handoff`; it is never cut by the output line cap): one `- <rule-name>: <line>` bullet per Must line, up to 3 lines per rule file (each truncated to 160 chars with `…`). A resolved existing rule file without a `## Must` section prints `- <rule-name>: no ## Must section; read the file in full`. When any bullet is dropped (a file with more than 3 Must lines), one final `- (more Must lines omitted; read rule_files)` is added. When `cwd` is a linked Git worktree, the project resolves, and the branch handoff is missing or has neither an `issue:` line nor a `## AC` heading, a header bullet ``- gate: handoff has no `issue:` line or `## AC` section (required before multi-file changes; see git-workflow)`` is printed (main checkouts never show `gate:`). With `--json`, `must` is `Array<{ file: string; lines: string[]; has_must: boolean; truncated: boolean }>` (`file` is the rule basename without `.md`; `lines` are after placeholder substitution and truncation; `truncated` is `true` when the file had more than 3 Must lines; empty array when unresolved) and `gate` is `string | null` (same text as the bullet, or `null`).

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

### `llmyard decide "<title>" --why "..."`
Record a cross-session design decision in `<yard>/state/<id>/decisions/YYYYMMDD-<6-base32>-<slug>.md` (created atomically via temp file + `link()`), or update an existing decision's status in-place (`--status` / `--drop`). Runs `gitleaks` before writing and rejects on secret findings or scan errors (allows write with a warning if `gitleaks` is missing).

**Options:**
- `--why <text>`: Rationale for the decision (required when creating)
- `--rejected <text>`: Rejected alternatives
- `--area <name>`: Free-form area label (warns with existing areas if new)
- `--paths <glob,...>`: Repo-relative path globs (repeatable or comma-separated) for `resume` T1 matching
- `--supersedes <id,...>`: Existing decision ID(s) replaced by this decision
- `--status <status>`: Initial status (`proposed` | `accepted`), or new status (`proposed` | `accepted` | `rejected`) when updating `<id>`
- `--drop <id>`: Mark an existing decision as `rejected`
- `--path <dir>`: Project directory (default: `.`)

```bash
llmyard decide "Use temp + link() for decision writes" --why "Avoids partial reads" --area storage
llmyard decide --status accepted k7m2p9
llmyard decide --drop k7m2p9
```

---

### `llmyard decisions [--area <x>]`
List recorded design decisions for the resolved project (active decisions by default; excludes `rejected` and decisions superseded by an `accepted` successor).

**Options:**
- `--area <name>`: Filter by area
- `--all`: Include `rejected` and superseded decisions
- `--full`: Include rationale, rejected alternatives, `paths`, and `origin_branch`
- `--path <dir>`: Project directory (default: `.`)
- `--json`: Output structured JSON

```bash
llmyard decisions
llmyard decisions --area storage --full
llmyard decisions --all --json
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
Run mechanical health checks (they do not modify the repo or `yard.yaml`; the only write is a short-lived probe file in each `state_dir`) across `yard.yaml`, rule files, symlinks, committed managed blocks on `HEAD`, `state_dir` writability, orphaned branch handoffs, external state line budgets (see [Core Concepts](CONCEPTS.md#6-external-state--managed-block)), and host tools (`git`, `gitleaks`, `wt`, `llmtop`). Exits `1` when any `error` finding is reported. Unknown top-level keys and unknown providers in `yard.yaml` are reported as warnings: read commands (`resolve`, `resume`, `list`, `prune` dry-run, `doctor`) keep working, while writes (`yard set/rm`, `attach`, `detach`, `cluster create/set/rm/delete`, `project set/rm/mv`, `sync`, `prune --apply`) refuse until fixed. A missing `gitleaks` is reported with its consequence (resume redacts handoff/CONTEXT/OWNER). Findings may carry a `fix` field (a concrete command or short action; shown as `fix: ...` in text output, and as `fix` in `--json`), e.g. `llmyard sync <id>` for `managed_block_missing`/`managed_block_mismatch`, `git -C <path> config user.email <email>` for `git_email_mismatch`, `llmyard prune <id> --apply` for `orphaned_handoffs`, `llmyard project mv <id> --path ...` for `linked_worktree_registered`/`missing_project_path`, `llmyard cluster create <name>` for `unknown_cluster`, `mkdir -p <dir>` for `missing_state_dir`, `llmyard init` for `missing_base_rule`, `mkdir -p <dir> && touch <file>` for `missing_rule_file`, and `add a "## Must" section (1-3 "- " lines) to <path>` for `rule_missing_must` (a warning emitted once per distinct existing base, cluster, or project rule file lacking `## Must`; does not change `ok` or exit code). When the yard is not `~/.llmyard`, hints include `--yard <path>` (or `LLMYARD_HOME=<path>` for the installer). Codes with no safe automatic remedy (e.g. `managed_block_duplicate`/`malformed`, which `sync` refuses) have no `fix`.

Provider setup warnings (only for providers in `yard.yaml` `providers`, or all when unset, whose home dir exists; paths follow `$HOME`): `missing_provider_hook` when `~/.claude/settings.json` lacks a `hooks.SessionStart` entry running `llmyard resume`, or `~/.gemini/config/hooks.json` lacks `llmyard.SessionStart` pointing at `llmyard-resume.mjs` (also for missing or invalid JSON); `missing_provider_writable_root` when `~/.codex/config.toml` has no `writable_roots` array containing `<yard>/state` (text check, not a full TOML parse). The fix is re-running the installer with `--with-hooks` (note: this reinstalls llmyard@latest) or adding the hook manually (GUIDE section 2). These are warnings and do not change the exit code.

```bash
llmyard doctor
```

```
✓ Yard OK  ~/.llmyard
▸ Tools  git ✓  gitleaks ✓  wt ✓  llmtop ✓
▸ Findings (0)  none
```

## Delivery preflight

Run from the checkout. Each command reads Git and the host API and exits 1 on a failed or unavailable check. Use authenticated `gh` for github.com or `glab` for GitLab. Use a same-project source branch and numeric IDs. GitLab uses the origin hostname for the API. Fetch target history first if needed.

1. Before branching for multi-file work run `llmyard preflight branch 16`. The project must have open issue #16 with a Markdown task list. Use one checkbox per criterion. All issue checkboxes count in document order.
2. After an authorized push run `llmyard preflight pr 16 main`. The tree must be clean, the remote source must match HEAD and the proposed commits must change files relative to the merge base with main.
3. In the request description include an unindented standalone `Closes #16` and one unindented evidence line per criterion, for example `AC 1: npm test passed the missing-issue case`. Complete each criterion and check it off on the issue and mirrored lists.
4. Run `llmyard preflight merge 16 17` for request #17. Have an independent reviewer check the full diff, tests and AC evidence. Resolve every finding and repeat the review after fixes. Record failures with a new `Independent review: FAIL` comment.
5. After PASS, copy the exact `Independent review: PASS <source SHA> <target SHA> <digest> unresolved=0` line from the command into a new PR comment or MR note. The author can relay the result using the same account. No platform approval is required.
6. Rerun immediately before an authorized merge. The latest review record must match both tips, issue number, full issue body and AC evidence. Changes require fresh review. The record attests to independence and resolution of findings. Verify those facts directly. The command does not enforce server policy.
