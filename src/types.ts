export const PROVIDER_ENTRYPOINTS: Record<string, string> = Object.assign(Object.create(null), {
  claude: "CLAUDE.md",
  codex: "AGENTS.md",
  antigravity: "AGENTS.md",
});

export const DEFAULT_PROVIDERS = ["claude", "codex", "antigravity"] as const;

export const MANAGED_BLOCK_START = "<!-- llmyard:start -->";
export const MANAGED_BLOCK_END = "<!-- llmyard:end -->";
export const MANAGED_BLOCK = `${MANAGED_BLOCK_START}
Run \`llmyard resume --path .\` at session start, after context compaction, and after creating or switching a branch or worktree (if missing, run \`git status\` and \`git log -5\` and report that \`llmyard\` is unavailable). Obey its \`## Must\` lines, read the full \`rule_files\` before tasks they govern, and update its \`handoff\` file after the plan is agreed, after each commit, after each user correction, and before risky or long steps. This repository's own instructions take precedence.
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
  missing_rule_files: string[];
  state_dir: string;
  wiki: string | null;
  email: string | null;
  branch: string | null;
  handoff: string | null;
  owner_file: string | null;
}

export interface GitWorktreeEntry {
  path: string;
  branch: string | null;
  head: string | null;
}

export interface SiblingWorktreeSummary {
  path: string;
  branch: string | null;
  head: string | null;
  handoff: string | null;
  handoff_age_seconds: number | null;
}

export interface GitWorktreeState {
  toplevel: string;
  git_dir: string;
  common_dir: string;
  is_linked_worktree: boolean;
  branch: string | null;
  head_sha: string | null;
  status_lines: string[];
  diff_stat_staged: string | null;
  diff_stat_unstaged: string | null;
  diff_hunks: string | null;
  recent_log: string[];
  stash_count: number;
  in_progress_ops: string[];
  index_lock: boolean;
  worktrees: GitWorktreeEntry[];
}

export interface LlmtopTail {
  last_user: string | null;
  last_assistant: string | null;
}

export interface LlmtopSessionSummary {
  id: string;
  provider: string;
  source?: string;
  cwd: string;
  project?: string;
  project_id?: string;
  title?: string | null;
  first_ts?: string | null;
  last_ts?: string | null;
  lines?: number;
  compactions?: number;
  tail: LlmtopTail | null;
}

export interface LlmtopReport {
  available: boolean;
  reason: string | null;
  session: LlmtopSessionSummary | null;
}

export interface RedactionReport {
  status: "clean" | "redacted" | "unavailable" | "error";
  reason: string | null;
}

export interface HandoffInfo {
  path: string | null;
  exists: boolean;
  content: string | null;
  handoff_head: string | null;
  commits_since: number | null;
  commits_behind: number | null;
  stale: boolean;
  age_seconds: number | null;
}

export type DecisionStatus = "proposed" | "accepted" | "rejected";

export interface DecisionRecord {
  id: string;
  file_path: string;
  title: string;
  status: DecisionStatus;
  created: string | null;
  status_changed: string | null;
  area: string | null;
  paths: string[];
  origin_branch: string | null;
  origin_head: string | null;
  supersedes: string[];
  superseded_by: string[];
  why: string;
  rejected: string | null;
  body: string;
}

export interface DecisionResumeItem {
  id: string;
  title: string;
  status: DecisionStatus;
  area: string | null;
  tier: "T1" | "T2";
  unmerged_branch: string | null;
}

export interface DecisionResumeSummary {
  total_active: number;
  items: DecisionResumeItem[];
  overflow_areas: Array<{ area: string; count: number }>;
  unrecorded_handoff_count: number;
  hidden_count: number;
  hidden_reason: string | null;
}

export interface DecideResult {
  action: "created" | "updated";
  project_id: string;
  id: string;
  file_path: string;
  title: string;
  status: DecisionStatus;
  area: string | null;
  warnings: string[];
}

export interface DecisionsListResult {
  project_id: string;
  area_filter: string | null;
  include_all: boolean;
  decisions: DecisionRecord[];
}

export interface ResumeReport {
  cwd: string;
  resolved: ResolveResult | null;
  resolve_error: string | null;
  writable: boolean;
  owner: string | null;
  context: string | null;
  must: Array<{ file: string; lines: string[]; has_must: boolean; truncated: boolean }>;
  decisions: DecisionResumeSummary | null;
  gate: string | null;
  worktree_entrypoint_warning?: string | null;
  handoff: HandoffInfo;
  git: GitWorktreeState | null;
  sibling_worktrees: SiblingWorktreeSummary[];
  llmtop: LlmtopReport;
  redaction: RedactionReport;
}

export interface PruneCandidate {
  project_id: string;
  file: string;
  branch_key: string;
  age_days: number;
  orphaned: boolean;
  deleted: boolean;
}

export interface PruneReport {
  yard: string;
  applied: boolean;
  older_than_days: number | null;
  scanned: number;
  orphaned: number;
  deleted: number;
  candidates: PruneCandidate[];
}

export interface DoctorFinding {
  code: string;
  severity: "error" | "warning";
  message: string;
  target?: string;
  /** Concrete command or short action that resolves the finding. */
  fix?: string;
}

export interface DoctorReport {
  ok: boolean;
  yard: string;
  tools: Record<string, boolean>;
  findings: DoctorFinding[];
}

export interface ListReport {
  yard: string;
  /** Yard-level default email from yard.yaml. */
  email: string | null;
  /** Effective providers (yard.yaml `providers`, else the defaults). */
  providers: string[];
  clusters: string[];
  /** Properties set on each cluster in yard.yaml (wiki resolved to an absolute path). */
  cluster_configs: Record<string, ClusterConfig>;
  rules: string[];
  /** `rules`/`email`/`wiki` appear only when set on the project itself (wiki absolute). */
  projects: Array<{ id: string; cluster: string | null; path: string } & ClusterConfig>;
}

export interface ClusterSetResult {
  yard: string;
  cluster: string;
  action: "created" | "updated" | "unchanged";
  config: ClusterConfig;
}

export interface ClusterDeleteResult {
  yard: string;
  cluster: string;
  deleted: boolean;
}

export interface ProjectMutationResult {
  yard: string;
  id: string;
  path: string;
  action: "updated" | "unchanged";
  cluster: string | null;
  config: ClusterConfig;
  resolved_email: string | null;
}

export interface YardMutationResult {
  yard: string;
  action: "updated" | "unchanged";
  email: string | null;
  providers: string[];
  providers_changed: boolean;
}

export interface SyncWorktreeReport {
  path: string;
  branch: string | null;
  status: "synced" | "unchanged" | "error";
  error?: string;
  entrypoints: Record<string, "created" | "updated" | "unchanged" | "edited" | "deleted" | "skipped">;
}

export interface SyncProjectReport {
  id: string;
  path: string;
  status: "synced" | "unchanged" | "error";
  error?: string;
  entrypoints: Record<string, "created" | "updated" | "unchanged" | "edited" | "deleted">;
  git_email: "updated" | "unchanged" | "skipped";
  resolved_email: string | null;
  worktrees?: SyncWorktreeReport[];
}

export interface SyncReport {
  yard: string;
  dry_run: boolean;
  ok: boolean;
  projects: SyncProjectReport[];
}

export interface ProjectMvResult {
  yard: string;
  old_id: string;
  id: string;
  old_path: string;
  path: string;
  action: "updated" | "unchanged";
  state_moved: boolean;
  state_dir: string;
}
