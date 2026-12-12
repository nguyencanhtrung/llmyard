#!/usr/bin/env node
import { preflight } from "./preflight.js";
import { parseArgs } from "node:util";
import {
  cmdAttach,
  cmdClusterCreate,
  cmdClusterDelete,
  cmdClusterRm,
  cmdClusterSet,
  cmdDecide,
  cmdDecisions,
  cmdDetach,
  cmdDoctor,
  cmdInit,
  cmdList,
  cmdProjectMv,
  cmdProjectRm,
  cmdProjectSet,
  cmdPrune,
  cmdResolve,
  cmdResume,
  cmdSync,
  cmdYardRm,
  cmdYardSet,
  formatResumeMarkdown,
} from "./commands.js";
import { commandHelp } from "./help.js";
import {
  COMMAND_SPECS,
  COMMON_FLAGS,
  SUB_ALLOWED,
} from "./specs.js";
import { resolveYardHome } from "./fs-utils.js";
import {
  formatAttach,
  formatClusterDelete,
  formatClusterSet,
  formatDecide,
  formatDecisions,
  formatDetach,
  formatDoctor,
  formatError,
  formatInit,
  formatList,
  formatProjectMutation,
  formatProjectMv,
  formatPrune,
  formatResolve,
  formatSync,
  formatYardMutation,
} from "./format.js";

const VERSION = "0.3.3";

const HELP = `llmyard v${VERSION} — File-first, multi-project AI coding harness

Usage:
  llmyard init [dir]
  llmyard yard set [options]
  llmyard yard rm [property flags]
  llmyard cluster create <name> [options]
  llmyard cluster set <name> [options]
  llmyard cluster rm <name> [property flags]
  llmyard cluster delete <name>
  llmyard attach <path> [options]
  llmyard project set <id|root-path> [options]
  llmyard project rm <id|root-path> [property flags]
  llmyard project mv <id|root-path> [--id <new-id>] [--path <new-path>]
  llmyard sync [<id> | --path <dir>] [--dry-run]
  llmyard detach <id|root-path> [--dry-run] [--archive]
  llmyard resolve [<id> | --path <dir>]
  llmyard resume [--path <dir>] [--brief] [--diff] [--json]
  llmyard decide "<title>" --why "..." [options]
  llmyard decisions [--area <x>] [--all] [--full] [--json]
  llmyard prune [<id> | --path <dir>] [--older-than <Nd>] [--apply]
  llmyard list
  llmyard preflight branch <issue> | pr <issue> <target> | merge <issue> <request>
  llmyard doctor

Output is human-readable text; add --json to any command for JSON.
Each command rejects flags and extra arguments it does not use.

Common options (all commands):
  --json                   Output JSON (machine-readable)
  --yard <dir>             Override Yard directory (env: LLMYARD_HOME)

Command-specific options:
  --rule <name>            Add or remove a rule, repeatable (cluster create/set/rm, attach, project set/rm)
  --rules <a,b,...>        Comma-separated rules; bare --rules on rm clears all rules
  --provider <name>        Add or remove a provider, repeatable (yard set/rm)
  --providers <a,b,...>    Comma-separated providers (yard set/rm)
  --email <addr> / --email Set Git user.email (yard/cluster/attach/project) or remove it (rm)
  --wiki <path> / --wiki   Set wiki path (create/set/attach) or remove it (rm)
  --cluster <c> / --cluster Assign cluster (attach, project set) or remove it (project rm)
  --id <id>                Project ID (attach, project mv)
  --dry-run                Report what would change, touch nothing (detach, sync)
  --archive                Archive state/<id>/ to state/.archive/ instead of keeping in place (detach)
  --path <dir>             Directory to look up or move to (resolve / resume / prune / sync / project mv)
  --brief, --diff          Shorter output / include diff hunks (resume)
  --older-than <Nd>        Only handoffs older than N days (prune)
  --apply                  Delete orphaned handoffs (prune)

Run "llmyard <command> --help" for details.
`;

