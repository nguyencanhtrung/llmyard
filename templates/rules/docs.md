# README Stays Short; Details Live in docs/

## Must
- Writing or asked to restructure a README: read this file first; README = value, key features, shortest quickstart, links; detail goes in `docs/`.
- Key new feature or limit: one README bullet; smaller ones, options, flags, edge cases: `docs/`, per this file. Keep README translations and links in step.

## Handling & Exceptions
- Detail means: configuration keys and defaults, flags and exit codes, file formats, edge cases, security guarantees and known limits, troubleshooting, internal mechanics. A key guarantee or limit (e.g. local-only binding) keeps a one-line README summary.
- README may also keep short standard parts: requirements, license, contributing, badges, screenshots.
- A small README fix (typo, one line) stays small; report a bloated README instead of rewriting it unasked.
- Write README and guides as current state: no changelog lines, issue/PR numbers, dates or "verified on <version>" notes. ADRs, changelogs and release notes are historical by design and exempt.
- Add a `docs/` page only when there is detail to hold; follow the repo's existing docs layout (one topic per file otherwise), linked from the README bullet it expands.
- Moving content updates every in-repo link to it (README, `docs/`, `CLAUDE.md`/`AGENTS.md`); report references outside the repo, such as llmyard rule files, to the owner.
- A repository's own documentation instructions take precedence over this rule.
