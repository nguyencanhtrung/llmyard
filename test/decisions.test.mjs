import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createDecisionFile } from "../dist/decisions.js";

const CLI = resolve("dist/cli.js");

function makeTempRoot(prefix) {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

const FAKE_HOME = makeTempRoot("llmyard-dec-home-");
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
    // non-JSON output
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
}

function makeFakeGitleaksPath(dir, mode = "clean") {
  const binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
  if (mode !== "missing") {
    const script =
      mode === "clean"
        ? "#!/bin/sh\nwhile read -r l; do :; done\nexit 0\n"
        : `#!/bin/sh\nwhile IFS= read -r line || [ -n "$line" ]; do\n  case "$line" in *SECRET_LEAK_TOKEN*) exit 1;; esac\ndone\nexit 0\n`;
    writeFileSync(join(binDir, "gitleaks"), script, "utf8");
    chmodSync(join(binDir, "gitleaks"), 0o755);
  }
  const sysGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  symlinkSync(sysGit, join(binDir, "git"));
  return binDir;
}

test("decide creates base32 records, warns on new area, updates status in-place preserving body and unknown keys", () => {
  const root = makeTempRoot("llmyard-dec-crud-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "repo");
    const binDir = makeFakeGitleaksPath(root, "clean");
    const env = { LLMYARD_HOME: yardDir, PATH: binDir };

    initGitRepo(repoDir);
    assert.equal(runCli(["init"], env).status, 0);
    assert.equal(runCli(["attach", repoDir, "--id", "proj"], env).status, 0);

    const d1 = runCli(
      [
        "decide",
        "Use base32 IDs for decisions",
        "--why",
        "Avoid sequential lock contention across concurrent sessions.",
        "--rejected",
        "Sequential D-001 counters",
        "--area",
        "storage",
        "--paths",
        "src/decisions.ts,src/types.ts",
        "--status",
        "proposed",
        "--path",
        repoDir,
      ],
      env,
    );
    assert.equal(d1.status, 0, `d1 failed: ${d1.stderr} ${d1.stdout}`);
    assert.equal(d1.json.action, "created");
    assert.match(d1.json.id, /^\d{8}-[a-z2-7]{6}$/);
    assert.equal(d1.json.status, "proposed");
    assert.equal(d1.json.area, "storage");
    assert.equal(d1.json.warnings.length, 0);

    // Second decision with a new area emits warning listing existing areas.
    const d2 = runCli(
      [
        "decide",
        "Keep resume strictly read-only",
        "--why",
        "Works in read-only sandboxes.",
        "--area",
        "resume",
        "--path",
        repoDir,
      ],
      env,
    );
    assert.equal(d2.status, 0, `d2 failed: ${d2.stderr} ${d2.stdout}`);
    assert.ok(d2.json.warnings.some((w) => w.includes('new area "resume"') && w.includes("storage")));

    // Add an unknown v0.4 frontmatter key to d1 and update status in-place.
    const rawBefore = readFileSync(d1.json.file_path, "utf8");
    const withUnknownKey = rawBefore.replace("\n---\n", "\nfuture_v04_field: keep-me\n---\n");
    writeFileSync(d1.json.file_path, withUnknownKey, "utf8");
    const bodyBefore = withUnknownKey.slice(withUnknownKey.indexOf("\n---\n") + 5);

    const tokenPrefix = d1.json.id.split("-")[1].slice(0, 4);
    const upd = runCli(["decide", "--status", "accepted", tokenPrefix, "--path", repoDir], env);
    assert.equal(upd.status, 0, `upd failed: ${upd.stderr} ${upd.stdout}`);
    assert.equal(upd.json.action, "updated");
    assert.equal(upd.json.id, d1.json.id);
    assert.equal(upd.json.status, "accepted");

    const rawAfter = readFileSync(d1.json.file_path, "utf8");
    assert.ok(rawAfter.includes("future_v04_field: keep-me"));
    const bodyAfter = rawAfter.slice(rawAfter.indexOf("\n---\n") + 5);
    assert.equal(bodyAfter, bodyBefore);

    // Supersede d1 with d3; d1 should disappear from active list unless --all is passed.
    const d3 = runCli(
      [
        "decide",
        "Use 6-char base32 + link() atomic creation",
        "--why",
        "Prevents partial reads.",
        "--area",
        "storage",
        "--supersedes",
        d1.json.id,
        "--path",
        repoDir,
      ],
      env,
    );
    assert.equal(d3.status, 0);

    const activeList = runCli(["decisions", "--path", repoDir], env);
    assert.equal(activeList.status, 0);
    assert.equal(activeList.json.decisions.length, 2);
    assert.ok(!activeList.json.decisions.some((x) => x.id === d1.json.id));

    const allList = runCli(["decisions", "--all", "--area", "storage", "--path", repoDir], env);
    assert.equal(allList.status, 0);
    assert.equal(allList.json.decisions.length, 2);
    const supersededD1 = allList.json.decisions.find((x) => x.id === d1.json.id);
    assert.deepEqual(supersededD1.superseded_by, [d3.json.id]);

    // --drop marks d2 as rejected.
    const dropped = runCli(["decide", "--drop", d2.json.id, "--path", repoDir], env);
    assert.equal(dropped.status, 0);
    assert.equal(dropped.json.status, "rejected");

    const afterDrop = runCli(["decisions", "--path", repoDir], env);
    assert.equal(afterDrop.json.decisions.length, 1);
    assert.equal(afterDrop.json.decisions[0].id, d3.json.id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resume selector ranks T1 via merge-base..HEAD, preserves T4 + Must + Owner in --brief, annotates unmerged, and nudges D: lines", () => {
  const root = makeTempRoot("llmyard-dec-resume-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "repo");
    const binDir = makeFakeGitleaksPath(root, "clean");
    const env = { LLMYARD_HOME: yardDir, PATH: binDir };

    initGitRepo(repoDir);
    assert.equal(runCli(["init"], env).status, 0);

    // Create 4 rule files with 3 Must lines each (= 12 Must lines) to verify all 12 survive --brief.
    for (const r of ["r1", "r2", "r3"]) {
      writeFileSync(
        join(yardDir, "rules", `${r}.md`),
        `# ${r}\n\n## Must\n- ${r} rule one\n- ${r} rule two\n- ${r} rule three\n`,
        "utf8",
      );
    }
    writeFileSync(
      join(yardDir, "OWNER.md"),
      "# Owner Preferences\n\n- OWNER_SURVIVES_CHECK\n",
      "utf8",
    );
    assert.equal(
      runCli(["attach", repoDir, "--id", "proj", "--rules", "r1,r2,r3"], env).status,
      0,
    );

    const stateDir = join(yardDir, "state", "proj");
    writeFileSync(
      join(stateDir, "CONTEXT.md"),
      Array.from({ length: 20 }, (_, i) => `Context line ${i + 1}`).join("\n") + "\n",
      "utf8",
    );

    // Create a decision on an unmerged feature branch.
    const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" };
    execFileSync("git", ["checkout", "-b", "feat/auth"], { cwd: repoDir, env: gitEnv, stdio: "ignore" });
    mkdirSync(join(repoDir, "src", "auth"), { recursive: true });
    writeFileSync(join(repoDir, "src", "auth", "login.ts"), "export const x = 1;\n", "utf8");
    execFileSync("git", ["add", "src/auth/login.ts"], { cwd: repoDir, env: gitEnv, stdio: "ignore" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add auth"], {
      cwd: repoDir,
      env: gitEnv,
      stdio: "ignore",
    });

    const authDec = runCli(
      [
        "decide",
        "Enforce short-lived JWTs",
        "--why",
        "Limit token blast radius.",
        "--area",
        "auth",
        "--paths",
        "src/auth/*.ts",
        "--path",
        repoDir,
      ],
      env,
    );
    assert.equal(authDec.status, 0);

    // Create 9 more decisions on main across multiple areas so T4 overflow triggers (>7 active).
    execFileSync("git", ["checkout", "main"], { cwd: repoDir, env: gitEnv, stdio: "ignore" });
    for (let i = 1; i <= 9; i++) {
      const res = runCli(
        [
          "decide",
          `Storage invariant ${i}`,
          "--why",
          `Reason ${i}`,
          "--area",
          i <= 5 ? "storage" : "cli",
          "--path",
          repoDir,
        ],
        env,
      );
      assert.equal(res.status, 0, `storage dec ${i} failed: ${res.stderr} ${res.stdout}`);
    }

    // Add a long branch handoff (>20 lines) with 1 unrecorded `- D:` line + 1 already-dropped `- D:` line to pressure-test the cap.
    mkdirSync(join(stateDir, "branches"), { recursive: true });
    const droppedDec = runCli(
      ["decide", "Dropped handoff choice", "--why", "Superseded later", "--path", repoDir],
      env,
    );
    assert.equal(droppedDec.status, 0);
    assert.equal(runCli(["decide", "--drop", droppedDec.json.id, "--path", repoDir], env).status, 0);

    const longHandoff = Array.from({ length: 22 }, (_, i) => `- handoff filler line ${i + 1}`).join("\n");
    writeFileSync(
      join(stateDir, "branches", "main.md"),
      `# main\n\n- D: Never use raw eval in CLI\n- D: Dropped handoff choice\n${longHandoff}\n`,
      "utf8",
    );

    // Create 15 untracked files and a 20-line unstaged diff so `--brief --diff` hits the line cap.
    for (let i = 1; i <= 15; i++) {
      writeFileSync(join(repoDir, `untracked-${i}.txt`), "x\n", "utf8");
    }
    writeFileSync(
      join(repoDir, "README.md"),
      Array.from({ length: 20 }, (_, i) => `Updated README line ${i + 1}`).join("\n") + "\n",
      "utf8",
    );

    const briefRes = runCli(["resume", "--path", repoDir, "--brief", "--diff"], env);
    assert.equal(briefRes.status, 0);
    const out = briefRes.stdout;

    // Verify the output actually hit the brief truncation cap.
    assert.ok(out.includes("... (truncated to "), "expected --brief output to hit line cap");

    // All 12 Must lines survive (3 from base + 9 from r1/r2/r3).
    assert.ok(out.includes("Never commit, push, merge"), "missing base rule 1");
    for (const r of ["r1", "r2", "r3"]) {
      assert.ok(out.includes(`${r} rule three`), `missing ${r} rule three`);
    }
    // Owner survives, and CONTEXT.md is collapsed to 1-line pointer.
    assert.ok(out.includes("OWNER_SURVIVES_CHECK"), "Owner block evicted in --brief");
    assert.ok(out.includes("- context: CONTEXT.md (20 lines -> read)"));
    // Decisions block is strictly <= 8 lines, T4 survives, and dropped `- D:` is NOT counted (only 1 unrecorded).
    const decBlockMatch = out.match(/## Decisions \([\s\S]*?(?=\n## )/);
    assert.ok(decBlockMatch, "missing ## Decisions block");
    const decBlockLines = decBlockMatch[0].split("\n");
    assert.ok(decBlockLines.length <= 8, `expected ## Decisions <= 8 lines, got ${decBlockLines.length}`);
    assert.ok(out.includes("- More: "), "missing non-truncatable T4 overflow line");
    assert.ok(out.includes("- handoff has 1 unrecorded D: line"));

    // On feat/auth (clean working tree, committed diff vs main), T1 selects authDec!
    execFileSync("git", ["checkout", "feat/auth"], { cwd: repoDir, env: gitEnv, stdio: "ignore" });
    const featJson = runCli(["resume", "--path", repoDir, "--brief", "--json"], env);
    assert.equal(featJson.status, 0);
    const authItem = featJson.json.decisions.items.find((it) => it.id === authDec.json.id);
    assert.ok(authItem, "T1 failed to select auth decision from merge-base..HEAD");
    assert.equal(authItem.tier, "T1");

    // On main, authDec (if selected) carries unmerged_branch = "feat/auth".
    execFileSync("git", ["checkout", "main"], { cwd: repoDir, env: gitEnv, stdio: "ignore" });
    const mainJson = runCli(["resume", "--path", repoDir, "--json"], env);
    assert.equal(mainJson.status, 0);
    const authOnMain = mainJson.json.decisions.items.find((it) => it.id === authDec.json.id);
    assert.ok(authOnMain);
    assert.equal(authOnMain.unmerged_branch, "feat/auth");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("per-record Gitleaks redaction hides only flagged decision, write-side rejects leaks, and missing gitleaks is reported", () => {
  const root = makeTempRoot("llmyard-dec-gitleaks-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "repo");
    const binDir = makeFakeGitleaksPath(root, "selective");
    const env = { LLMYARD_HOME: yardDir, PATH: binDir };

    initGitRepo(repoDir);
    assert.equal(runCli(["init"], env).status, 0);
    assert.equal(runCli(["attach", repoDir, "--id", "proj"], env).status, 0);

    // Write-side rejects secret and creates NO decision file.
    const decisionsDir = join(yardDir, "state", "proj", "decisions");
    const leakedWrite = runCli(
      ["decide", "Use SECRET_LEAK_TOKEN in header", "--why", "test", "--path", repoDir],
      env,
    );
    assert.equal(leakedWrite.status, 1);
    assert.equal(existsSync(decisionsDir) ? readdirSync(decisionsDir).length : 0, 0);

    // Write-side rejects gitleaks scan error (exit 2) and creates NO decision file.
    const errRoot = makeTempRoot("llmyard-dec-glerr-");
    try {
      const errBin = join(errRoot, "bin");
      mkdirSync(errBin, { recursive: true });
      writeFileSync(join(errBin, "gitleaks"), "#!/bin/sh\nwhile read -r l; do :; done\nexit 2\n", "utf8");
      chmodSync(join(errBin, "gitleaks"), 0o755);
      const sysGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
      symlinkSync(sysGit, join(errBin, "git"));
      const errWrite = runCli(
        ["decide", "Should fail on gitleaks error", "--why", "test", "--path", repoDir],
        { LLMYARD_HOME: yardDir, PATH: errBin },
      );
      assert.equal(errWrite.status, 1);
      assert.equal(existsSync(decisionsDir) ? readdirSync(decisionsDir).length : 0, 0);
    } finally {
      rmSync(errRoot, { recursive: true, force: true });
    }

    // Clean decision succeeds.
    const cleanDec = runCli(
      ["decide", "Keep clean decision visible", "--why", "clean", "--path", repoDir],
      env,
    );
    assert.equal(cleanDec.status, 0);

    // Simulate a manually added decision file containing a secret.
    writeFileSync(
      join(decisionsDir, "20261211-zzzzzz-manual-leak.md"),
      "---\nid: 20261211-zzzzzz\ntitle: Expose SECRET_LEAK_TOKEN\nstatus: accepted\n---\n## Why\ntest\n",
      "utf8",
    );

    const res = runCli(["resume", "--path", repoDir], env);
    assert.equal(res.status, 0);
    assert.ok(res.stdout.includes("Keep clean decision visible"));
    assert.ok(!res.stdout.includes("SECRET_LEAK_TOKEN"));
    assert.ok(res.stdout.includes("1 decision hidden (potential secret detected)"));

    // Missing gitleaks binary: read-side hides decisions with explicit count, write-side still writes with warning.
    const missingRoot = makeTempRoot("llmyard-dec-nogl-");
    try {
      const missingBin = makeFakeGitleaksPath(missingRoot, "missing");
      const missingEnv = { LLMYARD_HOME: yardDir, PATH: missingBin };
      const resMissing = runCli(["resume", "--path", repoDir], missingEnv);
      assert.equal(resMissing.status, 0);
      assert.ok(resMissing.stdout.includes("2 decisions hidden (gitleaks unavailable)"));

      const writeMissing = runCli(
        ["decide", "Written without gitleaks", "--why", "offline", "--path", repoDir],
        missingEnv,
      );
      assert.equal(writeMissing.status, 0);
      assert.ok(writeMissing.json.warnings.some((w) => w.includes("gitleaks missing")));
    } finally {
      rmSync(missingRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor detects supersede forks, cycles, missing targets, sync conflicts, and deleted-branch proposed decisions", () => {
  const root = makeTempRoot("llmyard-dec-doctor-");
  try {
    const yardDir = join(root, "yard");
    const repoDir = join(root, "repo");
    const binDir = makeFakeGitleaksPath(root, "clean");
    const env = { LLMYARD_HOME: yardDir, PATH: binDir };

    initGitRepo(repoDir);
    assert.equal(runCli(["init"], env).status, 0);
    assert.equal(runCli(["attach", repoDir, "--id", "proj"], env).status, 0);

    const decisionsDir = join(yardDir, "state", "proj", "decisions");
    mkdirSync(decisionsDir, { recursive: true });

    // Cycle A <-> B, Fork on A (C also supersedes A), missing target X, deleted branch proposed, and sync-conflict.
    writeFileSync(
      join(decisionsDir, "20261211-aaaaaa-dec-a.md"),
      "---\nid: 20261211-aaaaaa\ntitle: A\nstatus: accepted\nsupersedes: [20261211-bbbbbb]\n---\n## Why\nA\n",
      "utf8",
    );
    writeFileSync(
      join(decisionsDir, "20261211-bbbbbb-dec-b.md"),
      "---\nid: 20261211-bbbbbb\ntitle: B\nstatus: accepted\nsupersedes: [20261211-aaaaaa]\n---\n## Why\nB\n",
      "utf8",
    );
    writeFileSync(
      join(decisionsDir, "20261211-cccccc-dec-c.md"),
      "---\nid: 20261211-cccccc\ntitle: C\nstatus: proposed\norigin_branch: feat/deleted\nsupersedes: [20261211-aaaaaa, 20261211-xxxxxx]\n---\n## Why\nC\n",
      "utf8",
    );
    writeFileSync(
      join(decisionsDir, "20261211-aaaaaa-dec-a.sync-conflict-20261211.md"),
      "conflict",
      "utf8",
    );

    const doc = runCli(["doctor"], env);
    assert.equal(doc.status, 1);
    const codes = new Set(doc.json.findings.map((f) => f.code));
    assert.ok(codes.has("supersede_cycle"));
    assert.ok(codes.has("supersede_fork"));
    assert.ok(codes.has("missing_supersedes_target"));
    assert.ok(codes.has("decision_sync_conflict"));
    assert.ok(codes.has("decision_deleted_origin_branch"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("EEXIST retry, ambiguous short-prefix error, same-day created order, proposed-supersedes, flag validation, and doctor ID/filename checks", () => {
  const root = makeTempRoot("llmyard-dec-edge-");
  try {
    // 1. EEXIST collision retry in createDecisionFile.
    const colDir = join(root, "col");
    const seq = ["aaaaaa", "aaaaaa", "bbbbbb"];
    let idx = 0;
    const gen = () => seq[idx++] ?? "cccccc";
    const first = createDecisionFile(colDir, "First", (id) => `id:${id}`, new Date("2026-12-12T00:00:00Z"), gen);
    const second = createDecisionFile(colDir, "First", (id) => `id:${id}`, new Date("2026-12-12T00:00:00Z"), gen);
    assert.equal(first.id, "20261212-aaaaaa");
    assert.equal(second.id, "20261212-bbbbbb");

    const yardDir = join(root, "yard");
    const repoDir = join(root, "repo");
    const binDir = makeFakeGitleaksPath(root, "clean");
    const env = { LLMYARD_HOME: yardDir, PATH: binDir };

    initGitRepo(repoDir);
    assert.equal(runCli(["init"], env).status, 0);
    assert.equal(runCli(["attach", repoDir, "--id", "proj"], env).status, 0);

    // 2. Ambiguous prefix + doctor duplicate/mismatch + valid supersede chain negative check.
    const decisionsDir = join(yardDir, "state", "proj", "decisions");
    mkdirSync(decisionsDir, { recursive: true });
    writeFileSync(
      join(decisionsDir, "20261212-ab2222-first.md"),
      "---\nid: 20261212-ab2222\ntitle: First\nstatus: accepted\ncreated: 2026-12-12T01:00:00Z\n---\n## Why\n1\n",
      "utf8",
    );
    writeFileSync(
      join(decisionsDir, "20261212-ab3333-second.md"),
      "---\nid: 20261212-ab3333\ntitle: Second\nstatus: accepted\ncreated: 2026-12-12T02:00:00Z\nsupersedes: [20261212-ab2222]\n---\n## Why\n2\n",
      "utf8",
    );
    // Proposed successor must NOT hide accepted Second.
    writeFileSync(
      join(decisionsDir, "20261212-ab4444-third.md"),
      "---\nid: 20261212-ab4444\ntitle: Third\nstatus: proposed\ncreated: 2026-12-12T03:00:00Z\nsupersedes: [20261212-ab3333]\n---\n## Why\n3\n",
      "utf8",
    );

    const ambig = runCli(["decide", "--drop", "ab", "--path", repoDir], env);
    assert.equal(ambig.status, 1);
    assert.ok(ambig.json.error.includes("Ambiguous decision ID"));

    // Conflicting flag combinations fail cleanly.
    const badDrop = runCli(["decide", "--drop", "ab2222", "--why", "nope", "--path", repoDir], env);
    assert.equal(badDrop.status, 1);
    const badUpd = runCli(["decide", "--status", "accepted", "ab2222", "--area", "x", "--path", repoDir], env);
    assert.equal(badUpd.status, 1);

    // Same-day sorting uses `created` descending: Third -> Second (First superseded by accepted Second).
    const listRes = runCli(["decisions", "--path", repoDir], env);
    assert.equal(listRes.status, 0);
    assert.deepEqual(
      listRes.json.decisions.map((d) => d.id),
      ["20261212-ab4444", "20261212-ab3333"],
    );

    // Valid supersede chain produces NO fork or cycle findings.
    const cleanDoc = runCli(["doctor"], env);
    const cleanCodes = new Set(cleanDoc.json.findings.map((f) => f.code));
    assert.ok(!cleanCodes.has("supersede_fork"));
    assert.ok(!cleanCodes.has("supersede_cycle"));

    // Add duplicate ID and mismatched filename/id for doctor checks.
    writeFileSync(
      join(decisionsDir, "20261212-cd5555-mismatch.md"),
      "---\nid: 20261212-ab2222\ntitle: Dup\nstatus: accepted\n---\n## Why\ndup\n",
      "utf8",
    );
    const badDoc = runCli(["doctor"], env);
    assert.equal(badDoc.status, 1);
    const badCodes = new Set(badDoc.json.findings.map((f) => f.code));
    assert.ok(badCodes.has("decision_id_filename_mismatch"));
    assert.ok(badCodes.has("duplicate_decision_id"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
