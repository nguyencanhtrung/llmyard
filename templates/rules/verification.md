# Verification Standards

## Execution & Isolation
- Run the repository's documented checks proportionate to the change; reuse prior results only for unchanged inputs.
- In a Git worktree, confirm that imported, built, or served code resolves inside that worktree before trusting results.
- Use disposable data and isolated processes for automated checks; preserve personal databases and unrelated services.
- When a check hangs or fails due to environment prerequisites (missing binary, permissions, sockets, network), report it separately as a **blocked check**, not a code regression or pass.

## UI & Numerical Claims
- For visual or interaction changes, verify the affected flow in a rendered browser (relevant viewport, theme, keyboard focus, error states). Unit tests and DOM stubs are not rendered proof; report rendered checks as unverified when browser access is unavailable.
- For any numerical claim in docs, reports, or handoffs, measure it directly on the candidate and name the source command; distinguish measured values from estimates.
