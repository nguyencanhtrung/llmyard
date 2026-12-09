# Code & Test Review Standards (Review-Only)

## Must
- Applies only when a code or test review is explicitly requested; ignore this file during implementation.

Read this file during code and test review, not during implementation. Project-specific standards take precedence.

## External Effects & Test Doubles
- Trace every field claiming an external effect (`deleted`, `persisted`, `revoked`, `verified`) to code that actually observed that effect.
- Keep test doubles consistent with real dependency behavior verified by a contract test or primary source; a double alone proves nothing about the real dependency.

## Test Quality
- Reject **tautological tests** (assertions that restate setup, compare a value with itself, or recompute expected output via the same production logic).
- Reject **structure-sensitive tests** that pin private helpers, call order, or source text without an explicit public, serialization, or architecture contract; request behavior-focused assertions instead.

## Findings & Verdicts
- Passing automated scans do not replace code review.
- Classify each finding as **required** (cite a reachable trigger in the diff and the required fix) or **optional**; withhold approval while any required finding remains unresolved.
- Report verification limits separately from confirmed defects; make no unassigned edits during a review-only task.
