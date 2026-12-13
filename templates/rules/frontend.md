# Frontend Interaction Design

## Must
- For state, async or module-boundary changes: name each state's owner and lifetime; model only states and transitions the UI renders consistently.
- Define behavior for concurrent, cancelled, stale (out-of-order) and failed requests; verify one realistic failure or late response.

## Structure
- Keep state transitions separate from effects (rendering, I/O, domain decisions) so each is testable.
- Pick boundaries from the actual problem; core/runner/view is an example, not a mandate for reducers or stores.
