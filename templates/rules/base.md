# Base Rules

## Scope & Precedence
- Establish target project, requested outcome, and acceptance criteria before editing.
- Precedence: current user instruction > repository instructions > project rules > cluster rules > base rules.
- Keep edits scoped to the request; report unrelated issues without refactoring them.

## State & Documents
- Read `state_dir/CONTEXT.md` (if present) before substantive work; rewrite it in place (<=150 lines, declarative current state) at stopping points instead of appending changelogs.
- State each durable fact once on its owning page and link elsewhere.

## Git, Security & Public Hygiene
- Do not commit, push, merge, rebase, or publish without explicit user authorization.
- Commit messages: keep the subject line <=72 characters; never add `Co-Authored-By:` trailers or AI attribution.
- Public text (commits, PR/MR/issue descriptions, comments, docs, release notes): never include machine-specific local paths (`/tmp/...`, `/home/<user>/...`) or internal agent, harness, provider, model, pane, or session details.
- Before committing: verify `git config --local user.email` matches the resolved `email` (when set; on mismatch, stop and report instead of committing), and run `gitleaks git --pre-commit --staged --redact` (exit 0 required).
- Before pushing: run `gitleaks git --redact --log-opts="<remote>/<base>..HEAD"` (when no upstream exists, use the default branch as base; exit 0 required).
- Missing scanner, scan errors, or any finding blocks commit/push. Never bypass with `--no-verify` or disabled hooks, and never add or widen allowlists (`.gitleaks.toml`, `.gitleaksignore`, `gitleaks:allow`) without user approval; never print secret values.

## Companion Tools
- Use `llmyard resolve --path .` for project routing and `llmtop --json` for session/transcript lookup when installed.
