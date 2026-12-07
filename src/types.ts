export const PROVIDER_ENTRYPOINTS: Record<string, string> = Object.assign(Object.create(null), {
  claude: "CLAUDE.md",
  codex: "AGENTS.md",
  antigravity: "AGENTS.md",
});

export const DEFAULT_PROVIDERS = ["claude", "codex", "antigravity"] as const;

export const MANAGED_BLOCK_START = "<!-- llmyard:start -->";
export const MANAGED_BLOCK_END = "<!-- llmyard:end -->";
export const MANAGED_BLOCK = `${MANAGED_BLOCK_START}
If \`llmyard\` is installed, run \`llmyard resolve --path .\` and read its \`rule_files\` and \`state_dir/CONTEXT.md\` before work. This repository's own instructions take precedence.
${MANAGED_BLOCK_END}`;

export const YARD_KEYS = new Set(["version", "providers", "email", "clusters", "projects"]);
export const CLUSTER_KEYS = new Set(["rules", "wiki", "email"]);
export const PROJECT_KEYS = new Set(["id", "path", "cluster", "rules", "wiki", "email"]);
export const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export interface ClusterConfig {
  rules?: string[];
  wiki?: string;
  email?: string;
}

export interface ProjectConfig {
  id: string;
  path: string;
  cluster?: string;
  rules?: string[];
  wiki?: string;
  email?: string;
}

export interface ParsedProject extends ProjectConfig {
  sourceIndex: number;
}

export interface YardConfig {
  version: number;
  providers?: string[];
  email?: string;
  clusters?: Record<string, ClusterConfig>;
  projects?: ParsedProject[];
}

export interface ResolveResult {
  id: string;
  path: string;
  cwd: string;
  cluster: string | null;
  rule_files: string[];
  state_dir: string;
  wiki: string | null;
  email: string | null;
}

export interface DoctorFinding {
  code: string;
  severity: "error" | "warning";
  message: string;
  target?: string;
}

export interface DoctorReport {
  ok: boolean;
  yard: string;
  tools: Record<string, boolean>;
  findings: DoctorFinding[];
}

export interface ListReport {
  yard: string;
  clusters: string[];
  rules: string[];
  projects: Array<{ id: string; cluster: string | null; path: string }>;
}
