#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  cmdAttach,
  cmdClusterRm,
  cmdClusterSet,
  cmdDetach,
  cmdDoctor,
  cmdInit,
  cmdList,
  cmdPrune,
  cmdResolve,
  cmdResume,
  formatResumeMarkdown,
} from "./commands.js";
import { resolveYardHome } from "./fs-utils.js";
import {
  formatAttach,
  formatClusterRm,
  formatClusterSet,
  formatDetach,
  formatDoctor,
  formatError,
  formatInit,
  formatList,
  formatPrune,
  formatResolve,
} from "./format.js";

const VERSION = "0.2.0";

const HELP = `llmyard v${VERSION} — File-first, multi-project AI coding harness

Usage:
  llmyard init [dir]
  llmyard cluster set <name> [--create] [options]
  llmyard cluster rm <name>
  llmyard attach <path> [options]
  llmyard detach <id|root-path> [--dry-run]
  llmyard resolve [<id> | --path <dir>]
  llmyard resume [--path <dir>] [--brief] [--diff] [--json]
  llmyard prune [<id> | --path <dir>] [--older-than <Nd>] [--apply]
  llmyard list
  llmyard doctor

Output is human-readable text; add --json to any command for JSON.
Each command rejects flags and extra arguments it does not use.

Common options (all commands):
  --json                   Output JSON (machine-readable)
  --yard <dir>             Override Yard directory (env: LLMYARD_HOME)

Command-specific options:
  --create                 Create the cluster if missing (cluster set)
  --rule <name>            Replace rule list, repeatable (cluster set / attach)
  --add-rule <name>        Add rule(s), repeatable (cluster set / attach)
  --rm-rule <name>         Remove rule(s), repeatable; must be in the list (cluster set / attach)
  --email <addr>           Set Git user.email (cluster set / attach)
  --wiki <path>            Set wiki path (cluster set / attach)
  --clear-rules            Clear rules (cluster set / attach)
  --clear-email            Clear email (cluster set / attach)
  --clear-wiki             Clear wiki (cluster set / attach)
  --id <id>                Project ID (attach)
  --cluster <name>         Assign cluster (attach)
  --clear-cluster          Clear cluster (attach)
  --dry-run                Report what would change, touch nothing (detach)
  --path <dir>             Directory to look up (resolve / resume / prune)
  --brief, --diff          Shorter output / include diff hunks (resume)
  --older-than <Nd>        Only handoffs older than N days (prune)
  --apply                  Delete orphaned handoffs (prune)
`;

