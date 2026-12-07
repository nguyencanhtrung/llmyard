# Verification Evidence Stays Outside Git

- Store generated verification artifacts (screenshots, recordings, browser traces, test reports, raw logs, coverage output, rehearsal state, DB copies) outside the checkout, e.g. `/tmp/<project>/<task>/<run>/`.
- In committed files, commits, PRs, and issues, record only machine-independent summaries: candidate commit, command, pass/fail result, and a CI/artifact URL when shared. **Never write machine-specific absolute paths to local artifacts** (e.g. `/tmp/...`, `/home/<user>/...`) into committed files or remote PR/issue descriptions.
- Share local artifact paths only in the live reply to the user or in local Yard state (`state_dir`) when immediate inspection is needed.
- If a tool requires an in-repo output directory, add a narrowly scoped `.gitignore` entry for that directory before running it (do not ignore all `.png`/`.json`/`.sh` files).
- Before committing, inspect `git diff --cached --name-status` and unstage any generated evidence while preserving local files. Never use `git add -f` or Git LFS for disposable evidence.
- Product assets, intentional test fixtures, visual regression baselines, and maintained test scripts belong in Git when required by the product or reproducible tests.
