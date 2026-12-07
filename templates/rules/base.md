# Base Rules

## Scope & Precedence
- Establish target project, requested outcome, and acceptance criteria before editing.
- Precedence: current user instruction > repository instructions > project rules > cluster rules > base rules.
- Keep edits scoped to the request; report unrelated issues without refactoring them.

## State & Documents
- Two-file state contract:
  1. `state_dir/CONTEXT.md` (<=150 lines): durable, declarative project snapshot shared across branches. Rewrite in place at stopping points instead of appending changelogs.
  2. `handoff` (`state_dir/branches/<branch-key>.md`, <=120 lines): active branch/worktree baton ending with a `head: <short-sha>` footer.
- Checkpoint triggers: update `handoff` after the plan is agreed, after each commit, **immediately after each user correction**, and before risky or long steps.
- Never store secrets, credentials, or machine-specific absolute paths in state files.
- Never store project facts in provider-native memory (`~/.claude/.../MEMORY.md`, etc.); keep project state in `state_dir`.
- State each durable fact once on its owning page and link elsewhere.

## Git, Security & Public Hygiene
- Do not commit, push, merge, rebase, or publish without explicit user authorization.
- Commit messages: keep the subject line <=72 characters; never add `Co-Authored-By:` trailers or AI attribution.
- Public text (commits, PR/MR/issue descriptions, comments, docs, release notes): never include machine-specific local paths (`/tmp/...`, `/home/<user>/...`) or internal agent, harness, provider, model, pane, or session details.
- Before committing: verify `git config --local user.email` matches the resolved `email` (when set; on mismatch, stop and report instead of committing), and run `gitleaks git --pre-commit --staged --redact` (exit 0 required).
- Before pushing: run `gitleaks git --redact --log-opts="<remote>/<base>..HEAD"` (when no upstream exists, use the default branch as base; exit 0 required).
- Missing scanner, scan errors, or any finding blocks commit/push. Never bypass with `--no-verify` or disabled hooks, and never add or widen allowlists (`.gitleaks.toml`, `.gitleaksignore`, `gitleaks:allow`) without user approval; never print secret values.

## Companion Tools
- Use `llmyard resume --path .` for project/branch state & crash recovery and `llmtop sessions --cwd . --limit 1 --tail --json` for session/transcript lookup when installed.
