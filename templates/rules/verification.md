# Verification Standards

## Must
- In a Git worktree, confirm imported, built, or served code resolves inside that worktree before trusting check results.
- Verify UI or interaction changes in a rendered browser; report unavailable browser or environment checks as blocked/unverified, never as passes.
- Measure candidate numbers directly with a named command; reuse prior results only for unchanged inputs.

## Execution & Isolation
- Use disposable data and isolated processes for automated checks; preserve personal databases and unrelated services.
- Report environment hangs or prerequisite failures (missing binary, permissions, sockets, network) as **blocked checks**, not regressions or passes.

## UI & Numerical Claims
- Unit tests and DOM stubs are not rendered proof; check relevant viewports, themes, keyboard focus, and error states when browser access is available.
- Distinguish measured candidate values (timings, sizes, counts, coverage) from estimates.
