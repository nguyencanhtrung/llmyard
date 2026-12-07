#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  cmdAttach,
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

const VERSION = "0.2.0";

const HELP = `llmyard v${VERSION} — File-first, multi-project AI coding harness

Usage:
  llmyard init [dir] [--yard <dir>]
  llmyard attach <path> [--id <id>] [--cluster <name>] [--rule <name>]... [--email <addr>] [--wiki <path>] [--yard <dir>]
  llmyard detach <path|id> [--yard <dir>]
  llmyard resolve [<id> | --path <dir>] [--yard <dir>]
  llmyard resume [--path <dir>] [--brief] [--diff] [--json] [--yard <dir>]
  llmyard prune [<id> | --path <dir>] [--older-than <Nd>] [--apply] [--yard <dir>]
  llmyard list [--yard <dir>]
  llmyard doctor [--yard <dir>]

Environment:
  LLMYARD_HOME    Yard directory (default: ~/.llmyard)
`;

const CLI_OPTIONS = {
  yard: { type: "string" },
  id: { type: "string" },
  cluster: { type: "string" },
  rule: { type: "string", multiple: true },
  email: { type: "string" },
  wiki: { type: "string" },
  path: { type: "string" },
  brief: { type: "boolean" },
  diff: { type: "boolean" },
  json: { type: "boolean" },
  apply: { type: "boolean" },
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

  if (cmd === "init") {
    const targetYard = resolveYardHome(positionals[1] ?? values.yard);
    console.log(JSON.stringify(cmdInit(targetYard), null, 2));
    return;
  }

  const yardDir = resolveYardHome(values.yard);

  switch (cmd) {
    case "attach": {
      if (values.path !== undefined) {
        throw new Error("attach takes a positional <path>, not --path");
      }
      const target = positionals[1];
      if (!target) {
        throw new Error("attach requires <path>");
      }
      const result = cmdAttach(yardDir, target, {
        id: values.id,
        cluster: values.cluster,
        rules: values.rule,
        email: values.email,
        wiki: values.wiki,
      });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "detach": {
      const target = positionals[1];
      if (!target) throw new Error("detach requires <path|id>");
      console.log(JSON.stringify(cmdDetach(yardDir, target), null, 2));
      return;
    }
    case "resolve": {
      const id = values.id ?? positionals[1];
      if (id && values.path) {
        throw new Error("resolve accepts either <id> or --path <dir>, not both");
      }
      const result = cmdResolve(yardDir, { id, path: values.path });
      console.log(JSON.stringify(result, null, 2));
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
      const id = values.id ?? positionals[1];
      if (id && values.path) {
        throw new Error("prune accepts either <id> or --path <dir>, not both");
      }
      const report = cmdPrune(yardDir, {
        id,
        path: values.path,
        olderThan: values["older-than"],
        apply: values.apply,
      });
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    case "list": {
      console.log(JSON.stringify(cmdList(yardDir), null, 2));
      return;
    }
    case "doctor": {
      const report = cmdDoctor(yardDir);
      console.log(JSON.stringify(report, null, 2));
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
    console.log(JSON.stringify({ error: message }));
    process.exit(0);
  }
  console.error(JSON.stringify({ error: message }));
  process.exit(1);
}