const CLI_OPTIONS = {
  yard: { type: "string" },
  id: { type: "string" },
  cluster: { type: "string" },
  rule: { type: "string", multiple: true },
  "add-rule": { type: "string", multiple: true },
  "rm-rule": { type: "string", multiple: true },
  email: { type: "string" },
  wiki: { type: "string" },
  "clear-cluster": { type: "boolean" },
  "clear-rules": { type: "boolean" },
  "clear-email": { type: "boolean" },
  "clear-wiki": { type: "boolean" },
  path: { type: "string" },
  brief: { type: "boolean" },
  diff: { type: "boolean" },
  json: { type: "boolean" },
  apply: { type: "boolean" },
  create: { type: "boolean" },
  "dry-run": { type: "boolean" },
  "older-than": { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

function isResumeInvocation(args: string[]): boolean {
  try {
    const { positionals } = parseArgs({
      args,
      allowPositionals: true,
      strict: false,
      options: CLI_OPTIONS,
    });
    return positionals[0] === "resume";
  } catch {
    return args.includes("resume");
  }
}

const STRING_OPTION_KEYS = [
  "yard",
  "id",
  "cluster",
  "email",
  "wiki",
  "path",
  "older-than",
] as const;

const MULTI_STRING_OPTION_KEYS = ["rule", "add-rule", "rm-rule"] as const;

function assertNonEmptyOptionValues(values: Record<string, unknown>): void {
  for (const key of STRING_OPTION_KEYS) {
    const val = values[key];
    if (typeof val === "string" && val.trim() === "") {
      throw new Error(`--${key} cannot be empty`);
    }
  }
  for (const key of MULTI_STRING_OPTION_KEYS) {
    const arr = values[key];
    if (Array.isArray(arr)) {
      for (const val of arr) {
        if (typeof val === "string" && val.trim() === "") {
          throw new Error(`--${key} cannot be empty`);
        }
      }
    }
  }
}

function assertAllowedFlags(
  values: Record<string, unknown>,
  allowed: Set<string>,
  cmdLabel: string,
): void {
  for (const [key, val] of Object.entries(values)) {
    if (val !== undefined && !allowed.has(key)) {
      throw new Error(`${cmdLabel} does not accept --${key}`);
    }
  }
}

const COMMON_FLAGS = ["yard", "json", "help", "version"];
const RULE_FLAGS = ["rule", "add-rule", "rm-rule", "email", "wiki", "clear-rules", "clear-email", "clear-wiki"];

/** Allowed flags and max positional args (after the command) per command. */
const COMMAND_SPECS: Record<string, { flags: string[]; maxArgs: number }> = {
  init: { flags: [], maxArgs: 1 },
  attach: { flags: [...RULE_FLAGS, "id", "cluster", "clear-cluster"], maxArgs: 1 },
  detach: { flags: ["dry-run"], maxArgs: 1 },
  resolve: { flags: ["path"], maxArgs: 1 },
  resume: { flags: ["path", "brief", "diff"], maxArgs: 0 },
  prune: { flags: ["path", "older-than", "apply"], maxArgs: 1 },
  list: { flags: [], maxArgs: 0 },
  doctor: { flags: [], maxArgs: 0 },
};

function assertCommandUsage(
  cmd: string,
  values: Record<string, unknown>,
  positionals: string[],
): void {
  const spec = COMMAND_SPECS[cmd];
  if (!spec) return;
  assertAllowedFlags(values, new Set([...COMMON_FLAGS, ...spec.flags]), cmd);
  if (positionals.length - 1 > spec.maxArgs) {
    throw new Error(
      `${cmd} accepts at most ${spec.maxArgs} argument${spec.maxArgs === 1 ? "" : "s"}`,
    );
  }
}

const CLUSTER_SET_ALLOWED = new Set([...COMMON_FLAGS, ...RULE_FLAGS, "create"]);

const CLUSTER_RM_ALLOWED = new Set(COMMON_FLAGS);

const wantsJson = (): boolean => process.argv.slice(2).includes("--json");

function emit<T>(result: T, format: (r: T) => string): void {
  console.log(wantsJson() ? JSON.stringify(result, null, 2) : format(result));
}

function main(): void {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: CLI_OPTIONS,
  });

  if (values.version) {
    console.log(VERSION);
    return;
  }

  const cmd = positionals[0];
  if (values.help || !cmd) {
    console.log(HELP);
    return;
  }

  assertNonEmptyOptionValues(values);
  if (cmd === "attach" && values.path !== undefined) {
    throw new Error("attach takes a positional <path>, not --path");
  }
  assertCommandUsage(cmd, values, positionals);

  if (cmd === "init") {
    const targetYard = resolveYardHome(positionals[1] ?? values.yard);
    emit(cmdInit(targetYard), formatInit);
    return;
  }

  const yardDir = resolveYardHome(values.yard);

  switch (cmd) {
    case "attach": {
      const target = positionals[1];
      if (!target) {
        throw new Error("attach requires <path>");
      }
      const result = cmdAttach(yardDir, target, {
        id: values.id,
        cluster: values.cluster,
        rules: values.rule,
        addRules: values["add-rule"],
        rmRules: values["rm-rule"],
        email: values.email,
        wiki: values.wiki,
        clearCluster: values["clear-cluster"],
        clearRules: values["clear-rules"],
        clearEmail: values["clear-email"],
        clearWiki: values["clear-wiki"],
      });
      emit(result, formatAttach);
      return;
    }
    case "cluster": {
      const sub = positionals[1];
      const name = positionals[2];
      if (positionals.length > 3) {
        throw new Error(`cluster ${sub ?? ""} accepts only <name>, got extra argument "${positionals[3]}"`);
      }
      if (sub === "set") {
        if (!name) throw new Error("cluster set requires <name>");
        assertAllowedFlags(values, CLUSTER_SET_ALLOWED, "cluster set");
        const result = cmdClusterSet(yardDir, name, {
          create: values.create,
          rules: values.rule,
          addRules: values["add-rule"],
          rmRules: values["rm-rule"],
          email: values.email,
          wiki: values.wiki,
          clearRules: values["clear-rules"],
          clearEmail: values["clear-email"],
          clearWiki: values["clear-wiki"],
        });
        emit(result, formatClusterSet);
        return;
      }
      if (sub === "rm") {
        if (!name) throw new Error("cluster rm requires <name>");
        assertAllowedFlags(values, CLUSTER_RM_ALLOWED, "cluster rm");
        emit(cmdClusterRm(yardDir, name), formatClusterRm);
        return;
      }
      throw new Error(`Unknown cluster subcommand: ${sub ?? "(missing)"}. Expected "set" or "rm".`);
    }
    case "detach": {
      const target = positionals[1];
      if (!target) throw new Error("detach requires <path|id>");
      emit(cmdDetach(yardDir, target, { dryRun: values["dry-run"] }), formatDetach);
      return;
    }
    case "resolve": {
      const id = positionals[1];
      if (id && values.path) {
        throw new Error("resolve accepts either <id> or --path <dir>, not both");
      }
      emit(cmdResolve(yardDir, { id, path: values.path }), formatResolve);
      return;
    }
    case "resume": {
      const report = cmdResume(yardDir, {
        path: values.path,
        brief: values.brief,
        diff: values.diff,
      });
      if (values.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatResumeMarkdown(report, Boolean(values.brief)));
      }
      return;
    }
    case "prune": {
      const id = positionals[1];
      if (id && values.path) {
        throw new Error("prune accepts either <id> or --path <dir>, not both");
      }
      const report = cmdPrune(yardDir, {
        id,
        path: values.path,
        olderThan: values["older-than"],
        apply: values.apply,
      });
      emit(report, formatPrune);
      return;
    }
    case "list": {
      emit(cmdList(yardDir), formatList);
      return;
    }
    case "doctor": {
      const report = cmdDoctor(yardDir);
      emit(report, formatDoctor);
      if (!report.ok) {
        process.exitCode = 1;
      }
      return;
    }
    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}

try {
  main();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (isResumeInvocation(process.argv.slice(2))) {
    console.log(wantsJson() ? JSON.stringify({ error: message }) : `# llmyard resume\n- error: ${message}`);
    process.exit(0);
  }
  console.error(wantsJson() ? JSON.stringify({ error: message }) : formatError(message));
  process.exit(1);
}
