import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CLI = resolve("dist/cli.js");

function makeTempRoot(prefix) {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

const FAKE_HOME = makeTempRoot("llmyard-wt-home-");
after(() => rmSync(FAKE_HOME, { recursive: true, force: true }));

function runCliRaw(args, env = {}, cwd = undefined) {
  let stdout = "";
  try {
    stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, HOME: FAKE_HOME, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const errStdout = err.stdout ? String(err.stdout) : "";
    const stderr = err.stderr ? String(err.stderr) : "";
    let json = null;
    try {
      json = JSON.parse(errStdout || stderr);
    } catch {
      // keep null
    }
    return { status: err.status ?? 1, stdout: errStdout, stderr, json };
  }
  let json = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    // non-JSON
  }
  return { status: 0, stdout, json };
}

function runCli(args, env = {}, cwd = undefined) {
  return runCliRaw(
    args[0] === "resume" || args.includes("--json") ? args : [...args, "--json"],
    env,
    cwd,
  );
}

function initGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" };
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, env: gitEnv, stdio: "ignore" });
  execFileSync("git", ["config", "--local", "user.name", "Test User"], {
    cwd: dir,
    env: gitEnv,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "--local", "user.email", "test@example.com"], {
    cwd: dir,
    env: gitEnv,
    stdio: "ignore",
  });
  writeFileSync(join(dir, "README.md"), "# Sample\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: dir, env: gitEnv, stdio: "ignore" });
  execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "init"], {
    cwd: dir,
    env: gitEnv,
    stdio: "ignore",
  });
  return gitEnv;
}

function makeFakeGitleaksPath(dir) {
  const binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, "gitleaks"), "#!/bin/sh\nwhile read -r l; do :; done\nexit 0\n", "utf8");
  chmodSync(join(binDir, "gitleaks"), 0o755);
  const sysGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  symlinkSync(sysGit, join(binDir, "git"));
  return binDir;
}

