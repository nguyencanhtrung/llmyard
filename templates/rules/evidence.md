# Verification Evidence Stays Outside Git

## Must
- Keep generated verification artifacts (logs, screenshots, traces, reports, DB copies) on disk outside the checkout; never commit them.
- Inspect `git diff --cached --name-status` before committing and unstage generated evidence; commits/PRs/issues get summaries only, never artifact paths.

## Handling & Exceptions
- Store artifacts outside the checkout, e.g. `/tmp/<project>/<task>/<run>/` (the path is for local use only; never write it in commits, PRs, or issues).
- Record candidate commit, command, pass/fail result, and a shared CI/artifact URL in committed files, commits, PRs, and issues.
- Share local artifact paths only in the live reply to the user, never in committed files or `state_dir` state files.
- If a tool requires an in-repo output directory, add a narrowly scoped `.gitignore` entry for that directory before running it (do not ignore all `.png`/`.json`/`.sh` files).
- Unstage any generated evidence while preserving local files; never use `git add -f` or Git LFS for disposable evidence.
- Product assets, intentional test fixtures, visual regression baselines, and maintained test scripts belong in Git when required by the product or reproducible tests.