const CLI_OPTIONS = {
  yard: { type: "string" },
  id: { type: "string" },
  cluster: { type: "string" },
  rule: { type: "string", multiple: true },
  rules: { type: "string", multiple: true },
  provider: { type: "string", multiple: true },
  providers: { type: "string", multiple: true },
  email: { type: "string" },
  wiki: { type: "string" },
  path: { type: "string" },
  brief: { type: "boolean" },
  diff: { type: "boolean" },
  json: { type: "boolean" },
  apply: { type: "boolean" },
  archive: { type: "boolean" },
  "dry-run": { type: "boolean" },
  "older-than": { type: "string" },
  why: { type: "string" },
  rejected: { type: "string" },
  area: { type: "string" },
  paths: { type: "string", multiple: true },
  supersedes: { type: "string", multiple: true },
  status: { type: "string" },
  drop: { type: "string" },
  full: { type: "boolean" },
  all: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

const RM_CLI_OPTIONS = {
  ...CLI_OPTIONS,
  cluster: { type: "boolean" },
  email: { type: "boolean" },
  wiki: { type: "boolean" },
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
  "why",
  "rejected",
  "area",
  "status",
  "drop",
] as const;

const MULTI_STRING_OPTION_KEYS = ["rule", "rules", "provider", "providers", "paths", "supersedes"] as const;

const PRE_CMD_VALUE_FLAGS = new Set([
  "--yard",
  "--id",
  "--cluster",
  "--rule",
  "--rules",
  "--provider",
  "--providers",
  "--email",
  "--wiki",
  "--path",
  "--older-than",
  "--why",
  "--rejected",
  "--area",
  "--paths",
  "--supersedes",
  "--status",
  "--drop",
]);

const SUBCOMMANDS = new Set(["create", "set", "rm", "delete", "mv"]);

function scanPositionals(rawArgs: string[], max: number): string[] {
  const pos: string[] = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]!;
    if (arg === "--") break;
    if (arg.startsWith("-")) {
      const next = rawArgs[i + 1];
      if (arg === "--yard" && next !== undefined) {
        i++;
      } else if (PRE_CMD_VALUE_FLAGS.has(arg) && next !== undefined && !next.startsWith("-")) {
        const afterNext = rawArgs[i + 2];
        const nextIsTargetCmd =
          pos.length === 0 && (next === "cluster" || next === "project" || next === "yard");
        const nextIsTargetRm =
          pos.length === 1 &&
          next === "rm" &&
          (afterNext === undefined || !SUBCOMMANDS.has(afterNext));
        if (!nextIsTargetCmd && !nextIsTargetRm) {
          i++;
        }
      }
      continue;
    }
    pos.push(arg);
    if (pos.length >= max) break;
  }
  return pos;
}

function detectCommandSub(rawArgs: string[]): [string | undefined, string | undefined] {
  const pos = scanPositionals(rawArgs, 2);
  return [pos[0], pos[1]];
}

function countPositionalsAfter(rawArgs: string[], startIdx: number): number {
  let count = 0;
  for (let j = startIdx; j < rawArgs.length; j++) {
    const t = rawArgs[j]!;
    if (t === "--") {
      count += rawArgs.length - j - 1;
      break;
    }
    if (t.startsWith("-")) {
      if ((t === "--yard" || t === "--rule" || t === "--rules") && j + 1 < rawArgs.length) {
        const val = rawArgs[j + 1]!;
        if (!val.startsWith("-")) j++;
      }
      continue;
    }
    count++;
  }
  return count;
}

function extractClearAllRules(rawArgs: string[]): { args: string[]; clearAllRules: boolean } {
  const args: string[] = [];
  let clearAllRules = false;
  let posCount = 0;
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]!;
    if (arg === "--") {
      args.push(...rawArgs.slice(i));
      break;
    }
    if (arg === "--rules") {
      const next = rawArgs[i + 1];
      if (
        next === undefined ||
        next.startsWith("-") ||
        (posCount < 3 && countPositionalsAfter(rawArgs, i + 2) < 3 - posCount)
      ) {
        clearAllRules = true;
        continue;
      }
      args.push(arg, next);
      i++;
      continue;
    }
    if (arg.startsWith("-")) {
      args.push(arg);
      if ((arg === "--yard" || arg === "--rule") && i + 1 < rawArgs.length) {
        args.push(rawArgs[i + 1]!);
        i++;
      }
      continue;
    }
    posCount++;
    args.push(arg);
  }
  return { args, clearAllRules };
}

function parseListTokens(
  tokens: Array<{ kind: string; name?: string; value?: string }>,
  singular: string,
  plural: string,
  itemLabel: string,
): string[] | undefined {
  const parsed: string[] = [];
  let sawFlag = false;
  for (const tok of tokens) {
    if (tok.kind !== "option") continue;
    if (tok.name === singular) {
      sawFlag = true;
      const trimmed = (tok.value ?? "").trim();
      if (!trimmed) throw new Error(`--${singular} cannot be empty`);
      parsed.push(trimmed);
    } else if (tok.name === plural) {
      sawFlag = true;
      const raw = tok.value ?? "";
      if (raw.trim() === "") throw new Error(`--${plural} cannot be empty`);
      for (const part of raw.split(",")) {
        const trimmed = part.trim();
        if (!trimmed) throw new Error(`--${plural} contains an empty ${itemLabel}`);
        parsed.push(trimmed);
      }
    }
  }
  return sawFlag ? parsed : undefined;
}