test("sync, doctor, resume, and detach handle ignored entrypoints in linked worktrees and skip prunable worktrees", () => {
  const root = makeTempRoot("llmyard-wt-ignore-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "repo");
    const wt1 = join(root, "wt-1");
    const wt2 = join(root, "wt-2");
    const binDir = makeFakeGitleaksPath(root);
    const env = { LLMYARD_HOME: yardDir, PATH: binDir };
    const gitEnv = initGitRepo(repoDir);

    assert.equal(runCli(["init"], env).status, 0);
    assert.equal(runCli(["attach", repoDir, "--id", "proj"], env).status, 0);

    // Before excluding: doctor reports managed_block_uncommitted with info/exclude option.
    const docBefore = runCli(["doctor"], env);
    const uncommBefore = docBefore.json.findings.find((f) => f.code === "managed_block_uncommitted");
    assert.ok(uncommBefore, "expected managed_block_uncommitted before exclude");
    assert.ok(uncommBefore.fix.includes("info/exclude"), "expected info/exclude hint");

    // Put AGENTS.md and CLAUDE.md in .git/info/exclude.
    writeFileSync(join(repoDir, ".git", "info", "exclude"), "AGENTS.md\nCLAUDE.md\n", "utf8");

    // Create two linked worktrees (neither has AGENTS.md / CLAUDE.md initially).
    execFileSync("git", ["worktree", "add", "-b", "feat/one", wt1, "main"], {
      cwd: repoDir,
      env: gitEnv,
      stdio: "ignore",
    });
    execFileSync("git", ["worktree", "add", "-b", "feat/two", wt2, "main"], {
      cwd: repoDir,
      env: gitEnv,
      stdio: "ignore",
    });

    // Delete wt2 directory manually to simulate a stale/prunable worktree.
    rmSync(wt2, { recursive: true, force: true });

    // Doctor suppresses managed_block_uncommitted in main, and warns managed_block_worktree_missing for wt1 (not prunable wt2).
    const docMissingWt = runCli(["doctor"], env);
    assert.ok(
      !docMissingWt.json.findings.some((f) => f.code === "managed_block_uncommitted"),
      "managed_block_uncommitted should be suppressed when untracked + ignored",
    );
    const wtMissing = docMissingWt.json.findings.find((f) => f.code === "managed_block_worktree_missing");
    assert.ok(wtMissing, "expected managed_block_worktree_missing");
    assert.ok(wtMissing.message.includes(wt1));
    assert.ok(!wtMissing.message.includes(wt2));

    // Resume in wt1 emits one-line warn: (read-only).
    const resumeWarn = runCli(["resume", "--path", wt1], env);
    assert.equal(resumeWarn.status, 0);
    assert.ok(resumeWarn.stdout.includes("- warn: ignored entrypoint block missing in this worktree"));
    assert.ok(!existsSync(join(wt1, "AGENTS.md")), "resume must stay read-only");

    // sync --dry-run previews worktree changes without writing, and does not recreate wt2.
    const drySync = runCli(["sync", "proj", "--dry-run"], env);
    assert.equal(drySync.status, 0);
    assert.equal(drySync.json.projects[0].worktrees.length, 1);
    assert.equal(drySync.json.projects[0].worktrees[0].status, "synced");
    assert.ok(!existsSync(join(wt1, "AGENTS.md")));
    assert.ok(!existsSync(wt2), "sync --dry-run must not recreate prunable worktree");

    // Real sync writes ignored entrypoints to wt1 and does not recreate wt2.
    const realSync = runCli(["sync", "proj"], env);
    assert.equal(realSync.status, 0);
    assert.ok(existsSync(join(wt1, "AGENTS.md")));
    assert.ok(existsSync(join(wt1, "CLAUDE.md")));
    assert.ok(!existsSync(wt2), "sync must not recreate prunable worktree");

    // Doctor is now clean of both warnings, and resume in wt1 has no warn:.
    const docClean = runCli(["doctor"], env);
    assert.ok(!docClean.json.findings.some((f) => f.code === "managed_block_uncommitted"));
    assert.ok(!docClean.json.findings.some((f) => f.code === "managed_block_worktree_missing"));
    const resumeClean = runCli(["resume", "--path", wt1], env);
    assert.ok(!resumeClean.stdout.includes("- warn: ignored entrypoint block missing"));

    // Detach removes blocks from main and wt1 ignored entrypoints.
    const det = runCli(["detach", "proj"], env);
    assert.equal(det.status, 0);
    assert.ok(det.json.worktrees_removed_blocks.some((w) => w.path === wt1));
    assert.ok(!existsSync(join(wt1, "AGENTS.md")));
    assert.ok(!existsSync(join(wt1, "CLAUDE.md")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tracked teammate AGENTS.md is never pushed to worktrees; outside symlinks are never written through", () => {
  const root = makeTempRoot("llmyard-wt-tracked-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "repo");
    const wt = join(root, "wt-tracked");
    const binDir = makeFakeGitleaksPath(root);
    const env = { LLMYARD_HOME: yardDir, PATH: binDir };
    const gitEnv = initGitRepo(repoDir);

    // Teammate already committed AGENTS.md without llmyard block.
    writeFileSync(join(repoDir, "AGENTS.md"), "# Team Agents\n", "utf8");
    execFileSync("git", ["add", "AGENTS.md"], { cwd: repoDir, env: gitEnv, stdio: "ignore" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "team agents"], {
      cwd: repoDir,
      env: gitEnv,
      stdio: "ignore",
    });

    // Exclude both entrypoints (AGENTS.md is tracked, so the exclude must not apply to it).
    writeFileSync(join(repoDir, ".git", "info", "exclude"), "AGENTS.md\nCLAUDE.md\n", "utf8");

    assert.equal(runCli(["init"], env).status, 0);
    assert.equal(runCli(["attach", repoDir, "--id", "proj"], env).status, 0);

    execFileSync("git", ["worktree", "add", "-b", "feat/team", wt, "main"], {
      cwd: repoDir,
      env: gitEnv,
      stdio: "ignore",
    });

    // Put an absolute symlink in wt pointing CLAUDE.md -> main/AGENTS.md (already has block after attach).
    symlinkSync(join(repoDir, "AGENTS.md"), join(wt, "CLAUDE.md"));

    const syncRes = runCli(["sync", "proj"], env);
    assert.equal(syncRes.status, 0);
    // Tracked AGENTS.md in wt must NOT be modified!
    assert.equal(readFileSync(join(wt, "AGENTS.md"), "utf8"), "# Team Agents\n");
    // Outside symlink CLAUDE.md -> main/AGENTS.md (which has block) reports "unchanged", never throws or writes.
    assert.equal(syncRes.json.projects[0].worktrees[0].entrypoints["CLAUDE.md"], "unchanged");

    // Doctor still reports managed_block_uncommitted for tracked AGENTS.md (not suppressed by info/exclude).
    const doc = runCli(["doctor"], env);
    const uncomm = doc.json.findings.find((f) => f.code === "managed_block_uncommitted");
    assert.ok(uncomm, "tracked AGENTS.md without block must keep managed_block_uncommitted");
    assert.ok(uncomm.message.includes("tracked entrypoint"));

    // Now test outside symlink pointing to an external file WITHOUT block -> skipped, never written.
    const outsideFile = join(root, "outside-agents.md");
    writeFileSync(outsideFile, "# External\n", "utf8");
    rmSync(join(wt, "CLAUDE.md"));
    symlinkSync(outsideFile, join(wt, "CLAUDE.md"));
    const syncSkipped = runCli(["sync", "proj"], env);
    assert.equal(syncSkipped.status, 0);
    assert.equal(syncSkipped.json.projects[0].worktrees[0].entrypoints["CLAUDE.md"], "skipped");
    assert.equal(readFileSync(outsideFile, "utf8"), "# External\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-ignore failure (exit 128) fails safe: no suppression in doctor and no worktree write in sync", () => {
  const root = makeTempRoot("llmyard-wt-err-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "repo");
    const wt = join(root, "wt-err");
    const binDir = makeFakeGitleaksPath(root);
    const gitEnv = initGitRepo(repoDir);

    const envRealGit = { LLMYARD_HOME: yardDir, PATH: binDir };
    assert.equal(runCli(["init"], envRealGit).status, 0);
    assert.equal(runCli(["attach", repoDir, "--id", "proj"], envRealGit).status, 0);
    writeFileSync(join(repoDir, ".git", "info", "exclude"), "AGENTS.md\nCLAUDE.md\n", "utf8");
    execFileSync("git", ["worktree", "add", "-b", "feat/err", wt, "main"], {
      cwd: repoDir,
      env: gitEnv,
      stdio: "ignore",
    });

    // Replace git wrapper on PATH so `git check-ignore` always exits 128.
    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const errBin = join(root, "err-bin");
    mkdirSync(errBin, { recursive: true });
    symlinkSync(join(binDir, "gitleaks"), join(errBin, "gitleaks"));
    writeFileSync(
      join(errBin, "git"),
      `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = "check-ignore" ]; then exit 128; fi\ndone\nexec "${realGit}" "$@"\n`,
      "utf8",
    );
    chmodSync(join(errBin, "git"), 0o755);

    const errEnv = { LLMYARD_HOME: yardDir, PATH: errBin };
    const doc = runCli(["doctor"], errEnv);
    assert.ok(
      doc.json.findings.some((f) => f.code === "managed_block_uncommitted"),
      "must not suppress managed_block_uncommitted when check-ignore fails",
    );

    const syncErr = runCli(["sync", "proj"], errEnv);
    assert.equal(syncErr.status, 1);
    assert.equal(syncErr.json.projects[0].worktrees[0].status, "error");
    assert.ok(!existsSync(join(wt, "AGENTS.md")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("untracked but NOT ignored worktree entrypoint is untouched; malformed worktree block never leaves detach half-done; one bad worktree does not stop others", () => {
  const root = makeTempRoot("llmyard-wt-safety-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "repo");
    const wtA = join(root, "wt-a");
    const wtB = join(root, "wt-b");
    const binDir = makeFakeGitleaksPath(root);
    const env = { LLMYARD_HOME: yardDir, PATH: binDir };
    const gitEnv = initGitRepo(repoDir);

    assert.equal(runCli(["init"], env).status, 0);
    assert.equal(runCli(["attach", repoDir, "--id", "proj"], env).status, 0);
    // Only exclude AGENTS.md/CLAUDE.md after attach so main already has blocks.
    writeFileSync(join(repoDir, ".git", "info", "exclude"), "AGENTS.md\nCLAUDE.md\n", "utf8");

    execFileSync("git", ["worktree", "add", "-b", "feat/a", wtA, "main"], { cwd: repoDir, env: gitEnv, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "-b", "feat/b", wtB, "main"], { cwd: repoDir, env: gitEnv, stdio: "ignore" });

    // wtA: malformed block in an ignored entrypoint (start marker without end).
    writeFileSync(join(wtA, "AGENTS.md"), "<!-- llmyard:start -->\nbroken\n", "utf8");

    // sync: wtA reports an error, wtB is still synced, main unaffected and result is not falsely 'error' for the project.
    const sync = runCli(["sync", "proj"], env);
    assert.equal(sync.status, 1);
    const proj = sync.json.projects[0];
    assert.notEqual(proj.status, "error", "worktree error must not mark the project as failed");
    const byPath = Object.fromEntries(proj.worktrees.map((w) => [w.path, w]));
    assert.equal(byPath[wtA].status, "error");
    assert.equal(byPath[wtB].status, "synced");
    assert.ok(existsSync(join(wtB, "AGENTS.md")));

    // detach: malformed worktree block must not abort halfway; main blocks are still removed and wtA is reported as skipped & untouched.
    const mainAgentsBefore = readFileSync(join(repoDir, "AGENTS.md"), "utf8");
    assert.ok(mainAgentsBefore.includes("llmyard:start"));
    const detDry = runCli(["detach", "proj", "--dry-run"], env);
    assert.equal(detDry.status, 0);
    assert.equal(readFileSync(join(repoDir, "AGENTS.md"), "utf8"), mainAgentsBefore);
    assert.ok(readFileSync(join(wtB, "AGENTS.md"), "utf8").includes("llmyard:start"), "dry-run must not touch worktrees");

    const det = runCli(["detach", "proj"], env);
    assert.equal(det.status, 0);
    assert.ok(det.json.worktrees_skipped.some((w) => w.path === wtA));
    assert.equal(readFileSync(join(wtA, "AGENTS.md"), "utf8"), "<!-- llmyard:start -->\nbroken\n");
    assert.ok(!existsSync(join(wtB, "AGENTS.md")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("untracked, non-ignored worktree AGENTS.md is never modified by sync", () => {
  const root = makeTempRoot("llmyard-wt-notignored-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "repo");
    const wt = join(root, "wt-x");
    const binDir = makeFakeGitleaksPath(root);
    const env = { LLMYARD_HOME: yardDir, PATH: binDir };
    const gitEnv = initGitRepo(repoDir);

    assert.equal(runCli(["init"], env).status, 0);
    assert.equal(runCli(["attach", repoDir, "--id", "proj"], env).status, 0);
    // No exclude rules: worktree AGENTS.md is untracked and NOT ignored.
    execFileSync("git", ["worktree", "add", "-b", "feat/x", wt, "main"], { cwd: repoDir, env: gitEnv, stdio: "ignore" });
    writeFileSync(join(wt, "AGENTS.md"), "# my local notes\n", "utf8");

    const sync = runCli(["sync", "proj"], env);
    assert.equal(sync.status, 0);
    assert.equal(readFileSync(join(wt, "AGENTS.md"), "utf8"), "# my local notes\n");
    assert.ok(!existsSync(join(wt, "CLAUDE.md")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
