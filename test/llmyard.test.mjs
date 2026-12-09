import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  appendFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { branchKeyFor } from "../dist/git.js";
import { parseMust } from "../dist/commands.js";

const CLI = resolve("dist/cli.js");

function makeTempRoot(prefix) {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

// Empty fake HOME so provider setup checks never see the real machine's ~/.claude etc.
const FAKE_HOME = makeTempRoot("llmyard-home-");
after(() => rmSync(FAKE_HOME, { recursive: true, force: true }));

// Text is the default output; tests assert on JSON, so request it (resume keeps its own flags).
function runCli(args, env = {}, cwd = undefined) {
  return runCliRaw(args[0] === "resume" || args.includes("--json") ? args : [...args, "--json"], env, cwd);
}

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
    // non-JSON output (e.g. markdown)
  }
  return { status: 0, stdout, json };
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
      "branch",
      "cluster",
      "cwd",
      "email",
      "handoff",
      "id",
      "missing_rule_files",
      "owner_file",
      "path",
      "rule_files",
      "state_dir",
      "wiki",
    ]);
    assert.equal(resolvedWt.json.branch, "feat/x");
    assert.equal(
      resolvedWt.json.handoff,
      join(yardDir, "state", "flight-control", "branches", "feat__x.md"),
    );
    assert.equal(resolvedWt.json.owner_file, null);
    assert.match(readFileSync(join(repoDir, "CLAUDE.md"), "utf8"), /llmyard resume --path \./);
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

