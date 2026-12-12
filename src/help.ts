const COMMON = "Common: --json, --yard <dir>";
const RULES = `  --rule <name>          Rule to add, repeatable
  --rules <a,b,...>      Comma-separated rules
  --email <addr>         Git user.email
  --wiki <path>          Wiki path`;
const RM_RULES = `  --rule <name>          Rule to remove, repeatable
  --rules <a,b,...>      Comma-separated rules; bare --rules clears all rules
  --email                Remove Git user.email
  --wiki                 Remove wiki path`;

/** Per-command help, keyed "<cmd>" or "<cmd> <sub>". Flags must match src/specs.ts (enforced by the drift test in test/llmyard.test.mjs). */
export const COMMAND_HELP: Record<string, string> = {
  init: `Usage: llmyard init [dir]

Create yard.yaml, starter rules and state/ in the Yard directory.
Safe to re-run; only creates missing files.

${COMMON}`,

  yard: `Usage: llmyard yard <set|rm> [options]

Subcommands:
  set    Set Yard-level properties (email, providers)
  rm     Remove Yard-level properties

Run "llmyard yard <subcommand> --help" for details.`,

  "yard set": `Usage: llmyard yard set [options]

Set Yard-level properties.

Options:
  --email <addr>         Git user.email
  --provider <name>      Provider to add, repeatable
  --providers <a,b,...>  Comma-separated providers

${COMMON}`,

  "yard rm": `Usage: llmyard yard rm [property flags]

Remove Yard-level properties.

Options:
  --email                Remove Git user.email
  --provider <name>      Provider to remove, repeatable
  --providers <a,b,...>  Comma-separated providers

${COMMON}`,

  cluster: `Usage: llmyard cluster <create|set|rm|delete> ...

Subcommands:
  create <name>   Create a cluster
  set <name>      Update cluster properties
  rm <name>       Remove cluster properties (rules, email, wiki)
  delete <name>   Delete a cluster

Run "llmyard cluster <subcommand> --help" for details.`,

  "cluster create": `Usage: llmyard cluster create <name> [options]

Create a cluster in the Yard.

Options:
${RULES}

${COMMON}`,

  "cluster set": `Usage: llmyard cluster set <name> [options]

Add or update properties of an existing cluster.

Options:
${RULES}

${COMMON}`,

  "cluster rm": `Usage: llmyard cluster rm <name> [property flags]

Remove properties from a cluster.

Options:
${RM_RULES}

${COMMON}`,

  "cluster delete": `Usage: llmyard cluster delete <name>

Delete a cluster.

${COMMON}`,

  attach: `Usage: llmyard attach <path> [options]

Attach a repository to the Yard as a project.

Options:
  --id <id>              Project ID
  --cluster <c>          Cluster to assign
${RULES}

${COMMON}`,

  project: `Usage: llmyard project <set|rm|mv> ...

Subcommands:
  set <id|root-path>   Update project properties
  rm <id|root-path>    Remove project properties (cluster, rules, email, wiki)
  mv <id|root-path>    Change a project's ID or path

Run "llmyard project <subcommand> --help" for details.`,

  "project set": `Usage: llmyard project set <id|root-path> [options]

Add or update properties of an attached project.

Options:
  --cluster <c>          Cluster to assign
${RULES}

${COMMON}`,

  "project rm": `Usage: llmyard project rm <id|root-path> [property flags]

Remove properties from an attached project.

Options:
  --cluster              Remove cluster assignment
${RM_RULES}

${COMMON}`,

  "project mv": `Usage: llmyard project mv <id|root-path> [--id <new-id>] [--path <new-path>]

Rename a project's ID and/or move its recorded root path.

Options:
  --id <id>              New project ID
  --path <dir>           New root path

${COMMON}`,

  sync: `Usage: llmyard sync [<id> | --path <dir>] [--dry-run]

Re-sync generated files for a project (or the one at --path).

Options:
  --path <dir>           Directory to look up
  --dry-run              Report what would change, touch nothing

${COMMON}`,

  detach: `Usage: llmyard detach <id|root-path> [--dry-run] [--archive]

Detach a project from the Yard.

Options:
  --dry-run              Report what would change, touch nothing
  --archive              Archive state/<id>/ to state/.archive/ instead of keeping in place

${COMMON}`,

  resolve: `Usage: llmyard resolve [<id> | --path <dir>]

Show the resolved project, cluster and rules for a project or directory.

Options:
  --path <dir>           Directory to look up

${COMMON}`,

  resume: `Usage: llmyard resume [--path <dir>] [--brief] [--diff]

Print the resume context (rule files, decisions, handoff) for a project.

Options:
  --path <dir>           Directory to look up
  --brief                Shorter output
  --diff                 Include diff hunks

${COMMON}`,

  decide: `Usage: llmyard decide "<title>" --why "..." [options]
       llmyard decide --status <proposed|accepted|rejected> <id>
       llmyard decide --drop <id>

Record a cross-session design decision or update an existing decision status.

Options:
  --why <text>           Rationale for the decision (required when creating)
  --rejected <text>      Rejected alternatives
  --area <name>          Free-form area label (e.g. auth, storage)
  --paths <glob,...>     Repo-relative path globs (repeatable or comma-separated)
  --supersedes <id,...>  Existing decision ID(s) replaced by this decision
  --status <status>      Initial status (proposed|accepted) or new status for <id>
  --drop <id>            Mark an existing decision as rejected
  --path <dir>           Project directory (default: cwd)

${COMMON}`,

  decisions: `Usage: llmyard decisions [--area <x>] [--all] [--full] [--path <dir>]

List recorded design decisions for a project.

Options:
  --area <name>          Filter by area
  --all                  Include rejected and superseded decisions
  --full                 Show rationale, rejected alternatives, paths, and origin
  --path <dir>           Project directory (default: cwd)

${COMMON}`,

  prune: `Usage: llmyard prune [<id> | --path <dir>] [--older-than <Nd>] [--apply]

Find orphaned handoffs; dry run unless --apply is given.

Options:
  --path <dir>           Directory to look up
  --older-than <Nd>      Only handoffs older than N days
  --apply                Delete orphaned handoffs

${COMMON}`,

  list: `Usage: llmyard list

List attached projects.

${COMMON}`,

  preflight: `Usage: llmyard preflight branch <issue> | pr <issue> <target> | merge <issue> <request>

Check origin issue AC, proposed commits or independent review. Use numeric IDs.
See docs/COMMANDS.md for the evidence and reviewer PASS format.
${COMMON}`,
  doctor: `Usage: llmyard doctor

Check the Yard for problems.

${COMMON}`,
};

/** Help text for [cmd, sub], or throws for an unknown command/subcommand. */
export function commandHelp(cmd: string, sub?: string): string {
  const group = COMMAND_HELP[cmd];
  if (group === undefined) throw new Error(`Unknown command: ${cmd}`);
  if (sub === undefined) return group;
  const text = COMMAND_HELP[`${cmd} ${sub}`];
  if (text !== undefined) return text;
  if (/^(yard|cluster|project)$/.test(cmd)) throw new Error(`Unknown ${cmd} subcommand: ${sub}`);
  return group;
}
