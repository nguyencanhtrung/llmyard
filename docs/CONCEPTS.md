# Core Concepts

`llmyard` organizes rules, knowledge bases, Git identities, and AI session state around a small set of file-first concepts. See the [CLI Reference](COMMANDS.md), [User Guide](GUIDE.md), and [Architecture](ARCHITECTURE.md) for commands and technical internals.

---

## 1. Yard (`~/.llmyard`)

The **Yard** is your central harness directory (`$LLMYARD_HOME`, defaulting to `~/.llmyard`). It stores:

- `yard.yaml` — global defaults (`email`), `clusters`, and attached `projects`.
- `OWNER.md` *(optional)* — cross-project user preferences (communication style, standing approvals).
- `rules/` — shared Markdown rule files (`base.md` plus optional domain rules).
- `state/` — per-project `CONTEXT.md` and per-branch handoffs, kept completely outside code repositories.

---

## 2. Cluster (`clusters.<name>`)

A **cluster** is a named domain or organization group in `yard.yaml` that shares default `rules`, `wiki`, and `email` across multiple repositories without leaking context between unrelated work.

Create a cluster when a group of repositories shares:
- **A domain or organization** (e.g., `studio`, `robotics`, `client-a`).
- **A dedicated Git identity** (`email`) different from the Yard default.
- **A shared domain wiki** (`wiki`) or **shared coding/workflow rules** (`rules`).

Leave a repository **unclustered** if it only needs `rules/base.md` and Yard defaults, or override individual fields on the project itself.

---

## 3. Project (`projects[]`)

A **project** is a Git repository registered in `yard.yaml` via `llmyard attach` from its **main checkout** (linked Git worktrees are refused during `attach` so each repo is anchored once, while `resolve` and `resume` work automatically from any worktree).

A project can optionally belong to one `cluster` and/or set its own `rules`, `wiki`, and `email`.

---

## 4. Rules (`<yard>/rules/<name>.md`)

Each rule name maps to `<yard>/rules/<name>.md`. For any attached project, `llmyard` merges rules as:

```text
rule_files = dedupe([base.md] + cluster.rules + project.rules)
```

- `base.md` is always included first; duplicates are removed while preserving order.
- **Precedence (highest to lowest):**
  `current user instruction > repo instructions (CLAUDE.md / AGENTS.md) > project rules > cluster rules > base.md`

**Always-on vs task-triggered rules:** attach every rule a repo may need in `rules:` so `rule_files` and `## Must` guarantee discovery. Keep always-on rules to 1–3 `## Must` lines that apply on every task; give task-triggered rules (such as `review` and `release`) a single trigger line (`When <task>: read this file in full first; …`) so they add minimal overhead until their task begins.

### The `## Must` section

Each rule file can define a `## Must` section (`^##\s+Must\s*$`, case-insensitive) directly after its H1 title, ending at the next heading or EOF:

- Author 1–3 `- ` bullets per file, each `<= 160` characters, in normative wording; use the body below for elaboration.
- Any `<project-id>` placeholder in a Must line is replaced with the resolved project id by `llmyard resume`.
- `llmyard resume` (both normal and `--brief`) always prints the `## Must` digest before `## Branch Handoff` and never drops it under output line caps. The digest shows at most 3 lines per file (see [CLI Reference](COMMANDS.md)), so keep always-on `## Must` lines to what must be obeyed on every task.

### Managing rules via CLI

On `llmyard cluster create/set <name>`, `llmyard attach <path>`, and `llmyard project set <id|path>`, use `--rule <name>` or `--rules <a,b,...>` to add rules (merged and deduped). Use `llmyard cluster rm <name>` or `llmyard project rm <id|path>` with `--rule <name>` / `--rules <a,b,...>` to remove specific rules, or bare `--rules` to clear all rules — see [CLI Reference](COMMANDS.md).

---

## 5. Wiki & Git Email (Closest-Wins Inheritance)

- **`wiki`**: path to a domain or project knowledge base (for example, an `llm-wiki` or Obsidian vault directory). Resolves `project → cluster → null` (Yard has no global `wiki`).
- **`email`**: repo-local Git author email (`git config --local user.email`) expected for commits in that repository. Resolves `project → cluster → yard → null`.

Use `llmyard project rm <id|path> --wiki` to fall back to the cluster's `wiki` (or `null` if none), and `llmyard project rm <id|path> --email` to fall back to the cluster or Yard default.

### Multi-project, multi-cluster & multi-wiki layout

```text
~/.llmyard/ (yard.yaml: email = me@example.com, rules/base.md)
├── clusters:
│   ├── studio (rules: [git-workflow, verification], wiki: ~/wikis/studio)
│   │   ├── app-a  ──▶ rules: [base, git-workflow, verification], wiki: ~/wikis/studio
│   │   └── app-b  (wiki: ~/wikis/app-b)
│   │              ──▶ rules: [base, git-workflow, verification], wiki: ~/wikis/app-b
│   └── robotics (rules: [evidence], wiki: ~/wikis/robotics, email: lab@example.com)
│       └── rover  ──▶ rules: [base, evidence], wiki: ~/wikis/robotics, email: lab@example.com
└── unclustered-tool
               ──▶ rules: [base], wiki: null, email: me@example.com
```

```bash
# 1. Define clusters with separate rules, wikis, and optional email
llmyard cluster create studio --rules git-workflow,verification --wiki ~/wikis/studio
llmyard cluster create robotics --rule evidence --wiki ~/wikis/robotics --email lab@example.com

# 2. Attach projects to clusters (and override wiki on one project)
llmyard attach ~/code/app-a --cluster studio
llmyard attach ~/code/app-b --cluster studio --wiki ~/wikis/app-b
llmyard attach ~/code/rover --cluster robotics

# 3. Inspect resolved rules, state_dir, wiki, and email
llmyard resolve --path ~/code/app-b
```

---

## 6. External State & Managed Block

- **Three-tier external state:** Even when multiple projects share a cluster and a wiki, **project and branch state are always isolated per project**:
  - `<yard>/OWNER.md` *(Yard-wide, `<=60` lines)* — cross-project preferences.
  - `<yard>/state/<project-id>/CONTEXT.md` *(project-wide, `<=150` lines)* — durable repository facts.
  - `<yard>/state/<project-id>/branches/<branch-key>.md` *(per-branch, `<=120` lines)* — active branch handoff, isolated per branch/worktree.
- **Managed Block (`<!-- llmyard:start/end -->`):** `llmyard attach` inserts a small, path-free pointer block into the repo's `CLAUDE.md` and `AGENTS.md` directing agents to run `llmyard resume --path .` (at session start, after compaction, and after creating/switching a branch or worktree), obey its `## Must` lines, and read full `rule_files` before tasks they govern. Because it uses no hardcoded machine paths, committing it to the default branch makes every future branch and Git worktree work automatically across Claude Code, Codex, and Antigravity.

---

## Related Docs

- [CLI Reference](COMMANDS.md) — Complete list of commands, flags, and exit codes.
- [User Guide](GUIDE.md) — Daily workflows, crash recovery, worktrees, and cleanup.
- [Architecture](ARCHITECTURE.md) — Yard layout, `yard.yaml` schema, and design invariants.