test("resolve handles owner_file, parallel worktrees, collision-free branch keys, and detached HEAD", () => {
  const root = makeTempRoot("llmyard-v2-resolve-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const wt1 = join(root, "wt-feat-x");
    const wt2 = join(root, "wt-feat__x");
    const wtDetached = join(root, "wt-detached");
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    writeFileSync(join(yardDir, "OWNER.md"), "# Owner\n- Prefer TypeScript.\n", "utf8");
    const env = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", repoDir], env).status, 0);

    execFileSync("git", ["worktree", "add", "-b", "feat/x", wt1, "main"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "-b", "feat__x", wt2, "main"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "--detach", wtDetached, "main"], { cwd: repoDir, stdio: "ignore" });

    const r1 = runCli(["resolve", "--path", wt1], env);
    const r2 = runCli(["resolve", "--path", wt2], env);
    const rDet = runCli(["resolve", "--path", wtDetached], env);

    assert.equal(r1.status, 0);
    assert.equal(r1.json.owner_file, join(yardDir, "OWNER.md"));
    assert.equal(r1.json.branch, "feat/x");
    assert.equal(r1.json.handoff, join(yardDir, "state", "app", "branches", "feat__x.md"));

    assert.equal(r2.status, 0);
    assert.equal(r2.json.branch, "feat__x");
    assert.notEqual(r2.json.handoff, r1.json.handoff);
    assert.match(r2.json.handoff, /branches\/feat__x-[0-9a-f]{8}\.md$/);

    assert.equal(rDet.status, 0);
    assert.equal(rDet.json.branch, null);
    assert.match(rDet.json.handoff, /branches\/detached-wt-detached-[0-9a-f]{8}\.md$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resume covers normal, brief, json, unregistered fallback, staleness, locks, mock llmtop, and fail-closed gitleaks", () => {
  const root = makeTempRoot("llmyard-v2-resume-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const wtSibling = join(root, "wt-sibling");
    const unregDir = join(root, "unregistered");
    const binClean = join(root, "bin-clean");
    const binNoGitleaks = join(root, "bin-no-gitleaks");
    mkdirSync(binClean, { recursive: true });
    mkdirSync(binNoGitleaks, { recursive: true });

    initGitRepo(repoDir);
    initGitRepo(unregDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    writeFileSync(join(yardDir, "OWNER.md"), "# Owner\n- Be concise.\n", "utf8");
    const envBase = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", repoDir], envBase).status, 0);

    // Create sibling worktree with a handoff file
    execFileSync("git", ["worktree", "add", "-b", "feat/sib", wtSibling, "main"], { cwd: repoDir, stdio: "ignore" });
    const branchesDir = join(yardDir, "state", "app", "branches");
    mkdirSync(branchesDir, { recursive: true });
    writeFileSync(join(branchesDir, "feat__sib.md"), "# Sibling\nhead: deadbee\n", "utf8");

    // Create main handoff pointing to initial HEAD, then make a new commit so handoff becomes stale
    const initialSha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();
    writeFileSync(join(yardDir, "state", "app", "CONTEXT.md"), "# Context\nLine 1\n", "utf8");
    writeFileSync(join(branchesDir, "main.md"), `# Main Handoff\nWorking on feature.\n\nhead: ${initialSha}\n`, "utf8");
    writeFileSync(join(repoDir, "file.txt"), "change\n", "utf8");
    execFileSync("git", ["add", "file.txt"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "second"], { cwd: repoDir, stdio: "ignore" });
    writeFileSync(join(repoDir, "file.txt"), "unstaged change\n", "utf8");

    // Simulate .git/index.lock and MERGE_HEAD (must be reported, NEVER deleted)
    const gitDir = execFileSync("git", ["rev-parse", "--git-dir"], { cwd: repoDir, encoding: "utf8" }).trim();
    const absGitDir = resolve(repoDir, gitDir);
    writeFileSync(join(absGitDir, "index.lock"), "", "utf8");
    writeFileSync(join(absGitDir, "MERGE_HEAD"), "0".repeat(40) + "\n", "utf8");

    // Mock llmtop + clean gitleaks in binClean
    const mockLlmtop = `#!${process.execPath}
if (process.env.LLMTOP_NO_SYNC !== "1") process.exit(2);
console.log(JSON.stringify({
  cwd: process.argv[process.argv.indexOf("--cwd") + 1],
  sessions: [{
    id: "sess-123",
    provider: "claude",
    cwd: process.cwd(),
    tail: { last_user: "fix bug", last_assistant: "working on it" }
  }]
}));
`;
    const mockGitleaksClean = `#!${process.execPath}
let data = "";
process.stdin.on("data", (c) => data += c);
process.stdin.on("end", () => {
  if (data.includes("SECRET_TOKEN_XYZ")) process.exit(1);
  process.exit(0);
});
`;
    writeFileSync(join(binClean, "llmtop"), mockLlmtop, "utf8");
    writeFileSync(join(binClean, "gitleaks"), mockGitleaksClean, "utf8");
    chmodSync(join(binClean, "llmtop"), 0o755);
    chmodSync(join(binClean, "gitleaks"), 0o755);

    // Symlink git into binClean and binNoGitleaks so git still works without system PATH
    const sysGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    symlinkSync(sysGit, join(binClean, "git"));
    symlinkSync(sysGit, join(binNoGitleaks, "git"));

    const envClean = { LLMYARD_HOME: yardDir, PATH: binClean };
    const resJson = runCli(["resume", "--path", repoDir, "--diff", "--json"], envClean);
    assert.equal(resJson.status, 0);
    assert.equal(resJson.json.resolved.id, "app");
    assert.equal(resJson.json.writable, true);
    assert.equal(resJson.json.handoff.stale, true);
    assert.equal(resJson.json.handoff.commits_since, 1);
    assert.equal(resJson.json.git.index_lock, true);
    assert.equal(existsSync(join(absGitDir, "index.lock")), true);
    assert.ok(resJson.json.git.in_progress_ops.includes("MERGE_HEAD"));
    assert.match(resJson.json.git.diff_hunks, /unstaged change/);
    assert.equal(resJson.json.sibling_worktrees.length, 1);
    assert.equal(resJson.json.sibling_worktrees[0].branch, "feat/sib");
    assert.equal(resJson.json.llmtop.available, true);
    assert.equal(resJson.json.llmtop.session.id, "sess-123");
    assert.equal(resJson.json.redaction.status, "clean");

    // Normal markdown & --brief markdown line caps
    const resMd = runCli(["resume", "--path", repoDir], envClean);
    assert.equal(resMd.status, 0);
    assert.ok(resMd.stdout.split("\n").length <= 150);
    assert.match(resMd.stdout, /llmyard resume/);

    const resBrief = runCli(["resume", "--path", repoDir, "--brief"], envClean);
    assert.equal(resBrief.status, 0);
    assert.ok(resBrief.stdout.split("\n").length <= 55);

    // Unregistered repo still exits 0 with git fallback
    const resUnreg = runCli(["resume", "--path", unregDir, "--json"], envClean);
    assert.equal(resUnreg.status, 0);
    assert.equal(resUnreg.json.resolved, null);
    assert.match(resUnreg.json.resolve_error, /No registered project/);
    assert.equal(resUnreg.json.git.branch, "main");

    // Fail-closed when gitleaks is missing from PATH
    const resNoGl = runCli(["resume", "--path", repoDir, "--json"], {
      LLMYARD_HOME: yardDir,
      PATH: binNoGitleaks,
    });
    assert.equal(resNoGl.status, 0);
    assert.equal(resNoGl.json.redaction.status, "unavailable");
    assert.match(resNoGl.json.owner, /REDACTED/);
    assert.match(resNoGl.json.context, /REDACTED/);
    assert.match(resNoGl.json.handoff.content, /REDACTED/);

    // Fail-closed when gitleaks detects a secret in handoff
    writeFileSync(join(branchesDir, "main.md"), "leak=SECRET_TOKEN_XYZ\nhead: " + initialSha + "\n", "utf8");
    const resLeak = runCli(["resume", "--path", repoDir, "--json"], envClean);
    assert.equal(resLeak.status, 0);
    assert.equal(resLeak.json.redaction.status, "redacted");
    assert.match(resLeak.json.handoff.content, /REDACTED/);
    assert.doesNotMatch(resLeak.json.handoff.content, /SECRET_TOKEN_XYZ/);
    // Clean fields remain intact
    assert.match(resLeak.json.owner, /Be concise/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prune dry-run vs --apply, active branch/worktree retention, --older-than, and doctor v0.2 warnings", () => {
  const root = makeTempRoot("llmyard-v2-prune-doctor-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const wtDetached = join(root, "wt-det");
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    const env = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", repoDir], env).status, 0);
    execFileSync("git", ["worktree", "add", "--detach", wtDetached, "main"], { cwd: repoDir, stdio: "ignore" });

    const branchesDir = join(yardDir, "state", "app", "branches");
    mkdirSync(branchesDir, { recursive: true });
    // Active branch & active detached worktree
    const detResolve = runCli(["resolve", "--path", wtDetached], env);
    assert.equal(detResolve.status, 0);
    const detachedHandoff = detResolve.json.handoff;
    writeFileSync(join(branchesDir, "main.md"), "# main\n", "utf8");
    writeFileSync(detachedHandoff, "# detached\n", "utf8");
    // Orphaned recent and orphaned old
    const orphanRecent = join(branchesDir, "old-feat.md");
    const orphanOld = join(branchesDir, "ancient-feat.md");
    writeFileSync(orphanRecent, "# recent orphan\n", "utf8");
    writeFileSync(orphanOld, "# ancient orphan\n", "utf8");
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000);
    utimesSync(orphanOld, tenDaysAgo, tenDaysAgo);

    // Budget warnings in doctor
    writeFileSync(join(yardDir, "OWNER.md"), "line\n".repeat(65), "utf8");
    writeFileSync(join(yardDir, "state", "app", "CONTEXT.md"), "line\n".repeat(155), "utf8");
    writeFileSync(join(branchesDir, "main.md"), "line\n".repeat(125), "utf8");

    const docWarn = runCli(["doctor"], env);
    assert.equal(docWarn.status, 0);
    const codes = new Set(docWarn.json.findings.map((f) => f.code));
    assert.ok(codes.has("managed_block_uncommitted"));
    assert.ok(codes.has("orphaned_handoffs"));
    const orphFinding = docWarn.json.findings.find((f) => f.code === "orphaned_handoffs");
    assert.equal(orphFinding.fix, `llmyard prune app --apply --yard ${yardDir}`);
    assert.doesNotMatch(orphFinding.message, /prune/);
    assert.match(docWarn.json.findings.find((f) => f.code === "managed_block_uncommitted").fix, /^llmyard sync app --yard \S+ && git -C .* add .* && git -C .* commit -m .* -- /);
    assert.ok(codes.has("owner_line_budget"));
    assert.ok(codes.has("context_line_budget"));
    assert.ok(codes.has("handoff_line_budget"));

    // Prune dry-run with --older-than 7d
    const dry = runCli(["prune", "app", "--older-than", "7d"], env);
    assert.equal(dry.status, 0);
    assert.equal(dry.json.applied, false);
    assert.equal(dry.json.orphaned, 1);
    assert.equal(dry.json.deleted, 0);
    assert.equal(existsSync(orphanOld), true);

    // Prune --apply with --older-than 7d deletes only ancient-feat.md
    const applied7d = runCli(["prune", "app", "--older-than", "7d", "--apply"], env);
    assert.equal(applied7d.status, 0);
    assert.equal(applied7d.json.deleted, 1);
    assert.equal(existsSync(orphanOld), false);
    assert.equal(existsSync(orphanRecent), true);
    assert.equal(existsSync(join(branchesDir, "main.md")), true);
    assert.equal(existsSync(detachedHandoff), true);

    // Prune --apply without --older-than deletes remaining orphan, keeps active
    const appliedAll = runCli(["prune", "--path", repoDir, "--apply"], env);
    assert.equal(appliedAll.status, 0);
    assert.equal(appliedAll.json.deleted, 1);
    assert.equal(existsSync(orphanRecent), false);
    assert.equal(existsSync(join(branchesDir, "main.md")), true);
    assert.equal(existsSync(detachedHandoff), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prune and doctor fail-closed when checkout is missing or slug is invalid", () => {
  const root = makeTempRoot("llmyard-r1-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const movedDir = join(root, "app-moved");
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    const env = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", repoDir], env).status, 0);

    const branchesDir = join(yardDir, "state", "app", "branches");
    mkdirSync(branchesDir, { recursive: true });
    const liveHandoff = join(branchesDir, "main.md");
    writeFileSync(liveHandoff, "# main\n", "utf8");

    // Move checkout so projectAbs is missing
    renameSync(repoDir, movedDir);

    const pruneRes = runCli(["prune", "app", "--apply"], env);
    assert.equal(pruneRes.status, 0);
    assert.equal(pruneRes.json.orphaned, 0);
    assert.equal(pruneRes.json.deleted, 0);
    assert.equal(existsSync(liveHandoff), true);

    const docRes = runCli(["doctor"], env);
    assert.equal(docRes.status, 1);
    assert.equal(docRes.json.findings.some((f) => f.code === "orphaned_handoffs"), false);

    // O8: invalid slug in yard.yaml is skipped by prune --apply
    const outsideBranches = join(root, "outside", "branches");
    mkdirSync(outsideBranches, { recursive: true });
    const outsideFile = join(outsideBranches, "keep.md");
    writeFileSync(outsideFile, "# keep\n", "utf8");
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
projects:
  - id: ../../outside
    path: ${movedDir}
`,
      "utf8",
    );
    const invalidSlugPrune = runCli(["prune", "--apply"], env);
    assert.equal(invalidSlugPrune.status, 0);
    assert.equal(invalidSlugPrune.json.deleted, 0);
    assert.equal(existsSync(outsideFile), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("formatResumeMarkdown enforces true newline budget and collapses multi-line llmtop.reason", () => {
  const root = makeTempRoot("llmyard-r2-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    const envBase = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", repoDir], envBase).status, 0);

    // Create >200 modified tracked files so diff_stat_unstaged has >200 embedded newlines
    for (let i = 0; i < 210; i++) {
      writeFileSync(join(repoDir, `f-${String(i).padStart(3, "0")}.txt`), `v1-${i}\n`, "utf8");
    }
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "bulk"], { cwd: repoDir, stdio: "ignore" });
    for (let i = 0; i < 210; i++) {
      writeFileSync(join(repoDir, `f-${String(i).padStart(3, "0")}.txt`), `v2-${i}\n`, "utf8");
    }

    const mockLlmtopErr = `#!${process.execPath}
process.stderr.write("\\n  \\nCommand failed: llmtop sessions\\nusage line 1\\nusage line 2\\n" + "x".repeat(220) + "\\n");
process.exit(2);
`;
    const mockGl = `#!${process.execPath}
process.exit(0);
`;
    writeFileSync(join(binDir, "llmtop"), mockLlmtopErr, "utf8");
    writeFileSync(join(binDir, "gitleaks"), mockGl, "utf8");
    chmodSync(join(binDir, "llmtop"), 0o755);
    chmodSync(join(binDir, "gitleaks"), 0o755);
    const sysGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    symlinkSync(sysGit, join(binDir, "git"));

    const env = { LLMYARD_HOME: yardDir, PATH: binDir };
    const md = runCli(["resume", "--path", repoDir], env);
    assert.equal(md.status, 0);
    const mdLines = md.stdout.trimEnd().split("\n");
    assert.ok(mdLines.length <= 150, `expected <= 150 lines, got ${mdLines.length}`);

    const brief = runCli(["resume", "--path", repoDir, "--brief"], env);
    assert.equal(brief.status, 0);
    const briefLines = brief.stdout.trimEnd().split("\n");
    assert.ok(briefLines.length <= 55, `expected <= 55 lines, got ${briefLines.length}`);
    const llmtopLine = briefLines.find((l) => l.startsWith("- llmtop: unavailable ("));
    assert.ok(llmtopLine);
    assert.ok(llmtopLine.includes("Command failed:"));
    assert.ok(!llmtopLine.includes("usage line 1"));
    assert.ok(llmtopLine.length <= 200);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("llmtop.session.title redaction, combined-scan fail-closed, and --cwd uses git toplevel", () => {
  const root = makeTempRoot("llmyard-r3-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const subDir = join(repoDir, "packages", "sub");
    const binDir = join(root, "bin");
    mkdirSync(subDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    assert.equal(runCli(["attach", repoDir], { LLMYARD_HOME: yardDir }).status, 0);
    writeFileSync(join(yardDir, "OWNER.md"), "# Owner\n- Prefer clean code.\n", "utf8");

    const awsKey = ["AKIA", "Z5FR", "X3T6", "NQWZ", "7E2K"].join("");
    const mockLlmtop = `#!${process.execPath}
const cwdArg = process.argv[process.argv.indexOf("--cwd") + 1];
console.log(JSON.stringify({
  cwd: cwdArg,
  sessions: [{
    id: "sess-title",
    provider: "claude",
    cwd: cwdArg,
    title: "deploy with ${awsKey} now",
    tail: { last_user: "hello", last_assistant: "world" }
  }]
}));
`;
    const mockGitleaks = `#!${process.execPath}
let data = "";
process.stdin.on("data", (c) => data += c);
process.stdin.on("end", () => {
  if (/AKIA[0-9A-Z]{16}/.test(data)) process.exit(1);
  process.exit(0);
});
`;
    writeFileSync(join(binDir, "llmtop"), mockLlmtop, "utf8");
    writeFileSync(join(binDir, "gitleaks"), mockGitleaks, "utf8");
    chmodSync(join(binDir, "llmtop"), 0o755);
    chmodSync(join(binDir, "gitleaks"), 0o755);
    const sysGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    symlinkSync(sysGit, join(binDir, "git"));

    const env = { LLMYARD_HOME: yardDir, PATH: binDir };
    const resJson = runCli(["resume", "--path", subDir, "--json"], env);
    assert.equal(resJson.status, 0);
    // O5: --cwd passed to llmtop is git toplevel, not subDir
    assert.equal(resJson.json.llmtop.session.cwd, repoDir);
    // R3: title redacted in --json
    assert.equal(resJson.json.redaction.status, "redacted");
    assert.match(resJson.json.redaction.reason, /llmtop\.session\.title/);
    assert.match(resJson.json.llmtop.session.title, /REDACTED/);
    assert.doesNotMatch(resJson.json.llmtop.session.title, new RegExp(awsKey));
    assert.match(resJson.json.owner, /Prefer clean code/);

    // R3: secret absent from Markdown too
    const resMd = runCli(["resume", "--path", subDir], env);
    assert.equal(resMd.status, 0);
    assert.doesNotMatch(resMd.stdout, new RegExp(awsKey));

    // O2: combined scan flags leak (contains "---" separator), individual fields are clean -> fail-closed all
    const mockGitleaksCombinedOnly = `#!${process.execPath}
let data = "";
process.stdin.on("data", (c) => data += c);
process.stdin.on("end", () => {
  if (data.includes("\\n\\n---\\n\\n")) process.exit(1);
  process.exit(0);
});
`;
    writeFileSync(join(binDir, "gitleaks"), mockGitleaksCombinedOnly, "utf8");
    chmodSync(join(binDir, "gitleaks"), 0o755);
    const resO2 = runCli(["resume", "--path", subDir, "--json"], env);
    assert.equal(resO2.status, 0);
    assert.equal(resO2.json.redaction.status, "redacted");
    assert.match(resO2.json.owner, /REDACTED/);
    assert.match(resO2.json.llmtop.session.title, /REDACTED/);
    assert.match(resO2.json.llmtop.session.tail.last_user, /REDACTED/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resume, doctor, and prune do not modify .git/index mtime", () => {
  const root = makeTempRoot("llmyard-r4-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    const env = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", repoDir], env).status, 0);

    // Touch tracked README.md so its mtime is newer than .git/index (triggers refresh in porcelain diff/status)
    const indexPath = join(repoDir, ".git", "index");
    const beforeMtime = statSync(indexPath).mtimeMs;
    const future = new Date(Date.now() + 5000);
    utimesSync(join(repoDir, "README.md"), future, future);

    assert.equal(runCli(["resume", "--path", repoDir, "--diff", "--json"], env).status, 0);
    assert.equal(statSync(indexPath).mtimeMs, beforeMtime);

    runCli(["doctor"], env);
    assert.equal(statSync(indexPath).mtimeMs, beforeMtime);

    assert.equal(runCli(["prune", "app"], env).status, 0);
    assert.equal(statSync(indexPath).mtimeMs, beforeMtime);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("git reset --hard HEAD~1 marks handoff stale and parseHandoffHead uses last valid footer head", () => {
  const root = makeTempRoot("llmyard-r5-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    const env = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", repoDir], env).status, 0);

    // Make second commit and write handoff pointing to it (with an earlier bogus head: added line)
    writeFileSync(join(repoDir, "a.txt"), "one\n", "utf8");
    execFileSync("git", ["add", "a.txt"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "second"], { cwd: repoDir, stdio: "ignore" });
    const secondSha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();

    const branchesDir = join(yardDir, "state", "app", "branches");
    mkdirSync(branchesDir, { recursive: true });
    writeFileSync(
      join(branchesDir, "main.md"),
      `# Handoff\nhead: added\nhead: deadbeef\n\nhead: ${secondSha}\n`,
      "utf8",
    );

    const fresh = runCli(["resume", "--path", repoDir, "--json"], env);
    assert.equal(fresh.status, 0);
    assert.equal(fresh.json.handoff.handoff_head, secondSha);
    assert.equal(fresh.json.handoff.stale, false);
    assert.equal(fresh.json.handoff.commits_since, 0);
    assert.equal(fresh.json.handoff.commits_behind, 0);

    // Move HEAD backwards
    execFileSync("git", ["reset", "--hard", "HEAD~1"], { cwd: repoDir, stdio: "ignore" });
    const resetRes = runCli(["resume", "--path", repoDir, "--json"], env);
    assert.equal(resetRes.status, 0);
    assert.equal(resetRes.json.handoff.stale, true);
    assert.equal(resetRes.json.handoff.commits_since, 0);
    assert.equal(resetRes.json.handoff.commits_behind, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("branchKeyFor produces collision-free keys for detached worktrees, detached-*, and a_/b vs a/_b", () => {
  const root = makeTempRoot("llmyard-r6-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const wtParent1 = join(root, "p1", "wt");
    const wtParent2 = join(root, "p2", "wt");
    const wtDet2 = join(root, "wt2");
    const wtBranchDet2 = join(root, "b-det-wt2");
    const wtA1 = join(root, "b-a1");
    const wtA2 = join(root, "b-a2");
    mkdirSync(join(root, "p1"), { recursive: true });
    mkdirSync(join(root, "p2"), { recursive: true });

    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    const env = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", repoDir], env).status, 0);

    execFileSync("git", ["worktree", "add", "--detach", wtParent1, "main"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "--detach", wtParent2, "main"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "--detach", wtDet2, "main"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "-b", "detached-wt2", wtBranchDet2, "main"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "-b", "a_/b", wtA1, "main"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "-b", "a/_b", wtA2, "main"], { cwd: repoDir, stdio: "ignore" });

    const keys = [wtParent1, wtParent2, wtDet2, wtBranchDet2, wtA1, wtA2].map((p) => {
      const r = runCli(["resolve", "--path", p], env);
      assert.equal(r.status, 0);
      return r.json.handoff;
    });
    assert.equal(new Set(keys).size, keys.length, `expected all keys distinct: ${keys.join(", ")}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("symlinked CLAUDE.md -> AGENTS.md committed has no managed_block_uncommitted warning; --yard before resume exits 0", () => {
  const root = makeTempRoot("llmyard-r7-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    initGitRepo(repoDir);
    writeFileSync(join(repoDir, "AGENTS.md"), "# Agents\n", "utf8");
    symlinkSync("AGENTS.md", join(repoDir, "CLAUDE.md"));
    execFileSync("git", ["add", "AGENTS.md", "CLAUDE.md"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "symlink"], { cwd: repoDir, stdio: "ignore" });

    assert.equal(runCli(["init", yardDir]).status, 0);
    const env = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", repoDir], env).status, 0);

    // Uncommitted managed block -> warns managed_block_uncommitted
    const docUncommitted = runCli(["doctor"], env);
    assert.ok(docUncommitted.json.findings.some((f) => f.code === "managed_block_uncommitted"));

    // Commit AGENTS.md -> no managed_block_uncommitted warning
    execFileSync("git", ["add", "AGENTS.md"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "commit block"], { cwd: repoDir, stdio: "ignore" });
    const docCommitted = runCli(["doctor"], env);
    assert.equal(
      docCommitted.json.findings.some((f) => f.code === "managed_block_uncommitted"),
      false,
    );

    // O1: --yard <dir> before resume --bogus still exits 0
    const bogusResume = runCli(["--yard", yardDir, "resume", "--bogus"]);
    assert.equal(bogusResume.status, 0);
    assert.ok(bogusResume.json?.error);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("nested repo returns branch/handoff null, does not clobber outer main.md, and prune/doctor survive dangling symlink", () => {
  const root = makeTempRoot("llmyard-n1-");
  try {
    const yardDir = join(root, "yard");
    const outerRepo = join(root, "outer");
    const nestedRepo = join(outerRepo, "sub");
    initGitRepo(outerRepo);
    initGitRepo(nestedRepo);

    assert.equal(runCli(["init", yardDir]).status, 0);
    const env = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["attach", outerRepo], env).status, 0);

    // Write outer main.md handoff
    const branchesDir = join(yardDir, "state", "outer", "branches");
    mkdirSync(branchesDir, { recursive: true });
    const outerMain = join(branchesDir, "main.md");
    writeFileSync(outerMain, "# outer main handoff\n", "utf8");

    // Resolve inside nested repo on main and on dev
    const resMain = runCli(["resolve", "--path", nestedRepo], env);
    assert.equal(resMain.status, 0);
    assert.equal(resMain.json.id, "outer");
    assert.equal(resMain.json.branch, null);
    assert.equal(resMain.json.handoff, null);

    execFileSync("git", ["checkout", "-b", "dev"], { cwd: nestedRepo, stdio: "ignore" });
    const resDev = runCli(["resolve", "--path", nestedRepo], env);
    assert.equal(resDev.status, 0);
    assert.equal(resDev.json.id, "outer");
    assert.equal(resDev.json.branch, null);
    assert.equal(resDev.json.handoff, null);
    assert.equal(existsSync(join(branchesDir, "dev.md")), false);
    assert.equal(readFileSync(outerMain, "utf8"), "# outer main handoff\n");

    const nestedResume = runCli(["resume", "--path", nestedRepo], env);
    assert.equal(nestedResume.status, 0);
    assert.ok(nestedResume.stdout.includes("- handoff: none (nested repo; not tracked)"));

    // O-N6: dangling symlink in branches/ must not crash doctor or prune
    symlinkSync(join(root, "missing-target.md"), join(branchesDir, "dangling.md"));
    const docRes = runCli(["doctor"], env);
    assert.equal(docRes.status, 0);

    const pruneRes = runCli(["prune", "outer", "--apply"], env);
    assert.equal(pruneRes.status, 0);
    assert.equal(pruneRes.json.deleted, 0);
    assert.equal(existsSync(outerMain), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("over-budget resume preserves handoff first and head: lines, formats +X/-Y stale, and accepts 64-char head", () => {
  const root = makeTempRoot("llmyard-n2-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    initGitRepo(repoDir);

    // Create 150 tracked files and commit, then add a second commit so we can test staleness
    for (let i = 0; i < 150; i++) {
      writeFileSync(join(repoDir, `f-${String(i).padStart(3, "0")}.txt`), `v1-${i}\n`, "utf8");
    }
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "bulk"], { cwd: repoDir, stdio: "ignore" });
    const firstSha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();

    writeFileSync(join(repoDir, "f-000.txt"), "v2-0\n", "utf8");
    execFileSync("git", ["add", "f-000.txt"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "second"], { cwd: repoDir, stdio: "ignore" });

    // Modify all 150 files in working tree
    for (let i = 0; i < 150; i++) {
      writeFileSync(join(repoDir, `f-${String(i).padStart(3, "0")}.txt`), `dirty-${i}\n`, "utf8");
    }

    // Create 3 sibling worktrees
    for (let w = 1; w <= 3; w++) {
      execFileSync("git", ["worktree", "add", "-b", `wt-${w}`, join(root, `wt-${w}`), "main"], {
        cwd: repoDir,
        stdio: "ignore",
      });
    }

    assert.equal(runCli(["init", yardDir]).status, 0);
    assert.equal(runCli(["attach", repoDir], { LLMYARD_HOME: yardDir }).status, 0);

    writeFileSync(join(yardDir, "OWNER.md"), "# Owner\n- Prefer small diffs.\n", "utf8");
    const stateDir = join(yardDir, "state", "app");
    writeFileSync(join(stateDir, "CONTEXT.md"), "# Project Context\n- Important invariant.\n", "utf8");
    const branchesDir = join(stateDir, "branches");
    mkdirSync(branchesDir, { recursive: true });
    const handoffFirst = "# Handoff: critical recovery note";
    const handoffNotes = Array.from({ length: 40 }, (_, idx) => `- note ${idx + 1}: checkpoint detail`);
    const handoffLastNote = handoffNotes[handoffNotes.length - 1];
    const handoffLast = `head: ${firstSha}`;
    writeFileSync(
      join(branchesDir, "main.md"),
      [handoffFirst, ...handoffNotes, handoffLast, ""].join("\n"),
      "utf8",
    );

    const multiTail = Array.from({ length: 12 }, (_, idx) => `tail-line-${idx}`).join("\n");
    const mockLlmtop = `#!${process.execPath}
console.log(JSON.stringify({
  cwd: process.cwd(),
  sessions: [{
    id: "sess-n2",
    provider: "claude",
    title: "Over-budget test",
    tail: { last_user: ${JSON.stringify(multiTail)}, last_assistant: ${JSON.stringify(multiTail)} }
  }]
}));
`;
    const mockGl = `#!${process.execPath}
process.exit(0);
`;
    writeFileSync(join(binDir, "llmtop"), mockLlmtop, "utf8");
    writeFileSync(join(binDir, "gitleaks"), mockGl, "utf8");
    chmodSync(join(binDir, "llmtop"), 0o755);
    chmodSync(join(binDir, "gitleaks"), 0o755);
    const sysGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    symlinkSync(sysGit, join(binDir, "git"));

    const env = { LLMYARD_HOME: yardDir, PATH: binDir };

    // Default (--diff) <= 150 lines, preserves handoff first + head: lines and [STALE: +1/-0 ...]
    const defRes = runCli(["resume", "--path", repoDir, "--diff"], env);
    assert.equal(defRes.status, 0);
    const defLines = defRes.stdout.trimEnd().split("\n");
    assert.ok(defLines.length <= 150, `expected <= 150 lines, got ${defLines.length}`);
    assert.ok(defRes.stdout.includes(handoffFirst), "default mode missing handoff first line");
    assert.ok(defRes.stdout.includes(handoffLastNote), "default mode missing handoff last note line");
    assert.ok(defRes.stdout.includes(handoffLast), "default mode missing handoff head: line");
    assert.ok(defRes.stdout.includes("[STALE: +1/-0 since "), "default mode missing +1/-0 stale note");

    // Brief (--brief --diff) <= 55 lines, preserves handoff first, last note, and head: lines
    const briefRes = runCli(["resume", "--path", repoDir, "--brief", "--diff"], env);
    assert.equal(briefRes.status, 0);
    const briefLines = briefRes.stdout.trimEnd().split("\n");
    assert.ok(briefLines.length <= 55, `expected <= 55 lines, got ${briefLines.length}`);
    assert.ok(briefRes.stdout.includes(handoffFirst), "brief mode missing handoff first line");
    assert.ok(briefRes.stdout.includes(handoffLastNote), "brief mode missing handoff last note line");
    assert.ok(briefRes.stdout.includes(handoffLast), "brief mode missing handoff head: line");

    // O-N4: 64-char hex head: footer is parsed as handoff_head
    const fakeSha256 = "a".repeat(64);
    writeFileSync(
      join(branchesDir, "main.md"),
      `${handoffFirst}\nhead: ${fakeSha256}\n`,
      "utf8",
    );
    const sha256Res = runCli(["resume", "--path", repoDir, "--json"], env);
    assert.equal(sha256Res.status, 0);
    assert.equal(sha256Res.json.handoff.handoff_head, fakeSha256);
    assert.equal(sha256Res.json.handoff.stale, true);
    const sha256Md = runCli(["resume", "--path", repoDir], env);
    assert.ok(sha256Md.stdout.includes(`[STALE: unresolvable since ${fakeSha256}]`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("branchKeyFor prevents crafted hash-suffix collisions and caps key length <= 180", () => {
  const k1 = branchKeyFor("a@b", "/tmp/repo");
  const k2 = branchKeyFor(k1, "/tmp/repo");
  assert.notEqual(k1, k2, `crafted branch ${k1} must not collide with a@b`);

  const longBranch = Array.from({ length: 90 }, () => "a").join("/") + "/z";
  const longKey = branchKeyFor(longBranch, "/tmp/repo");
  assert.ok(longKey.length <= 140, `expected key length <= 140, got ${longKey.length}`);
  assert.match(longKey, /-[0-9a-f]{8}$/);
});

test("cluster create, set, rm, and delete manage clusters idempotently, preserve comments, and block deletion while referenced", () => {
  const root = mkdtempSync(join(tmpdir(), "llmyard-cluster-cli-"));
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const wikiDir = join(root, "wiki-robotics");
    mkdirSync(wikiDir, { recursive: true });
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);

    // Add a YAML comment to verify preservation.
    const yardYamlPath = join(yardDir, "yard.yaml");
    writeFileSync(yardYamlPath, `# keep-this-comment\n${readFileSync(yardYamlPath, "utf8")}`, "utf8");

    // Missing rule or wiki directory fails cleanly.
    const missingRule = runCli(["cluster", "create", "robotics", "--rule", "nonexistent"], { LLMYARD_HOME: yardDir });
    assert.equal(missingRule.status, 1);
    assert.match(missingRule.json.error, /does not exist/);

    const missingWiki = runCli(["cluster", "create", "robotics", "--wiki", join(root, "no-such-wiki")], {
      LLMYARD_HOME: yardDir,
    });
    assert.equal(missingWiki.status, 1);
    assert.match(missingWiki.json.error, /Wiki directory does not exist/);

    const missingCommaRule = runCli(["cluster", "create", "robotics", "--rules", "evidence,nonexistent"], { LLMYARD_HOME: yardDir });
    assert.equal(missingCommaRule.status, 1);
    assert.match(missingCommaRule.json.error, /does not exist/);

    // Invalid slugs, unknown subcommand, missing <name>, extra positional, disallowed flags, and empty-string flags fail cleanly.
    assert.match(
      runCli(["cluster", "create", "../x"], { LLMYARD_HOME: yardDir }).json.error,
      /Invalid cluster name/,
    );
    assert.match(
      runCli(["cluster", "delete", "../x"], { LLMYARD_HOME: yardDir }).json.error,
      /Invalid cluster name/,
    );
    assert.match(
      runCli(["cluster", "bogus"], { LLMYARD_HOME: yardDir }).json.error,
      /Unknown cluster subcommand/,
    );
    assert.match(
      runCli(["cluster", "set"], { LLMYARD_HOME: yardDir }).json.error,
      /cluster set requires <name>/,
    );
    assert.match(
      runCli(["cluster", "create"], { LLMYARD_HOME: yardDir }).json.error,
      /cluster create requires <name>/,
    );
    assert.match(
      runCli(["cluster", "create", "robotics", "extra"], { LLMYARD_HOME: yardDir }).json.error,
      /extra argument/,
    );
    assert.match(
      runCli(["cluster", "create", "robotics", "--cluster", "x"], { LLMYARD_HOME: yardDir }).json.error,
      /does not accept --cluster/,
    );
    assert.match(
      runCli(["cluster", "delete", "robotics", "--rule", "evidence"], { LLMYARD_HOME: yardDir }).json.error,
      /does not accept --rule/,
    );
    assert.match(
      runCli(["attach", repoDir, "--cluster", ""], { LLMYARD_HOME: yardDir }).json.error,
      /--cluster cannot be empty/,
    );
    assert.match(
      runCli(["cluster", "create", "robotics", "--email", ""], { LLMYARD_HOME: yardDir }).json.error,
      /--email cannot be empty/,
    );
    assert.match(
      runCli(["cluster", "create", "robotics", "--rules", ""], { LLMYARD_HOME: yardDir }).json.error,
      /--rules cannot be empty/,
    );
    assert.match(
      runCli(["cluster", "create", "robotics", "--rules", "evidence,"], { LLMYARD_HOME: yardDir }).json.error,
      /--rules contains an empty rule name/,
    );

    // Create cluster with cwd-relative --wiki and duplicate --rule.
    const created = runCli(
      ["cluster", "create", "robotics", "--rule", "git-workflow", "--rule", "git-workflow", "--wiki", "wiki-robotics", "--email", "bot@example.com"],
      { LLMYARD_HOME: yardDir },
      root,
    );
    assert.equal(created.status, 0, created.stderr);
    assert.equal(created.json.action, "created");
    assert.deepEqual(created.json.config.rules, ["git-workflow"]);
    assert.equal(created.json.config.email, "bot@example.com");
    assert.equal(created.json.config.wiki, "../wiki-robotics");

    // Creating an already-existing cluster errors and points to cluster set.
    const dupCreate = runCli(["cluster", "create", "robotics"], { LLMYARD_HOME: yardDir });
    assert.equal(dupCreate.status, 1);
    assert.match(dupCreate.json.error, /already exists; use "llmyard cluster set robotics"/);

    // Idempotent re-run of set reports unchanged.
    const unchanged = runCli(["cluster", "set", "robotics"], { LLMYARD_HOME: yardDir });
    assert.equal(unchanged.status, 0);
    assert.equal(unchanged.json.action, "unchanged");

    // Partial update preserves wiki/rules and updates email.
    const updated = runCli(["cluster", "set", "robotics", "--email", "team@example.com"], { LLMYARD_HOME: yardDir });
    assert.equal(updated.status, 0);
    assert.equal(updated.json.action, "updated");
    assert.deepEqual(updated.json.config.rules, ["git-workflow"]);
    assert.equal(updated.json.config.email, "team@example.com");
    assert.equal(updated.json.config.wiki, "../wiki-robotics");

    // cluster rm without property flags errors and points to cluster delete.
    const rmNoFlags = runCli(["cluster", "rm", "robotics"], { LLMYARD_HOME: yardDir });
    assert.equal(rmNoFlags.status, 1);
    assert.match(rmNoFlags.json.error, /requires at least one property flag/);
    assert.match(rmNoFlags.json.error, /llmyard cluster delete robotics/);

    // Remove individual fields with cluster rm (bare --rules before another flag).
    const cleared = runCli(["cluster", "rm", "robotics", "--rules", "--wiki"], { LLMYARD_HOME: yardDir });
    assert.equal(cleared.status, 0, cleared.stderr);
    assert.equal(cleared.json.config.wiki, undefined);
    assert.equal(cleared.json.config.rules, undefined);
    assert.equal(cleared.json.config.email, "team@example.com");
    const yamlAfterClear = readFileSync(yardYamlPath, "utf8");
    assert.doesNotMatch(yamlAfterClear, /wiki:/);
    assert.doesNotMatch(yamlAfterClear, /rules:/);

    // Attach repo to cluster, verify cluster delete is blocked while referenced.
    assert.equal(runCli(["attach", repoDir, "--cluster", "robotics"], { LLMYARD_HOME: yardDir }).status, 0);
    const delBlocked = runCli(["cluster", "delete", "robotics"], { LLMYARD_HOME: yardDir });
    assert.equal(delBlocked.status, 1);
    assert.match(delBlocked.json.error, /still referenced by project\(s\): app/);
    assert.match(delBlocked.json.error, /llmyard project rm <id> --cluster/);

    // Remove cluster from project via project rm, then delete cluster cleanly and verify yard.yaml + doctor.
    const detachedCluster = runCli(["project", "rm", "app", "--cluster"], { LLMYARD_HOME: yardDir });
    assert.equal(detachedCluster.status, 0, detachedCluster.stderr);
    assert.equal(detachedCluster.json.cluster, null);

    const delOk = runCli(["cluster", "delete", "robotics"], { LLMYARD_HOME: yardDir });
    assert.equal(delOk.status, 0);
    assert.equal(delOk.json.deleted, true);
    const yamlAfterDel = readFileSync(yardYamlPath, "utf8");
    assert.match(yamlAfterDel, /# keep-this-comment/);
    assert.doesNotMatch(yamlAfterDel, /robotics:/);

    const docAfterDel = runCli(["doctor"], { LLMYARD_HOME: yardDir });
    assert.equal(docAfterDel.status, 0);
    assert.equal(docAfterDel.json.ok, true);

    // Existing cluster with explicit `rules: []` in YAML reports unchanged when run without flags.
    writeFileSync(
      yardYamlPath,
      readFileSync(yardYamlPath, "utf8").replace("clusters: {}", "clusters:\n  empty-rules:\n    rules: []\n  123:\n    rules: [evidence]"),
      "utf8",
    );
    const emptyRulesUnchanged = runCli(["cluster", "set", "empty-rules"], { LLMYARD_HOME: yardDir });
    assert.equal(emptyRulesUnchanged.status, 0);
    assert.equal(emptyRulesUnchanged.json.action, "unchanged");

    // Unquoted numeric cluster key (123:) updates and deletes cleanly.
    const numUpdated = runCli(["cluster", "set", "123", "--email", "num@example.com"], { LLMYARD_HOME: yardDir });
    assert.equal(numUpdated.status, 0, numUpdated.stderr);
    assert.equal(numUpdated.json.action, "updated");
    assert.equal(numUpdated.json.config.email, "num@example.com");

    const numDel = runCli(["cluster", "delete", "123"], { LLMYARD_HOME: yardDir });
    assert.equal(numDel.status, 0, numDel.stderr);
    assert.equal(numDel.json.deleted, true);
    assert.doesNotMatch(readFileSync(yardYamlPath, "utf8"), /^\s*123:/m);

    // Deleting unknown cluster errors.
    assert.equal(runCli(["cluster", "delete", "robotics"], { LLMYARD_HOME: yardDir }).status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("project set and rm update properties by id or root path and fall back to cluster/yard defaults", () => {
  const root = mkdtempSync(join(tmpdir(), "llmyard-project-cli-"));
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const clusterWiki = join(root, "cluster-wiki");
    const projWiki = join(root, "proj-wiki");
    mkdirSync(clusterWiki, { recursive: true });
    mkdirSync(projWiki, { recursive: true });
    initGitRepo(repoDir);
    mkdirSync(join(repoDir, "sub"));
    assert.equal(runCli(["init", yardDir]).status, 0);

    assert.equal(
      runCli(["cluster", "create", "studio", "--rule", "evidence", "--wiki", clusterWiki, "--email", "cluster@example.com"], {
        LLMYARD_HOME: yardDir,
      }).status,
      0,
    );

    const a1 = runCli(
      ["attach", repoDir, "--cluster", "studio", "--rule", "verification", "--wiki", projWiki, "--email", "proj@example.com"],
      { LLMYARD_HOME: yardDir },
    );
    assert.equal(a1.status, 0, a1.stderr);
    assert.equal(a1.json.email, "proj@example.com");
    assert.equal(a1.json.wiki, realpathSync(projWiki));
    assert.equal(a1.json.rule_files.length, 3);

    // project rm without flags or with inside-project path fails cleanly.
    const rmNoFlags = runCli(["project", "rm", "app"], { LLMYARD_HOME: yardDir });
    assert.equal(rmNoFlags.status, 1);
    assert.match(rmNoFlags.json.error, /requires at least one property flag/);
    assert.match(rmNoFlags.json.error, /llmyard detach app/);

    const inside = runCli(["project", "set", join(repoDir, "sub"), "--email", "x@y.z"], { LLMYARD_HOME: yardDir });
    assert.equal(inside.status, 1);
    assert.match(inside.json.error, /Path is inside project "app"/);

    // Remove project overrides by root path -> falls back to cluster email/wiki/rules and updates repo-local git user.email.
    const rmOverrides = runCli(["project", "rm", repoDir, "--email", "--wiki", "--rules"], { LLMYARD_HOME: yardDir });
    assert.equal(rmOverrides.status, 0, rmOverrides.stderr);
    assert.equal(rmOverrides.json.action, "updated");
    assert.equal(rmOverrides.json.resolved_email, "cluster@example.com");
    assert.deepEqual(rmOverrides.json.config, {});
    const gitEmail = execFileSync("git", ["-C", repoDir, "config", "--local", "user.email"], { encoding: "utf8" }).trim();
    assert.equal(gitEmail, "cluster@example.com");

    const res = runCli(["resolve", "--path", repoDir], { LLMYARD_HOME: yardDir });
    assert.equal(res.status, 0);
    assert.equal(res.json.email, "cluster@example.com");
    assert.equal(res.json.wiki, realpathSync(clusterWiki));
    assert.deepEqual(
      res.json.rule_files.map((f) => f.split("/").pop()),
      ["base.md", "evidence.md"],
    );

    // project set by id adds rules (comma-separated with spaces) and sets email.
    const pSet = runCli(
      ["project", "set", "app", "--rules", "verification, review", "--email", "new@example.com"],
      { LLMYARD_HOME: yardDir },
    );
    assert.equal(pSet.status, 0, pSet.stderr);
    assert.equal(pSet.json.action, "updated");
    assert.deepEqual(pSet.json.config.rules, ["verification", "review"]);
    assert.equal(pSet.json.resolved_email, "new@example.com");
    assert.equal(
      execFileSync("git", ["-C", repoDir, "config", "--local", "user.email"], { encoding: "utf8" }).trim(),
      "new@example.com",
    );

    // Missing --wiki on project set fails cleanly.
    const badWiki = runCli(["project", "set", "app", "--wiki", join(root, "missing-wiki")], { LLMYARD_HOME: yardDir });
    assert.equal(badWiki.status, 1);
    assert.match(badWiki.json.error, /Wiki directory does not exist/);

    // Removing email when neither cluster nor Yard has an email sets resolved_email=null and keeps existing git config user.email.
    assert.equal(runCli(["cluster", "rm", "studio", "--email"], { LLMYARD_HOME: yardDir }).status, 0);
    const pNoEmail = runCli(["project", "rm", "app", "--email"], { LLMYARD_HOME: yardDir });
    assert.equal(pNoEmail.status, 0, pNoEmail.stderr);
    assert.equal(pNoEmail.json.resolved_email, null);
    const preservedGitEmail = execFileSync("git", ["-C", repoDir, "config", "--local", "user.email"], {
      encoding: "utf8",
    }).trim();
    assert.equal(preservedGitEmail, "new@example.com");

    const doc = runCli(["doctor"], { LLMYARD_HOME: yardDir });
    assert.equal(doc.status, 0);
    assert.equal(doc.json.ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cluster/project set and rm merge and remove rules cleanly via --rule and --rules", () => {
  const root = mkdtempSync(join(tmpdir(), "llmyard-rules-merge-rm-"));
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);

    // Cluster: create with evidence, set merges verification + evidence (deduped), rm removes specific rules.
    assert.equal(runCli(["cluster", "create", "studio", "--rule", "evidence"], { LLMYARD_HOME: yardDir }).status, 0);
    const cAdd = runCli(
      ["cluster", "set", "studio", "--rules", "verification,evidence", "--rule", "review"],
      { LLMYARD_HOME: yardDir },
    );
    assert.equal(cAdd.status, 0, cAdd.stderr);
    assert.deepEqual(cAdd.json.config.rules, ["evidence", "verification", "review"]);

    const cRm = runCli(["cluster", "rm", "studio", "--rules", "evidence, review"], { LLMYARD_HOME: yardDir });
    assert.equal(cRm.status, 0, cRm.stderr);
    assert.deepEqual(cRm.json.config.rules, ["verification"]);

    // Removing the last rule drops rules: from config.
    const cRmLast = runCli(["cluster", "rm", "studio", "--rule", "verification"], { LLMYARD_HOME: yardDir });
    assert.equal(cRmLast.status, 0, cRmLast.stderr);
    assert.equal(cRmLast.json.config.rules, undefined);

    // Conflict check: bare --rules combined with --rule on rm errors.
    const cBareAndRule = runCli(["cluster", "rm", "studio", "--rule", "evidence", "--rules"], { LLMYARD_HOME: yardDir });
    assert.equal(cBareAndRule.status, 1);
    assert.match(cBareAndRule.json.error, /cannot combine --rules \(clear all\) with specific rule names/);

    // Project: attach with comma-separated rules, merge more via project set, remove stale rule via project rm.
    const pMissingAdd = runCli(["attach", repoDir, "--rule", "nonexistent"], { LLMYARD_HOME: yardDir });
    assert.equal(pMissingAdd.status, 1);
    assert.match(pMissingAdd.json.error, /does not exist/);

    const staleRuleFile = join(yardDir, "rules", "stale-rule.md");
    writeFileSync(staleRuleFile, "# Stale\n", "utf8");
    assert.equal(
      runCli(["attach", repoDir, "--rules", "evidence,stale-rule"], { LLMYARD_HOME: yardDir }).status,
      0,
    );
    rmSync(staleRuleFile);

    const pAdd = runCli(["project", "set", "app", "--rule", "git-workflow"], { LLMYARD_HOME: yardDir });
    assert.equal(pAdd.status, 0, pAdd.stderr);
    assert.deepEqual(pAdd.json.config.rules, ["evidence", "stale-rule", "git-workflow"]);

    const pRm = runCli(["project", "rm", "app", "--rules", "stale-rule,evidence"], {
      LLMYARD_HOME: yardDir,
    });
    assert.equal(pRm.status, 0, pRm.stderr);
    assert.deepEqual(pRm.json.config.rules, ["git-workflow"]);

    // Bare --rules at end of argv clears all remaining project rules.
    const pClearAll = runCli(["project", "rm", "app", "--rules"], { LLMYARD_HOME: yardDir });
    assert.equal(pClearAll.status, 0, pClearAll.stderr);
    assert.equal(pClearAll.json.config.rules, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("commands print human-readable tree text by default, color only on demand, JSON with --json", () => {
  const root = makeTempRoot("llmyard-text-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    initGitRepo(repoDir);
    // Non-TTY stdout is uncolored; FORCE_COLOR=0 pins that even if the runner exports FORCE_COLOR.
    const env = { LLMYARD_HOME: yardDir, HOME: root, FORCE_COLOR: "0" };
    const ESC = "\x1b";

    assert.match(runCliRaw(["init", yardDir], env).stdout, /^✓ Yard initialized at ~\/yard \(created \d+ entries\)/);
    assert.match(runCliRaw(["init", yardDir], env).stdout, /already initialized/);
    assert.match(
      runCliRaw(["cluster", "create", "web", "--rule", "base"], env).stdout,
      /^✓ Cluster web created\n {2}└─ rules {2}base/,
    );

    const attach = runCliRaw(["attach", repoDir, "--cluster", "web"], env).stdout;
    assert.match(attach, /^✓ Attached app → ~\/app @web\n {2}└─ entrypoints {2}.*CLAUDE\.md \(\w+\)/);

    const projSetText = runCliRaw(["project", "set", "app", "--rule", "evidence"], env).stdout;
    assert.match(projSetText, /^✓ Project app updated\n {2}├─ cluster {2}web\n {2}└─ rules {4}evidence/);
    assert.equal(runCliRaw(["project", "rm", "app", "--rules"], env).status, 0);

    // Second project in the cluster with its own rules and an email overriding the cluster's.
    assert.equal(runCliRaw(["cluster", "set", "web", "--email", "team@example.com"], env).status, 0);
    const apiDir = join(root, "api");
    initGitRepo(apiDir);
    assert.equal(
      runCliRaw(["attach", apiDir, "--cluster", "web", "--rule", "review", "--email", "me@example.com"], env).status,
      0,
    );

    const listNoEmail = runCliRaw(["list"], env);
    assert.match(listNoEmail.stdout, /^◆ Yard {2}~\/yard\n {2}└─ providers {2}claude, codex, antigravity\n▸ Rules/);
    assert.equal(runCliRaw(["list", "--json"], env).json.email, null);
    appendFileSync(join(yardDir, "yard.yaml"), "\nemail: yard@example.com\n", "utf8");

    const list = runCliRaw(["list"], env);
    assert.equal(list.json, null);
    assert.ok(!list.stdout.includes(ESC), "no ANSI when stdout is not a TTY");
    assert.match(list.stdout, /^◆ Yard {2}~\/yard\n {2}├─ email {6}yard@example\.com\n {2}└─ providers {2}claude, codex, antigravity\n▸ Rules \(\d+\)\n {2}├─ base/);
    assert.match(
      list.stdout,
      /▸ Clusters \(1\)\n {2}└─ web\n {5}├─ rules {2}base\n {5}└─ email {2}team@example\.com\n/,
    );
    assert.match(
      list.stdout,
      /▸ Projects \(2\)\n {2}├─ app @web {2}~\/app\n {2}└─ api @web {2}~\/api\n {5}├─ rules {2}\+ review\n {5}└─ email {2}me@example\.com \(overrides web\)\n$/,
    );

    const resolveOut = runCliRaw(["resolve", "--path", repoDir], env).stdout;
    assert.match(resolveOut, /^app on main\n {2}├─ path {5}~\/app/);
    assert.match(resolveOut, /├─ rules {4}~\/yard\/rules\/base\.md/);
    assert.match(resolveOut, /└─ owner {4}/);

    assert.match(runCliRaw(["doctor"], env).stdout, /▸ Tools {2}git ✓/);
    assert.match(runCliRaw(["prune"], env).stdout, /^▸ Prune {2}\d+ handoffs? scanned, nothing to prune/);

    // FORCE_COLOR: category colors, cyan-italic clickable paths.
    const colored = runCliRaw(["list"], { ...env, FORCE_COLOR: "1" }).stdout;
    assert.ok(colored.includes(`${ESC}[33m`), "rules are yellow");
    assert.ok(colored.includes(`${ESC}[35mweb`), "clusters are magenta");
    assert.ok(colored.includes(`${ESC}]8;;file://${repoDir}`), "paths are OSC 8 links");
    assert.ok(runCliRaw(["list", "--json"], { ...env, FORCE_COLOR: "1" }).json, "--json never colored");

    // --json keeps the machine-readable contract.
    const listJson = runCliRaw(["list", "--json"], env).json;
    assert.deepEqual(listJson.projects.map((p) => p.id), ["app", "api"]);
    assert.equal(listJson.email, "yard@example.com");
    assert.deepEqual(listJson.providers, ["claude", "codex", "antigravity"]);
    assert.deepEqual(listJson.clusters, ["web"]);
    assert.deepEqual(listJson.cluster_configs, { web: { rules: ["base"], email: "team@example.com" } });
    assert.deepEqual(listJson.projects[1], {
      id: "api",
      cluster: "web",
      path: apiDir,
      rules: ["review"],
      email: "me@example.com",
    });
    assert.equal(runCliRaw(["cluster", "delete", "nope", "--json"], env).status, 1);

    // Errors: plain text on stderr by default, JSON with --json.
    const err = runCliRaw(["cluster", "set"], env);
    assert.equal(err.status, 1);
    assert.equal(err.stderr.trim(), "error: cluster set requires <name>");
    assert.match(runCliRaw(["cluster", "set", "--json"], env).json.error, /requires <name>/);

    assert.match(runCliRaw(["detach", "app"], env).stdout, /^✓ Detached app\n {2}├─ deleted {2}CLAUDE\.md\n {2}├─ deleted {2}AGENTS\.md\n {2}├─ git email {2}left unchanged\n {2}└─ state kept {2}~\/yard\/state\/app/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function setupSafetyYard(prefix) {
  const root = makeTempRoot(prefix);
  const yardDir = join(root, "yard");
  const repoDir = join(root, "app");
  initGitRepo(repoDir);
  assert.equal(runCli(["init", yardDir]).status, 0);
  return { root, yardDir, repoDir, env: { LLMYARD_HOME: yardDir } };
}

test("cluster set requires cluster to exist and suggests close names", () => {
  const { root, env } = setupSafetyYard("llmyard-create-");
  try {
    const first = runCli(["cluster", "set", "studio"], env);
    assert.equal(first.status, 1);
    assert.equal(first.json.error, 'Cluster "studio" not found; Use "llmyard cluster create studio" to create it.');
    assert.equal(runCli(["cluster", "create", "studio"], env).json.action, "created");
    assert.equal(runCli(["cluster", "set", "studio"], env).json.action, "unchanged");
    const typo = runCli(["cluster", "set", "stuido"], env);
    assert.equal(typo.status, 1);
    assert.equal(
      typo.json.error,
      'Cluster "stuido" not found; did you mean "studio"? Use "llmyard cluster create stuido" to create it.',
    );
    assert.doesNotMatch(runCli(["cluster", "set", "zzzzzz"], env).json.error, /did you mean/);
    assert.deepEqual(runCli(["list"], env).json.clusters, ["studio"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("unknown top-level keys and providers warn on reads but block writes", () => {
  const { root, yardDir, repoDir, env } = setupSafetyYard("llmyard-warn-");
  try {
    assert.equal(runCli(["attach", repoDir], env).status, 0);
    const yamlPath = join(yardDir, "yard.yaml");
    const original = readFileSync(yamlPath, "utf8");
    writeFileSync(yamlPath, `bogus_key: 1\n${original.replace(/^providers:.*$/m, "providers: [claude, claud]")}`, "utf8");

    assert.equal(runCli(["resolve", "app"], env).status, 0);
    assert.equal(runCli(["resolve", "--path", repoDir], env).json.id, "app");
    assert.equal(runCli(["list"], env).status, 0);
    assert.equal(runCli(["prune"], env).status, 0);
    const resume = runCli(["resume", "--path", repoDir, "--json"], env);
    assert.equal(resume.json.resolved.id, "app");
    assert.equal(resume.json.resolve_error, null);
    const doc = runCli(["doctor"], env);
    for (const code of ["unknown_key", "unknown_provider"]) {
      const f = doc.json.findings.find((x) => x.code === code);
      assert.ok(f, `doctor reports ${code}`);
      assert.equal(f.severity, "warning");
    }

    assert.match(runCli(["attach", repoDir], env).json.error, /Cannot modify .*Unknown/);
    assert.match(runCli(["detach", "app"], env).json.error, /Cannot modify/);
    assert.match(runCli(["cluster", "create", "x"], env).json.error, /Cannot modify/);
    assert.match(runCli(["cluster", "set", "x"], env).json.error, /Cannot modify/);
    assert.match(runCli(["cluster", "rm", "x", "--email"], env).json.error, /Cannot modify/);
    assert.match(runCli(["cluster", "delete", "x"], env).json.error, /Cannot modify/);
    assert.match(runCli(["project", "set", "app", "--email", "a@b.c"], env).json.error, /Cannot modify/);
    assert.match(runCli(["project", "rm", "app", "--email"], env).json.error, /Cannot modify/);
    assert.match(runCli(["prune", "--apply"], env).json.error, /Cannot modify/);
    assert.equal(runCli(["list"], env).json.projects.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("detach accepts only ids or exact root paths, supports --dry-run, and reports edited files", () => {
  const { root, yardDir, repoDir, env } = setupSafetyYard("llmyard-detach-");
  try {
    mkdirSync(join(repoDir, "sub"));
    writeFileSync(join(repoDir, "CLAUDE.md"), "# Mine\n\nkeep\n", "utf8");
    assert.equal(runCli(["attach", repoDir], env).status, 0);
    const yamlBefore = readFileSync(join(yardDir, "yard.yaml"), "utf8");
    const claudeBefore = readFileSync(join(repoDir, "CLAUDE.md"), "utf8");

    const inside = runCli(["detach", join(repoDir, "sub")], env);
    assert.equal(inside.status, 1);
    assert.equal(inside.json.error, 'Path is inside project "app"; pass "app" or its root path');
    assert.equal(readFileSync(join(yardDir, "yard.yaml"), "utf8"), yamlBefore);

    const dry = runCli(["detach", "app", "--dry-run"], env);
    assert.equal(dry.status, 0);
    assert.equal(dry.json.dry_run, true);
    assert.deepEqual(dry.json.removed_blocks.sort(), ["AGENTS.md", "CLAUDE.md"]);
    assert.deepEqual(dry.json.deleted_files, ["AGENTS.md"]);
    assert.equal(readFileSync(join(yardDir, "yard.yaml"), "utf8"), yamlBefore);
    assert.equal(readFileSync(join(repoDir, "CLAUDE.md"), "utf8"), claudeBefore);
    assert.ok(existsSync(join(repoDir, "AGENTS.md")));
    const dryText = runCliRaw(["detach", repoDir, "--dry-run"], { ...env, FORCE_COLOR: "0" }).stdout;
    assert.match(dryText, /Would detach app/);
    assert.match(dryText, /would edit {2}CLAUDE\.md/);
    assert.match(dryText, /would delete {2}AGENTS\.md/);
    assert.match(dryText, /git email {2}left unchanged/);

    const real = runCliRaw(["detach", repoDir], { ...env, FORCE_COLOR: "0" }).stdout;
    assert.match(real, /edited {2}CLAUDE\.md/);
    assert.match(real, /deleted {2}AGENTS\.md/);
    assert.equal(runCli(["list"], env).json.projects.length, 0);
    assert.ok(!existsSync(join(repoDir, "AGENTS.md")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor explains the gitleaks consequence when it is missing", () => {
  const { root, env } = setupSafetyYard("llmyard-gitleaks-");
  try {
    // PATH holds only git, so gitleaks is absent.
    const bin = join(root, "bin");
    mkdirSync(bin);
    symlinkSync(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), join(bin, "git"));
    const doc = runCli(["doctor"], { ...env, PATH: bin });
    const f = doc.json.findings.find((x) => x.code === "missing_recommended_tool" && x.target === "gitleaks");
    assert.ok(f, "gitleaks finding present");
    assert.match(f.message, /resume redacts handoff\/CONTEXT\/OWNER/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every command rejects flags and extra arguments it does not use", () => {
  const { root, repoDir, env } = setupSafetyYard("llmyard-strict-");
  try {
    assert.equal(runCli(["attach", repoDir], env).status, 0);
    const err = (args) => runCli(args, env).json?.error ?? "";
    assert.equal(err(["list", "--rule", "x"]), "list does not accept --rule");
    assert.equal(err(["resolve", "a", "b"]), "resolve accepts at most 1 argument");
    assert.equal(err(["resolve", "--id", "app"]), "resolve does not accept --id");
    assert.equal(err(["prune", "--id", "app"]), "prune does not accept --id");
    assert.equal(err(["doctor", "extra"]), "doctor accepts at most 0 arguments");
    assert.equal(err(["detach", "app", "--apply"]), "detach does not accept --apply");
    assert.equal(err(["init", "a", "b"]), "init accepts at most 1 argument");
    assert.equal(err(["attach", repoDir, "--dry-run"]), "attach does not accept --dry-run");
    assert.equal(err(["attach", repoDir, "extra"]), "attach accepts at most 1 argument");
    assert.equal(err(["list", "--brief"]), "list does not accept --brief");
    assert.equal(err(["detach", "app", "extra"]), "detach accepts at most 1 argument");
    assert.equal(err(["project", "bogus"]), 'Unknown project subcommand: bogus. Expected "set", "rm", or "mv".');
    assert.equal(err(["project", "set"]), "project set requires <id|root-path>");
    assert.equal(err(["project", "rm"]), "project rm requires <id|root-path>");
    assert.equal(err(["project", "set", "app", "extra"]), 'project set accepts only <id|root-path>, got extra argument "extra"');
    assert.equal(err(["project", "set", "app", "--id", "x"]), "project set does not accept --id");
    assert.match(err(["attach", repoDir, "--create"]), /Unknown option '--create'/);
    assert.match(err(["attach", repoDir, "--add-rule", "x"]), /Unknown option '--add-rule'/);
    assert.match(err(["attach", repoDir, "--rm-rule", "x"]), /Unknown option '--rm-rule'/);
    assert.match(err(["attach", repoDir, "--clear-rules"]), /Unknown option '--clear-rules'/);
    assert.match(err(["attach", repoDir, "--clear-email"]), /Unknown option '--clear-email'/);
    assert.match(err(["attach", repoDir, "--clear-wiki"]), /Unknown option '--clear-wiki'/);
    assert.match(err(["attach", repoDir, "--clear-cluster"]), /Unknown option '--clear-cluster'/);
    assert.equal(runCli(["resolve", "app"], env).json.id, "app");
    assert.equal(runCli(["prune", "app"], env).status, 0);
    assert.equal(runCli(["list", "--yard", env.LLMYARD_HOME]).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rm --rule/--rules with a rule not in the list errors; set --rule of a present rule is a no-op", () => {
  const { root, repoDir, env } = setupSafetyYard("llmyard-rmrule-");
  try {
    assert.equal(runCli(["cluster", "create", "c", "--rules", "evidence,review"], env).status, 0);
    const bad = runCli(["cluster", "rm", "c", "--rule", "x"], env);
    assert.equal(bad.status, 1);
    assert.equal(bad.json.error, 'Rule "x" is not in the current list (evidence, review)');
    const dup = runCli(["cluster", "set", "c", "--rule", "evidence"], env);
    assert.equal(dup.status, 0);
    assert.equal(dup.json.action, "unchanged");
    assert.equal(runCli(["attach", repoDir], env).status, 0);
    assert.equal(
      runCli(["project", "rm", "app", "--rule", "x"], env).json.error,
      'Rule "x" is not in the current list (none)',
    );
    assert.equal(runCli(["project", "set", "app", "--rule", "evidence"], env).status, 0);
    assert.equal(runCli(["project", "set", "app", "--rule", "evidence"], env).json.action, "unchanged");
    assert.equal(
      runCli(["project", "rm", "app", "--rule", "x"], env).json.error,
      'Rule "x" is not in the current list (evidence)',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resume reports errors as Markdown on stdout with exit 0 unless --json", () => {
  const { root, env } = setupSafetyYard("llmyard-resume-err-");
  try {
    const text = runCliRaw(["resume", "--rule", "x"], env);
    assert.equal(text.status, 0);
    assert.equal(text.stdout, "# llmyard resume\n- error: resume does not accept --rule\n");
    const extra = runCliRaw(["resume", "extra"], env);
    assert.equal(extra.status, 0);
    assert.match(extra.stdout, /^# llmyard resume\n- error: resume accepts at most 0 arguments/);
    const bogus = runCliRaw(["resume", "--bogus"], env);
    assert.equal(bogus.status, 0);
    assert.match(bogus.stdout, /^# llmyard resume\n- error: /);
    const json = runCliRaw(["resume", "--rule", "x", "--json"], env);
    assert.equal(json.status, 0);
    assert.equal(json.json.error, "resume does not accept --rule");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolve and resume flag missing rule files", () => {
  const { root, yardDir, repoDir, env } = setupSafetyYard("llmyard-missing-rule-");
  try {
    writeFileSync(join(yardDir, "rules", "temp.md"), "# T\n", "utf8");
    assert.equal(runCli(["attach", repoDir, "--rule", "temp"], env).json.missing_rule_files.length, 0);
    rmSync(join(yardDir, "rules", "temp.md"));
    const missing = join(yardDir, "rules", "temp.md");
    const res = runCli(["resolve", "app"], env);
    assert.deepEqual(res.json.missing_rule_files, [missing]);
    assert.ok(res.json.rule_files.includes(missing));
    const text = runCliRaw(["resolve", "app"], { ...env, FORCE_COLOR: "0" }).stdout;
    assert.match(text, /temp\.md \(missing\)/);
    assert.doesNotMatch(text, /base\.md \(missing\)/);
    const md = runCliRaw(["resume", "--path", repoDir], env).stdout;
    assert.match(md, /- warning: missing rule files: .*temp\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cluster email set/rm auto-syncs member repos without override and respects project overrides", () => {
  const root = makeTempRoot("llmyard-cluster-email-sync-");
  try {
    const yardDir = join(root, "yard");
    const appInherit = join(root, "app-inherit");
    const appOverride = join(root, "app-override");
    initGitRepo(appInherit);
    initGitRepo(appOverride);
    assert.equal(runCli(["init", yardDir]).status, 0);
    appendFileSync(join(yardDir, "yard.yaml"), "\nemail: yard@example.com\n", "utf8");

    assert.equal(
      runCli(["cluster", "create", "studio", "--email", "old@example.com"], { LLMYARD_HOME: yardDir }).status,
      0,
    );
    assert.equal(runCli(["attach", appInherit, "--cluster", "studio"], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(
      runCli(["attach", appOverride, "--cluster", "studio", "--email", "own@example.com"], { LLMYARD_HOME: yardDir })
        .status,
      0,
    );

    const gitEmail = (dir) =>
      execFileSync("git", ["-C", dir, "config", "--local", "user.email"], { encoding: "utf8" }).trim();
    assert.equal(gitEmail(appInherit), "old@example.com");
    assert.equal(gitEmail(appOverride), "own@example.com");

    // cluster set --email syncs appInherit, leaves appOverride untouched, and doctor stays green.
    assert.equal(
      runCli(["cluster", "set", "studio", "--email", "new@example.com"], { LLMYARD_HOME: yardDir }).status,
      0,
    );
    assert.equal(gitEmail(appInherit), "new@example.com");
    assert.equal(gitEmail(appOverride), "own@example.com");
    assert.equal(runCli(["doctor"], { LLMYARD_HOME: yardDir }).json.ok, true);

    // cluster rm --email falls back to yard email and syncs appInherit.
    assert.equal(runCli(["cluster", "rm", "studio", "--email"], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(gitEmail(appInherit), "yard@example.com");
    assert.equal(gitEmail(appOverride), "own@example.com");
    assert.equal(runCli(["doctor"], { LLMYARD_HOME: yardDir }).json.ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI parser handles flag ordering, bare --rules before target, empty positionals, and OSC 8 wiki links", () => {
  const root = makeTempRoot("llmyard-parser-edge-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const wikiDir = join(root, "wiki");
    mkdirSync(wikiDir, { recursive: true });
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);

    // Empty/whitespace positionals are rejected even when cwd is a registered project root.
    assert.equal(runCli(["attach", repoDir], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["attach", ""], { LLMYARD_HOME: yardDir }, repoDir).status, 1);
    assert.match(runCli(["attach", "   "], { LLMYARD_HOME: yardDir }, repoDir).json.error, /cannot be empty/);
    assert.equal(runCli(["detach", ""], { LLMYARD_HOME: yardDir }, repoDir).status, 1);
    assert.match(runCli(["detach", "   "], { LLMYARD_HOME: yardDir }, repoDir).json.error, /cannot be empty/);
    assert.equal(runCli(["project", "set", "", "--email", "a@b.c"], { LLMYARD_HOME: yardDir }, repoDir).status, 1);
    assert.match(
      runCli(["project", "set", "   ", "--email", "a@b.c"], { LLMYARD_HOME: yardDir }, repoDir).json.error,
      /cannot be empty/,
    );
    assert.equal(runCli(["project", "rm", "", "--email"], { LLMYARD_HOME: yardDir }, repoDir).status, 1);
    assert.match(
      runCli(["project", "rm", "   ", "--email"], { LLMYARD_HOME: yardDir }, repoDir).json.error,
      /cannot be empty/,
    );

    // Re-running attach merges rules additively.
    const reattach = runCli(["attach", repoDir, "--rules", "evidence,verification"], { LLMYARD_HOME: yardDir });
    assert.equal(reattach.status, 0);
    const reattach2 = runCli(["attach", repoDir, "--rule", "review", "--rule", "evidence"], { LLMYARD_HOME: yardDir });
    assert.deepEqual(
      reattach2.json.rule_files.map((f) => f.split("/").pop()),
      ["base.md", "evidence.md", "verification.md", "review.md"],
    );

    // Flags before `rm` and bare `--rules` before target work.
    assert.equal(
      runCli(["cluster", "create", "studio", "--rules", "evidence,review", "--email", "s@example.com", "--wiki", wikiDir], {
        LLMYARD_HOME: yardDir,
      }).status,
      0,
    );
    const rmRulesBeforeName = runCli(["cluster", "rm", "--rules", "studio"], { LLMYARD_HOME: yardDir });
    assert.equal(rmRulesBeforeName.status, 0, rmRulesBeforeName.stderr);
    assert.equal(rmRulesBeforeName.json.config.rules, undefined);

    const rmEmailFlagBeforeSub = runCli(["cluster", "--email", "rm", "studio"], { LLMYARD_HOME: yardDir });
    assert.equal(rmEmailFlagBeforeSub.status, 0, rmEmailFlagBeforeSub.stderr);
    assert.equal(rmEmailFlagBeforeSub.json.config.email, undefined);

    // project --cluster rm app and project rm --rules <rootPath> work.
    assert.equal(runCli(["project", "set", "app", "--cluster", "studio", "--wiki", wikiDir], { LLMYARD_HOME: yardDir }).status, 0);
    const pRmCluster = runCli(["project", "--cluster", "rm", "app"], { LLMYARD_HOME: yardDir });
    assert.equal(pRmCluster.status, 0, pRmCluster.stderr);
    assert.equal(pRmCluster.json.cluster, null);

    const pRmRulesByPath = runCli(["project", "rm", "--rules", repoDir], { LLMYARD_HOME: yardDir });
    assert.equal(pRmRulesByPath.status, 0, pRmRulesByPath.stderr);
    assert.equal(pRmRulesByPath.json.config.rules, undefined);

    // OSC 8 link for wiki uses absolute path when FORCE_COLOR=1.
    const colored = runCliRaw(["project", "set", "app", "--wiki", wikiDir], {
      LLMYARD_HOME: yardDir,
      HOME: root,
      FORCE_COLOR: "1",
    }).stdout;
    assert.ok(colored.includes(`\x1b]8;;file://${wikiDir}\x1b\\`), "wiki OSC 8 link should be absolute");

    // Bare --rules before `rm` works on both cluster and project.
    assert.equal(runCli(["cluster", "set", "studio", "--rules", "evidence,review"], { LLMYARD_HOME: yardDir }).status, 0);
    const cRulesBeforeRm = runCli(["cluster", "--rules", "rm", "studio"], { LLMYARD_HOME: yardDir });
    assert.equal(cRulesBeforeRm.status, 0, cRulesBeforeRm.stderr);
    assert.equal(cRulesBeforeRm.json.config.rules, undefined);

    assert.equal(runCli(["project", "set", "app", "--rules", "evidence,review"], { LLMYARD_HOME: yardDir }).status, 0);
    const pRulesBeforeRm = runCli(["project", "--rules", "rm", "app"], { LLMYARD_HOME: yardDir });
    assert.equal(pRulesBeforeRm.status, 0, pRulesBeforeRm.stderr);
    assert.equal(pRulesBeforeRm.json.config.rules, undefined);

    // Cluster named "rm" still works with `project --cluster rm set app`.
    assert.equal(runCli(["cluster", "create", "rm", "--email", "rm-cluster@example.com"], { LLMYARD_HOME: yardDir }).status, 0);
    const pSetClusterRm = runCli(["project", "--cluster", "rm", "set", "app"], { LLMYARD_HOME: yardDir });
    assert.equal(pSetClusterRm.status, 0, pSetClusterRm.stderr);
    assert.equal(pSetClusterRm.json.cluster, "rm");
    assert.equal(
      execFileSync("git", ["-C", repoDir, "config", "--local", "user.email"], { encoding: "utf8" }).trim(),
      "rm-cluster@example.com",
    );
    assert.equal(runCli(["project", "rm", "app", "--cluster"], { LLMYARD_HOME: yardDir }).status, 0);

    // cluster rm --email with no Yard fallback leaves member local git email untouched and skips missing dirs.
    assert.equal(runCli(["cluster", "set", "studio", "--email", "studio@example.com"], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["project", "set", "app", "--cluster", "studio"], { LLMYARD_HOME: yardDir }).status, 0);
    const missingMemberDir = join(root, "missing-member");
    initGitRepo(missingMemberDir);
    assert.equal(runCli(["attach", missingMemberDir, "--cluster", "studio"], { LLMYARD_HOME: yardDir }).status, 0);
    rmSync(missingMemberDir, { recursive: true, force: true });
    assert.equal(runCli(["cluster", "rm", "studio", "--email"], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(
      execFileSync("git", ["-C", repoDir, "config", "--local", "user.email"], { encoding: "utf8" }).trim(),
      "studio@example.com",
    );

    // Error priority & subcommand validation order.
    assert.equal(runCli(["list", "--rules", ""], { LLMYARD_HOME: yardDir }).json.error, "list does not accept --rules");
    assert.equal(
      runCli(["cluster", "delete", "foo", "--rules", ""], { LLMYARD_HOME: yardDir }).json.error,
      "cluster delete does not accept --rules",
    );
    assert.equal(
      runCli(["cluster", "rm", "--id", "x"], { LLMYARD_HOME: yardDir }).json.error,
      "cluster rm does not accept --id",
    );
    assert.match(
      runCli(["cluster", "bogus", "a", "b"], { LLMYARD_HOME: yardDir }).json.error,
      /Unknown cluster subcommand: bogus/,
    );

    // Missing project directory on disk: project set/rm still updates yard.yaml cleanly.
    const ghostDir = join(root, "ghost");
    initGitRepo(ghostDir);
    assert.equal(runCli(["attach", ghostDir], { LLMYARD_HOME: yardDir }).status, 0);
    rmSync(ghostDir, { recursive: true, force: true });
    const ghostSet = runCli(["project", "set", "ghost", "--email", "ghost@example.com"], { LLMYARD_HOME: yardDir });
    assert.equal(ghostSet.status, 0, ghostSet.stderr);
    assert.equal(ghostSet.json.resolved_email, "ghost@example.com");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("yard set and rm configure yard email and providers safely without auto-editing repo files", () => {
  const root = makeTempRoot("llmyard-yard-cli-");
  try {
    const yardDir = join(root, "yard");
    const appInherit = join(root, "app-inherit");
    const appCluster = join(root, "app-cluster");
    const appOverride = join(root, "app-override");
    initGitRepo(appInherit);
    initGitRepo(appCluster);
    initGitRepo(appOverride);
    assert.equal(runCli(["init", yardDir]).status, 0);

    assert.equal(runCli(["cluster", "create", "studio", "--email", "cluster@example.com"], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["attach", appInherit], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["attach", appCluster, "--cluster", "studio"], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["attach", appOverride, "--email", "own@example.com"], { LLMYARD_HOME: yardDir }).status, 0);

    const gitEmail = (dir) =>
      execFileSync("git", ["-C", dir, "config", "--local", "user.email"], { encoding: "utf8" }).trim();

    // yard set --email syncs appInherit, leaves cluster and project overrides untouched.
    const yEmail = runCli(["yard", "set", "--email", "yard@example.com"], { LLMYARD_HOME: yardDir });
    assert.equal(yEmail.status, 0, yEmail.stderr);
    assert.equal(yEmail.json.email, "yard@example.com");
    assert.equal(gitEmail(appInherit), "yard@example.com");
    assert.equal(gitEmail(appCluster), "cluster@example.com");
    assert.equal(gitEmail(appOverride), "own@example.com");

    // yard rm --email removes yard email and leaves existing repo-local git email untouched.
    const yRmEmail = runCli(["yard", "rm", "--email"], { LLMYARD_HOME: yardDir });
    assert.equal(yRmEmail.status, 0, yRmEmail.stderr);
    assert.equal(yRmEmail.json.email, null);
    assert.equal(gitEmail(appInherit), "yard@example.com");

    // yard rm --provider removes providers (including when yard.yaml omits providers: and uses defaults).
    const yRmProviders = runCli(["yard", "rm", "--providers", "codex,antigravity"], { LLMYARD_HOME: yardDir });
    assert.equal(yRmProviders.status, 0, yRmProviders.stderr);
    assert.deepEqual(yRmProviders.json.providers, ["claude"]);
    assert.equal(yRmProviders.json.providers_changed, true);

    // Refuses removing the last remaining provider.
    const yRmLast = runCli(["yard", "rm", "--provider", "claude"], { LLMYARD_HOME: yardDir });
    assert.equal(yRmLast.status, 1);
    assert.match(yRmLast.json.error, /at least one provider must remain enabled/);

    // yard set --provider merges and prints sync hint in text mode, without editing repo files itself.
    assert.ok(existsSync(join(appInherit, "AGENTS.md")), "AGENTS.md untouched by yard rm until sync runs");
    const yAddText = runCliRaw(["yard", "set", "--provider", "codex"], {
      LLMYARD_HOME: yardDir,
      FORCE_COLOR: "0",
    });
    assert.equal(yAddText.status, 0);
    assert.match(yAddText.stdout, /providers {2}claude, codex/);
    assert.match(yAddText.stdout, /llmyard sync/);

    // Validation & parser edge cases on yard set/rm.
    assert.match(runCli(["yard", "set", "--provider", "bogus"], { LLMYARD_HOME: yardDir }).json.error, /Unknown provider/);
    assert.match(runCli(["yard", "rm"], { LLMYARD_HOME: yardDir }).json.error, /requires at least one property flag/);
    assert.match(runCli(["yard", "rm", "--rules", "x"], { LLMYARD_HOME: yardDir }).json.error, /yard rm does not accept --rules/);
    assert.equal(runCli(["yard", "rm", "--rules"], { LLMYARD_HOME: yardDir }).status, 1);
    assert.match(runCli(["yard", "rm", "--providers"], { LLMYARD_HOME: yardDir }).json.error, /argument (missing|is ambiguous)/);
    assert.match(runCli(["yard", "set", "extra"], { LLMYARD_HOME: yardDir }).json.error, /accepts no positional arguments/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("sync updates managed blocks and git emails, protects symlinks, isolates errors, and supports --dry-run", () => {
  const root = makeTempRoot("llmyard-sync-");
  try {
    const yardDir = join(root, "yard");
    const appOk = join(root, "app-ok");
    const appSymlink = join(root, "app-symlink");
    const appBad = join(root, "app-bad");
    const outerGit = join(root, "outer-git");
    const innerNonGit = join(outerGit, "inner-nongit");
    initGitRepo(appOk);
    initGitRepo(appSymlink);
    initGitRepo(appBad);
    mkdirSync(innerNonGit, { recursive: true });
    assert.equal(runCli(["init", yardDir]).status, 0);

    assert.equal(runCli(["attach", appOk], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["attach", appSymlink], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["attach", appBad], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["attach", innerNonGit], { LLMYARD_HOME: yardDir }).status, 0);
    // Simulate initializing an ancestor git repo after innerNonGit was already attached as non-Git.
    initGitRepo(outerGit);

    // Replace CLAUDE.md -> AGENTS.md symlink in appSymlink so targetKey is shared.
    rmSync(join(appSymlink, "CLAUDE.md"));
    symlinkSync("AGENTS.md", join(appSymlink, "CLAUDE.md"));

    // Outdated managed block on appOk, malformed block on appBad, manual email edit in yard.yaml.
    writeFileSync(join(appOk, "CLAUDE.md"), "<!-- llmyard:start -->\nOld text\n<!-- llmyard:end -->\n", "utf8");
    writeFileSync(join(appBad, "CLAUDE.md"), "<!-- llmyard:start -->\nUnclosed\n", "utf8");
    appendFileSync(join(yardDir, "yard.yaml"), "\nemail: sync@example.com\n", "utf8");

    // Disable codex & antigravity -> AGENTS.md should be deleted on appOk, but PRESERVED on appSymlink (CLAUDE.md -> AGENTS.md).
    assert.equal(runCli(["yard", "rm", "--providers", "codex,antigravity"], { LLMYARD_HOME: yardDir }).status, 0);

    // Dry-run reports changes and errors without mutating files or git config.
    const dry = runCli(["sync", "--dry-run"], { LLMYARD_HOME: yardDir });
    assert.equal(dry.status, 1);
    assert.equal(dry.json.dry_run, true);
    assert.equal(dry.json.ok, false);
    const dryOk = dry.json.projects.find((p) => p.id === "app-ok");
    assert.equal(dryOk.entrypoints["CLAUDE.md"], "updated");
    assert.equal(dryOk.entrypoints["AGENTS.md"], "deleted");
    assert.equal(dryOk.git_email, "updated");
    assert.ok(existsSync(join(appOk, "AGENTS.md")), "dry-run must not delete AGENTS.md");
    assert.match(readFileSync(join(appOk, "CLAUDE.md"), "utf8"), /Old text/);
    const dryText = runCliRaw(["sync", "--dry-run"], { LLMYARD_HOME: yardDir, FORCE_COLOR: "0" }).stdout;
    assert.match(dryText, /CLAUDE\.md \(would update\)/);
    assert.match(dryText, /AGENTS\.md \(would delete\)/);
    assert.doesNotMatch(dryText, /would (creat|updat|delet)\b/);

    // sync "" and sync "" --path <dir> fail cleanly instead of syncing all projects.
    assert.match(runCli(["sync", ""], { LLMYARD_HOME: yardDir }).json.error, /cannot be empty/);
    assert.match(runCli(["sync", "", "--path", appOk], { LLMYARD_HOME: yardDir }).json.error, /cannot be empty/);

    // Real sync: isolates appBad error, updates appOk, preserves appSymlink's AGENTS.md, and does NOT touch outerGit's email.
    const outerEmailBefore = execFileSync("git", ["-C", outerGit, "config", "--local", "user.email"], {
      encoding: "utf8",
    }).trim();
    const res = runCli(["sync"], { LLMYARD_HOME: yardDir });
    assert.equal(res.status, 1);
    assert.equal(res.json.ok, false);

    const pOk = res.json.projects.find((p) => p.id === "app-ok");
    assert.equal(pOk.status, "synced");
    assert.equal(pOk.entrypoints["CLAUDE.md"], "updated");
    assert.equal(pOk.entrypoints["AGENTS.md"], "deleted");
    assert.equal(pOk.git_email, "updated");
    assert.ok(!existsSync(join(appOk, "AGENTS.md")));
    assert.doesNotMatch(readFileSync(join(appOk, "CLAUDE.md"), "utf8"), /Old text/);
    assert.equal(
      execFileSync("git", ["-C", appOk, "config", "--local", "user.email"], { encoding: "utf8" }).trim(),
      "sync@example.com",
    );

    const pSym = res.json.projects.find((p) => p.id === "app-symlink");
    assert.equal(pSym.status, "synced");
    assert.equal(pSym.entrypoints["AGENTS.md"], undefined, "shared symlink target must not be deleted");
    assert.ok(existsSync(join(appSymlink, "AGENTS.md")));

    const pBad = res.json.projects.find((p) => p.id === "app-bad");
    assert.equal(pBad.status, "error");
    assert.match(pBad.error, /malformed/);

    const pInner = res.json.projects.find((p) => p.id === "inner-nongit");
    assert.equal(pInner.git_email, "skipped");
    assert.equal(
      execFileSync("git", ["-C", outerGit, "config", "--local", "user.email"], { encoding: "utf8" }).trim(),
      outerEmailBefore,
    );

    // Single-target sync by id and --path succeeds cleanly on healthy repo.
    assert.equal(runCli(["sync", "app-ok"], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["sync", "--path", appOk], { LLMYARD_HOME: yardDir }).json.projects[0].status, "unchanged");

    // Disabled-provider symlink pointing outside repo root is ignored (dot-repo invariant), and undefined cluster is isolated.
    const outsideAgents = join(root, "outside-agents.md");
    writeFileSync(outsideAgents, "# Outside\n", "utf8");
    const dotRepo = join(root, "dot-repo");
    initGitRepo(dotRepo);
    assert.equal(runCli(["attach", dotRepo], { LLMYARD_HOME: yardDir }).status, 0);
    symlinkSync(outsideAgents, join(dotRepo, "AGENTS.md"));
    const syncDot = runCli(["sync", "dot-repo"], { LLMYARD_HOME: yardDir });
    assert.equal(syncDot.status, 0, syncDot.stderr);
    assert.equal(readFileSync(outsideAgents, "utf8"), "# Outside\n");

    const typoProj = join(root, "typo-proj");
    initGitRepo(typoProj);
    assert.equal(runCli(["attach", typoProj], { LLMYARD_HOME: yardDir }).status, 0);
    execFileSync("git", ["-C", typoProj, "config", "--local", "user.email", "keep-me@example.com"]);
    const yardYamlPath = join(yardDir, "yard.yaml");
    writeFileSync(
      yardYamlPath,
      readFileSync(yardYamlPath, "utf8").replace("id: typo-proj", "id: typo-proj\n    cluster: missing-cluster"),
      "utf8",
    );
    const syncAllWithTypo = runCli(["sync"], { LLMYARD_HOME: yardDir });
    assert.equal(syncAllWithTypo.status, 1);
    const pTypo = syncAllWithTypo.json.projects.find((p) => p.id === "typo-proj");
    assert.equal(pTypo.status, "error");
    assert.match(pTypo.error, /undefined cluster "missing-cluster"/);
    assert.equal(
      execFileSync("git", ["-C", typoProj, "config", "--local", "user.email"], { encoding: "utf8" }).trim(),
      "keep-me@example.com",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("project mv renames id and moves path atomically with collision and worktree guards", () => {
  const root = makeTempRoot("llmyard-project-mv-");
  try {
    const yardDir = join(root, "yard");
    const repoA = join(root, "repo-a");
    const repoB = join(root, "repo-b");
    const repoMoved = join(root, "repo-a-moved");
    const wtDir = join(root, "wt-a");
    initGitRepo(repoA);
    initGitRepo(repoB);
    assert.equal(runCli(["init", yardDir]).status, 0);
    assert.equal(runCli(["cluster", "create", "studio", "--email", "studio@example.com"], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["attach", repoA, "--cluster", "studio"], { LLMYARD_HOME: yardDir }).status, 0);
    assert.equal(runCli(["attach", repoB], { LLMYARD_HOME: yardDir }).status, 0);
    writeFileSync(join(yardDir, "state", "repo-a", "CONTEXT.md"), "# Snapshot\n", "utf8");

    // Validation errors: no flags, collision with existing project id, collision with existing state dir, linked worktree, duplicate path.
    assert.match(runCli(["project", "mv", "repo-a"], { LLMYARD_HOME: yardDir }).json.error, /requires --id/);
    assert.match(runCli(["project", "mv", "repo-a", "--id", "repo-b"], { LLMYARD_HOME: yardDir }).json.error, /already registered/);
    mkdirSync(join(yardDir, "state", "occupied"), { recursive: true });
    assert.match(runCli(["project", "mv", "repo-a", "--id", "occupied"], { LLMYARD_HOME: yardDir }).json.error, /state directory already exists/);
    assert.match(runCli(["project", "mv", "repo-a", "--path", repoB], { LLMYARD_HOME: yardDir }).json.error, /already registered as "repo-b"/);

    execFileSync("git", ["-C", repoA, "worktree", "add", "-b", "feat/x", wtDir], { stdio: "ignore" });
    assert.match(runCli(["project", "mv", "repo-a", "--path", wtDir], { LLMYARD_HOME: yardDir }).json.error, /linked Git worktree/);
    execFileSync("git", ["-C", repoA, "worktree", "remove", wtDir], { stdio: "ignore" });

    // Rename id + move path on disk (with stale git user.email updated to cluster email).
    execFileSync("mv", [repoA, repoMoved]);
    execFileSync("git", ["-C", repoMoved, "config", "--local", "user.email", "stale@example.com"]);
    const mv = runCli(["project", "mv", "repo-a", "--id", "renamed-a", "--path", repoMoved], { LLMYARD_HOME: yardDir });
    assert.equal(mv.status, 0, mv.stderr);
    assert.equal(mv.json.action, "updated");
    assert.equal(mv.json.old_id, "repo-a");
    assert.equal(mv.json.id, "renamed-a");
    assert.equal(mv.json.state_moved, true);
    assert.ok(!existsSync(join(yardDir, "state", "repo-a")));
    assert.ok(existsSync(join(yardDir, "state", "renamed-a", "CONTEXT.md")));
    assert.equal(
      execFileSync("git", ["-C", repoMoved, "config", "--local", "user.email"], { encoding: "utf8" }).trim(),
      "studio@example.com",
    );

    // Unchanged project mv reports unchanged.
    const mvSame = runCli(["project", "mv", "renamed-a", "--id", "renamed-a"], { LLMYARD_HOME: yardDir });
    assert.equal(mvSame.status, 0);
    assert.equal(mvSame.json.action, "unchanged");

    // Parser edge case: `project --id rm mv renamed-a` works when renaming to "rm".
    const mvToRm = runCli(["project", "--id", "rm", "mv", "renamed-a"], { LLMYARD_HOME: yardDir });
    assert.equal(mvToRm.status, 0, mvToRm.stderr);
    assert.equal(mvToRm.json.id, "rm");
    assert.equal(runCli(["doctor"], { LLMYARD_HOME: yardDir }).json.ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("detach --archive moves state/<id>/ to state/.archive/ with collision safety and dry-run", () => {
  const root = makeTempRoot("llmyard-detach-archive-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    assert.equal(runCli(["attach", repoDir], { LLMYARD_HOME: yardDir }).status, 0);
    writeFileSync(join(yardDir, "state", "app", "CONTEXT.md"), "# Keep\n", "utf8");

    // Dry-run does not create .archive/ or move state.
    const dry = runCli(["detach", "app", "--dry-run", "--archive"], { LLMYARD_HOME: yardDir });
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(dry.json.state_preserved, null);
    assert.match(dry.json.state_archived, /state\/\.archive\/app-\d{8}T\d{6}Z$/);
    assert.ok(!existsSync(join(yardDir, "state", ".archive")));
    assert.ok(existsSync(join(yardDir, "state", "app", "CONTEXT.md")));

    const dryText = runCliRaw(["detach", "app", "--dry-run", "--archive"], { LLMYARD_HOME: yardDir, FORCE_COLOR: "0" }).stdout;
    assert.match(dryText, /would archive/);

    // Real detach --archive moves state/<id>/ to .archive.
    const arch1 = runCli(["detach", "app", "--archive"], { LLMYARD_HOME: yardDir });
    assert.equal(arch1.status, 0, arch1.stderr);
    assert.equal(arch1.json.state_preserved, null);
    assert.ok(existsSync(join(arch1.json.state_archived, "CONTEXT.md")));
    assert.ok(!existsSync(join(yardDir, "state", "app")));

    // Re-attach and detach --archive again within same second -> disambiguates with -2 (or new timestamp).
    assert.equal(runCli(["attach", repoDir], { LLMYARD_HOME: yardDir }).status, 0);
    const arch2 = runCli(["detach", "app", "--archive"], { LLMYARD_HOME: yardDir });
    assert.equal(arch2.status, 0, arch2.stderr);
    assert.notEqual(arch2.json.state_archived, arch1.json.state_archived);
    assert.ok(existsSync(arch2.json.state_archived));

    // Detach --archive when state/<id>/ is already missing -> state_archived: null.
    assert.equal(runCli(["attach", repoDir], { LLMYARD_HOME: yardDir }).status, 0);
    rmSync(join(yardDir, "state", "app"), { recursive: true, force: true });
    const archMissing = runCli(["detach", "app", "--archive"], { LLMYARD_HOME: yardDir });
    assert.equal(archMissing.status, 0, archMissing.stderr);
    assert.equal(archMissing.json.state_archived, null);

    // doctor and prune remain clean with state/.archive/ present.
    assert.equal(runCli(["doctor"], { LLMYARD_HOME: yardDir }).json.ok, true);
    assert.equal(runCli(["prune"], { LLMYARD_HOME: yardDir }).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor fix hints on findings", () => {
  const root = makeTempRoot("llmyard-fix-");
  try {
    const yardDir = join(root, "yard");
    const repo = join(root, "repo");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q", repo]);
    const env = { LLMYARD_HOME: yardDir };
    assert.equal(runCli(["init", yardDir], env).status, 0);
    assert.equal(runCli(["attach", repo, "--id", "p1", "--email", "me@example.com"], env).status, 0);
    execFileSync("git", ["-C", repo, "config", "user.email", "x@y.z"]);
    writeFileSync(join(repo, "AGENTS.md"), "hello\n");
    const doc = runCli(["doctor"], env);
    const mism = doc.json.findings.find((f) => f.code === "git_email_mismatch");
    assert.match(mism.fix, /^git -C \S+ config user\.email me@example\.com$/);
    // text output renders fix line
    const text = runCliRaw(["doctor"], env);
    assert.match(text.stdout, /fix: git -C .* config user\.email/);
    // missing state dir
    rmSync(join(yardDir, "state", "p1"), { recursive: true });
    const doc3 = runCli(["doctor"], env);
    assert.match(doc3.json.findings.find((f) => f.code === "missing_state_dir").fix, /^mkdir -p /);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("per-command help", () => {
  const root = makeTempRoot("llmyard-help-");
  try {
    const env = { LLMYARD_HOME: join(root, "yard") };
    const global = runCliRaw(["--help"], env).stdout;
    assert.match(global, /Run "llmyard <command> --help"/);
    assert.equal(runCliRaw(["help"], env).stdout, global);

    const keys = [
      "init", "yard", "yard set", "yard rm", "cluster", "cluster create", "cluster set",
      "cluster rm", "cluster delete", "attach", "project", "project set", "project rm",
      "project mv", "sync", "detach", "resolve", "resume", "prune", "list", "doctor",
    ];
    for (const key of keys) {
      const viaFlag = runCliRaw([...key.split(" "), "--help"], env);
      assert.equal(viaFlag.status, 0, key);
      assert.match(viaFlag.stdout, /Usage: llmyard/, key);
      assert.doesNotMatch(viaFlag.stdout, /Common options \(all commands\)/, key);
      assert.equal(runCliRaw(["help", ...key.split(" ")], env).stdout, viaFlag.stdout, key);
      assert.equal(runCliRaw([...key.split(" "), "-h"], env).stdout, viaFlag.stdout, key);
    }

    const group = runCliRaw(["cluster", "--help"], env).stdout;
    for (const s of ["create", "set", "rm", "delete"]) assert.match(group, new RegExp(`  ${s}`));
    assert.match(runCliRaw(["help", "project"], env).stdout, /mv <id\|root-path>/);

    const rm = runCliRaw(["cluster", "rm", "--help"], env).stdout;
    assert.match(rm, /bare --rules clears all rules/);
    assert.doesNotMatch(runCliRaw(["list", "--help"], env).stdout, /--rule/);

    // --help wins over validation and never mutates.
    const yardDir = join(root, "yard");
    assert.equal(runCliRaw(["init", yardDir], env).status, 0);
    const repoDir = join(root, "app");
    initGitRepo(repoDir);
    assert.equal(runCli(["attach", repoDir], env).status, 0);
    const branchesDir = join(yardDir, "state", "app", "branches");
    mkdirSync(branchesDir, { recursive: true });
    const orphan = join(branchesDir, "old-feat.md");
    writeFileSync(orphan, "# orphan\n");
    assert.equal(runCli(["prune"], env).json.orphaned, 1);
    for (const args of [
      ["cluster", "set", "--help"],
      ["detach", "--help"],
      ["prune", "--apply", "--help"],
      ["cluster", "create", "foo", "--rule", "base", "--help"],
      ["cluster", "create", "foo", "--bogus", "--help"],
      ["prune", "--path", "--help"],
      ["cluster", "create", "--rule", "--help"],
      ["resume", "--path", "--help"],
      ["help", "cluster", "rm", "--email"],
    ]) {
      const r = runCliRaw(args, env);
      assert.equal(r.status, 0, args.join(" "));
      assert.match(r.stdout, /Usage: llmyard/);
    }
    assert.doesNotMatch(readFileSync(join(yardDir, "yard.yaml"), "utf8"), /foo/);
    assert.ok(existsSync(orphan));
    assert.equal(runCliRaw(["help", "help"], env).stdout, global);
    // Flag values are skipped when locating help targets.
    const clusterHelp = runCliRaw(["cluster", "--help"], env).stdout;
    const rmHelp = runCliRaw(["cluster", "rm", "--help"], env).stdout;
    assert.equal(runCliRaw(["help", "--yard", "X", "cluster"], env).stdout, clusterHelp);
    assert.equal(runCliRaw(["help", "--yard", "X", "cluster", "rm"], env).stdout, rmHelp);
    assert.equal(runCliRaw(["--yard", "help", "help", "cluster"], env).stdout, clusterHelp);
    // Pinned: tokens after "--" are not treated as help targets.
    assert.equal(runCliRaw(["help", "--", "cluster"], env).stdout, global);

    for (const args of [["help", "nope"], ["nope", "--help"], ["cluster", "bogus", "--help"], ["help", "cluster", "bogus"]]) {
      const r = runCliRaw(args, env);
      assert.equal(r.status, 1, args.join(" "));
      assert.match(r.stderr, /Unknown/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor provider setup checks use HOME", () => {
  const root = makeTempRoot("llmyard-prov-");
  try {
    const yardDir = join(root, "yard");
    const home = join(root, "home");
    mkdirSync(home);
    const env = { LLMYARD_HOME: yardDir, HOME: home };
    assert.equal(runCli(["init", yardDir], env).status, 0);
    const codes = () => runCli(["doctor"], env).json.findings.filter((f) => f.code.startsWith("missing_provider_"));
    assert.equal(codes().length, 0);

    mkdirSync(join(home, ".claude"));
    let f = codes();
    assert.equal(f.length, 1);
    assert.equal(f[0].code, "missing_provider_hook");
    assert.equal(f[0].severity, "warning");
    assert.match(f[0].fix, /--with-hooks/);
    assert.equal(runCli(["doctor"], env).json.ok, true);

    // invalid JSON -> warning, no crash
    writeFileSync(join(home, ".claude", "settings.json"), "{nope");
    f = codes();
    assert.equal(f.length, 1);
    assert.match(f[0].message, /unreadable/);

    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: 'llmyard resume --path . --brief' }] }] } }),
    );
    assert.equal(codes().length, 0);

    // codex: missing then present
    mkdirSync(join(home, ".codex"));
    f = runCli(["doctor"], env).json.findings.filter((x) => x.code === "missing_provider_writable_root");
    assert.equal(f.length, 1);
    const stateDir = join(yardDir, "state");
    writeFileSync(
      join(home, ".codex", "config.toml"),
      `[sandbox_workspace_write]\nwritable_roots = [${JSON.stringify(stateDir)}]\n`,
    );
    assert.equal(runCli(["doctor"], env).json.findings.filter((x) => x.code === "missing_provider_writable_root").length, 0);

    // antigravity: provider not in yard providers -> no check
    mkdirSync(join(home, ".gemini"));
    assert.equal(codes().length, 1);
    const yamlPath = join(yardDir, "yard.yaml");
    const yamlText = readFileSync(yamlPath, "utf8");
    writeFileSync(yamlPath, yamlText.replace(/^providers:.*$/m, "providers: [claude]"));
    assert.equal(codes().length, 0);
    writeFileSync(yamlPath, yamlText.replace(/^providers:.*$/m, "providers: [antigravity]"));
    assert.equal(codes().length, 1);
    mkdirSync(join(home, ".gemini", "config"));
    writeFileSync(
      join(home, ".gemini", "config", "hooks.json"),
      JSON.stringify({ llmyard: { SessionStart: [{ type: "command", command: "node /x/llmyard-resume.mjs" }] } }),
    );
    assert.equal(codes().length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor codex check accepts raw (symlinked) yard path", () => {
  const root = makeTempRoot("llmyard-codex-link-");
  try {
    const real = join(root, "real-yard");
    const link = join(root, "link-yard");
    const home = join(root, "home");
    mkdirSync(home);
    mkdirSync(join(home, ".codex"));
    mkdirSync(real);
    symlinkSync(real, link);
    const env = { LLMYARD_HOME: link, HOME: home };
    assert.equal(runCli(["init", link], env).status, 0);
    const warn = () => runCli(["doctor"], env).json.findings.filter((f) => f.code === "missing_provider_writable_root");
    assert.equal(warn().length, 1);
    const viaFlag = runCli(["doctor", "--yard", link], { HOME: home, LLMYARD_HOME: "" });
    assert.match(
      runCli(["doctor"], env).json.findings.find((f) => f.code === "missing_provider_writable_root").fix,
      /\| LLMYARD_HOME=\S+ bash -s/,
    );
    assert.match(
      viaFlag.json.findings.find((f) => f.code === "missing_provider_writable_root").fix,
      /\| LLMYARD_HOME=\S+ bash -s/,
    );
    writeFileSync(join(home, ".codex", "config.toml"), `[sandbox_workspace_write]\nwritable_roots = [${JSON.stringify(join(link, "state"))}]\n`);
    assert.equal(warn().length, 0);
    writeFileSync(join(home, ".codex", "config.toml"), `[sandbox_workspace_write]\nwritable_roots = [${JSON.stringify(join(real, "state"))}]\n`);
    assert.equal(warn().length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("command help lists exactly the flags each command accepts", async () => {
  const { COMMAND_HELP } = await import("../dist/help.js");
  const { COMMAND_SPECS, COMMON_FLAGS, SUB_ALLOWED } = await import("../dist/specs.js");
  const allowed = {};
  for (const [k, v] of Object.entries(COMMAND_SPECS)) allowed[k] = new Set(v.flags);
  for (const [k, v] of Object.entries(SUB_ALLOWED)) allowed[k] = new Set([...v].filter((f) => !COMMON_FLAGS.includes(f)));
  for (const [key, want] of Object.entries(allowed)) {
    const listed = new Set([...COMMAND_HELP[key].matchAll(/^ {2}--([a-z-]+)/gm)].map((m) => m[1]));
    assert.deepEqual([...listed].sort(), [...want].sort(), key);
  }
  for (const key of Object.keys(COMMAND_HELP)) assert.ok(key in allowed || ["yard", "cluster", "project"].includes(key), key);
});

test("resume prints Must digest and gate; doctor warns rule_missing_must; managed block text", () => {
  const root = makeTempRoot("llmyard-must-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const wtDir = join(root, "wt");
    initGitRepo(repoDir);
    assert.equal(runCli(["init", yardDir]).status, 0);
    const env = { LLMYARD_HOME: yardDir };
    // Fixture rules (independent of shipped templates).
    const long = "x".repeat(200);
    writeFileSync(
      join(yardDir, "rules", "base.md"),
      `# Base\n## must\n- one for <project-id>\n- ${long}\n- three\n- four dropped\nignored text\n## Body\n- not must\n`,
    );
    writeFileSync(join(yardDir, "rules", "alpha.md"), "# A\n## Must\n- a1\n- a2\n- a3\n");
    writeFileSync(join(yardDir, "rules", "plain.md"), "# Plain\nno section\n");

    assert.equal(runCli(["attach", repoDir, "--rule", "alpha", "--rule", "plain"], env).status, 0);
    const main = runCli(["resume", "--path", repoDir, "--brief"], env);
    assert.equal(main.status, 0);
    const lines = main.stdout.split("\n");
    const mustAt = lines.indexOf("## Must");
    assert.ok(mustAt > 0);
    assert.ok(mustAt < (lines.indexOf("## Branch Handoff") === -1 ? Infinity : lines.indexOf("## Branch Handoff")));
    assert.ok(lines.includes("- base: one for app"));
    assert.ok(lines.includes(`- base: ${"x".repeat(159)}…`));
    assert.ok(lines.includes("- base: three"));
    assert.ok(!main.stdout.includes("four dropped") && !main.stdout.includes("not must"));
    assert.ok(lines.includes("- plain: no ## Must section; read the file in full"));
    // base has 4 Must lines (cut to 3) although the total (6) is <= 12: the marker still prints.
    assert.ok(lines.includes("- (more Must lines omitted; read rule_files)"));
    assert.ok(!main.stdout.includes("- gate:"));
    const mainJson = runCli(["resume", "--path", repoDir, "--json"], env).json;
    assert.equal(mainJson.gate, null);
    assert.deepEqual(
      mainJson.must.map((m) => [m.file, m.has_must, m.lines.length, m.truncated]),
      [["base", true, 3, true], ["alpha", true, 3, false], ["plain", false, 0, false]],
    );

    // Cap at 12 total bullets (no-section notes count) with omission marker.
    for (const n of ["b1", "b2", "b3"]) writeFileSync(join(yardDir, "rules", `${n}.md`), `## Must\n- ${n}a\n- ${n}b\n- ${n}c\n`);
    assert.equal(runCli(["project", "set", "app", "--rules", "alpha,b1,b2,b3"], env).status, 0);
    const capped = runCli(["resume", "--path", repoDir, "--brief"], env).stdout.split("\n");
    assert.equal(capped.filter((l) => /^- (base|alpha|plain|b\d): /.test(l)).length, 12);
    assert.ok(capped.includes("- (more Must lines omitted; read rule_files)"));

    // Gate in a linked worktree.
    execFileSync("git", ["worktree", "add", "-b", "feat/x", wtDir, "main"], { cwd: repoDir, stdio: "ignore" });
    const gateText =
      "handoff has no `issue:` line or `## AC` section (required before multi-file changes; see git-workflow)";
    assert.ok(runCli(["resume", "--path", wtDir, "--brief"], env).stdout.includes(`- gate: ${gateText}`));
    assert.equal(runCli(["resume", "--path", wtDir, "--json"], env).json.gate, gateText);
    const handoff = runCli(["resume", "--path", wtDir, "--json"], env).json.handoff.path;
    mkdirSync(dirname(handoff), { recursive: true });
    writeFileSync(handoff, "# H\nIssue: #1\n");
    assert.equal(runCli(["resume", "--path", wtDir, "--json"], env).json.gate, null);
    writeFileSync(handoff, "# H\n## ac\n- [ ] x\n");
    assert.equal(runCli(["resume", "--path", wtDir, "--json"], env).json.gate, null);
    writeFileSync(handoff, "# H\nnothing\n");
    assert.equal(runCli(["resume", "--path", wtDir, "--json"], env).json.gate, gateText);

    // Doctor: warning for files without Must, once each; exit status unchanged.
    assert.equal(runCli(["project", "set", "app", "--rules", "plain"], env).status, 0);
    const doc = runCli(["doctor"], env);
    const hits = doc.json.findings.filter((f) => f.code === "rule_missing_must");
    assert.ok(hits.length >= 1);
    const plain = hits.filter((f) => f.target === join(yardDir, "rules", "plain.md"));
    assert.equal(plain.length, 1);
    assert.equal(plain[0].severity, "warning");
    assert.equal(plain[0].fix, `add a "## Must" section (1-3 "- " lines) to ${plain[0].target}`);
    assert.ok(!hits.some((f) => f.target.endsWith("alpha.md")));

    // Managed block text and doctor consistency in this repo's own entrypoints.
    const block = readFileSync(join(repoDir, "CLAUDE.md"), "utf8");
    assert.ok(block.includes("Obey its `## Must` lines, read the full `rule_files`"));
    assert.ok(block.includes("after context compaction"));
    assert.ok(!doc.json.findings.some((f) => f.code === "managed_block_mismatch"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("shipped rule templates have a valid ## Must section within the digest budget", () => {
  const dir = resolve("templates/rules");
  let total = 0;
  const names = readdirSync(dir).filter((f) => f.endsWith(".md"));
  assert.ok(names.length >= 5);
  for (const name of names) {
    const must = parseMust(readFileSync(join(dir, name), "utf8"));
    assert.ok(must, `${name}: missing ## Must`);
    assert.ok(must.length >= 1 && must.length <= 3, `${name}: ${must.length} Must lines`);
    for (const l of must) assert.ok(l.length <= 160, `${name}: ${l.length} chars: ${l}`);
    total += must.length;
  }
  assert.ok(total <= 12, `all templates together carry ${total} Must lines (cap 12)`);
});

test("resume Must block counts no-section notes toward the cap and is omitted when empty", () => {
  const root = makeTempRoot("llmyard-must2-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "app");
    const bare = join(root, "bare");
    initGitRepo(repoDir);
    initGitRepo(bare);
    assert.equal(runCli(["init", yardDir]).status, 0);
    const env = { LLMYARD_HOME: yardDir };
    writeFileSync(join(yardDir, "rules", "base.md"), "# Base\n## Must\n- b1\n- b2\n- b3\n");
    const plain = Array.from({ length: 10 }, (_, i) => `p${i}`);
    for (const n of plain) writeFileSync(join(yardDir, "rules", `${n}.md`), "# Plain\n");
    assert.equal(runCli(["attach", repoDir, "--rules", plain.join(",")], env).status, 0);
    const out = runCli(["resume", "--path", repoDir], env).stdout.split("\n");
    // 3 Must lines + 10 no-section notes = 13 > 12: the notes count toward the cap.
    assert.equal(out.filter((l) => /^- (base|p\d): /.test(l)).length, 12);
    assert.ok(out.includes("- (more Must lines omitted; read rule_files)"));
    // A 6-line file with total <= 12: cut to 3, marker printed, truncated: true.
    writeFileSync(join(yardDir, "rules", "base.md"), "# Base\n## Must\n- 1\n- 2\n- 3\n- 4\n- 5\n- 6\n");
    assert.equal(runCli(["project", "set", "app", "--rules", "p0"], env).status, 0);
    const six = runCli(["resume", "--path", repoDir, "--json"], env).json;
    assert.deepEqual(six.must[0], { file: "base", lines: ["1", "2", "3"], has_must: true, truncated: true });
    const sixMd = runCli(["resume", "--path", repoDir], env).stdout.split("\n");
    assert.equal(sixMd.filter((l) => l.startsWith("- base: ")).length, 3);
    assert.equal(sixMd.filter((l) => l === "- (more Must lines omitted; read rule_files)").length, 1);
    // Unresolved path: no empty ## Must header.
    const unresolved = runCli(["resume", "--path", bare], env).stdout;
    assert.ok(!unresolved.includes("## Must"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
