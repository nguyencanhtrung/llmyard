export const COMMON_FLAGS = ["yard", "json", "help", "version"];
export const PROPERTY_FLAGS = ["rule", "rules", "email", "wiki"];

/** Allowed flags and max positional args (after the command) per command. */
export const COMMAND_SPECS: Record<string, { flags: string[]; maxArgs: number }> = {
  init: { flags: [], maxArgs: 1 },
  attach: { flags: [...PROPERTY_FLAGS, "id", "cluster"], maxArgs: 1 },
  detach: { flags: ["dry-run", "archive"], maxArgs: 1 },
  sync: { flags: ["path", "dry-run"], maxArgs: 1 },
  resolve: { flags: ["path"], maxArgs: 1 },
  resume: { flags: ["path", "brief", "diff"], maxArgs: 0 },
  decide: {
    flags: ["path", "why", "rejected", "area", "paths", "supersedes", "status", "drop"],
    maxArgs: 1,
  },
  decisions: { flags: ["path", "area", "all", "full"], maxArgs: 0 },
  prune: { flags: ["path", "older-than", "apply"], maxArgs: 1 },
  list: { flags: [], maxArgs: 0 },
  preflight: { flags: [], maxArgs: 3 },
  doctor: { flags: [], maxArgs: 0 },
};

const YARD_SET_ALLOWED = new Set([...COMMON_FLAGS, "email", "provider", "providers"]);
const YARD_RM_ALLOWED = new Set([...COMMON_FLAGS, "email", "provider", "providers"]);
const CLUSTER_CREATE_ALLOWED = new Set([...COMMON_FLAGS, ...PROPERTY_FLAGS]);
const CLUSTER_SET_ALLOWED = new Set([...COMMON_FLAGS, ...PROPERTY_FLAGS]);
const CLUSTER_RM_ALLOWED = new Set([...COMMON_FLAGS, ...PROPERTY_FLAGS]);
const CLUSTER_DELETE_ALLOWED = new Set(COMMON_FLAGS);
const PROJECT_SET_ALLOWED = new Set([...COMMON_FLAGS, "cluster", ...PROPERTY_FLAGS]);
const PROJECT_RM_ALLOWED = new Set([...COMMON_FLAGS, "cluster", ...PROPERTY_FLAGS]);
const PROJECT_MV_ALLOWED = new Set([...COMMON_FLAGS, "id", "path"]);


/** Allowed flags for each group subcommand, keyed "<cmd> <sub>". */
export const SUB_ALLOWED: Record<string, Set<string>> = {
  "yard set": YARD_SET_ALLOWED,
  "yard rm": YARD_RM_ALLOWED,
  "cluster create": CLUSTER_CREATE_ALLOWED,
  "cluster set": CLUSTER_SET_ALLOWED,
  "cluster rm": CLUSTER_RM_ALLOWED,
  "cluster delete": CLUSTER_DELETE_ALLOWED,
  "project set": PROJECT_SET_ALLOWED,
  "project rm": PROJECT_RM_ALLOWED,
  "project mv": PROJECT_MV_ALLOWED,
};
