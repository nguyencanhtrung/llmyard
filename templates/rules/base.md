# Base Rules

## Must
- Never commit, push, merge, rebase, or publish without explicit user authorization; keep edits scoped to the request.
- Never put secrets, local paths (`/home/...`, `/tmp/...`), or internal agent/model/session details in commits, public text, or state files.
- Update `handoff` after plan agreement, each commit, each user correction, and before risky steps; keep project facts out of provider memory.

## Scope & Precedence
- Establish target project, requested outcome, and acceptance criteria before editing.
- Precedence: current user instruction > repository instructions > project rules > cluster rules > base rules.
- Report unrelated issues instead of refactoring them outside the request.

## State & Documents
- Two-file state contract:
  1. `state_dir/CONTEXT.md` (<=150 lines): durable, declarative project snapshot shared across branches. Rewrite in place at stopping points instead of appending changelogs.
  2. `handoff` (`state_dir/branches/<branch-key>.md`, <=120 lines): active branch/worktree baton; may start with an `issue:` line and `## AC` checklist (checked only with observed evidence), and ends with a `head: <short-sha>` footer.
- Write `handoff` updates in place with `task`, `plan`, `done`, `next`, `tried/failed`, and `open` sections; state each durable fact once on its owning page and link elsewhere.

## Git, Security & Public Hygiene
- Commit messages: keep the subject line <=72 characters; never add `Co-Authored-By:` trailers or AI attribution.
- Public text (PR/MR/issue descriptions, comments, docs, release notes): keep all details machine- and harness-independent.
- Before committing: verify `git config --local user.email` matches the resolved `email` (when set; on mismatch, stop and report instead of committing), and run `gitleaks git --pre-commit --staged --redact` (exit 0 required).
- Before pushing: run `gitleaks git --redact --log-opts="<remote>/<base>..HEAD"` (when no upstream exists, use the default branch as base; exit 0 required; delete-only push excepted).
- Missing scanner, scan errors, or any finding blocks that commit/push. Never bypass with `--no-verify` or disabled hooks, and never add or widen allowlists (`.gitleaks.toml`, `.gitleaksignore`, `gitleaks:allow`) without user approval; never print secret values.

## Companion Tools
- Use `llmyard resume --path .` for project/branch state & crash recovery and `llmtop sessions --cwd . --limit 1 --tail --json` for session/transcript lookup when installed.
