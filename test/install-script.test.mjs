import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INSTALL_SH = join(REPO_ROOT, "scripts", "install.sh");

function runInstall(args, env = {}) {
  return spawnSync("bash", [INSTALL_SH, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, NO_COLOR: "1", ...env },
    encoding: "utf8",
  });
}

test("install.sh passes bash -n, --help, unknown option, and --dry-run", () => {
  const syntax = spawnSync("bash", ["-n", INSTALL_SH], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);

  const help = runInstall(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--with-hooks/);
  assert.match(help.stdout, /LLMYARD_PACKAGE_SPEC/);

  const bad = runInstall(["--not-a-flag"]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Unknown option/);

  const home = mkdtempSync(join(tmpdir(), "llmyard-install-dry-"));
  try {
    const dry = runInstall(["--dry-run", "--yes", "--with-hooks"], {
      HOME: home,
      LLMYARD_HOME: join(home, ".llmyard"),
    });
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(existsSync(join(home, ".llmyard")), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("install.sh installs local tarball, initializes yard, configures hooks idempotently", () => {
  const scratch = mkdtempSync(join(tmpdir(), "llmyard-install-e2e-"));
  try {
    const home = join(scratch, "home");
    const packDir = join(scratch, "pack");
    const npmPrefix = join(scratch, "npm-prefix");
    const yardDir = join(home, ".llmyard");
    mkdirSync(home, { recursive: true });
    mkdirSync(packDir, { recursive: true });
    mkdirSync(npmPrefix, { recursive: true });

    // Pre-existing provider configs to test preservation + idempotency.
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify(
        {
          permissions: { defaultMode: "auto" },
          hooks: {
            SessionStart: [
              { matcher: "*", hooks: [{ type: "command", command: "echo existing", timeout: 5 }] },
            ],
          },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );

    mkdirSync(join(home, ".codex"), { recursive: true });
    const codexToml = join(home, ".codex", "config.toml");
    writeFileSync(codexToml, "[sandbox_workspace_write]\nnetwork_access = true\n", "utf8");
    chmodSync(codexToml, 0o600);

    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    writeFileSync(
      join(home, ".gemini", "config", "hooks.json"),
      JSON.stringify({ herdr: { PreInvocation: [{ type: "command", command: "echo herdr" }] } }, null, 2) + "\n",
      "utf8",
    );

    // Pack local llmyard tarball.
    execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", packDir], { cwd: REPO_ROOT, stdio: "ignore" });
    const tgz = readdirSync(packDir).find((f) => f.endsWith(".tgz"));
    assert.ok(tgz, "expected packed tarball");
    const tgzPath = join(packDir, tgz);

    const env = {
      HOME: home,
      LLMYARD_HOME: yardDir,
      LLMYARD_PACKAGE_SPEC: tgzPath,
      LLMYARD_NPM_PREFIX: npmPrefix,
      npm_config_prefix: "/nonexistent-readonly-prefix",
      npm_config_prefer_offline: "true",
      SHELL: "/bin/bash",
    };

    const res1 = runInstall(["--yes", "--no-llmtop", "--with-hooks"], env);
    assert.equal(res1.status, 0, `stdout:\n${res1.stdout}\nstderr:\n${res1.stderr}`);
    assert.equal(existsSync(join(yardDir, "yard.yaml")), true);

    const installedBin = join(npmPrefix, "bin", "llmyard");
    assert.equal(existsSync(installedBin), true);
    const ver = execFileSync(installedBin, ["--version"], {
      env: { ...process.env, ...env },
      encoding: "utf8",
    }).trim();
    const pkgVer = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")).version;
    assert.equal(ver, pkgVer);

    const claude1 = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
    assert.equal(claude1.permissions.defaultMode, "auto");
    assert.deepEqual(claude1.permissions.additionalDirectories, [join(yardDir, "state")]);
    assert.equal(claude1.hooks.SessionStart.length, 2);
    assert.match(claude1.hooks.SessionStart[1].hooks[0].command, /llmyard resume/);

    const codex1 = readFileSync(codexToml, "utf8");
    assert.equal(statSync(codexToml).mode & 0o777, 0o600);
    assert.equal((codex1.match(/\[sandbox_workspace_write\]/g) ?? []).length, 1);
    assert.ok(codex1.includes(`writable_roots = [${JSON.stringify(join(yardDir, "state"))}]`));

    const geminiHooks1 = JSON.parse(readFileSync(join(home, ".gemini", "config", "hooks.json"), "utf8"));
    assert.ok(geminiHooks1.herdr);
    assert.equal(geminiHooks1.llmyard.SessionStart.length, 1);
    assert.equal(existsSync(join(home, ".gemini", "config", "hooks", "llmyard-resume.mjs")), true);

    // Run a second time: must be strictly idempotent.
    const res2 = runInstall(["--yes", "--no-llmtop", "--with-hooks"], env);
    assert.equal(res2.status, 0, res2.stderr);

    const claude2 = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
    assert.deepEqual(claude2.permissions.additionalDirectories, [join(yardDir, "state")]);
    assert.equal(claude2.hooks.SessionStart.length, 2);

    const codex2 = readFileSync(codexToml, "utf8");
    assert.equal(codex2, codex1);

    const geminiHooks2 = JSON.parse(readFileSync(join(home, ".gemini", "config", "hooks.json"), "utf8"));
    assert.deepEqual(geminiHooks2, geminiHooks1);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("install.sh handles Codex multi-line trailing comma writable_roots and skips inline/dotted tables", () => {
  const scratch = mkdtempSync(join(tmpdir(), "llmyard-install-toml-"));
  try {
    const packDir = join(scratch, "pack");
    const npmPrefix = join(scratch, "npm-prefix");
    mkdirSync(packDir, { recursive: true });
    mkdirSync(npmPrefix, { recursive: true });
    execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", packDir], { cwd: REPO_ROOT, stdio: "ignore" });
    const tgzPath = join(packDir, readdirSync(packDir).find((f) => f.endsWith(".tgz")));

    const cases = [
      {
        name: "multiline-trailing-comma",
        initial: '[sandbox_workspace_write]\nnetwork_access = true\nwritable_roots = [\n  "/existing/dir",\n]\n',
        assertFn: (content, stateDir) => {
          assert.ok(content.includes('"/existing/dir"'));
          assert.ok(content.includes(JSON.stringify(stateDir)));
          assert.equal(content.includes(",,"), false);
          const py = spawnSync("python3", ["-c", "import sys, tomllib; tomllib.loads(sys.stdin.read())"], {
            input: content,
            encoding: "utf8",
          });
          if (py.status !== null && !py.error) assert.equal(py.status, 0, py.stderr);
        },
      },
      {
        name: "inline-table",
        initial: 'sandbox_workspace_write = { network_access = true }\n',
        assertFn: (content) => {
          assert.equal(content, 'sandbox_workspace_write = { network_access = true }\n');
        },
      },
      {
        name: "dotted-key",
        initial: 'sandbox_workspace_write.network_access = true\n',
        assertFn: (content) => {
          assert.equal(content, 'sandbox_workspace_write.network_access = true\n');
        },
      },
      {
        name: "inline-comment",
        initial: '[sandbox_workspace_write]\nwritable_roots = [\n  "/a" # main repo\n]\n',
        assertFn: (content) => {
          assert.equal(content, '[sandbox_workspace_write]\nwritable_roots = [\n  "/a" # main repo\n]\n');
        },
      },
      {
        name: "blank-line-after-preceding-table",
        initial: '[tui]\nnotifications = true\n\n[sandbox_workspace_write]\nnetwork_access = true\n',
        assertFn: (content, stateDir) => {
          const py = spawnSync(
            "python3",
            [
              "-c",
              "import json, sys, tomllib; d = tomllib.loads(sys.stdin.read()); print(json.dumps(d))",
            ],
            { input: content, encoding: "utf8" },
          );
          if (py.status === 0) {
            const parsed = JSON.parse(py.stdout);
            assert.equal("writable_roots" in (parsed.tui ?? {}), false);
            assert.deepEqual(parsed.sandbox_workspace_write.writable_roots, [stateDir]);
          } else {
            assert.ok(content.includes("[sandbox_workspace_write]\nwritable_roots = "));
          }
        },
      },
    ];

    for (const tc of cases) {
      const home = join(scratch, tc.name);
      const yardDir = join(home, ".llmyard");
      mkdirSync(join(home, ".codex"), { recursive: true });
      const tomlPath = join(home, ".codex", "config.toml");
      writeFileSync(tomlPath, tc.initial, "utf8");
      chmodSync(tomlPath, 0o600);

      const res = runInstall(["--yes", "--no-llmtop", "--with-hooks"], {
        HOME: home,
        LLMYARD_HOME: yardDir,
        LLMYARD_PACKAGE_SPEC: tgzPath,
        LLMYARD_NPM_PREFIX: npmPrefix,
        npm_config_prefix: "/nonexistent-readonly-prefix",
        npm_config_prefer_offline: "true",
        SHELL: "/bin/bash",
      });
      assert.equal(res.status, 0, `${tc.name}: ${res.stderr}`);
      assert.equal(statSync(tomlPath).mode & 0o777, 0o600);
      tc.assertFn(readFileSync(tomlPath, "utf8"), join(yardDir, "state"));
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