const parseRuleTokens = (tokens: Array<{ kind: string; name?: string; value?: string }>) =>
  parseListTokens(tokens, "rule", "rules", "rule name");

const parseProviderTokens = (tokens: Array<{ kind: string; name?: string; value?: string }>) =>
  parseListTokens(tokens, "provider", "providers", "provider name");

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

const wantsJson = (): boolean => process.argv.slice(2).includes("--json");

function emit<T>(result: T, format: (r: T) => string): void {
  console.log(wantsJson() ? JSON.stringify(result, null, 2) : format(result));
}

function main(): void {
  const rawArgs = process.argv.slice(2);
  const [detectedCmd, detectedSub] = detectCommandSub(rawArgs);
  // Help wins before any strict parsing or validation.
  const dd = rawArgs.indexOf("--");
  const flagArgs = dd < 0 ? rawArgs : rawArgs.slice(0, dd);
  const hasHelpFlag = flagArgs.includes("--help") || flagArgs.includes("-h");
  if (detectedCmd === "help" || (hasHelpFlag && detectedCmd)) {
    let target: string | undefined = detectedCmd;
    let sub: string | undefined = detectedSub;
    if (detectedCmd === "help") {
      [, target, sub] = scanPositionals(rawArgs, 3);
    }
    console.log(target && target !== "help" ? commandHelp(target, sub) : HELP);
    return;
  }
  const isRmSub =
    (detectedCmd === "cluster" || detectedCmd === "project" || detectedCmd === "yard") &&
    detectedSub === "rm";
  const extractRulesScope =
    (detectedCmd === "cluster" || detectedCmd === "project") && detectedSub === "rm";
  const { args: parseInput, clearAllRules } = extractRulesScope
    ? extractClearAllRules(rawArgs)
    : { args: rawArgs, clearAllRules: false };

  const { values, positionals, tokens } = parseArgs({
    args: parseInput,
    allowPositionals: true,
    tokens: true,
    options: isRmSub ? RM_CLI_OPTIONS : CLI_OPTIONS,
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

  if (cmd === "attach" && values.path !== undefined) {
    throw new Error("attach takes a positional <path>, not --path");
  }
  if (cmd !== "cluster" && cmd !== "project" && cmd !== "yard") {
    assertCommandUsage(cmd, values, positionals);
    assertNonEmptyOptionValues(values);
  }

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
        id: values.id as string | undefined,
        cluster: values.cluster as string | undefined,
        rules: parseRuleTokens(tokens),
        email: values.email as string | undefined,
        wiki: values.wiki as string | undefined,
      });
      emit(result, formatAttach);
      return;
    }
    case "cluster": {
      const sub = positionals[1];
      const name = positionals[2];
      if (sub !== "create" && sub !== "set" && sub !== "rm" && sub !== "delete") {
        throw new Error(`Unknown cluster subcommand: ${sub ?? "(missing)"}. Expected "create", "set", "rm", or "delete".`);
      }
      const allowed = SUB_ALLOWED[`cluster ${sub}`]!;
      assertAllowedFlags(values, allowed, `cluster ${sub}`);
      assertNonEmptyOptionValues(values);
      if (positionals.length > 3) {
        throw new Error(`cluster ${sub} accepts only <name>, got extra argument "${positionals[3]}"`);
      }
      if (!name) throw new Error(`cluster ${sub} requires <name>`);
      if (sub === "create") {
        const result = cmdClusterCreate(yardDir, name, {
          rules: parseRuleTokens(tokens),
          email: values.email as string | undefined,
          wiki: values.wiki as string | undefined,
        });
        emit(result, formatClusterSet);
        return;
      }
      if (sub === "set") {
        const result = cmdClusterSet(yardDir, name, {
          rules: parseRuleTokens(tokens),
          email: values.email as string | undefined,
          wiki: values.wiki as string | undefined,
        });
        emit(result, formatClusterSet);
        return;
      }
      if (sub === "rm") {
        const result = cmdClusterRm(yardDir, name, {
          rules: parseRuleTokens(tokens),
          clearAllRules,
          email: Boolean(values.email),
          wiki: Boolean(values.wiki),
        });
        emit(result, formatClusterSet);
        return;
      }
      emit(cmdClusterDelete(yardDir, name), formatClusterDelete);
      return;
    }
    case "yard": {
      const sub = positionals[1];
      if (sub !== "set" && sub !== "rm") {
        throw new Error(`Unknown yard subcommand: ${sub ?? "(missing)"}. Expected "set" or "rm".`);
      }
      assertAllowedFlags(values, SUB_ALLOWED[`yard ${sub}`]!, `yard ${sub}`);
      assertNonEmptyOptionValues(values);
      if (positionals.length > 2) {
        throw new Error(`yard ${sub} accepts no positional arguments, got "${positionals[2]}"`);
      }
      if (sub === "set") {
        const result = cmdYardSet(yardDir, {
          email: values.email as string | undefined,
          providers: parseProviderTokens(tokens),
        });
        emit(result, formatYardMutation);
        return;
      }
      const result = cmdYardRm(yardDir, {
        email: Boolean(values.email),
        providers: parseProviderTokens(tokens),
      });
      emit(result, formatYardMutation);
      return;
    }
    case "project": {
      const sub = positionals[1];
      const target = positionals[2];
      if (sub !== "set" && sub !== "rm" && sub !== "mv") {
        throw new Error(`Unknown project subcommand: ${sub ?? "(missing)"}. Expected "set", "rm", or "mv".`);
      }
      const allowed = SUB_ALLOWED[`project ${sub}`]!;
      assertAllowedFlags(values, allowed, `project ${sub}`);
      assertNonEmptyOptionValues(values);
      if (positionals.length > 3) {
        throw new Error(`project ${sub} accepts only <id|root-path>, got extra argument "${positionals[3]}"`);
      }
      if (!target) throw new Error(`project ${sub} requires <id|root-path>`);
      if (sub === "set") {
        const result = cmdProjectSet(yardDir, target, {
          cluster: values.cluster as string | undefined,
          rules: parseRuleTokens(tokens),
          email: values.email as string | undefined,
          wiki: values.wiki as string | undefined,
        });
        emit(result, formatProjectMutation);
        return;
      }
      if (sub === "mv") {
        const result = cmdProjectMv(yardDir, target, {
          id: values.id as string | undefined,
          path: values.path as string | undefined,
        });
        emit(result, formatProjectMv);
        return;
      }
      const result = cmdProjectRm(yardDir, target, {
        cluster: Boolean(values.cluster),
        rules: parseRuleTokens(tokens),
        clearAllRules,
        email: Boolean(values.email),
        wiki: Boolean(values.wiki),
      });
      emit(result, formatProjectMutation);
      return;
    }
    case "sync": {
      const id = positionals[1];
      if (id !== undefined && id.trim() === "") {
        throw new Error("sync project id cannot be empty");
      }
      if (id !== undefined && values.path !== undefined) {
        throw new Error("sync accepts either <id> or --path <dir>, not both");
      }
      const report = cmdSync(yardDir, {
        id,
        path: values.path,
        dryRun: values["dry-run"],
      });
      emit(report, formatSync);
      if (!report.ok) {
        process.exitCode = 1;
      }
      return;
    }
    case "detach": {
      const target = positionals[1];
      if (!target) throw new Error("detach requires <path|id>");
      emit(cmdDetach(yardDir, target, { dryRun: values["dry-run"], archive: values.archive }), formatDetach);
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
    case "decide": {
      const result = cmdDecide(yardDir, {
        path: values.path as string | undefined,
        positional: positionals[1],
        why: values.why as string | undefined,
        rejected: values.rejected as string | undefined,
        area: values.area as string | undefined,
        paths: values.paths as string[] | undefined,
        supersedes: values.supersedes as string[] | undefined,
        status: values.status as string | undefined,
        drop: values.drop as string | undefined,
      });
      emit(result, formatDecide);
      return;
    }
    case "decisions": {
      const result = cmdDecisions(yardDir, {
        path: values.path as string | undefined,
        area: values.area as string | undefined,
        all: Boolean(values.all),
      });
      emit(result, (r) => formatDecisions(r, Boolean(values.full)));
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
    case "preflight": {
      const result = preflight(positionals.slice(1));
      emit(result, r => "PASS " + r.stage + " for issue #" + r.issue);
      return;
    }
    case "doctor": {
      const report = cmdDoctor(yardDir, { rawYard: values.yard as string | undefined });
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
