import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CLI = resolve("dist/cli.js");

function makeTempRoot(prefix) {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

function runCli(args, env = {}, cwd = undefined) {
  let stdout = "";
  try {
    stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...env },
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
  return { status: 0, stdout, json: JSON.parse(stdout) };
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
  execFileSync("git", ["config", "--local", "user.email", "init@example.com"], {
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
}

test("init, attach, resolve (id, path, worktree), list, doctor, and detach by path", () => {
  const root = makeTempRoot("llmyard-e2e-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "flight-control");
    const worktreeDir = join(root, "worktrees", "flight-control", "feat-x");
    const wikiDir = join(root, "wiki", "robotics");
    mkdirSync(wikiDir, { recursive: true });
    initGitRepo(repoDir);
    writeFileSync(join(repoDir, "CLAUDE.md"), "# Local Project Notes\n\nKeep me intact.\n", "utf8");

    const init1 = runCli(["init", yardDir]);
    assert.equal(init1.status, 0);
    for (const ruleName of ["base.md", "git-workflow.md", "evidence.md", "verification.md", "review.md"]) {
      assert.ok(existsSync(join(yardDir, "rules", ruleName)), `missing starter rule ${ruleName}`);
    }

    const baseRulePath = join(yardDir, "rules", "base.md");
    const customBase = `${readFileSync(baseRulePath, "utf8")}\n- Custom Yard Note\n`;
    writeFileSync(baseRulePath, customBase, "utf8");
    const init2 = runCli(["init", yardDir]);
    assert.equal(init2.status, 0);
    assert.deepEqual(init2.json.created, []);
    assert.equal(readFileSync(baseRulePath, "utf8"), customBase);

    writeFileSync(join(yardDir, "rules", "simulation.md"), "# Simulation\n", "utf8");
    writeFileSync(join(yardDir, "rules", "flight-control.md"), "# Flight Control\n", "utf8");
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `# Yard comment preserved
version: 1
providers: [claude, codex, antigravity]
email: yard@example.com

clusters:
  robotics:
    rules: [simulation] # keep inline comment
    wiki: ${wikiDir}
    email: robotics@example.com

projects: []
`,
      "utf8",
    );

    const env = { LLMYARD_HOME: yardDir };
    const attached = runCli(
      ["attach", repoDir, "--cluster", "robotics", "--rule", "flight-control"],
      env,
    );
    assert.equal(attached.status, 0);
    assert.equal(attached.json.id, "flight-control");
    assert.equal(attached.json.email, "robotics@example.com");

    const yardYaml = readFileSync(join(yardDir, "yard.yaml"), "utf8");
    assert.match(yardYaml, /# Yard comment preserved/);
    assert.match(yardYaml, /# keep inline comment/);

    const localEmail = execFileSync("git", ["config", "--local", "--get", "user.email"], {
      cwd: repoDir,
      encoding: "utf8",
    }).trim();
    assert.equal(localEmail, "robotics@example.com");

    // Re-attach idempotently without disturbing YAML comments
    const reattached = runCli(["attach", repoDir], env);
    assert.equal(reattached.status, 0);
    assert.equal(reattached.json.entrypoints["CLAUDE.md"], "unchanged");
    assert.equal(reattached.json.entrypoints["AGENTS.md"], "unchanged");

    // Worktree attach refused; resolve works from linked worktree
    execFileSync("git", ["worktree", "add", "-b", "feat/x", worktreeDir, "main"], {
      cwd: repoDir,
      stdio: "ignore",
    });
    const attachWt = runCli(["attach", worktreeDir], env);
    assert.notEqual(attachWt.status, 0);
    assert.match(attachWt.stderr, /linked Git worktree/);

    const resolvedWt = runCli(["resolve", "--path", worktreeDir], env);
    assert.equal(resolvedWt.status, 0);
    assert.deepEqual(Object.keys(resolvedWt.json).sort(), [
      "cluster",
      "cwd",
      "email",
      "id",
      "path",
      "rule_files",
      "state_dir",
      "wiki",
    ]);
    assert.equal(resolvedWt.json.id, "flight-control");
    assert.equal(resolvedWt.json.cwd, worktreeDir);
    assert.equal(resolvedWt.json.path, repoDir);
    assert.deepEqual(resolvedWt.json.rule_files, [
      join(yardDir, "rules", "base.md"),
      join(yardDir, "rules", "simulation.md"),
      join(yardDir, "rules", "flight-control.md"),
    ]);

    const listed = runCli(["list"], env);
    assert.equal(listed.status, 0);
    assert.deepEqual(listed.json.clusters, ["robotics"]);
    assert.equal(listed.json.projects.length, 1);

    const docOk = runCli(["doctor"], env);
    assert.equal(docOk.status, 0);
    assert.equal(docOk.json.ok, true);
    assert.equal(docOk.json.findings.filter((f) => f.severity === "error").length, 0);

    // Detach by path preserves local notes and state/<id>/
    const detached = runCli(["detach", repoDir], env);
    assert.equal(detached.status, 0);
    assert.deepEqual(detached.json.removed_blocks.sort(), ["AGENTS.md", "CLAUDE.md"]);
    assert.match(readFileSync(join(repoDir, "CLAUDE.md"), "utf8"), /# Local Project Notes/);
    assert.equal(existsSync(join(repoDir, "AGENTS.md")), false);
    assert.equal(existsSync(join(yardDir, "state", "flight-control")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("attach refuses colliding default basename across different repos", () => {
  const root = makeTempRoot("llmyard-collision-");
  try {
    const yardDir = join(root, "yard");
    const workApp = join(root, "work", "app");
    const ossApp = join(root, "oss", "app");
    initGitRepo(workApp);
    initGitRepo(ossApp);

    runCli(["init", yardDir]);
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
clusters:
  corp:
    email: corp@example.com
projects: []
`,
      "utf8",
    );

    const env = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", workApp, "--cluster", "corp"], env).status, 0);

    const collision = runCli(["attach", ossApp], env);
    assert.equal(collision.status, 1);
    assert.match(collision.stderr, /already registered/);

    // Original repo untouched; colliding repo email untouched; works with explicit --id
    assert.equal(runCli(["resolve", "--path", workApp], env).json.id, "app");
    assert.equal(
      execFileSync("git", ["config", "--local", "--get", "user.email"], {
        cwd: ossApp,
        encoding: "utf8",
      }).trim(),
      "init@example.com",
    );
    assert.equal(runCli(["attach", ossApp, "--id", "oss-app"], env).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("malformed entry before valid entry blocks writes instead of deleting wrong project", () => {
  const root = makeTempRoot("llmyard-malformed-");
  try {
    const yardDir = join(root, "yard");
    const p1Dir = join(root, "p1");
    initGitRepo(p1Dir);
    runCli(["init", yardDir]);

    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
projects:
  - id: broken
  - id: p1
    path: ${p1Dir}
`,
      "utf8",
    );

    const env = { LLMYARD_HOME: yardDir };
    const detached = runCli(["detach", "p1"], env);
    assert.equal(detached.status, 1);
    assert.match(detached.stderr, /schema errors/);
    const yamlAfter = readFileSync(join(yardDir, "yard.yaml"), "utf8");
    assert.match(yamlAfter, /id: broken/);
    assert.match(yamlAfter, /id: p1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("symlinked entrypoint and symlinked yard.yaml are preserved across attach and detach", () => {
  const root = makeTempRoot("llmyard-symlink-");
  try {
    const yardDir = join(root, "yard");
    const dotfilesDir = join(root, "dotfiles");
    const repoDir = join(root, "repo");
    mkdirSync(dotfilesDir, { recursive: true });
    initGitRepo(repoDir);
    runCli(["init", yardDir]);

    // Symlink yard.yaml -> dotfiles/yard.yaml
    const realYardYaml = join(dotfilesDir, "yard.yaml");
    writeFileSync(realYardYaml, readFileSync(join(yardDir, "yard.yaml"), "utf8"), "utf8");
    rmSync(join(yardDir, "yard.yaml"));
    symlinkSync(realYardYaml, join(yardDir, "yard.yaml"));

    // Symlink CLAUDE.md -> AGENTS.md
    writeFileSync(join(repoDir, "AGENTS.md"), "# Agent Rules\n", "utf8");
    symlinkSync("AGENTS.md", join(repoDir, "CLAUDE.md"));

    const env = { LLMYARD_HOME: yardDir };
    const attached = runCli(["attach", repoDir], env);
    assert.equal(attached.status, 0);

    assert.equal(lstatSync(join(yardDir, "yard.yaml")).isSymbolicLink(), true);
    assert.equal(lstatSync(join(repoDir, "CLAUDE.md")).isSymbolicLink(), true);
    assert.match(readFileSync(realYardYaml, "utf8"), /id: repo/);
    assert.match(readFileSync(join(repoDir, "AGENTS.md"), "utf8"), /<!-- llmyard:start -->/);
    assert.equal(runCli(["doctor"], env).status, 0);

    assert.equal(runCli(["detach", "repo"], env).status, 0);
    assert.equal(lstatSync(join(repoDir, "CLAUDE.md")).isSymbolicLink(), true);
    assert.doesNotMatch(readFileSync(join(repoDir, "AGENTS.md"), "utf8"), /llmyard:start/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor rejects unknown keys, scalar rules, and invalid slugs in JSON report", () => {
  const root = makeTempRoot("llmyard-schema-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    initGitRepo(repoDir);
    runCli(["init", yardDir]);
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
bogus_key: true
clusters:
  web:
    rules: review
projects:
  - id: app
    path: ${repoDir}
    rules: evidence
`,
      "utf8",
    );
    const doc = runCli(["doctor"], { LLMYARD_HOME: yardDir });
    assert.equal(doc.status, 1);
    assert.ok(doc.json.findings.some((f) => f.code === "unknown_key"));
    assert.ok(doc.json.findings.some((f) => f.code === "invalid_type" && f.target === "clusters.web.rules"));
    assert.ok(doc.json.findings.some((f) => f.code === "invalid_type" && f.target === "projects[app].rules"));

    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
projects:
  - id: app
    path: ${repoDir}
    rules: ["../escape"]
`,
      "utf8",
    );
    const slugDoc = runCli(["doctor"], { LLMYARD_HOME: yardDir });
    assert.equal(slugDoc.status, 1);
    assert.equal(slugDoc.json.ok, false);
    assert.ok(slugDoc.json.findings.some((f) => f.code === "invalid_slug"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("attach validates args, resolves cwd-relative --wiki, preserves file mode, and checks duplicate blocks", () => {
  const root = makeTempRoot("llmyard-attach-");
  try {
    const yardDir = join(root, "yard");
    const callerDir = join(root, "caller");
    const repoDir = join(callerDir, "repo");
    const kbDir = join(callerDir, "kb");
    mkdirSync(kbDir, { recursive: true });
    initGitRepo(repoDir);
    runCli(["init", yardDir]);
    const env = { LLMYARD_HOME: yardDir };

    // Missing positional or passing --path fails without touching callerDir
    assert.equal(runCli(["attach"], env, callerDir).status, 1);
    assert.equal(runCli(["attach", "--path", repoDir], env, callerDir).status, 1);
    assert.equal(existsSync(join(callerDir, "CLAUDE.md")), false);

    // Duplicate block in CLAUDE.md fails before modifying yard.yaml
    writeFileSync(
      join(repoDir, "CLAUDE.md"),
      "<!-- llmyard:start -->\na\n<!-- llmyard:end -->\n<!-- llmyard:start -->\nb\n<!-- llmyard:end -->\n",
      "utf8",
    );
    const dupFail = runCli(["attach", repoDir], env, callerDir);
    assert.equal(dupFail.status, 1);
    assert.match(dupFail.stderr, /duplicate/);
    assert.equal(runCli(["list"], env).json.projects.length, 0);

    // Clean CLAUDE.md + relative --wiki resolves against cwd and preserves 0600 mode on yard.yaml
    writeFileSync(join(repoDir, "CLAUDE.md"), "# Clean\n", "utf8");
    chmodSync(join(yardDir, "yard.yaml"), 0o600);
    const attached = runCli(["attach", "./repo", "--wiki", "./kb"], env, callerDir);
    assert.equal(attached.status, 0);
    assert.equal(attached.json.wiki, kbDir);
    assert.equal(statSync(join(yardDir, "yard.yaml")).mode & 0o777, 0o600);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolve non-Git prefix fallback and doctor warns on fresh PATH", () => {
  const root = makeTempRoot("llmyard-nongit-");
  try {
    const yardDir = join(root, "yard");
    const plainDir = join(root, "plain-project");
    const subDir = join(plainDir, "nested");
    mkdirSync(subDir, { recursive: true });
    runCli(["init", yardDir]);
    const env = { LLMYARD_HOME: yardDir };

    assert.equal(runCli(["attach", plainDir], env).status, 0);
    const resolved = runCli(["resolve", "--path", subDir], env);
    assert.equal(resolved.status, 0);
    assert.equal(resolved.json.id, "plain-project");
    assert.equal(resolved.json.cwd, subDir);

    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    const gitBin = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    symlinkSync(gitBin, join(binDir, "git"));

    const doc = runCli(["doctor"], { LLMYARD_HOME: yardDir, PATH: binDir });
    assert.equal(doc.status, 0);
    assert.equal(doc.json.ok, true);
    assert.deepEqual(doc.json.tools, { git: true, gitleaks: false, wt: false, llmtop: false });
    assert.equal(doc.json.findings.filter((f) => f.code === "missing_recommended_tool").length, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("nested detach precedence, symlinked target detach, dangling symlink, slug resolve, and formatting", () => {
  const root = makeTempRoot("llmyard-detach-");
  try {
    const yardDir = join(root, "yard");
    const monoDir = join(root, "mono");
    const appDir = join(monoDir, "app");
    mkdirSync(appDir, { recursive: true });
    runCli(["init", yardDir]);
    const env = { LLMYARD_HOME: yardDir };

    // Nested projects: mono registered before mono/app
    assert.equal(runCli(["attach", monoDir, "--id", "mono"], env).status, 0);
    assert.equal(runCli(["attach", appDir, "--id", "app"], env).status, 0);

    // detach by nested path removes app, keeps mono
    const detByPath = runCli(["detach", appDir], env);
    assert.equal(detByPath.status, 0);
    assert.equal(detByPath.json.id, "app");
    assert.deepEqual(
      runCli(["list"], env).json.projects.map((p) => p.id),
      ["mono"],
    );

    // Re-attach app, then cd into mono and detach by id "app" (despite ./app directory existing)
    assert.equal(runCli(["attach", appDir, "--id", "app"], env).status, 0);
    const detById = runCli(["detach", "app"], env, monoDir);
    assert.equal(detById.status, 0);
    assert.equal(detById.json.id, "app");
    assert.match(readFileSync(join(monoDir, "CLAUDE.md"), "utf8"), /<!-- llmyard:start -->/);

    // Empty AGENTS.md + CLAUDE.md -> AGENTS.md symlink, attach then detach preserves symlink and clears target
    const symRepo = join(root, "sym-repo");
    mkdirSync(symRepo, { recursive: true });
    writeFileSync(join(symRepo, "AGENTS.md"), "", "utf8");
    symlinkSync("AGENTS.md", join(symRepo, "CLAUDE.md"));
    assert.equal(runCli(["attach", symRepo], env).status, 0);
    assert.equal(runCli(["detach", "sym-repo"], env).status, 0);
    assert.equal(lstatSync(join(symRepo, "CLAUDE.md")).isSymbolicLink(), true);
    assert.doesNotMatch(readFileSync(join(symRepo, "AGENTS.md"), "utf8"), /llmyard:start/);

    // Dangling symlink CLAUDE.md -> AGENTS.md stays a symlink and creates AGENTS.md
    const dangRepo = join(root, "dang-repo");
    mkdirSync(dangRepo, { recursive: true });
    symlinkSync("AGENTS.md", join(dangRepo, "CLAUDE.md"));
    assert.equal(runCli(["attach", dangRepo], env).status, 0);
    assert.equal(lstatSync(join(dangRepo, "CLAUDE.md")).isSymbolicLink(), true);
    assert.match(readFileSync(join(dangRepo, "AGENTS.md"), "utf8"), /<!-- llmyard:start -->/);

    // Detach preserves unrelated triple blank lines in user content
    const fmtRepo = join(root, "fmt-repo");
    mkdirSync(fmtRepo, { recursive: true });
    const userContent = "# Title\n\n```txt\na\n\n\nb\n```\n";
    writeFileSync(join(fmtRepo, "CLAUDE.md"), userContent, "utf8");
    assert.equal(runCli(["attach", fmtRepo], env).status, 0);
    assert.equal(runCli(["detach", "fmt-repo"], env).status, 0);
    assert.equal(readFileSync(join(fmtRepo, "CLAUDE.md"), "utf8"), userContent);

    // Resolve rejects path-traversal rule slugs in yard.yaml
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
projects:
  - id: bad
    path: ${fmtRepo}
    rules: ["../../../etc/passwd"]
`,
      "utf8",
    );
    const badRes = runCli(["resolve", "bad"], env);
    assert.equal(badRes.status, 1);
    assert.match(badRes.stderr, /Invalid slug/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects symlinks escaping repo, ignores inherited GIT_DIR, validates detach blocks, and blocks unknown provider", () => {
  const root = makeTempRoot("llmyard-safety-");
  try {
    const yardDir = join(root, "yard");
    const outsideDir = join(root, "outside");
    const repoLive = join(root, "repo-live");
    const repoDang = join(root, "repo-dang");
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(repoLive, { recursive: true });
    mkdirSync(repoDang, { recursive: true });
    runCli(["init", yardDir]);
    const env = { LLMYARD_HOME: yardDir };

    // Live symlink escaping repoRoot is refused before mutating outside file or yard.yaml
    const outsideShared = join(outsideDir, "SHARED.md");
    writeFileSync(outsideShared, "# Shared\n", "utf8");
    symlinkSync("../outside/SHARED.md", join(repoLive, "CLAUDE.md"));
    const liveFail = runCli(["attach", repoLive], env);
    assert.equal(liveFail.status, 1);
    assert.match(liveFail.stderr, /outside repository root/);
    assert.equal(readFileSync(outsideShared, "utf8"), "# Shared\n");
    assert.equal(runCli(["list"], env).json.projects.length, 0);

    // Dangling symlink escaping repoRoot is refused without creating outside target
    symlinkSync("../outside/newdir/X.md", join(repoDang, "AGENTS.md"));
    const dangFail = runCli(["attach", repoDang], env);
    assert.equal(dangFail.status, 1);
    assert.match(dangFail.stderr, /outside repository root/);
    assert.equal(existsSync(join(outsideDir, "newdir")), false);

    // Doctor reports managed_block_outside_repo if yard.yaml already references such a repo
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
projects:
  - id: repo-live
    path: ${repoLive}
`,
      "utf8",
    );
    mkdirSync(join(yardDir, "state", "repo-live"), { recursive: true });
    const docOutside = runCli(["doctor"], env);
    assert.equal(docOutside.status, 1);
    assert.ok(docOutside.json.findings.some((f) => f.code === "managed_block_outside_repo"));

    // Reset yard and test inherited GIT_DIR sanitization + detach malformed pre-check + unknown provider
    rmSync(yardDir, { recursive: true, force: true });
    runCli(["init", yardDir]);
    const g1 = join(root, "g1");
    const g2 = join(root, "g2");
    initGitRepo(g1);
    initGitRepo(g2);
    const attachedG2 = runCli(["attach", g2, "--email", "g2@example.com"], {
      ...env,
      GIT_DIR: join(g1, ".git"),
      GIT_WORK_TREE: g1,
    });
    assert.equal(attachedG2.status, 0);
    assert.equal(
      execFileSync("git", ["config", "--local", "--get", "user.email"], {
        cwd: g2,
        encoding: "utf8",
      }).trim(),
      "g2@example.com",
    );
    assert.equal(
      execFileSync("git", ["config", "--local", "--get", "user.email"], {
        cwd: g1,
        encoding: "utf8",
      }).trim(),
      "init@example.com",
    );

    // Detach pre-check: malformed AGENTS.md fails before touching CLAUDE.md or yard.yaml
    writeFileSync(join(g2, "AGENTS.md"), "<!-- llmyard:start -->\nunclosed\n", "utf8");
    const detFail = runCli(["detach", "g2"], env);
    assert.equal(detFail.status, 1);
    assert.match(readFileSync(join(g2, "CLAUDE.md"), "utf8"), /<!-- llmyard:start -->/);
    assert.equal(runCli(["list"], env).json.projects.length, 1);

    // Unknown provider in yard.yaml blocks attach
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claud]
projects: []
`,
      "utf8",
    );
    const badProv = runCli(["attach", g1], env);
    assert.equal(badProv.status, 1);
    assert.match(badProv.stderr, /Unknown provider/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("blocks symlinked-dir dangling escape, fail-closed resolve on schema errors, and file path in doctor", () => {
  const root = makeTempRoot("llmyard-hardening-");
  try {
    const yardDir = join(root, "yard");
    const outsideDir = join(root, "outside");
    const repoDir = join(root, "repo-dirlink");
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(repoDir, { recursive: true });
    runCli(["init", yardDir]);
    const env = { LLMYARD_HOME: yardDir };

    // Directory symlink + dangling entrypoint cannot escape repoRoot
    symlinkSync("../outside", join(repoDir, "docs"));
    symlinkSync("docs/NEW.md", join(repoDir, "CLAUDE.md"));
    symlinkSync("docs/sub/deep/X.md", join(repoDir, "AGENTS.md"));
    const dirLinkFail = runCli(["attach", repoDir], env);
    assert.equal(dirLinkFail.status, 1);
    assert.match(dirLinkFail.stderr, /outside repository root/);
    assert.equal(existsSync(join(outsideDir, "NEW.md")), false);
    assert.equal(existsSync(join(outsideDir, "sub")), false);
    assert.equal(runCli(["list"], env).json.projects.length, 0);

    // Symlink dir + `..` traversal (`docs -> ../outside/a`, `CLAUDE.md -> docs/../secret.txt`) must not copy outside file into repo
    const lexEscapeDir = join(root, "repo-lex-escape");
    mkdirSync(join(outsideDir, "a"), { recursive: true });
    writeFileSync(join(outsideDir, "secret.txt"), "TOP_SECRET\n", "utf8");
    mkdirSync(lexEscapeDir, { recursive: true });
    symlinkSync("../outside/a", join(lexEscapeDir, "docs"));
    symlinkSync("docs/../secret.txt", join(lexEscapeDir, "CLAUDE.md"));
    const lexFail = runCli(["attach", lexEscapeDir], env);
    assert.equal(lexFail.status, 1);
    assert.match(lexFail.stderr, /outside repository root/);
    assert.equal(existsSync(join(lexEscapeDir, "secret.txt")), false);

    // Disabled provider entrypoint symlink outside repo does not wedge detach
    const dotRepo = join(root, "dot-repo");
    const outsideAgents = join(outsideDir, "AGENTS.md");
    writeFileSync(outsideAgents, "# Global Agents\n", "utf8");
    mkdirSync(dotRepo, { recursive: true });
    symlinkSync(outsideAgents, join(dotRepo, "AGENTS.md"));
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
projects: []
`,
      "utf8",
    );
    assert.equal(runCli(["attach", dotRepo], env).status, 0);
    assert.equal(runCli(["doctor"], env).status, 0);
    assert.equal(runCli(["detach", "dot-repo"], env).status, 0);
    assert.equal(readFileSync(outsideAgents, "utf8"), "# Global Agents\n");

    // Symlink into .git/config is refused
    const gitTrapRepo = join(root, "git-trap");
    initGitRepo(gitTrapRepo);
    symlinkSync(".git/config", join(gitTrapRepo, "CLAUDE.md"));
    const gitTrapFail = runCli(["attach", gitTrapRepo], env);
    assert.equal(gitTrapFail.status, 1);
    assert.match(gitTrapFail.stderr, /Git internals/);

    // Detach with content before and after block preserves separator blank line
    const midRepo = join(root, "mid-repo");
    mkdirSync(midRepo, { recursive: true });
    writeFileSync(join(midRepo, "CLAUDE.md"), "# A\n", "utf8");
    assert.equal(runCli(["attach", midRepo], env).status, 0);
    writeFileSync(
      join(midRepo, "CLAUDE.md"),
      `${readFileSync(join(midRepo, "CLAUDE.md"), "utf8")}B\n`,
      "utf8",
    );
    assert.equal(runCli(["detach", "mid-repo"], env).status, 0);
    assert.equal(readFileSync(join(midRepo, "CLAUDE.md"), "utf8"), "# A\n\nB\n");

    // resolve fails closed on scalar rules and undefined cluster
    const appDir = join(root, "app");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
projects:
  - id: app
    path: ${appDir}
    rules: verification
`,
      "utf8",
    );
    const badRulesRes = runCli(["resolve", "app"], env);
    assert.equal(badRulesRes.status, 1);
    assert.match(badRulesRes.stderr, /llmyard doctor/);

    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
projects:
  - id: app
    path: ${appDir}
    cluster: missing-cluster
`,
      "utf8",
    );
    const badClusterRes = runCli(["resolve", "app"], env);
    assert.equal(badClusterRes.status, 1);
    assert.match(badClusterRes.stderr, /undefined cluster/);

    // doctor reports project_path_not_dir cleanly in JSON when path is a regular file
    const filePath = join(root, "not-a-dir");
    writeFileSync(filePath, "hello\n", "utf8");
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
projects:
  - id: fileproj
    path: ${filePath}
`,
      "utf8",
    );
    const fileDoc = runCli(["doctor"], env);
    assert.equal(fileDoc.status, 1);
    assert.equal(fileDoc.json.ok, false);
    assert.ok(fileDoc.json.findings.some((f) => f.code === "project_path_not_dir"));
    assert.equal(runCli(["detach", "fileproj"], env).status, 0);

    // Object.prototype keys like "toString" and "constructor" cannot bypass cluster/provider validation
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
clusters:
  web: {}
projects: []
`,
      "utf8",
    );
    const protoCluster = runCli(["attach", appDir, "--cluster", "toString"], env);
    assert.equal(protoCluster.status, 1);
    assert.match(protoCluster.stderr, /not defined/);

    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [constructor]
projects:
  - id: app
    path: ${appDir}
`,
      "utf8",
    );
    const protoProvDoc = runCli(["doctor"], env);
    assert.equal(protoProvDoc.status, 1);
    assert.ok(protoProvDoc.json.findings.some((f) => f.code === "unknown_provider"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
