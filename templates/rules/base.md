# Base Rules

## Scope & Precedence
- Establish target project, requested outcome, and acceptance criteria before editing.
- Precedence: current user instruction > repository instructions > cluster rules > Yard rules.
- Keep edits scoped to the request; report unrelated issues without refactoring them.

## State & Documents
- Read `state_dir/CONTEXT.md` (if present) before substantive work; rewrite it in place (<=150 lines, declarative current state) at stopping points instead of appending changelogs.
- State each durable fact once on its owning page and link elsewhere.

## Git & Mandatory Secret Scan
- Do not commit, push, merge, rebase, or publish without explicit user authorization.
- Before committing: verify `git config --local user.email` matches the resolved `email` (when set), and scan the exact staged snapshot with `gitleaks` (full redaction, 0 findings).
- Before pushing: scan all outgoing commits reachable from pushed refs with `gitleaks` (full redaction, 0 findings).
- Missing scanner, scan errors, or any finding blocks commit/push. Never bypass with `--no-verify`, allowlists, or disabled hooks; never print secret values.
- Prefer automating `gitleaks` via repo Git hooks (pre-commit / pre-push) or CI when authorized; describe hooks as active only after verifying they are installed.

## Companion Tools
- Use `llmyard resolve --path .` for project routing, `llmtop` (`--json`) for session/transcript lookup, and Worktrunk (`wt`) for Git worktrees when installed.
