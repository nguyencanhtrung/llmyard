import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CLI = resolve("dist/cli.js");

function runCli(args, env = {}) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, json: JSON.parse(stdout) };
  } catch (err) {
    const stdout = err.stdout ? String(err.stdout) : "";
    const stderr = err.stderr ? String(err.stderr) : "";
    let json = null;
    try {
      json = JSON.parse(stdout || stderr);
    } catch {
      // keep null
    }
    return { status: err.status ?? 1, stdout, stderr, json };
  }
}

function initGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "--local", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "--local", "user.email", "init@example.com"], {
    cwd: dir,
    stdio: "ignore",
  });
  writeFileSync(join(dir, "README.md"), "# Sample\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
}

test("init, attach, resolve (id, path, worktree), doctor, and detach end-to-end", () => {
  const root = mkdtempSync(join(tmpdir(), "llmyard-e2e-"));
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "flight-control");
    const worktreeDir = join(root, "worktrees", "flight-control", "feat-x");
    const wikiDir = join(root, "wiki", "robotics");
    mkdirSync(wikiDir, { recursive: true });
    initGitRepo(repoDir);
    writeFileSync(join(repoDir, "CLAUDE.md"), "# Local Project Notes\n\nKeep me intact.\n", "utf8");

    // 1. init (and idempotency, including all 5 starter rules + preserving edits)
    const init1 = runCli(["init", yardDir]);
    assert.equal(init1.status, 0);
    assert.ok(existsSync(join(yardDir, "yard.yaml")));
    for (const ruleName of ["base.md", "git-workflow.md", "evidence.md", "verification.md", "review.md"]) {
      assert.ok(existsSync(join(yardDir, "rules", ruleName)), `missing starter rule ${ruleName}`);
    }
    assert.ok(existsSync(join(yardDir, "state")));

    const baseRulePath = join(yardDir, "rules", "base.md");
    const customBase = `${readFileSync(baseRulePath, "utf8")}\n- Custom Yard Note\n`;
    writeFileSync(baseRulePath, customBase, "utf8");

    const init2 = runCli(["init", yardDir]);
    assert.equal(init2.status, 0);
    assert.deepEqual(init2.json.created, []);
    assert.equal(readFileSync(baseRulePath, "utf8"), customBase);

    // Add cluster, comment, email, and simulation rule to yard.yaml
    writeFileSync(
      join(yardDir, "rules", "simulation.md"),
      "# Simulation\n\nAlways verify frames.\n",
      "utf8",
    );
    writeFileSync(
      join(yardDir, "rules", "flight-control.md"),
      "# Flight Control\n\nCheck PID limits.\n",
      "utf8",
    );
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `# Yard comment preserved
version: 1
providers: [claude, codex, antigravity]
email: yard@example.com

clusters:
  robotics:
    rules: [simulation]
    wiki: ${wikiDir}
    email: robotics@example.com

projects: []
`,
      "utf8",
    );

    const env = { LLMYARD_HOME: yardDir };

    // 2. attach main checkout
    const attached = runCli(
      ["attach", repoDir, "--cluster", "robotics", "--rule", "flight-control"],
      env,
    );
    assert.equal(attached.status, 0);
    assert.equal(attached.json.id, "flight-control");
    assert.equal(attached.json.email, "robotics@example.com");
    assert.equal(attached.json.entrypoints["CLAUDE.md"], "updated");
    assert.equal(attached.json.entrypoints["AGENTS.md"], "created");

    // Existing CLAUDE.md content preserved & comment in yard.yaml preserved
    const claudeMd = readFileSync(join(repoDir, "CLAUDE.md"), "utf8");
    assert.match(claudeMd, /# Local Project Notes/);
    assert.match(claudeMd, /<!-- llmyard:start -->/);
    const yardYaml = readFileSync(join(yardDir, "yard.yaml"), "utf8");
    assert.match(yardYaml, /# Yard comment preserved/);

    // Local git user.email was set from cluster override
    const localEmail = execFileSync("git", ["config", "--local", "--get", "user.email"], {
      cwd: repoDir,
      encoding: "utf8",
    }).trim();
    assert.equal(localEmail, "robotics@example.com");

    // Idempotent re-attach
    const reattached = runCli(["attach", repoDir], env);
    assert.equal(reattached.status, 0);
    assert.equal(reattached.json.entrypoints["CLAUDE.md"], "unchanged");
    assert.equal(reattached.json.entrypoints["AGENTS.md"], "unchanged");

    // 3. Create linked Git worktree & verify attach refusal + resolve success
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
    assert.equal(resolvedWt.json.cluster, "robotics");
    assert.equal(resolvedWt.json.cwd, worktreeDir);
    assert.equal(resolvedWt.json.path, repoDir);
    assert.equal(resolvedWt.json.state_dir, join(yardDir, "state", "flight-control"));
    assert.equal(resolvedWt.json.wiki, wikiDir);
    assert.equal(resolvedWt.json.email, "robotics@example.com");
    assert.deepEqual(resolvedWt.json.rule_files, [
      join(yardDir, "rules", "base.md"),
      join(yardDir, "rules", "simulation.md"),
      join(yardDir, "rules", "flight-control.md"),
    ]);

    const resolvedById = runCli(["resolve", "flight-control"], env);
    assert.equal(resolvedById.status, 0);
    assert.equal(resolvedById.json.id, "flight-control");

    // 3b. list returns clusters, rules, and projects
    const listed = runCli(["list"], env);
    assert.equal(listed.status, 0);
    assert.deepEqual(listed.json.clusters, ["robotics"]);
    assert.deepEqual(listed.json.rules, [
      "base",
      "evidence",
      "flight-control",
      "git-workflow",
      "review",
      "simulation",
      "verification",
    ]);
    assert.deepEqual(listed.json.projects, [
      { id: "flight-control", cluster: "robotics", path: repoDir },
    ]);

    // 4. doctor passes on healthy Yard
    const docOk = runCli(["doctor"], env);
    assert.equal(docOk.status, 0);
    assert.equal(docOk.json.ok, true);
    assert.equal(docOk.json.tools.git, true);
    assert.equal(
      docOk.json.findings.filter((f) => f.severity === "error").length,
      0,
    );

    // 5. doctor catches git email mismatch & unknown key
    execFileSync("git", ["config", "--local", "user.email", "wrong@example.com"], {
      cwd: repoDir,
      stdio: "ignore",
    });
    const docBadEmail = runCli(["doctor"], env);
    assert.equal(docBadEmail.status, 1);
    assert.equal(docBadEmail.json.ok, false);
    assert.ok(docBadEmail.json.findings.some((f) => f.code === "git_email_mismatch"));

    // Restore email & detach
    execFileSync("git", ["config", "--local", "user.email", "robotics@example.com"], {
      cwd: repoDir,
      stdio: "ignore",
    });
    const detached = runCli(["detach", "flight-control"], env);
    assert.equal(detached.status, 0);
    assert.deepEqual(detached.json.removed_blocks.sort(), ["AGENTS.md", "CLAUDE.md"]);

    // Local content preserved, AGENTS.md unlinked (had only block), state preserved
    const claudeAfter = readFileSync(join(repoDir, "CLAUDE.md"), "utf8");
    assert.match(claudeAfter, /# Local Project Notes/);
    assert.doesNotMatch(claudeAfter, /llmyard:start/);
    assert.equal(existsSync(join(repoDir, "AGENTS.md")), false);
    assert.equal(existsSync(join(yardDir, "state", "flight-control")), true);

    // Doctor still passes with 0 projects
    const docEmpty = runCli(["doctor"], env);
    assert.equal(docEmpty.status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor rejects unknown keys and missing rule files", () => {
  const root = mkdtempSync(join(tmpdir(), "llmyard-doc-"));
  try {
    const yardDir = join(root, "yard");
    runCli(["init", yardDir]);
    writeFileSync(
      join(yardDir, "yard.yaml"),
      `version: 1
providers: [claude]
bogus_key: true
clusters:
  web:
    rules: [missing-rule]
projects: []
`,
      "utf8",
    );
    const doc = runCli(["doctor"], { LLMYARD_HOME: yardDir });
    assert.equal(doc.status, 1);
    assert.ok(doc.json.findings.some((f) => f.code === "unknown_key"));
    assert.ok(doc.json.findings.some((f) => f.code === "missing_rule_file"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor warns on missing recommended tools on a fresh machine without failing", () => {
  const root = mkdtempSync(join(tmpdir(), "llmyard-fresh-"));
  try {
    const yardDir = join(root, "yard");
    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    const gitBin = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    symlinkSync(gitBin, join(binDir, "git"));

    runCli(["init", yardDir]);
    const doc = runCli(["doctor"], { LLMYARD_HOME: yardDir, PATH: binDir });
    assert.equal(doc.status, 0);
    assert.equal(doc.json.ok, true);
    assert.deepEqual(doc.json.tools, {
      git: true,
      gitleaks: false,
      wt: false,
      llmtop: false,
    });
    const warnings = doc.json.findings.filter((f) => f.code === "missing_recommended_tool");
    assert.equal(warnings.length, 3);
    assert.ok(warnings.every((w) => w.severity === "warning"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
