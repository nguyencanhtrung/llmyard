import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { GitWorktreeEntry } from "./types.js";

export interface GitRepoInfo {
  toplevel: string;
  gitDir: string;
  commonDir: string;
  isLinkedWorktree: boolean;
  mainCheckout: string;
  branch: string | null;
  headSha: string | null;
}

export interface RawGitWorktreeState {
  statusLines: string[];
  diffStatStaged: string | null;
  diffStatUnstaged: string | null;
  diffHunks: string | null;
  recentLog: string[];
  stashCount: number;
  inProgressOps: string[];
  indexLock: boolean;
  worktrees: GitWorktreeEntry[];
}

const STRIPPED_GIT_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_CEILING_DIRECTORIES",
];

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of STRIPPED_GIT_ENV) {
    delete env[key];
  }
  return env;
}

function resolveGitPath(baseDir: string, gitOut: string): string {
  const abs = resolve(baseDir, gitOut);
  return existsSync(abs) ? realpathSync(abs) : abs;
}

function runGitOptional(dir: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd: dir,
      env: cleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/** Inspect Git repository and worktree identity for a directory. */
export function inspectGitRepo(dir: string): GitRepoInfo | null {
  if (!existsSync(dir)) return null;
  try {
    const out = execFileSync(
      "git",
      ["rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir"],
      { cwd: dir, env: cleanGitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const lines = out.trimEnd().split(/\r?\n/);
    if (lines.length < 3) return null;
    const toplevel = resolveGitPath(dir, lines[0]!);
    const gitDir = resolveGitPath(dir, lines[1]!);
    const commonDir = resolveGitPath(dir, lines[2]!);
    const isLinkedWorktree = gitDir !== commonDir;
    const mainCheckout = dirname(commonDir);
    const branchOut = runGitOptional(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const branch = branchOut && branchOut.trim().length > 0 ? branchOut.trim() : null;
    const shaOut = runGitOptional(dir, ["rev-parse", "--verify", "--short", "HEAD"]);
    const headSha = shaOut && shaOut.trim().length > 0 ? shaOut.trim() : null;
    return { toplevel, gitDir, commonDir, isLinkedWorktree, mainCheckout, branch, headSha };
  } catch {
    return null;
  }
}

/** Derive a collision-free filename key for a branch or detached worktree. */
export function branchKeyFor(branch: string | null, toplevel: string): string {
  if (branch === null) {
    const canonical = existsSync(toplevel) ? realpathSync(toplevel) : resolve(toplevel);
    const rawBase = basename(canonical).replace(/[^a-zA-Z0-9._-]/g, "_") || "worktree";
    const base = rawBase.length > 120 ? rawBase.slice(0, 120) : rawBase;
    const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 8);
    return `detached-${base}-${hash}`;
  }
  const withSlashes = branch.replace(/\//g, "__");
  const sanitized = withSlashes.replace(/[^a-zA-Z0-9._-]/g, "_") || "branch";
  const anySanitized = /[^a-zA-Z0-9._/-]/.test(branch) || withSlashes.length === 0;
  const looksHashed = /-[0-9a-f]{8}$/.test(sanitized);
  const needsHash =
    branch.includes("__") ||
    withSlashes.includes("___") ||
    anySanitized ||
    branch.startsWith(".") ||
    sanitized.startsWith("detached-") ||
    looksHashed ||
    sanitized.length > 180;
  if (!needsHash) {
    return sanitized;
  }
  const hash = createHash("sha256").update(branch).digest("hex").slice(0, 8);
  const prefix = sanitized.length + 9 > 180 ? sanitized.slice(0, 120) : sanitized;
  return `${prefix}-${hash}`;
}

function parseWorktreeList(raw: string | null): GitWorktreeEntry[] {
  if (!raw) return [];
  const entries: GitWorktreeEntry[] = [];
  const stanzas = raw.trim().split(/\r?\n\r?\n+/);
  for (const stanza of stanzas) {
    if (!stanza.trim()) continue;
    let path = "";
    let branch: string | null = null;
    let head: string | null = null;
    for (const line of stanza.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        path = line.slice("worktree ".length);
      } else if (line.startsWith("HEAD ")) {
        head = line.slice("HEAD ".length).trim() || null;
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length).trim();
        branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      } else if (line === "detached") {
        branch = null;
      }
    }
    if (path) {
      entries.push({ path: resolveGitPath(path, "."), branch, head });
    }
  }
  return entries;
}

const IN_PROGRESS_MARKERS = [
  "rebase-merge",
  "rebase-apply",
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "BISECT_LOG",
] as const;

const MAX_DIFF_HUNK_CHARS = 8000;
const MAX_DIFF_HUNK_LINES = 160;

/** Inspect read-only Git worktree state (status, diffs, log, stashes, locks, worktrees). */
export function inspectGitWorktreeState(
  dir: string,
  gitDir: string,
  includeDiff: boolean,
): RawGitWorktreeState {
  const statusOut = runGitOptional(dir, [
    "--no-optional-locks",
    "status",
    "--porcelain=v2",
    "--branch",
  ]);
  const statusLines = statusOut
    ? statusOut.trimEnd().split(/\r?\n/).filter((l) => l.length > 0)
    : [];

  const hasHead = runGitOptional(dir, ["rev-parse", "--verify", "HEAD"]) !== null;
  const emptyTree = hasHead ? null : runGitOptional(dir, ["hash-object", "-t", "tree", "/dev/null"])?.trim() ?? null;
  const diffBase = hasHead ? "HEAD" : emptyTree;

  const stagedOut = diffBase
    ? runGitOptional(dir, ["diff-index", "--cached", "--stat", diffBase])
    : null;
  const diffStatStaged = stagedOut && stagedOut.trim().length > 0 ? stagedOut.trimEnd() : null;

  const unstagedOut = runGitOptional(dir, ["diff-files", "--stat"]);
  const diffStatUnstaged =
    unstagedOut && unstagedOut.trim().length > 0 ? unstagedOut.trimEnd() : null;

  let diffHunks: string | null = null;
  if (includeDiff) {
    const stagedPatch = diffBase
      ? runGitOptional(dir, ["diff-index", "--cached", "-p", diffBase]) ?? ""
      : "";
    const unstagedPatch = runGitOptional(dir, ["diff-files", "-p"]) ?? "";
    const rawDiff = [stagedPatch, unstagedPatch]
      .filter((part) => part.trim().length > 0)
      .join("\n");
    if (rawDiff.length > 0) {
      const lines = rawDiff.trimEnd().split(/\r?\n/);
      let truncated = false;
      let sliced = lines;
      if (sliced.length > MAX_DIFF_HUNK_LINES) {
        sliced = sliced.slice(0, MAX_DIFF_HUNK_LINES);
        truncated = true;
      }
      let joined = sliced.join("\n");
      if (joined.length > MAX_DIFF_HUNK_CHARS) {
        joined = joined.slice(0, MAX_DIFF_HUNK_CHARS);
        truncated = true;
      }
      diffHunks = truncated ? `${joined}\n... (diff truncated)` : joined;
    }
  }

  const logOut = runGitOptional(dir, ["log", "-5", "--oneline"]);
  const recentLog = logOut
    ? logOut.trimEnd().split(/\r?\n/).filter((l) => l.length > 0)
    : [];

  const stashOut = runGitOptional(dir, ["stash", "list"]);
  const stashCount = stashOut
    ? stashOut.trimEnd().split(/\r?\n/).filter((l) => l.length > 0).length
    : 0;

  const inProgressOps: string[] = [];
  for (const marker of IN_PROGRESS_MARKERS) {
    if (existsSync(join(gitDir, marker))) {
      inProgressOps.push(marker);
    }
  }

  const indexLock = existsSync(join(gitDir, "index.lock"));
  const worktrees = listWorktrees(dir) ?? [];

  return {
    statusLines,
    diffStatStaged,
    diffStatUnstaged,
    diffHunks,
    recentLog,
    stashCount,
    inProgressOps,
    indexLock,
    worktrees,
  };
}

/** List worktrees in a Git repository (null on Git/OS error). */
export function listWorktrees(repoDir: string): GitWorktreeEntry[] | null {
  const out = runGitOptional(repoDir, ["worktree", "list", "--porcelain"]);
  if (out === null) return null;
  return parseWorktreeList(out);
}

/**
 * List existing linked Git worktrees for a project's main checkout
 * (excludes main checkout, deleted/prunable paths, and bare entries).
 */
export function linkedWorktrees(projectAbs: string): GitWorktreeEntry[] {
  const all = listWorktrees(projectAbs) ?? [];
  const real = (p: string): string => {
    try {
      return existsSync(p) ? realpathSync(p) : resolve(p);
    } catch {
      return resolve(p);
    }
  };
  const mainReal = real(projectAbs);
  return all.filter(
    (wt) => real(wt.path) !== mainReal && existsSync(wt.path) && existsSync(join(wt.path, ".git")),
  );
}

/**
 * Check which repo-relative paths are ignored by Git in `dir` (via `git check-ignore`).
 * Returns a Set of ignored paths (exit 0 or empty for exit 1), or `null` on Git/OS error.
 */
export function listIgnored(dir: string, rels: string[]): Set<string> | null {
  if (rels.length === 0) return new Set();
  const res = spawnSync("git", ["-c", "core.quotepath=off", "check-ignore", "--", ...rels], {
    cwd: dir,
    env: cleanGitEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (res.error) return null;
  if (res.status === 0) {
    const out = res.stdout ?? "";
    return new Set(out.split(/\r?\n/).filter((p) => p.length > 0));
  }
  if (res.status === 1) {
    return new Set();
  }
  return null;
}

/** List local branch names in a Git repository (null on Git/OS error). */
export function listLocalBranches(repoDir: string): string[] | null {
  const out = runGitOptional(repoDir, ["for-each-ref", "--format=%(refname:short)", "refs/heads/"]);
  if (out === null) return null;
  if (!out) return [];
  return out.trimEnd().split(/\r?\n/).filter((l) => l.length > 0);
}

export interface RevListCounts {
  behind: number;
  ahead: number;
}

/** Count commits behind and ahead between fromSha and HEAD (null if unavailable or invalid). */
export function revListLeftRight(repoDir: string, fromSha: string): RevListCounts | null {
  if (!/^[0-9a-fA-F]{4,64}$/.test(fromSha)) return null;
  const out = runGitOptional(repoDir, ["rev-list", "--left-right", "--count", `${fromSha}...HEAD`]);
  if (out === null) return null;
  const match = out.trim().match(/^(\d+)\s+(\d+)$/);
  if (!match) return null;
  return {
    behind: Number.parseInt(match[1]!, 10),
    ahead: Number.parseInt(match[2]!, 10),
  };
}

/** Read a committed file from HEAD without touching the working tree (null if unborn or missing). */
export function readCommittedFile(repoDir: string, relPath: string): string | null {
  return runGitOptional(repoDir, ["show", `HEAD:${relPath}`]);
}

/** Read repo-local git config user.email (not global fallback). */
export function getLocalGitEmail(repoDir: string): string | null {
  try {
    const out = execFileSync("git", ["config", "--local", "--get", "user.email"], {
      cwd: repoDir,
      env: cleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const email = out.trim();
    return email.length > 0 ? email : null;
  } catch {
    return null;
  }
}

/** Set repo-local git config user.email. */
export function setLocalGitEmail(repoDir: string, email: string): void {
  execFileSync("git", ["config", "--local", "user.email", email], {
    cwd: repoDir,
    env: cleanGitEnv(),
    stdio: ["ignore", "ignore", "pipe"],
  });
}

/** Detect the repository's default branch (origin/HEAD, else local main/master). */
export function detectDefaultBranch(dir: string): string | null {
  const sym = runGitOptional(dir, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (sym) {
    const trimmed = sym.trim();
    const prefix = "refs/remotes/origin/";
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length);
    }
  }
  for (const candidate of ["main", "master"]) {
    if (runGitOptional(dir, ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`]) !== null) {
      return candidate;
    }
  }
  return null;
}

/** Extract repo-relative file paths from `git status --porcelain=v2 --branch` lines. */
function extractStatusPaths(statusLines: string[]): string[] {
  const paths: string[] = [];
  for (const line of statusLines) {
    if (line.startsWith("#")) continue;
    if (line.startsWith("? ") || line.startsWith("! ")) {
      const p = line.slice(2).trim();
      if (p) paths.push(p);
      continue;
    }
    if (line.startsWith("1 ")) {
      const parts = line.split(" ");
      if (parts.length >= 9) {
        paths.push(parts.slice(8).join(" "));
      }
      continue;
    }
    if (line.startsWith("2 ")) {
      const tabIdx = line.indexOf("\t");
      const firstPart = (tabIdx >= 0 ? line.slice(0, tabIdx) : line).split(" ");
      if (firstPart.length >= 10) {
        paths.push(firstPart.slice(9).join(" "));
      }
      if (tabIdx >= 0) {
        const orig = line.slice(tabIdx + 1).trim();
        if (orig) paths.push(orig);
      }
      continue;
    }
    if (line.startsWith("u ")) {
      const parts = line.split(" ");
      if (parts.length >= 11) {
        paths.push(parts.slice(10).join(" "));
      }
    }
  }
  return paths;
}

/**
 * List changed repo-relative files for T1 glob matching:
 * status paths + (when not on default branch) `merge-base(default, HEAD)..HEAD`.
 */
export function listChangedFilesForBranch(
  dir: string,
  currentBranch: string | null,
  statusLines: string[],
): string[] {
  const changed = new Set<string>(extractStatusPaths(statusLines));
  const defaultBranch = detectDefaultBranch(dir);
  if (defaultBranch && currentBranch && currentBranch !== defaultBranch) {
    const mergeBase =
      runGitOptional(dir, ["merge-base", defaultBranch, "HEAD"])?.trim() ??
      runGitOptional(dir, ["merge-base", `origin/${defaultBranch}`, "HEAD"])?.trim();
    if (mergeBase) {
      const diffOut = runGitOptional(dir, ["diff", "--name-only", `${mergeBase}..HEAD`]);
      if (diffOut) {
        for (const line of diffOut.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed) changed.add(trimmed);
        }
      }
    }
  }
  return [...changed];
}

/** List local branches and which of them are merged into HEAD. */
export function listLocalBranchMergeState(dir: string): {
  all: Set<string>;
  mergedIntoHead: Set<string>;
} {
  const all = new Set<string>(listLocalBranches(dir) ?? []);
  const mergedIntoHead = new Set<string>();
  const mergedOut = runGitOptional(dir, ["branch", "--merged", "HEAD", "--format=%(refname:short)"]);
  if (mergedOut) {
    for (const line of mergedOut.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) mergedIntoHead.add(trimmed);
    }
  }
  return { all, mergedIntoHead };
}
