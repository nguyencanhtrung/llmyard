# Release Workflow (Task-Triggered)

## Must
- When releasing: read this file in full first; tag, push, publish, or create a host release only with explicit authorization for that exact version.

Default procedure for every repository. Repo release docs (`RELEASING.md`, `CONTRIBUTING.md`, release scripts, CI release jobs) override the steps they cover; without them, this file is the whole procedure.

## 1. Plan (read-only)
- Host: `git remote get-url origin` → GitHub uses `gh`, GitLab uses `glab`; any other host gets a Git tag only.
- Channel: the repo's CI release job if one exists, else its manifest (`package.json`, `pyproject.toml`, `Cargo.toml`, container build, built binaries); none means tag-only.
- Version: the user's version, else the next SemVer from changes since `git describe --tags --abbrev=0` (or the manifest version / `0.1.0` if no tags exist); `<tag>` follows existing tags (default `v<version>`).
- Present version, `<tag>`, channel, publisher (CI on tag or manual), and draft notes; wait for one authorization covering commit, PR/MR if required, tag, push, and publish.

## 2. Prepare
- Start from the default branch, clean and in sync with its remote; run the repo's full checks; any failure stops the release.
- Bump only the project's own version fields (prefer package tools like `npm version --no-git-tag-version`, or verify matches from `git grep -nF '<old-version>'`); update `CHANGELOG.md` only if it exists.
- Commit only the release changes (`chore: release <tag>` unless repo history uses another form); if the default branch requires a PR/MR, merge first and tag the merged commit on the default branch.

## 3. Publish
- Tag the release commit (`git tag -a <tag> -m <tag>`), push the commit, then the tag; base.md commit and push gates apply.
- CI publisher: watch the tag pipeline to success (`gh run watch <run-id> --exit-status` / `glab ci status --live -b <tag>`); never also publish manually; if a pipeline fails from a transient error, rerun failed jobs first (`gh run rerun <run-id> --failed`) before fixing forward.
- Manual publisher: publish from the clean tagged tree with the channel tool, dry run first when supported (`npm publish --dry-run`, `uv publish --dry-run`, `cargo publish --dry-run`).
- GitHub/GitLab: unless a CI release job already creates it, create the release from the pushed tag with user-facing notes since the previous tag, written to a file outside the checkout (`gh release create <tag> --verify-tag -F <file>` / `glab release create <tag> -F <file>`); attach built binaries.

## 4. Verify
- Confirm the host release exists for `<tag>` (`gh release view <tag>` / `glab release view <tag>`) unless the channel is tag-only.
- Confirm the exact version is live: `npm view <pkg>@<version> version`, `pip index versions <pkg>`, `cargo info <crate>@<version>`, `docker manifest inspect <image>:<tag>`, the release asset download, or `git ls-remote --tags origin <tag>` for tag-only.
- Record version, tag, commit, and verification results in `handoff`.

## Never
- Never move, delete, or re-push a pushed tag or a published version; fix forward with a new patch release.
- Never pass tokens on the command line or write them to files; use existing `gh`/`glab`/registry/CI authentication.
