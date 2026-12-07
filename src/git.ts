import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface GitRepoInfo {
  toplevel: string;
  gitDir: string;
  commonDir: string;
  isLinkedWorktree: boolean;
  mainCheckout: string;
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
    return { toplevel, gitDir, commonDir, isLinkedWorktree, mainCheckout };
  } catch {
    return null;
  }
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
