# Multi-Agent Orchestration (Coder via agy-fleet / Reviewer via Claude Code)

## Must
- Orchestrating, cleaning a coder worktree or editing this rule: read this file in full first. Coder and reviewer never commit, push or write to GitHub.
- Coder only in a slot where `agy-fleet verify` exited 0; each round = `round` + `review`; no host Git mid-round, no host repo checks before `--final` PASS.
- `STOP:` (exit 3) from `round`/`review`, or 2 tool errors in a row: stop, ask the owner; each `--override-stop` round needs its own owner OK.

## Roles
- **Orchestrator:** the host session that runs the issue, whichever provider it uses; the coder and the reviewer are never the orchestrator, even if they load this rule. It only plans, writes briefs and the context file, runs `agy-fleet` and reads verdicts (report files without following links). Only it does Git writes (commits, pushes, PRs, issue comments — each within the owner's authorization) and writes `CONTEXT.md`, handoffs or other `llmyard` state.
- **Coder:** `agy` in an `agy-fleet` slot, model `gemini-helium-medium` (higher tier only with owner approval), unattended with `--dangerously-skip-permissions`, only inside a slot and only once this yard's owner has approved it (record it with `llmyard decide`). It runs repo checks itself and may install tools user-local (no sudo).
- **Reviewer:** a fresh Claude Code process (`claude -p`, default Opus 5.5, effort high) on the host: never `agy`, never inside a slot, never the orchestrator's own session. `agy-fleet review` only launches it and records the verdict. `[reviewer] argv` in `fleet.toml` changes only with owner approval and must keep `--permission-mode dontAsk --allowedTools "Read Grep Glob" --output-format json`, without `--no-session-persistence` (usage tools read the transcript).
- Scope disputes: the orchestrator decides; a finding for another issue becomes a comment there (owner authorization).
- Accounts: only the owner's own licensed accounts; no pooling around per-account limits; never copy or rotate tokens.

## A. Once per issue
1. Split first if the change exceeds ~3k lines or ~25 files.
2. Pick a slot from `agy-fleet status --json` that is `running`, `logged_in: true` and `target == "-"` (1 slot = 1 worktree = 1 issue). None free → ask the owner; never fall back to `agy` on the host.
3. If the slot home ever held Git, SSH or host credentials (not the `agy` login), ask the owner to reset it (`agy-fleet rm <slot> --purge` also deletes the slot's login; the owner runs `up` and `login` in a terminal), then A2 again. On an issue's first assignment the worktree must be clean with no commits ahead of the target (reviews diff from round 1); resuming paused work reuses the same worktree, `--issue` and `--reports` (`--fresh` if the slot changed). Then `agy-fleet assign <slot> <wt>`; if `status --json` already shows this worktree as a slot's target, keep that slot and go to A4. Pick another slot only when the slot itself is taken; fix a worktree error first.
4. `agy-fleet verify <slot> --worktree <wt>` must exit 0, else do not launch; fix the assignment or report to the owner. (`round` re-runs it every round.)
5. Write the reviewer context file (outside the checkout): issue and ACs, the Severity definition below, decisions source (ADR, else `CONTEXT.md`/handoff), evidence, deferred findings. Update it when decisions change.

## B. Each round
1. **Brief:** a host file outside the checkout naming the issue, the decisions source, out-of-scope items, the findings to fix (latest `verdict.md`, or `final-<n>/verdict.md` after a final FAIL, plus minors still open from earlier verdicts, tracked in the A5 context file), and the required report (design decisions, a failing-then-passing test per fixed blocker/major, pass/fail of repo checks). It forbids state-writing `llmyard` commands and handoff edits, holds no secrets and stays well under 128 KiB.
2. **R1:** `agy-fleet round …`. Check in this order:
   - `STOP:` on stdout (exit 3) → Must 3;
   - exit 0 → step 3;
   - exit 130 → interrupted, not a failed round;
   - `step=setup`, any `--mark-reviewed` failure, or an argument error → tool error, not a round; fix it;
   - any other `step=` → failed round: read `summary.json`, fix a host-side cause, re-run (it retries as `<id>-r<N>b`; add `--fresh` if no earlier round in `state.json` has a `conversation_id`).
   After a non-zero exit where the coder was launched (`summary.json` has an `idle_check` step) or `summary.json` is missing, before re-running or pausing, confirm `idle_check` passed (or `docker top` shows only `sleep infinity`); else restart the slot (`agy-fleet down <slot>` then `up <slot>`) or ask the owner.
3. **R2:** `agy-fleet review …` (it records the verdict and marks the round reviewed). 0 PASS → C (fix minors in another round first, or defer them to a tracked issue). 1 FAIL → next round with its findings. 2 tool error: "nothing to review" after a passed round means the coder changed nothing — count it as a failed round and tell the owner if it repeats.
4. Never run `round --mark-reviewed` without the owner's OK: it skips the review and the stop counting.

## Severity
- Blocker/major = wrong behavior, data loss, security, or a broken API/schema/migration contract, with a concrete repro or failing test (reviewer describes it; the orchestrator confirms by reading only, the coder runs any repro in the slot — tell the owner if a counted blocker/major does not hold). Everything else is minor. Before merge every minor is fixed or deferred to a tracked follow-up issue; a deferred minor counts as resolved for the merge stamp.

## C. Finish
1. `agy-fleet review … --final`. FAIL → back to B with its findings in the brief and context file; a second `--final` FAIL → ask the owner.
2. Only after it PASSes: rerun the repo checks on the host, then commit, push and open the PR within the owner's authorization; post the `Independent review: PASS …` line from `llmyard preflight merge` only if the committed tree equals the reviewed one (`git rev-parse HEAD^{tree}` = `prev_tree` in `<reports>/<id>/state.json`). A host check failure or any later change → back to B, then a new `--final`.
3. Merge or pause: close the agent sessions and any pane/tab used; `agy-fleet release <slot> --expect-worktree <wt>` must exit 0 (on `step=sync` resolve the collision or run `agy-fleet unassign <slot> --expect-worktree <wt>` until it exits 0) before removing anything; remove root-owned build output with a container; after a merge remove the worktree and branch per `git-workflow.md`; keep paused work, and get explicit owner approval before deleting any unmerged or dirty branch or worktree.

## Parallel issues
- One background round per slot; isolate or serialize host ports, databases and shared caches; keep reports and telemetry outside the checkout and outside `llmyard` state.

## Reference
- **R1:** `agy-fleet round <slot> --issue <id> --worktree <wt> --brief <file> --reports <dir> --timeout 3600 -- --model gemini-helium-medium --dangerously-skip-permissions` (`--fresh` for a new conversation when context exceeds ~60% or R1 asks for it).
- **R2:** `agy-fleet review --issue <id> --worktree <wt> --reports <dir> --context <file>` (add `--final` at C1). Exit 0 PASS, 1 FAIL, 2 tool error, 3 STOP, 130 interrupted.
- Requires `agy-fleet` (https://github.com/nguyencanhtrung/agy-fleet) on `PATH`. Report files, stop rules and `verify` guarantees/known limits: its `docs/orchestrated-rounds.md` and `docs/security.md`.

## Changing this rule
Owner approval after an independent review.
