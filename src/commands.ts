import { execFileSync } from "node:child_process";
import { checkProviderSetup } from "./provider-checks.js";
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { isMap, isScalar, isSeq, YAMLMap, YAMLSeq } from "yaml";
import {
  atomicWriteFile,
  canonicalPath,
  expandHome,
  isCommandOnPath,
  isPathInside,
} from "./fs-utils.js";
import {
  branchKeyFor,
  getLocalGitEmail,
  inspectGitRepo,
  inspectGitWorktreeState,
  linkedWorktrees,
  listChangedFilesForBranch,
  listIgnored,
  listLocalBranchMergeState,
  listLocalBranches,
  listWorktrees,
  readCommittedFile,
  revListLeftRight,
  setLocalGitEmail,
} from "./git.js";
import {
  auditDecisionsForDoctor,
  countUnrecordedHandoffDecisions,
  createDecisionFile,
  formatDecisionDates,
  formatDecisionResumeLine,
  loadProjectDecisions,
  renderDecisionMarkdown,
  resolveDecisionId,
  selectDecisionsForResume,
  updateDecisionStatus,
} from "./decisions.js";
import {
  inspectManagedBlock,
  previewManagedBlockRemoval,
  previewManagedBlockUpsert,
  removeManagedBlock,
  upsertManagedBlock,
} from "./managed-block.js";
import {
  DEFAULT_PROVIDERS,
  MANAGED_BLOCK_START,
  PROVIDER_ENTRYPOINTS,
  SAFE_SLUG_RE,
  type ClusterConfig,
  type ClusterDeleteResult,
  type ClusterSetResult,
  type DecideResult,
  type DecisionRecord,
  type DecisionsListResult,
  type DecisionStatus,
  type DoctorFinding,
  type DoctorReport,
  type GitWorktreeState,
  type HandoffInfo,
  type ListReport,
  type LlmtopReport,
  type LlmtopSessionSummary,
  type ParsedProject,
  type ProjectConfig,
  type ProjectMutationResult,
  type ProjectMvResult,
  type PruneCandidate,
  type PruneReport,
  type RedactionReport,
  type ResolveResult,
  type ResumeReport,
  type SiblingWorktreeSummary,
  type SyncProjectReport,
  type SyncReport,
  type SyncWorktreeReport,
  type YardConfig,
  type YardMutationResult,
} from "./types.js";
import {
  assertValidSlug,
  dedupeEntrypointPaths,
  getEnabledEntrypoints,
  loadYard,
  resolveProjectConfig,
  resolveYardRelative,
  saveYard,
  WRITE_BLOCKING_CODES,
} from "./yard.js";

const DEFAULT_YARD_YAML = `version: 1
providers: [claude, codex, antigravity]
projects: []
`;

const STARTER_RULES_DIR = fileURLToPath(new URL("../templates/rules", import.meta.url));

export interface AttachOptions {
  id?: string;
  cluster?: string;
  rules?: string[];
  email?: string;
  wiki?: string;
}

export interface ClusterCreateOptions {
  rules?: string[];
  email?: string;
  wiki?: string;
}

export interface ClusterSetOptions {
  rules?: string[];
  email?: string;
  wiki?: string;
}

export interface ClusterRmOptions {
  rules?: string[];
  clearAllRules?: boolean;
  email?: boolean;
  wiki?: boolean;
}

export interface ProjectSetOptions {
  cluster?: string;
  rules?: string[];
  email?: string;
  wiki?: string;
}

export interface ProjectRmOptions {
  cluster?: boolean;
  rules?: string[];
  clearAllRules?: boolean;
  email?: boolean;
  wiki?: boolean;
}

/** Validate and merge added rules (--rule / --rules) into an existing rule list. */
function mergeAddedRules(
  existing: string[] | undefined,
  toAdd: string[] | undefined,
  yardDir: string,
): string[] | undefined {
  if (!toAdd || toAdd.length === 0) return existing;

  for (const r of toAdd) {
    assertValidSlug(r, "rule name");
    if (!existsSync(join(yardDir, "rules", `${r}.md`))) {
      throw new Error(`Rule "${r}" does not exist (${join(yardDir, "rules", `${r}.md`)})`);
    }
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const r of [...(existing ?? []), ...toAdd]) {
    if (seen.has(r)) continue;
    seen.add(r);
    deduped.push(r);
  }
  return deduped.length > 0 ? deduped : undefined;
}

/** Validate and remove rules (--rule / --rules) or clear all rules (bare --rules). */
function applyRemovedRules(
  existing: string[] | undefined,
  toRemove: string[] | undefined,
  clearAll: boolean | undefined,
  cmdLabel: string,
): string[] | undefined {
  if (clearAll && toRemove && toRemove.length > 0) {
    throw new Error(`${cmdLabel} cannot combine --rules (clear all) with specific rule names`);
  }
  if (clearAll) return undefined;
  if (!toRemove || toRemove.length === 0) return existing;

  const rmSet = new Set<string>();
  for (const r of toRemove) {
    assertValidSlug(r, "rule name");
    if (!(existing ?? []).includes(r)) {
      throw new Error(
        `Rule "${r}" is not in the current list (${existing && existing.length > 0 ? existing.join(", ") : "none"})`,
      );
    }
    rmSet.add(r);
  }

  const remaining = (existing ?? []).filter((r) => !rmSet.has(r));
  return remaining.length > 0 ? remaining : undefined;
}

/** Find a registered project by exact id or canonical root path (rejects paths inside a project). */
function findRegisteredProject(
  yardDir: string,
  projects: ParsedProject[],
  targetOrId: string,
): ParsedProject {
  if (targetOrId.trim() === "") {
    throw new Error("Project id or path cannot be empty");
  }
  const byId = projects.find((p) => p.id === targetOrId);
  if (byId) return byId;

  const abs = canonicalPath(targetOrId);
  const byRoot = projects.find((p) => resolveYardRelative(yardDir, p.path) === abs);
  if (byRoot) return byRoot;

  let inside: ParsedProject | null = null;
  let bestLen = -1;
  for (const p of projects) {
    const pAbs = resolveYardRelative(yardDir, p.path);
    if (isPathInside(abs, pAbs) && pAbs.length > bestLen) {
      inside = p;
      bestLen = pAbs.length;
    }
  }
  if (inside) {
    throw new Error(`Path is inside project "${inside.id}"; pass "${inside.id}" or its root path`);
  }

  throw new Error(`Project "${targetOrId}" is not registered in ${join(yardDir, "yard.yaml")}`);
}

/** Find a pair in a YAMLMap by stringified scalar key (handles unquoted numeric keys like `123:`). */
function findMapPair(map: YAMLMap, keyStr: string) {
  return map.items.find(
    (item) => (isScalar(item.key) ? String(item.key.value) : String(item.key)) === keyStr,
  );
}

/** Validate that a --wiki path resolves to an existing directory. */
function resolveValidWiki(yardDir: string, wikiPath: string): string {
  const abs = canonicalPath(wikiPath);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new Error(`Wiki directory does not exist: ${abs}`);
  }
  return toProjectPathForYard(yardDir, abs);
}

/** Sync a scalar or string[] field on a YAMLMap, deleting when empty/undefined. */
function syncField(node: YAMLMap, key: string, next: unknown, prev: unknown): boolean {
  if (Array.isArray(next) || Array.isArray(prev)) {
    const nextArr = Array.isArray(next) ? (next as string[]) : undefined;
    const prevArr = Array.isArray(prev) ? (prev as string[]) : undefined;
    if (arraysEqual(nextArr, prevArr)) return false;
    if (nextArr && nextArr.length > 0) node.set(key, nextArr);
    else node.delete(key);
    return true;
  }
  if (next === prev) return false;
  if (next !== undefined && next !== "") node.set(key, next);
  else node.delete(key);
  return true;
}

export interface ResolveOptions {
  id?: string;
  path?: string;
}

function toProjectPathForYard(yardDir: string, absTarget: string): string {
  const rel = relative(yardDir, absTarget);
  if (rel === "") return ".";
  if (!rel.startsWith("..") || rel.split(sep).filter((s) => s === "..").length <= 2) {
    return rel.startsWith(".") ? rel : `./${rel}`;
  }
  return absTarget;
}

function arraysEqual(a?: string[], b?: string[]): boolean {
  if (!a && !b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

/** Edit distance between two short strings. */
function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** Closest candidate within edit distance 2, or null. */
function closestName(name: string, candidates: string[]): string | null {
  let best: string | null = null;
  let bestDist = 3;
  for (const c of candidates) {
    const d = levenshtein(name, c);
    if (d < bestDist) {
      best = c;
      bestDist = d;
    }
  }
  return best;
}

function assertCleanYardForWrite(findings: DoctorFinding[], yardDir: string): void {
  const errors = findings.filter((f) => f.severity === "error" || WRITE_BLOCKING_CODES.has(f.code));
  if (errors.length > 0) {
    throw new Error(
      `Cannot modify ${join(yardDir, "yard.yaml")} due to schema errors: ${errors[0]!.message}`,
    );
  }
}

/** Initialize a new Yard directory idempotently. */
export function cmdInit(yardDir: string): { yard: string; created: string[] } {
  const created: string[] = [];
  mkdirSync(yardDir, { recursive: true });

  const yardFile = join(yardDir, "yard.yaml");
  if (!existsSync(yardFile)) {
    atomicWriteFile(yardFile, DEFAULT_YARD_YAML);
    created.push(yardFile);
  }

  const rulesDir = join(yardDir, "rules");
  if (!existsSync(rulesDir)) {
    mkdirSync(rulesDir, { recursive: true });
    created.push(rulesDir);
  }

  for (const file of readdirSync(STARTER_RULES_DIR).sort()) {
    if (!file.endsWith(".md")) continue;
    const dest = join(rulesDir, file);
    if (!existsSync(dest)) {
      copyFileSync(join(STARTER_RULES_DIR, file), dest);
      created.push(dest);
    }
  }

  const stateDir = join(yardDir, "state");
  if (!existsSync(stateDir)) {
    mkdirSync(stateDir, { recursive: true });
    created.push(stateDir);
  }

  return { yard: canonicalPath(yardDir), created };
}

/** Attach a repository to the Yard (idempotent; refuses linked worktrees). */
export function cmdAttach(
  yardDir: string,
  targetPath: string,
  opts: AttachOptions,
): ResolveResult & { entrypoints: Record<string, string> } {
  if (targetPath.trim() === "") {
    throw new Error("attach target path cannot be empty");
  }
  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  const absTarget = canonicalPath(targetPath);
  if (!existsSync(absTarget)) {
    throw new Error(`Target path does not exist: ${absTarget}`);
  }

  const gitInfo = inspectGitRepo(absTarget);
  if (gitInfo?.isLinkedWorktree) {
    throw new Error(
      `Cannot attach a linked Git worktree (${absTarget}). Run attach on the main checkout: ${gitInfo.mainCheckout}`,
    );
  }

  const repoRoot = gitInfo ? gitInfo.toplevel : absTarget;
  const existingProjects = config.projects ?? [];
  const byPath = existingProjects.find(
    (p) => resolveYardRelative(yardDir, p.path) === repoRoot,
  );
  const projectId = opts.id ?? byPath?.id ?? basename(repoRoot);
  assertValidSlug(projectId, "project id");

  const byId = existingProjects.find((p) => p.id === projectId);
  if (byId && resolveYardRelative(yardDir, byId.path) !== repoRoot) {
    throw new Error(
      `Project id "${projectId}" is already registered at ${resolveYardRelative(yardDir, byId.path)}. Pass --id <unique-id> to attach ${repoRoot}.`,
    );
  }
  if (byPath && opts.id && byPath.id !== opts.id) {
    throw new Error(
      `Repository ${repoRoot} is already registered as "${byPath.id}". Detach it first or omit --id.`,
    );
  }

  if (opts.cluster) {
    assertValidSlug(opts.cluster, "cluster name");
    if (!config.clusters || !Object.hasOwn(config.clusters, opts.cluster)) {
      throw new Error(`Cluster "${opts.cluster}" is not defined in yard.yaml`);
    }
  }

  const existing = byPath;
  const storedPath = existing ? existing.path : toProjectPathForYard(yardDir, repoRoot);
  const mergedRules = mergeAddedRules(existing?.rules, opts.rules, yardDir);
  const mergedCluster = opts.cluster ?? existing?.cluster;
  const mergedWiki = opts.wiki ? resolveValidWiki(yardDir, opts.wiki) : existing?.wiki;
  const mergedEmail = opts.email ?? existing?.email;

  // Verify all entrypoint paths stay inside repoRoot (and outside .git), and blocks are not duplicate/malformed before mutating anything.
  const entrypointTargets = dedupeEntrypointPaths(repoRoot, getEnabledEntrypoints(config));
  for (const ep of entrypointTargets) {
    if (!isPathInside(ep.targetKey, repoRoot)) {
      throw new Error(`Entrypoint ${ep.path} resolves outside repository root (${ep.targetKey})`);
    }
    const relSegments = relative(repoRoot, ep.targetKey).split(sep);
    if (
      relSegments.includes(".git") ||
      (gitInfo && (isPathInside(ep.targetKey, gitInfo.gitDir) || isPathInside(ep.targetKey, gitInfo.commonDir)))
    ) {
      throw new Error(`Entrypoint ${ep.path} resolves inside Git internals (${ep.targetKey})`);
    }
    const state = inspectManagedBlock(ep.path);
    if (state === "duplicate" || state === "malformed") {
      throw new Error(`Cannot update ${ep.path}: managed block is ${state}`);
    }
  }

  const rawProjectsNode = doc.get("projects", true);
  let projectsNode: YAMLSeq;
  if (isSeq(rawProjectsNode)) {
    projectsNode = rawProjectsNode;
  } else {
    projectsNode = new YAMLSeq();
    doc.set("projects", projectsNode);
  }
  projectsNode.flow = false;

  const entryObj: Record<string, unknown> = {
    id: projectId,
    path: storedPath,
  };
  if (mergedCluster) entryObj["cluster"] = mergedCluster;
  if (mergedRules && mergedRules.length > 0) entryObj["rules"] = mergedRules;
  if (mergedWiki) entryObj["wiki"] = mergedWiki;
  if (mergedEmail) entryObj["email"] = mergedEmail;

  let yamlChanged = false;
  if (existing) {
    const existingNode = projectsNode.items[existing.sourceIndex];
    if (isMap(existingNode)) {
      if (syncField(existingNode, "id", projectId, existing.id)) yamlChanged = true;
      if (syncField(existingNode, "path", storedPath, existing.path)) yamlChanged = true;
      if (syncField(existingNode, "cluster", mergedCluster, existing.cluster)) yamlChanged = true;
      if (syncField(existingNode, "rules", mergedRules, existing.rules)) yamlChanged = true;
      if (syncField(existingNode, "wiki", mergedWiki, existing.wiki)) yamlChanged = true;
      if (syncField(existingNode, "email", mergedEmail, existing.email)) yamlChanged = true;
    } else {
      projectsNode.items[existing.sourceIndex] = doc.createNode(entryObj);
      yamlChanged = true;
    }
  } else {
    projectsNode.add(doc.createNode(entryObj));
    yamlChanged = true;
  }

  if (yamlChanged) {
    saveYard(yardDir, doc);
  }

  const projectConfig: ProjectConfig = {
    id: projectId,
    path: storedPath,
    cluster: mergedCluster,
    rules: mergedRules,
    wiki: mergedWiki,
    email: mergedEmail,
  };

  const resolved = resolveProjectConfig(yardDir, config, projectConfig, repoRoot);
  mkdirSync(resolved.state_dir, { recursive: true });

  const entrypoints: Record<string, string> = {};
  for (const ep of entrypointTargets) {
    const status = upsertManagedBlock(ep.path);
    entrypoints[ep.filename] = status;
  }

  if (gitInfo && resolved.email) {
    setLocalGitEmail(repoRoot, resolved.email);
  }

  return { ...resolved, entrypoints };
}

/** Create a new cluster in yard.yaml (preserves comments). */
export function cmdClusterCreate(
  yardDir: string,
  name: string,
  opts: ClusterCreateOptions,
): ClusterSetResult {
  assertValidSlug(name, "cluster name");
  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  if (config.clusters && Object.hasOwn(config.clusters, name)) {
    throw new Error(`Cluster "${name}" already exists; use "llmyard cluster set ${name}" to update it.`);
  }

  const mergedRules = mergeAddedRules(undefined, opts.rules, yardDir);
  const mergedWiki = opts.wiki ? resolveValidWiki(yardDir, opts.wiki) : undefined;
  const mergedEmail = opts.email;

  const rawClustersNode = doc.get("clusters", true);
  let clustersNode: YAMLMap;
  if (isMap(rawClustersNode)) {
    clustersNode = rawClustersNode;
  } else {
    clustersNode = new YAMLMap();
    doc.set("clusters", clustersNode);
  }
  clustersNode.flow = false;

  const entryObj: ClusterConfig = {};
  if (mergedRules && mergedRules.length > 0) entryObj.rules = mergedRules;
  if (mergedWiki) entryObj.wiki = mergedWiki;
  if (mergedEmail) entryObj.email = mergedEmail;

  const node = doc.createNode(entryObj) as YAMLMap;
  node.flow = false;
  clustersNode.set(name, node);
  saveYard(yardDir, doc);

  return {
    yard: canonicalPath(yardDir),
    cluster: name,
    action: "created",
    config: entryObj,
  };
}

/** Sync local git user.email on member projects that inherit from the updated cluster. */
function syncClusterMemberEmails(
  yardDir: string,
  config: YardConfig,
  clusterName: string,
  updatedCluster: ClusterConfig,
): void {
  const updatedConfig: YardConfig = {
    ...config,
    clusters: { ...(config.clusters ?? {}), [clusterName]: updatedCluster },
  };
  for (const p of config.projects ?? []) {
    if (p.cluster !== clusterName || p.email) continue;
    const projectAbs = resolveYardRelative(yardDir, p.path);
    if (!existsSync(projectAbs)) continue;
    const gitInfo = inspectGitRepo(projectAbs);
    if (!gitInfo || gitInfo.isLinkedWorktree || gitInfo.toplevel !== projectAbs) continue;
    const resolved = resolveProjectConfig(yardDir, updatedConfig, p, projectAbs, gitInfo);
    if (resolved.email) {
      setLocalGitEmail(projectAbs, resolved.email);
    }
  }
}

/** Update an existing cluster in yard.yaml (idempotent; preserves comments). */
export function cmdClusterSet(
  yardDir: string,
  name: string,
  opts: ClusterSetOptions,
): ClusterSetResult {
  assertValidSlug(name, "cluster name");
  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  const existing =
    config.clusters && Object.hasOwn(config.clusters, name) ? config.clusters[name]! : null;
  if (!existing) {
    const near = closestName(name, Object.keys(config.clusters ?? {}));
    throw new Error(
      `Cluster "${name}" not found; ${near ? `did you mean "${near}"? ` : ""}Use "llmyard cluster create ${name}" to create it.`,
    );
  }

  const mergedRules = mergeAddedRules(existing.rules, opts.rules, yardDir);
  const mergedWiki = opts.wiki ? resolveValidWiki(yardDir, opts.wiki) : existing.wiki;
  const mergedEmail = opts.email ?? existing.email;

  const rawClustersNode = doc.get("clusters", true);
  if (!isMap(rawClustersNode)) {
    throw new Error(`Cluster "${name}" node in yard.yaml is not a mapping`);
  }
  rawClustersNode.flow = false;

  const pair = findMapPair(rawClustersNode, name);
  if (!pair || !isMap(pair.value)) {
    throw new Error(`Cluster "${name}" node in yard.yaml is not a mapping`);
  }
  const existingNode = pair.value;
  existingNode.flow = false;

  let yamlChanged = false;
  if (syncField(existingNode, "rules", mergedRules, existing.rules)) yamlChanged = true;
  if (syncField(existingNode, "wiki", mergedWiki, existing.wiki)) yamlChanged = true;
  if (syncField(existingNode, "email", mergedEmail, existing.email)) yamlChanged = true;

  if (yamlChanged) {
    saveYard(yardDir, doc);
  }

  const entryObj: ClusterConfig = {};
  if (mergedRules && mergedRules.length > 0) entryObj.rules = mergedRules;
  if (mergedWiki) entryObj.wiki = mergedWiki;
  if (mergedEmail) entryObj.email = mergedEmail;

  if (opts.email !== undefined) {
    syncClusterMemberEmails(yardDir, config, name, entryObj);
  }

  return {
    yard: canonicalPath(yardDir),
    cluster: name,
    action: yamlChanged ? "updated" : "unchanged",
    config: entryObj,
  };
}

/** Remove one or more properties from an existing cluster in yard.yaml. */
export function cmdClusterRm(
  yardDir: string,
  name: string,
  opts: ClusterRmOptions,
): ClusterSetResult {
  assertValidSlug(name, "cluster name");
  const hasRules = Boolean(opts.rules && opts.rules.length > 0);
  if (!opts.clearAllRules && !hasRules && !opts.email && !opts.wiki) {
    throw new Error(
      `cluster rm requires at least one property flag (--rule, --rules, --email, --wiki). To delete the cluster itself, run "llmyard cluster delete ${name}".`,
    );
  }

  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  const existing =
    config.clusters && Object.hasOwn(config.clusters, name) ? config.clusters[name]! : null;
  if (!existing) {
    const near = closestName(name, Object.keys(config.clusters ?? {}));
    throw new Error(`Cluster "${name}" not found${near ? `; did you mean "${near}"?` : ""}`);
  }

  const nextRules = applyRemovedRules(existing.rules, opts.rules, opts.clearAllRules, "cluster rm");
  const nextEmail = opts.email ? undefined : existing.email;
  const nextWiki = opts.wiki ? undefined : existing.wiki;

  const rawClustersNode = doc.get("clusters", true);
  const pair = isMap(rawClustersNode) ? findMapPair(rawClustersNode, name) : undefined;
  if (!pair || !isMap(pair.value)) {
    throw new Error(`Cluster "${name}" node in yard.yaml is not a mapping`);
  }
  const existingNode = pair.value;
  existingNode.flow = false;

  let yamlChanged = false;
  if (syncField(existingNode, "rules", nextRules, existing.rules)) yamlChanged = true;
  if (syncField(existingNode, "wiki", nextWiki, existing.wiki)) yamlChanged = true;
  if (syncField(existingNode, "email", nextEmail, existing.email)) yamlChanged = true;

  if (yamlChanged) {
    saveYard(yardDir, doc);
  }

  const entryObj: ClusterConfig = {};
  if (nextRules && nextRules.length > 0) entryObj.rules = nextRules;
  if (nextWiki) entryObj.wiki = nextWiki;
  if (nextEmail) entryObj.email = nextEmail;

  if (opts.email) {
    syncClusterMemberEmails(yardDir, config, name, entryObj);
  }

  return {
    yard: canonicalPath(yardDir),
    cluster: name,
    action: yamlChanged ? "updated" : "unchanged",
    config: entryObj,
  };
}

/** Delete an unused cluster from yard.yaml. */
export function cmdClusterDelete(yardDir: string, name: string): ClusterDeleteResult {
  assertValidSlug(name, "cluster name");
  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  if (!config.clusters || !Object.hasOwn(config.clusters, name)) {
    throw new Error(`Cluster "${name}" is not defined in yard.yaml`);
  }

  const refs = (config.projects ?? []).filter((p) => p.cluster === name).map((p) => p.id);
  if (refs.length > 0) {
    throw new Error(
      `Cannot delete cluster "${name}": still referenced by project(s): ${refs.join(", ")}. Run "llmyard project rm <id> --cluster" (or detach) first.`,
    );
  }

  const rawClustersNode = doc.get("clusters", true);
  const pair = isMap(rawClustersNode) ? findMapPair(rawClustersNode, name) : undefined;
  if (!isMap(rawClustersNode) || !pair || !rawClustersNode.delete(pair.key)) {
    throw new Error(`Cluster "${name}" is not defined in yard.yaml`);
  }
  saveYard(yardDir, doc);

  return {
    yard: canonicalPath(yardDir),
    cluster: name,
    deleted: true,
  };
}

/** Update properties of an already-attached project by id or root path. */
export function cmdProjectSet(
  yardDir: string,
  targetOrId: string,
  opts: ProjectSetOptions,
): ProjectMutationResult {
  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  const existing = findRegisteredProject(yardDir, config.projects ?? [], targetOrId);

  if (opts.cluster) {
    assertValidSlug(opts.cluster, "cluster name");
    if (!config.clusters || !Object.hasOwn(config.clusters, opts.cluster)) {
      throw new Error(`Cluster "${opts.cluster}" is not defined in yard.yaml`);
    }
  }

  const mergedCluster = opts.cluster ?? existing.cluster;
  const mergedRules = mergeAddedRules(existing.rules, opts.rules, yardDir);
  const mergedWiki = opts.wiki ? resolveValidWiki(yardDir, opts.wiki) : existing.wiki;
  const mergedEmail = opts.email ?? existing.email;

  const projectsNode = doc.get("projects", true);
  if (!isSeq(projectsNode) || existing.sourceIndex >= projectsNode.items.length) {
    throw new Error(`Project "${existing.id}" node in yard.yaml is missing`);
  }
  const existingNode = projectsNode.items[existing.sourceIndex];
  if (!isMap(existingNode)) {
    throw new Error(`Project "${existing.id}" node in yard.yaml is not a mapping`);
  }

  let yamlChanged = false;
  if (syncField(existingNode, "cluster", mergedCluster, existing.cluster)) yamlChanged = true;
  if (syncField(existingNode, "rules", mergedRules, existing.rules)) yamlChanged = true;
  if (syncField(existingNode, "wiki", mergedWiki, existing.wiki)) yamlChanged = true;
  if (syncField(existingNode, "email", mergedEmail, existing.email)) yamlChanged = true;

  if (yamlChanged) {
    saveYard(yardDir, doc);
  }

  const projectAbs = resolveYardRelative(yardDir, existing.path);
  const updatedProject: ProjectConfig = {
    id: existing.id,
    path: existing.path,
    cluster: mergedCluster,
    rules: mergedRules,
    wiki: mergedWiki,
    email: mergedEmail,
  };
  const resolved = resolveProjectConfig(yardDir, config, updatedProject, projectAbs);

  if ((opts.email !== undefined || opts.cluster !== undefined) && existsSync(projectAbs)) {
    const gitInfo = inspectGitRepo(projectAbs);
    if (gitInfo && gitInfo.toplevel === projectAbs && resolved.email) {
      setLocalGitEmail(projectAbs, resolved.email);
    }
  }

  const entryObj: ClusterConfig = {};
  if (mergedRules && mergedRules.length > 0) entryObj.rules = mergedRules;
  if (mergedWiki) entryObj.wiki = mergedWiki;
  if (mergedEmail) entryObj.email = mergedEmail;

  return {
    yard: canonicalPath(yardDir),
    id: existing.id,
    path: projectAbs,
    action: yamlChanged ? "updated" : "unchanged",
    cluster: mergedCluster ?? null,
    config: entryObj,
    resolved_email: resolved.email,
  };
}

/** Remove one or more properties from an already-attached project by id or root path. */
export function cmdProjectRm(
  yardDir: string,
  targetOrId: string,
  opts: ProjectRmOptions,
): ProjectMutationResult {
  const hasRules = Boolean(opts.rules && opts.rules.length > 0);
  if (!opts.cluster && !opts.clearAllRules && !hasRules && !opts.email && !opts.wiki) {
    throw new Error(
      `project rm requires at least one property flag (--cluster, --rule, --rules, --email, --wiki). To detach the project, run "llmyard detach ${targetOrId}".`,
    );
  }

  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  const existing = findRegisteredProject(yardDir, config.projects ?? [], targetOrId);

  const nextCluster = opts.cluster ? undefined : existing.cluster;
  const nextRules = applyRemovedRules(existing.rules, opts.rules, opts.clearAllRules, "project rm");
  const nextEmail = opts.email ? undefined : existing.email;
  const nextWiki = opts.wiki ? undefined : existing.wiki;

  const projectsNode = doc.get("projects", true);
  if (!isSeq(projectsNode) || existing.sourceIndex >= projectsNode.items.length) {
    throw new Error(`Project "${existing.id}" node in yard.yaml is missing`);
  }
  const existingNode = projectsNode.items[existing.sourceIndex];
  if (!isMap(existingNode)) {
    throw new Error(`Project "${existing.id}" node in yard.yaml is not a mapping`);
  }

  let yamlChanged = false;
  if (syncField(existingNode, "cluster", nextCluster, existing.cluster)) yamlChanged = true;
  if (syncField(existingNode, "rules", nextRules, existing.rules)) yamlChanged = true;
  if (syncField(existingNode, "wiki", nextWiki, existing.wiki)) yamlChanged = true;
  if (syncField(existingNode, "email", nextEmail, existing.email)) yamlChanged = true;

  if (yamlChanged) {
    saveYard(yardDir, doc);
  }

  const projectAbs = resolveYardRelative(yardDir, existing.path);
  const updatedProject: ProjectConfig = {
    id: existing.id,
    path: existing.path,
    cluster: nextCluster,
    rules: nextRules,
    wiki: nextWiki,
    email: nextEmail,
  };
  const resolved = resolveProjectConfig(yardDir, config, updatedProject, projectAbs);

  if ((opts.email || opts.cluster) && existsSync(projectAbs)) {
    const gitInfo = inspectGitRepo(projectAbs);
    if (gitInfo && gitInfo.toplevel === projectAbs && resolved.email) {
      setLocalGitEmail(projectAbs, resolved.email);
    }
  }

  const entryObj: ClusterConfig = {};
  if (nextRules && nextRules.length > 0) entryObj.rules = nextRules;
  if (nextWiki) entryObj.wiki = nextWiki;
  if (nextEmail) entryObj.email = nextEmail;

  return {
    yard: canonicalPath(yardDir),
    id: existing.id,
    path: projectAbs,
    action: yamlChanged ? "updated" : "unchanged",
    cluster: nextCluster ?? null,
    config: entryObj,
    resolved_email: resolved.email,
  };
}

/** Validate provider names against PROVIDER_ENTRYPOINTS. */
function validateProviders(providers: string[]): void {
  const valid = Object.keys(PROVIDER_ENTRYPOINTS);
  for (const p of providers) {
    if (!Object.hasOwn(PROVIDER_ENTRYPOINTS, p)) {
      throw new Error(`Unknown provider "${p}". Valid providers: ${valid.join(", ")}`);
    }
  }
}

/** Sync local git user.email on projects inheriting Yard-level email. */
function syncYardMemberEmails(yardDir: string, config: YardConfig, nextEmail: string): void {
  const updatedConfig: YardConfig = { ...config, email: nextEmail };
  for (const p of config.projects ?? []) {
    if (p.email) continue;
    if (p.cluster && config.clusters?.[p.cluster]?.email) continue;
    const projectAbs = resolveYardRelative(yardDir, p.path);
    if (!existsSync(projectAbs)) continue;
    const gitInfo = inspectGitRepo(projectAbs);
    if (!gitInfo || gitInfo.isLinkedWorktree || gitInfo.toplevel !== projectAbs) continue;
    const resolved = resolveProjectConfig(yardDir, updatedConfig, p, projectAbs, gitInfo);
    if (resolved.email) {
      setLocalGitEmail(projectAbs, resolved.email);
    }
  }
}

/** Update yard-level email and/or providers in yard.yaml. */
export function cmdYardSet(
  yardDir: string,
  opts: { email?: string; providers?: string[] },
): YardMutationResult {
  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  const currentProviders = config.providers ?? [...DEFAULT_PROVIDERS];
  let nextProviders = currentProviders;
  if (opts.providers && opts.providers.length > 0) {
    validateProviders(opts.providers);
    const seen = new Set<string>();
    const merged: string[] = [];
    for (const p of [...currentProviders, ...opts.providers]) {
      if (seen.has(p)) continue;
      seen.add(p);
      merged.push(p);
    }
    nextProviders = merged;
  }

  const nextEmail = opts.email ?? config.email;
  const providersChanged = !arraysEqual(nextProviders, currentProviders);
  let yamlChanged = false;

  if (syncField(doc.contents as YAMLMap, "email", nextEmail, config.email)) yamlChanged = true;
  if (opts.providers && opts.providers.length > 0) {
    if (!arraysEqual(nextProviders, config.providers)) {
      const seq = doc.createNode(nextProviders) as YAMLSeq;
      seq.flow = true;
      doc.set("providers", seq);
      yamlChanged = true;
    }
  }

  if (yamlChanged) {
    saveYard(yardDir, doc);
  }

  if (opts.email !== undefined) {
    syncYardMemberEmails(yardDir, config, opts.email);
  }

  return {
    yard: canonicalPath(yardDir),
    action: yamlChanged ? "updated" : "unchanged",
    email: nextEmail ?? null,
    providers: nextProviders,
    providers_changed: providersChanged,
  };
}

/** Remove yard-level email and/or specific providers from yard.yaml. */
export function cmdYardRm(
  yardDir: string,
  opts: { email?: boolean; providers?: string[] },
): YardMutationResult {
  const hasProviders = Boolean(opts.providers && opts.providers.length > 0);
  if (!opts.email && !hasProviders) {
    throw new Error("yard rm requires at least one property flag (--email, --provider, --providers)");
  }

  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  const currentProviders = config.providers ?? [...DEFAULT_PROVIDERS];
  let nextProviders = currentProviders;
  if (hasProviders) {
    validateProviders(opts.providers!);
    const rmSet = new Set<string>();
    for (const p of opts.providers!) {
      if (!currentProviders.includes(p)) {
        throw new Error(`Provider "${p}" is not in the current list (${currentProviders.join(", ")})`);
      }
      rmSet.add(p);
    }
    nextProviders = currentProviders.filter((p) => !rmSet.has(p));
    if (nextProviders.length === 0) {
      throw new Error("Cannot remove all providers; at least one provider must remain enabled");
    }
  }

  const nextEmail = opts.email ? undefined : config.email;
  const providersChanged = !arraysEqual(nextProviders, currentProviders);
  let yamlChanged = false;

  if (syncField(doc.contents as YAMLMap, "email", nextEmail, config.email)) yamlChanged = true;
  if (hasProviders && !arraysEqual(nextProviders, config.providers)) {
    const seq = doc.createNode(nextProviders) as YAMLSeq;
    seq.flow = true;
    doc.set("providers", seq);
    yamlChanged = true;
  }

  if (yamlChanged) {
    saveYard(yardDir, doc);
  }

  return {
    yard: canonicalPath(yardDir),
    action: yamlChanged ? "updated" : "unchanged",
    email: nextEmail ?? null,
    providers: nextProviders,
    providers_changed: providersChanged,
  };
}

/** Sync managed blocks and git user.email across attached repos (or one project). */
export function cmdSync(
  yardDir: string,
  opts: { id?: string; path?: string; dryRun?: boolean } = {},
): SyncReport {
  if (opts.id !== undefined && opts.id.trim() === "") {
    throw new Error("sync project id cannot be empty");
  }
  const { config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);

  const dryRun = Boolean(opts.dryRun);
  let targets: ParsedProject[];
  if (opts.id || opts.path) {
    const res = cmdResolve(yardDir, { id: opts.id, path: opts.path });
    const match = (config.projects ?? []).find((p) => p.id === res.id);
    if (!match) {
      throw new Error(`Project "${res.id}" is not registered in ${join(yardDir, "yard.yaml")}`);
    }
    targets = [match];
  } else {
    targets = config.projects ?? [];
  }

  const enabledFilenames = getEnabledEntrypoints(config);
  const disabledFilenames = Array.from(new Set(Object.values(PROVIDER_ENTRYPOINTS))).filter(
    (f) => !enabledFilenames.includes(f),
  );

  const results: SyncProjectReport[] = [];
  for (const project of targets) {
    const projectAbs = resolveYardRelative(yardDir, project.path);
    try {
      if (!existsSync(projectAbs) || !statSync(projectAbs).isDirectory()) {
        throw new Error(`Project directory does not exist or is not a directory: ${projectAbs}`);
      }
      if (project.cluster && (!config.clusters || !Object.hasOwn(config.clusters, project.cluster))) {
        throw new Error(`Project "${project.id}" references undefined cluster "${project.cluster}"`);
      }
      const gitInfo = inspectGitRepo(projectAbs);
      if (gitInfo?.isLinkedWorktree) {
        throw new Error(`Project path is a linked Git worktree (${projectAbs})`);
      }

      const enabledTargets = dedupeEntrypointPaths(projectAbs, enabledFilenames);
      const enabledTargetKeys = new Set(enabledTargets.map((ep) => ep.targetKey));
      const disabledTargets = dedupeEntrypointPaths(projectAbs, disabledFilenames).filter(
        (ep) => !enabledTargetKeys.has(ep.targetKey) && isPathInside(ep.targetKey, projectAbs),
      );

      for (const ep of [...enabledTargets, ...disabledTargets]) {
        if (!isPathInside(ep.targetKey, projectAbs)) {
          throw new Error(`Entrypoint ${ep.path} resolves outside repository root (${ep.targetKey})`);
        }
        const relSegments = relative(projectAbs, ep.targetKey).split(sep);
        if (
          relSegments.includes(".git") ||
          (gitInfo &&
            (isPathInside(ep.targetKey, gitInfo.gitDir) ||
              isPathInside(ep.targetKey, gitInfo.commonDir)))
        ) {
          throw new Error(`Entrypoint ${ep.path} resolves inside Git internals (${ep.targetKey})`);
        }
        const state = inspectManagedBlock(ep.path);
        const isEnabled = enabledTargetKeys.has(ep.targetKey);
        if (isEnabled && (state === "duplicate" || state === "malformed")) {
          throw new Error(`Cannot update ${ep.path}: managed block is ${state}`);
        }
        if (!isEnabled && state === "malformed") {
          throw new Error(`Cannot update ${ep.path}: managed block is ${state}`);
        }
      }

      const entrypoints: SyncProjectReport["entrypoints"] = {};
      for (const ep of enabledTargets) {
        if (dryRun) {
          const preview = previewManagedBlockUpsert(ep.path);
          entrypoints[ep.filename] =
            preview === "create" ? "created" : preview === "update" ? "updated" : "unchanged";
        } else {
          entrypoints[ep.filename] = upsertManagedBlock(ep.path);
        }
      }
      for (const ep of disabledTargets) {
        const kind = previewManagedBlockRemoval(ep.path);
        if (kind === "none") continue;
        if (!dryRun) removeManagedBlock(ep.path);
        entrypoints[ep.filename] = kind === "delete" ? "deleted" : "edited";
      }

      const resolved = resolveProjectConfig(yardDir, config, project, projectAbs, gitInfo);
      let gitEmailStatus: "updated" | "unchanged" | "skipped" = "skipped";
      if (gitInfo && !gitInfo.isLinkedWorktree && gitInfo.toplevel === projectAbs && resolved.email) {
        const currentGitEmail = getLocalGitEmail(projectAbs);
        if (currentGitEmail !== resolved.email) {
          if (!dryRun) setLocalGitEmail(projectAbs, resolved.email);
          gitEmailStatus = "updated";
        } else {
          gitEmailStatus = "unchanged";
        }
      }

      // Sync ignored, untracked entrypoints in existing linked Git worktrees.
      const worktreeReports: SyncWorktreeReport[] = [];
      if (gitInfo && !gitInfo.isLinkedWorktree && gitInfo.toplevel === projectAbs) {
        for (const wt of linkedWorktrees(projectAbs)) {
          const wtEps: SyncWorktreeReport["entrypoints"] = {};
          let wtError: string | undefined;

          try {
            const wtEnabled = dedupeEntrypointPaths(wt.path, enabledFilenames);
            const wtEnabledKeys = new Set(wtEnabled.map((ep) => ep.targetKey));
            const wtDisabled = dedupeEntrypointPaths(wt.path, disabledFilenames).filter(
              (ep) => !wtEnabledKeys.has(ep.targetKey),
            );
            const wtAll = [...wtEnabled, ...wtDisabled];
            const wtGit = inspectGitRepo(wt.path);
            const insideEnabled: typeof wtEnabled = [];
            const insideDisabled: typeof wtDisabled = [];
            for (const ep of wtAll) {
              if (!isPathInside(ep.targetKey, wt.path)) {
                if (wtEnabledKeys.has(ep.targetKey)) {
                  wtEps[ep.filename] = inspectManagedBlock(ep.path) === "ok" ? "unchanged" : "skipped";
                }
                continue;
              }
              const rel = relative(wt.path, ep.targetKey);
              const relSegments = rel.split(sep);
              
              if (
                relSegments.includes(".git") ||
                (wtGit &&
                  (isPathInside(ep.targetKey, wtGit.gitDir) ||
                    isPathInside(ep.targetKey, wtGit.commonDir)))
              ) {
                throw new Error(`Entrypoint ${ep.path} resolves inside Git internals (${ep.targetKey})`);
              }
              if (wtEnabledKeys.has(ep.targetKey)) insideEnabled.push(ep);
              else insideDisabled.push(ep);
            }

            const insideRels = [...insideEnabled, ...insideDisabled].map((ep) =>
              relative(wt.path, ep.targetKey),
            );
            const ignoredSet = listIgnored(wt.path, insideRels);
            if (ignoredSet === null) {
              throw new Error(`git check-ignore failed in worktree ${wt.path}`);
            }

            const ignoredEnabled = insideEnabled.filter((ep) => {
              const rel = relative(wt.path, ep.targetKey);
              return ignoredSet.has(rel) && readCommittedFile(wt.path, rel) === null;
            });
            const ignoredDisabled = insideDisabled.filter((ep) => {
              const rel = relative(wt.path, ep.targetKey);
              return ignoredSet.has(rel) && readCommittedFile(wt.path, rel) === null;
            });

            for (const ep of ignoredEnabled) {
              const state = inspectManagedBlock(ep.path);
              if (state === "duplicate" || state === "malformed") {
                throw new Error(`Cannot update ${ep.path}: managed block is ${state}`);
              }
            }
            for (const ep of ignoredDisabled) {
              if (inspectManagedBlock(ep.path) === "malformed") {
                throw new Error(`Cannot update ${ep.path}: managed block is malformed`);
              }
            }

            for (const ep of ignoredEnabled) {
              if (dryRun) {
                const preview = previewManagedBlockUpsert(ep.path);
                wtEps[ep.filename] =
                  preview === "create" ? "created" : preview === "update" ? "updated" : "unchanged";
              } else {
                wtEps[ep.filename] = upsertManagedBlock(ep.path);
              }
            }
            for (const ep of ignoredDisabled) {
              const kind = previewManagedBlockRemoval(ep.path);
              if (kind === "none") continue;
              if (!dryRun) removeManagedBlock(ep.path);
              wtEps[ep.filename] = kind === "delete" ? "deleted" : "edited";
            }
          } catch (err) {
            wtError = err instanceof Error ? err.message : String(err);
          }

          if (wtError) {
            worktreeReports.push({
              path: wt.path,
              branch: wt.branch,
              status: "error",
              error: wtError,
              entrypoints: wtEps,
            });
          } else if (Object.keys(wtEps).length > 0) {
            const wtChanged = Object.values(wtEps).some(
              (s) => s !== "unchanged" && s !== "skipped",
            );
            worktreeReports.push({
              path: wt.path,
              branch: wt.branch,
              status: wtChanged ? "synced" : "unchanged",
              entrypoints: wtEps,
            });
          }
        }
      }

      const anyEpChanged = Object.values(entrypoints).some((s) => s !== "unchanged");
      const anyWtChanged = worktreeReports.some((w) => w.status === "synced");
      results.push({
        id: project.id,
        path: projectAbs,
        status: anyEpChanged || anyWtChanged || gitEmailStatus === "updated" ? "synced" : "unchanged",
        entrypoints,
        git_email: gitEmailStatus,
        resolved_email: resolved.email,
        ...(worktreeReports.length > 0 ? { worktrees: worktreeReports } : {}),
      });
    } catch (err) {
      results.push({
        id: project.id,
        path: projectAbs,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
        entrypoints: {},
        git_email: "skipped",
        resolved_email: null,
      });
    }
  }

  return {
    yard: canonicalPath(yardDir),
    dry_run: dryRun,
    ok: results.every((r) => r.status !== "error" && !(r.worktrees ?? []).some((w) => w.status === "error")),
    projects: results,
  };
}

/** Rename a registered project id and/or update its repository path. */
export function cmdProjectMv(
  yardDir: string,
  targetOrId: string,
  opts: { id?: string; path?: string },
): ProjectMvResult {
  if (!opts.id && opts.path === undefined) {
    throw new Error("project mv requires --id <new-id> and/or --path <new-path>");
  }

  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  const projects = config.projects ?? [];
  const existing = findRegisteredProject(yardDir, projects, targetOrId);
  const oldAbs = resolveYardRelative(yardDir, existing.path);

  const newId = opts.id ?? existing.id;
  assertValidSlug(newId, "project id");
  if (newId !== existing.id) {
    const idCollision = projects.find((p) => p.id === newId);
    if (idCollision) {
      throw new Error(
        `Project id "${newId}" is already registered at ${resolveYardRelative(yardDir, idCollision.path)}`,
      );
    }
    const newStateDir = join(yardDir, "state", newId);
    if (lstatSync(newStateDir, { throwIfNoEntry: false }) !== undefined) {
      throw new Error(`Cannot rename project "${existing.id}" to "${newId}": state directory already exists (${newStateDir})`);
    }
  }

  let newAbs = oldAbs;
  let storedPath = existing.path;
  let pathGitInfo = null;
  if (opts.path !== undefined) {
    if (opts.path.trim() === "") {
      throw new Error("--path cannot be empty");
    }
    const abs = canonicalPath(opts.path);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      throw new Error(`Target path does not exist or is not a directory: ${abs}`);
    }
    pathGitInfo = inspectGitRepo(abs);
    if (pathGitInfo?.isLinkedWorktree) {
      throw new Error(
        `Cannot move project to a linked Git worktree (${abs}). Pass the main checkout: ${pathGitInfo.mainCheckout}`,
      );
    }
    newAbs = pathGitInfo ? pathGitInfo.toplevel : abs;
    const pathCollision = projects.find(
      (p) => p.id !== existing.id && resolveYardRelative(yardDir, p.path) === newAbs,
    );
    if (pathCollision) {
      throw new Error(`Repository ${newAbs} is already registered as "${pathCollision.id}"`);
    }
    storedPath = toProjectPathForYard(yardDir, newAbs);
  }

  const newStateDir = join(yardDir, "state", newId);
  if (newId === existing.id && newAbs === oldAbs) {
    return {
      yard: canonicalPath(yardDir),
      old_id: existing.id,
      id: newId,
      old_path: oldAbs,
      path: newAbs,
      action: "unchanged",
      state_moved: false,
      state_dir: newStateDir,
    };
  }

  const projectsNode = doc.get("projects", true);
  if (!isSeq(projectsNode) || existing.sourceIndex >= projectsNode.items.length) {
    throw new Error(`Project "${existing.id}" node in yard.yaml is missing`);
  }
  const existingNode = projectsNode.items[existing.sourceIndex];
  if (!isMap(existingNode)) {
    throw new Error(`Project "${existing.id}" node in yard.yaml is not a mapping`);
  }

  syncField(existingNode, "id", newId, existing.id);
  syncField(existingNode, "path", storedPath, existing.path);

  const oldStateDir = join(yardDir, "state", existing.id);
  let stateMoved = false;
  if (newId !== existing.id && lstatSync(oldStateDir, { throwIfNoEntry: false }) !== undefined) {
    mkdirSync(join(yardDir, "state"), { recursive: true });
    renameSync(oldStateDir, newStateDir);
    stateMoved = true;
    try {
      saveYard(yardDir, doc);
    } catch (err) {
      renameSync(newStateDir, oldStateDir);
      throw err;
    }
  } else {
    saveYard(yardDir, doc);
  }

  if (opts.path !== undefined && existsSync(newAbs)) {
    const gitInfo = pathGitInfo ?? inspectGitRepo(newAbs);
    if (gitInfo && !gitInfo.isLinkedWorktree && gitInfo.toplevel === newAbs) {
      const updatedProject: ProjectConfig = {
        ...existing,
        id: newId,
        path: storedPath,
      };
      const resolved = resolveProjectConfig(yardDir, config, updatedProject, newAbs, gitInfo);
      if (resolved.email) {
        setLocalGitEmail(newAbs, resolved.email);
      }
    }
  }

  return {
    yard: canonicalPath(yardDir),
    old_id: existing.id,
    id: newId,
    old_path: oldAbs,
    path: newAbs,
    action: "updated",
    state_moved: stateMoved,
    state_dir: newStateDir,
  };
}

export interface DetachResult {
  id: string;
  path: string;
  dry_run: boolean;
  /** Entrypoint filenames whose managed block was (or would be) removed. */
  removed_blocks: string[];
  /** Subset of removed_blocks whose file was (or would be) deleted because nothing else remained. */
  deleted_files: string[];
  /** Linked worktrees where ignored entrypoint blocks were (or would be) removed. */
  worktrees_removed_blocks?: Array<{ path: string; removed: string[] }>;
  /** Linked worktrees skipped (untouched) because they could not be inspected safely. */
  worktrees_skipped?: Array<{ path: string; reason: string }>;
  state_preserved: string | null;
  state_archived?: string | null;
}

function resolveArchiveTarget(yardDir: string, projectId: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const archiveRoot = join(yardDir, "state", ".archive");
  let candidate = join(archiveRoot, `${projectId}-${stamp}`);
  let n = 2;
  while (lstatSync(candidate, { throwIfNoEntry: false }) !== undefined) {
    candidate = join(archiveRoot, `${projectId}-${stamp}-${n}`);
    n++;
  }
  return candidate;
}

/** Detach a repository by registered id or exact project root path, preserving or archiving state/<id>/. */
export function cmdDetach(
  yardDir: string,
  targetOrId: string,
  opts: { dryRun?: boolean; archive?: boolean } = {},
): DetachResult {
  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);
  if (!isMap(doc.contents)) {
    throw new Error("yard.yaml root must be a mapping");
  }

  const projects = config.projects ?? [];
  const dryRun = Boolean(opts.dryRun);
  const match = findRegisteredProject(yardDir, projects, targetOrId);

  const projectAbs = resolveYardRelative(yardDir, match.path);

  const candidateFiles = Array.from(
    new Set([...getEnabledEntrypoints(config), ...Object.values(PROVIDER_ENTRYPOINTS)]),
  );
  const projectIsDir = existsSync(projectAbs) && statSync(projectAbs).isDirectory();
  const insideTargets = projectIsDir
    ? dedupeEntrypointPaths(projectAbs, candidateFiles).filter((ep) =>
        isPathInside(ep.targetKey, projectAbs),
      )
    : [];
  for (const ep of insideTargets) {
    const state = inspectManagedBlock(ep.path);
    if (state === "malformed") {
      throw new Error(`Cannot update ${ep.path}: managed block is ${state}`);
    }
  }

  // Plan linked-worktree cleanup BEFORE any write so a bad worktree can never leave detach half-done.
  const wtPlans: Array<{ path: string; targets: typeof insideTargets }> = [];
  const worktreesSkipped: Array<{ path: string; reason: string }> = [];
  if (projectIsDir) {
    const gitInfo = inspectGitRepo(projectAbs);
    if (gitInfo && !gitInfo.isLinkedWorktree && gitInfo.toplevel === projectAbs) {
      for (const wt of linkedWorktrees(projectAbs)) {
        try {
          const wtInside = dedupeEntrypointPaths(wt.path, candidateFiles).filter((ep) =>
            isPathInside(ep.targetKey, wt.path),
          );
          const rels = wtInside.map((ep) => relative(wt.path, ep.targetKey));
          const ignoredSet = listIgnored(wt.path, rels);
          if (ignoredSet === null) {
            worktreesSkipped.push({ path: wt.path, reason: "git check-ignore failed" });
            continue;
          }
          const targets = wtInside.filter((ep) => {
            const rel = relative(wt.path, ep.targetKey);
            return ignoredSet.has(rel) && readCommittedFile(wt.path, rel) === null;
          });
          if (targets.some((ep) => inspectManagedBlock(ep.path) === "malformed")) {
            worktreesSkipped.push({ path: wt.path, reason: "malformed managed block" });
            continue;
          }
          wtPlans.push({ path: wt.path, targets });
        } catch (err) {
          worktreesSkipped.push({
            path: wt.path,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
  }

  const removedBlocks: string[] = [];
  const deletedFiles: string[] = [];
  for (const ep of insideTargets) {
    const kind = previewManagedBlockRemoval(ep.path);
    if (kind === "none") continue;
    if (!dryRun) removeManagedBlock(ep.path);
    removedBlocks.push(ep.filename);
    if (kind === "delete") deletedFiles.push(ep.filename);
  }

  const worktreesRemovedBlocks: Array<{ path: string; removed: string[] }> = [];
  for (const plan of wtPlans) {
    const wtRemoved: string[] = [];
    for (const ep of plan.targets) {
      const kind = previewManagedBlockRemoval(ep.path);
      if (kind === "none") continue;
      if (!dryRun) removeManagedBlock(ep.path);
      wtRemoved.push(ep.filename);
    }
    if (wtRemoved.length > 0) {
      worktreesRemovedBlocks.push({ path: plan.path, removed: wtRemoved });
    }
  }

  if (!dryRun) {
    const projectsNode = doc.get("projects", true);
    if (isSeq(projectsNode) && match.sourceIndex < projectsNode.items.length) {
      projectsNode.delete(match.sourceIndex);
      saveYard(yardDir, doc);
    }
  }

  const stateDir = join(yardDir, "state", match.id);
  if (opts.archive) {
    const stateExists = lstatSync(stateDir, { throwIfNoEntry: false }) !== undefined;
    const archivePath = stateExists ? resolveArchiveTarget(yardDir, match.id) : null;
    if (!dryRun && stateExists && archivePath) {
      mkdirSync(join(yardDir, "state", ".archive"), { recursive: true });
      renameSync(stateDir, archivePath);
    }
    return {
      id: match.id,
      path: projectAbs,
      dry_run: dryRun,
      removed_blocks: removedBlocks,
      deleted_files: deletedFiles,
      ...(worktreesRemovedBlocks.length > 0 ? { worktrees_removed_blocks: worktreesRemovedBlocks } : {}),
      ...(worktreesSkipped.length > 0 ? { worktrees_skipped: worktreesSkipped } : {}),
      state_preserved: null,
      state_archived: archivePath,
    };
  }

  return {
    id: match.id,
    path: projectAbs,
    dry_run: dryRun,
    removed_blocks: removedBlocks,
    deleted_files: deletedFiles,
    ...(worktreesRemovedBlocks.length > 0 ? { worktrees_removed_blocks: worktreesRemovedBlocks } : {}),
    ...(worktreesSkipped.length > 0 ? { worktrees_skipped: worktreesSkipped } : {}),
    state_preserved: stateDir,
  };
}

function assertResolveConfigHealthy(
  yardDir: string,
  findings: DoctorFinding[],
  project: ParsedProject,
  clusters: Record<string, unknown> | undefined,
): void {
  const yardFile = join(yardDir, "yard.yaml");
  const rootError = findings.find(
    (f) =>
      f.severity === "error" &&
      (f.code === "yaml_syntax" ||
        f.target === yardFile ||
        f.target?.startsWith("yard.yaml")),
  );
  if (rootError) {
    throw new Error(`${rootError.message}. Run "llmyard doctor" for details.`);
  }

  if (project.cluster && (!clusters || !Object.hasOwn(clusters, project.cluster))) {
    throw new Error(
      `Project "${project.id}" references undefined cluster "${project.cluster}". Run "llmyard doctor" for details.`,
    );
  }

  const projectPrefix = `projects[${project.id}]`;
  const clusterPrefix = project.cluster ? `clusters.${project.cluster}` : null;
  const relevantError = findings.find((f) => {
    if (f.severity !== "error" || !f.target) return false;
    if (f.target === projectPrefix || f.target.startsWith(`${projectPrefix}.`)) return true;
    if (
      clusterPrefix &&
      (f.target === clusterPrefix || f.target.startsWith(`${clusterPrefix}.`))
    ) {
      return true;
    }
    return false;
  });
  if (relevantError) {
    throw new Error(`${relevantError.message}. Run "llmyard doctor" for details.`);
  }
}

/** Resolve project configuration by id or directory/worktree path. */
export function cmdResolve(yardDir: string, opts: ResolveOptions): ResolveResult {
  const { config, findings } = loadYard(yardDir);
  const projects = config.projects ?? [];
  const yardFile = join(yardDir, "yard.yaml");
  const syntaxOrRootError = findings.find(
    (f) =>
      f.severity === "error" &&
      (f.code === "yaml_syntax" || f.target === yardFile || f.target?.startsWith("yard.yaml")),
  );
  if (syntaxOrRootError) {
    throw new Error(`${syntaxOrRootError.message}. Run "llmyard doctor" for details.`);
  }

  let matched: ParsedProject | null = null;
  let resolvedCwd = "";

  if (opts.id) {
    const found = projects.find((p) => p.id === opts.id);
    if (!found) {
      throw new Error(`Unknown project id: ${opts.id}`);
    }
    matched = found;
    resolvedCwd = resolveYardRelative(yardDir, found.path);
  } else {
    resolvedCwd = canonicalPath(opts.path ?? process.cwd());
    const gitInfo = inspectGitRepo(resolvedCwd);

    if (gitInfo) {
      let bestGitMatch: ParsedProject | null = null;
      let bestGitLen = -1;
      for (const project of projects) {
        const projectAbs = resolveYardRelative(yardDir, project.path);
        const projectGit = inspectGitRepo(projectAbs);
        if (projectGit && projectGit.commonDir === gitInfo.commonDir) {
          if (isPathInside(resolvedCwd, projectAbs) && projectAbs.length > bestGitLen) {
            bestGitMatch = project;
            bestGitLen = projectAbs.length;
          } else if (!bestGitMatch) {
            bestGitMatch = project;
          }
        }
      }
      if (bestGitMatch) {
        matched = bestGitMatch;
      }
    }

    if (!matched) {
      let bestLen = -1;
      for (const project of projects) {
        const projectAbs = resolveYardRelative(yardDir, project.path);
        if (isPathInside(resolvedCwd, projectAbs) && projectAbs.length > bestLen) {
          matched = project;
          bestLen = projectAbs.length;
        }
      }
    }

    if (!matched) {
      throw new Error(`No registered project matches ${resolvedCwd}`);
    }
  }

  assertResolveConfigHealthy(yardDir, findings, matched, config.clusters);
  return resolveProjectConfig(yardDir, config, matched, resolvedCwd);
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  return text.replace(/\r?\n$/, "").split(/\r?\n/).length;
}

function isDirWritable(dir: string): boolean {
  if (!existsSync(dir)) return false;
  const probe = join(dir, `.probe.${process.pid}.${randomBytes(6).toString("hex")}`);
  let created = false;
  try {
    writeFileSync(probe, "", "utf8");
    created = true;
    return true;
  } catch {
    return false;
  } finally {
    if (created) {
      try {
        unlinkSync(probe);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

function findBranchHandoffs(
  projectId: string,
  projectAbs: string,
  stateDir: string,
  olderThanDays: number | null,
): PruneCandidate[] {
  const branchesDir = join(stateDir, "branches");
  if (!existsSync(branchesDir)) return [];

  const gitInfo = existsSync(projectAbs) ? inspectGitRepo(projectAbs) : null;
  const branches = gitInfo ? listLocalBranches(projectAbs) : null;
  const worktrees = gitInfo ? listWorktrees(projectAbs) : null;
  const verifiable = gitInfo !== null && branches !== null && worktrees !== null;

  const activeKeys = new Set<string>();
  if (verifiable) {
    for (const branch of branches) {
      activeKeys.add(`${branchKeyFor(branch, gitInfo.toplevel)}.md`);
    }
    for (const wt of worktrees) {
      activeKeys.add(`${branchKeyFor(wt.branch, wt.path)}.md`);
    }
  }

  const now = Date.now();
  const candidates: PruneCandidate[] = [];
  for (const entry of readdirSync(branchesDir).sort()) {
    if (!entry.endsWith(".md")) continue;
    const fullPath = join(branchesDir, entry);
    const st = lstatSync(fullPath);
    if (!st.isFile()) continue;
    const ageDays = Math.max(0, Math.floor((now - st.mtimeMs) / 86_400_000));
    const isActive = activeKeys.has(entry);
    const meetsAge = olderThanDays === null || ageDays >= olderThanDays;
    candidates.push({
      project_id: projectId,
      file: fullPath,
      branch_key: entry.slice(0, -3),
      age_days: ageDays,
      orphaned: verifiable && !isActive && meetsAge,
      deleted: false,
    });
  }
  return candidates;
}

/** Single-quote a path for a copy-pasteable shell hint when it has special characters. */
function shq(p: string): string {
  return /^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replaceAll("'", "'\\''")}'`;
}

/** Run mechanical health checks (no repo or yard.yaml changes) on the Yard and attached projects. */
export function cmdDoctor(yardDir: string, opts: { rawYard?: string } = {}): DoctorReport {
  const resolvedYard = canonicalPath(yardDir);
  // Hints must target this yard: add --yard (or LLMYARD_HOME for the installer) when it is not the default.
  // Compare with the real default, not resolveYardHome(): LLMYARD_HOME may not be set where the hint is run.
  // With LLMYARD_HOME set, always spell out --yard: the hint may run where the env differs.
  const isDefaultYard =
    !process.env.LLMYARD_HOME?.trim() && resolvedYard === canonicalPath(join(homedir(), ".llmyard"));
  const yf = isDefaultYard ? "" : ` --yard ${shq(resolvedYard)}`;
  const { config, findings } = loadYard(resolvedYard);

  const ownerPath = join(resolvedYard, "OWNER.md");
  if (existsSync(ownerPath)) {
    const ownerLines = countLines(readFileSync(ownerPath, "utf8"));
    if (ownerLines > 60) {
      findings.push({
        code: "owner_line_budget",
        severity: "warning",
        message: `OWNER.md exceeds 60 lines (${ownerLines} lines)`,
        target: ownerPath,
      });
    }
  }

  const baseRule = join(resolvedYard, "rules", "base.md");
  const missingRulesReported = new Set<string>();
  const mustChecked = new Set<string>();
  if (!existsSync(baseRule)) {
    missingRulesReported.add(baseRule);
    findings.push({
      code: "missing_base_rule",
      severity: "error",
      message: `Required base rule missing: ${baseRule}`,
      target: baseRule,
      fix: `llmyard init${isDefaultYard ? "" : ` ${shq(resolvedYard)}`}`,
    });
  }

  if (config.clusters) {
    for (const [name, cluster] of Object.entries(config.clusters)) {
      for (const r of cluster.rules ?? []) {
        const rulePath = join(resolvedYard, "rules", `${r}.md`);
        if (!existsSync(rulePath) && !missingRulesReported.has(rulePath)) {
          missingRulesReported.add(rulePath);
          findings.push({
            code: "missing_rule_file",
            severity: "error",
            message: `Cluster "${name}" references missing rule "${r}" (${rulePath})`,
            target: rulePath,
            fix: `mkdir -p ${shq(dirname(rulePath))} && touch ${shq(rulePath)}`,
          });
        }
      }
      if (cluster.wiki) {
        const wikiPath = resolveYardRelative(resolvedYard, cluster.wiki);
        if (!existsSync(wikiPath)) {
          findings.push({
            code: "missing_wiki",
            severity: "error",
            message: `Cluster "${name}" wiki path does not exist: ${wikiPath}`,
            target: wikiPath,
          });
        }
      }
    }
  }

  const seenIds = new Set<string>();
  const seenPaths = new Map<string, string>();
  const entrypoints = getEnabledEntrypoints(config);

  for (const project of config.projects ?? []) {
    if (seenIds.has(project.id)) {
      findings.push({
        code: "duplicate_project_id",
        severity: "error",
        message: `Duplicate project id "${project.id}"`,
        target: project.id,
      });
    }
    seenIds.add(project.id);

    if (project.cluster && (!config.clusters || !Object.hasOwn(config.clusters, project.cluster))) {
      findings.push({
        code: "unknown_cluster",
        severity: "error",
        message: `Project "${project.id}" references undefined cluster "${project.cluster}"`,
        target: project.id,
        fix: `llmyard cluster create ${shq(project.cluster)}${yf} (or: llmyard project rm ${shq(project.id)} --cluster${yf})`,
      });
    }

    let resolved: ResolveResult;
    try {
      resolved = resolveProjectConfig(resolvedYard, config, project, resolvedYard, null);
    } catch (err) {
      if (
        !findings.some(
          (f) =>
            f.code === "invalid_slug" &&
            (f.target === project.id ||
              f.target === `projects[${project.id}]` ||
              f.target?.startsWith(`projects[${project.id}].`)),
        )
      ) {
        findings.push({
          code: "invalid_slug",
          severity: "error",
          message: err instanceof Error ? err.message : String(err),
          target: project.id,
        });
      }
      continue;
    }
    const prevId = seenPaths.get(resolved.path);
    if (prevId && prevId !== project.id) {
      findings.push({
        code: "duplicate_project_path",
        severity: "error",
        message: `Project "${project.id}" shares path ${resolved.path} with "${prevId}"`,
        target: resolved.path,
      });
    }
    seenPaths.set(resolved.path, project.id);

    if (!existsSync(resolved.path)) {
      findings.push({
        code: "missing_project_path",
        severity: "error",
        message: `Project "${project.id}" path does not exist: ${resolved.path}`,
        target: resolved.path,
        fix: `llmyard project mv ${shq(project.id)} --path <new-path>${yf} (or: llmyard detach ${shq(project.id)}${yf})`,
      });
      continue;
    }

    if (!statSync(resolved.path).isDirectory()) {
      findings.push({
        code: "project_path_not_dir",
        severity: "error",
        message: `Project "${project.id}" path is not a directory: ${resolved.path}`,
        target: resolved.path,
      });
      continue;
    }

    for (const ruleFile of resolved.rule_files) {
      if (existsSync(ruleFile) && !mustChecked.has(ruleFile)) {
        mustChecked.add(ruleFile);
        if (parseMust(readOptionalText(ruleFile) ?? "") === null) {
          findings.push({
            code: "rule_missing_must",
            severity: "warning",
            message: `Rule file ${ruleFile} has no ## Must section`,
            target: ruleFile,
            fix: `add a "## Must" section (1-3 "- " lines) to ${ruleFile}`,
          });
        }
      }
      if (!existsSync(ruleFile) && !missingRulesReported.has(ruleFile)) {
        missingRulesReported.add(ruleFile);
        findings.push({
          code: "missing_rule_file",
          severity: "error",
          message: `Project "${project.id}" references missing rule file: ${ruleFile}`,
          target: ruleFile,
          fix: `mkdir -p ${shq(dirname(ruleFile))} && touch ${shq(ruleFile)}`,
        });
      }
    }

    if (!existsSync(resolved.state_dir)) {
      findings.push({
        code: "missing_state_dir",
        severity: "error",
        message: `Project "${project.id}" state_dir does not exist: ${resolved.state_dir}`,
        target: resolved.state_dir,
        fix: `mkdir -p ${shq(resolved.state_dir)}`,
      });
    } else {
      if (!isDirWritable(resolved.state_dir)) {
        findings.push({
          code: "state_dir_not_writable",
          severity: "warning",
          message: `Project "${project.id}" state_dir is not writable: ${resolved.state_dir}`,
          target: resolved.state_dir,
        });
      }
      const contextPath = join(resolved.state_dir, "CONTEXT.md");
      if (existsSync(contextPath)) {
        const contextLines = countLines(readFileSync(contextPath, "utf8"));
        if (contextLines > 150) {
          findings.push({
            code: "context_line_budget",
            severity: "warning",
            message: `Project "${project.id}" CONTEXT.md exceeds 150 lines (${contextLines} lines)`,
            target: contextPath,
          });
        }
      }
    }

    if (resolved.wiki && !existsSync(resolved.wiki)) {
      findings.push({
        code: "missing_wiki",
        severity: "error",
        message: `Project "${project.id}" wiki path does not exist: ${resolved.wiki}`,
        target: resolved.wiki,
      });
    }

    for (const ep of dedupeEntrypointPaths(resolved.path, entrypoints)) {
      if (!isPathInside(ep.targetKey, resolved.path)) {
        findings.push({
          code: "managed_block_outside_repo",
          severity: "error",
          message: `Project "${project.id}" entrypoint ${ep.path} resolves outside repository root (${ep.targetKey})`,
          target: ep.path,
        });
        continue;
      }
      const state = inspectManagedBlock(ep.path);
      if (state !== "ok") {
        findings.push({
          code: `managed_block_${state}`,
          severity: "error",
          message: `Project "${project.id}" entrypoint ${ep.path} managed block is ${state}`,
          target: ep.path,
          // sync refuses duplicate/malformed blocks (see cmdSync); those need a manual edit.
          ...(state === "missing" || state === "mismatch" ? { fix: `llmyard sync ${shq(project.id)}${yf}` } : {}),
        });
      }
    }

    const gitInfo = inspectGitRepo(resolved.path);
    if (gitInfo?.isLinkedWorktree) {
      findings.push({
        code: "linked_worktree_registered",
        severity: "error",
        message: `Project "${project.id}" points to a linked worktree instead of main checkout (${gitInfo.mainCheckout})`,
        target: resolved.path,
        fix: `llmyard project mv ${shq(project.id)} --path ${shq(gitInfo.mainCheckout)}${yf}`,
      });
    }

    if (gitInfo && resolved.email) {
      const localEmail = getLocalGitEmail(resolved.path);
      if (localEmail !== resolved.email) {
        findings.push({
          code: "git_email_mismatch",
          severity: "error",
          message: `Project "${project.id}" local git user.email is "${localEmail ?? "(unset)"}" (expected "${resolved.email}")`,
          target: resolved.path,
          fix: `git -C ${shq(resolved.path)} config user.email ${shq(resolved.email)}`,
        });
      }
    }

    if (gitInfo && gitInfo.headSha !== null) {
      const candidateEps = dedupeEntrypointPaths(resolved.path, entrypoints).filter((ep) =>
        isPathInside(ep.targetKey, resolved.path),
      );
      const relPaths = candidateEps.map((ep) => relative(resolved.path, ep.targetKey));
      const ignoredMain = listIgnored(resolved.path, relPaths);

      const trackedUncommitted: Array<{ filename: string; path: string; rel: string }> = [];
      const untrackedUnignored: Array<{ filename: string; path: string; rel: string }> = [];
      for (let i = 0; i < candidateEps.length; i++) {
        const ep = candidateEps[i]!;
        const relPath = relPaths[i]!;
        const committed = readCommittedFile(resolved.path, relPath);
        if (committed !== null) {
          if (!committed.includes(MANAGED_BLOCK_START)) {
            trackedUncommitted.push({ filename: ep.filename, path: ep.path, rel: relPath });
          }
          continue;
        }
        // Suppress only when untracked AND explicitly listed by git check-ignore (never on check-ignore error).
        if (ignoredMain !== null && ignoredMain.has(relPath)) {
          continue;
        }
        untrackedUnignored.push({ filename: ep.filename, path: ep.path, rel: relPath });
      }

      if (trackedUncommitted.length > 0) {
        findings.push({
          code: "managed_block_uncommitted",
          severity: "warning",
          message: `Project "${project.id}" tracked entrypoint ${trackedUncommitted.map((u) => u.filename).join(", ")} is missing the llmyard block in committed HEAD`,
          target: trackedUncommitted[0]!.path,
          fix: `commit the updated ${trackedUncommitted.map((u) => u.filename).join(", ")} if shared, or keep it local (worktrees won't receive it; Codex needs ~/.codex/AGENTS.md)`,
        });
      }
      if (untrackedUnignored.length > 0) {
        const g = `git -C ${shq(resolved.path)}`;
        const files = untrackedUnignored.map((u) => shq(u.rel)).join(" ");
        const excludeCmd = `printf '%s\\n' ${untrackedUnignored.map((u) => shq(u.rel)).join(" ")} >> ${shq(join(gitInfo.commonDir, "info", "exclude"))}`;
        findings.push({
          code: "managed_block_uncommitted",
          severity: "warning",
          message: `Project "${project.id}" entrypoint ${untrackedUnignored.map((u) => u.filename).join(", ")} managed block is missing from committed HEAD`,
          target: untrackedUnignored[0]!.path,
          // `commit -- <files>` (--only) so other staged files are not swept in.
          fix: `llmyard sync ${shq(project.id)}${yf} && ${g} add ${files} && ${g} commit -m "chore: add llmyard block" -- ${files} (or for shared repos: ${excludeCmd})`,
        });
      }

      // Check linked worktrees for ignored entrypoints missing the managed block.
      const missingWorktrees: string[] = [];
      for (const wt of linkedWorktrees(resolved.path)) {
        try {
          const wtEps = dedupeEntrypointPaths(wt.path, entrypoints).filter((ep) =>
            isPathInside(ep.targetKey, wt.path),
          );
          const wtRels = wtEps.map((ep) => relative(wt.path, ep.targetKey));
          const wtIgnored = listIgnored(wt.path, wtRels);
          if (wtIgnored === null) continue;
          let wtMissing = false;
          for (let i = 0; i < wtEps.length; i++) {
            const ep = wtEps[i]!;
            const relPath = wtRels[i]!;
            if (!wtIgnored.has(relPath) || readCommittedFile(wt.path, relPath) !== null) continue;
            if (inspectManagedBlock(ep.path) !== "ok") {
              wtMissing = true;
              break;
            }
          }
          if (wtMissing) {
            missingWorktrees.push(wt.path);
          }
        } catch {
          // one unreadable worktree must not abort doctor
        }
      }
      if (missingWorktrees.length > 0) {
        findings.push({
          code: "managed_block_worktree_missing",
          severity: "warning",
          message: `Project "${project.id}" ignored entrypoint block missing in linked worktree(s): ${missingWorktrees.join(", ")}`,
          target: missingWorktrees[0],
          fix: `llmyard sync ${shq(project.id)}${yf}`,
        });
      }
    }

    for (const f of auditDecisionsForDoctor(project.id, resolved.state_dir, resolved.path)) {
      findings.push(f);
    }

    const handoffs = findBranchHandoffs(project.id, resolved.path, resolved.state_dir, null);
    const orphanedHandoffs = handoffs.filter((h) => h.orphaned);
    if (orphanedHandoffs.length > 0) {
      findings.push({
        code: "orphaned_handoffs",
        severity: "warning",
        message: `Project "${project.id}" has ${orphanedHandoffs.length} orphaned branch handoff(s)`,
        target: join(resolved.state_dir, "branches"),
        fix: `llmyard prune ${shq(project.id)} --apply${yf}`,
      });
    }
    for (const h of handoffs) {
      if (!h.orphaned) {
        const lines = countLines(readFileSync(h.file, "utf8"));
        if (lines > 120) {
          findings.push({
            code: "handoff_line_budget",
            severity: "warning",
            message: `Project "${project.id}" handoff ${basename(h.file)} exceeds 120 lines (${lines} lines)`,
            target: h.file,
          });
        }
      }
    }
  }

  const homeDir = homedir();
  const stateForms = new Set<string>([join(resolvedYard, "state")]);
  const rawYard = opts.rawYard ?? process.env["LLMYARD_HOME"];
  if (rawYard) stateForms.add(join(resolve(rawYard), "state"));
  for (const f of [...stateForms]) {
    if (f.startsWith(homeDir + sep)) stateForms.add(`~${f.slice(homeDir.length)}`);
  }
  findings.push(...checkProviderSetup([...stateForms], config.providers, isDefaultYard ? "" : `LLMYARD_HOME=${shq(resolvedYard)} `));

  const tools: Record<string, boolean> = {
    git: isCommandOnPath("git"),
    gitleaks: isCommandOnPath("gitleaks"),
    wt: isCommandOnPath("wt"),
    llmtop: isCommandOnPath("llmtop"),
  };

  if (!tools["git"]) {
    findings.push({
      code: "missing_required_tool",
      severity: "error",
      message: 'Required tool "git" not found on PATH',
      target: "git",
    });
  }

  const recommendedHints: Array<[string, string]> = [
    [
      "gitleaks",
      "Without it, resume redacts handoff/CONTEXT/OWNER (fail-closed) and the secret-scan gates in starter rules/base.md cannot run. Install gitleaks",
    ],
    ["wt", "Install Worktrunk (wt) for fast Git worktrees"],
    ["llmtop", "Install llmtop (`npm i -g llmtop`) for session and transcript queries"],
  ];
  for (const [tool, hint] of recommendedHints) {
    if (!tools[tool]) {
      findings.push({
        code: "missing_recommended_tool",
        severity: "warning",
        message: `Recommended tool "${tool}" not found on PATH. ${hint}`,
        target: tool,
      });
    }
  }

  return {
    ok: !findings.some((f) => f.severity === "error"),
    yard: resolvedYard,
    tools,
    findings,
  };
}

/** List configured clusters, available rules, and attached projects. */
export function cmdList(yardDir: string): ListReport {
  const resolvedYard = canonicalPath(yardDir);
  const { config } = loadYard(resolvedYard);

  const clusters = Object.keys(config.clusters ?? {}).sort();
  const props = (c: ClusterConfig): ClusterConfig => ({
    ...(c.rules ? { rules: c.rules } : {}),
    ...(c.email ? { email: c.email } : {}),
    ...(c.wiki ? { wiki: resolveYardRelative(resolvedYard, c.wiki) } : {}),
  });
  const cluster_configs: Record<string, ClusterConfig> = {};
  for (const name of clusters) cluster_configs[name] = props(config.clusters?.[name] ?? {});
  const rulesDir = join(resolvedYard, "rules");
  const rules = existsSync(rulesDir)
    ? readdirSync(rulesDir)
        .filter((file) => file.endsWith(".md"))
        .map((file) => file.slice(0, -3))
        .sort()
    : [];

  const projects = (config.projects ?? []).map((p) => ({
    id: p.id,
    cluster: p.cluster ?? null,
    path: resolveYardRelative(resolvedYard, p.path),
    ...props(p),
  }));

  return {
    yard: resolvedYard,
    email: config.email ?? null,
    providers: config.providers ?? [...DEFAULT_PROVIDERS],
    clusters,
    cluster_configs,
    rules,
    projects,
  };
}

export interface ResumeOptions {
  path?: string;
  brief?: boolean;
  diff?: boolean;
}

export interface PruneOptions {
  id?: string;
  path?: string;
  olderThan?: string;
  apply?: boolean;
}

function readOptionalText(filePath: string | null): string | null {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function parseHandoffHead(content: string | null): string | null {
  if (!content) return null;
  let last: string | null = null;
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^head:\s*([0-9a-f]{7,64})\b/i);
    if (match) {
      last = match[1]!;
    }
  }
  return last;
}

function queryLlmtopTail(cwd: string): LlmtopReport {
  try {
    const out = execFileSync(
      "llmtop",
      ["sessions", "--cwd", cwd, "--limit", "1", "--tail", "--json"],
      {
        env: { ...process.env, LLMTOP_NO_SYNC: "1" },
        timeout: 4000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const parsed = JSON.parse(out) as { sessions?: LlmtopSessionSummary[] };
    const session =
      Array.isArray(parsed.sessions) && parsed.sessions.length > 0 ? parsed.sessions[0]! : null;
    return { available: true, reason: null, session };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { available: false, reason: message, session: null };
  }
}

export type GitleaksScanResult = "clean" | "leak" | "missing" | "error";

export function scanWithGitleaks(text: string): GitleaksScanResult {
  try {
    execFileSync("gitleaks", ["stdin", "--redact"], {
      input: text,
      encoding: "utf8",
      timeout: 4000,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return "clean";
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { status?: number };
    if (e.code === "ENOENT") return "missing";
    if (e.status === 1) return "leak";
    return "error";
  }
}

function applyFailClosedRedaction(
  report: ResumeReport,
): RedactionReport {
  const fields: Array<{
    name: string;
    get: () => string | null;
    redact: (msg: string) => void;
  }> = [
    {
      name: "owner",
      get: () => report.owner,
      redact: (msg) => {
        report.owner = msg;
      },
    },
    {
      name: "context",
      get: () => report.context,
      redact: (msg) => {
        report.context = msg;
      },
    },
    {
      name: "handoff",
      get: () => report.handoff.content,
      redact: (msg) => {
        report.handoff.content = msg;
      },
    },
    {
      name: "diff_hunks",
      get: () => report.git?.diff_hunks ?? null,
      redact: (msg) => {
        if (report.git) report.git.diff_hunks = msg;
      },
    },
    {
      name: "llmtop.session.title",
      get: () => report.llmtop.session?.title ?? null,
      redact: (msg) => {
        if (report.llmtop.session) report.llmtop.session.title = msg;
      },
    },
    {
      name: "llmtop.tail.last_user",
      get: () => report.llmtop.session?.tail?.last_user ?? null,
      redact: (msg) => {
        if (report.llmtop.session?.tail) report.llmtop.session.tail.last_user = msg;
      },
    },
    {
      name: "llmtop.tail.last_assistant",
      get: () => report.llmtop.session?.tail?.last_assistant ?? null,
      redact: (msg) => {
        if (report.llmtop.session?.tail) report.llmtop.session.tail.last_assistant = msg;
      },
    },
  ];

  const decisionsLines = report.decisions
    ? [
        ...report.decisions.items.map(formatDecisionResumeLine),
        ...(report.decisions.overflow_areas.length > 0
          ? [`More: ${report.decisions.overflow_areas.map((a) => a.area).join(" ")}`]
          : []),
      ]
    : [];
  const decisionsText = decisionsLines.length > 0 ? decisionsLines.join("\n") : null;
  if (decisionsText) {
    fields.push({
      name: "decisions",
      get: () => decisionsText,
      redact: (msg) => {
        if (!report.decisions) return;
        if (msg.includes("gitleaks unavailable")) {
          report.decisions.hidden_count = report.decisions.items.length;
          report.decisions.hidden_reason = "gitleaks unavailable";
          report.decisions.items = [];
          report.decisions.overflow_areas = [];
          return;
        }
        if (msg.includes("gitleaks scan error") || msg.includes("gitleaks error")) {
          report.decisions.hidden_count = report.decisions.items.length;
          report.decisions.hidden_reason = "gitleaks error";
          report.decisions.items = [];
          report.decisions.overflow_areas = [];
          return;
        }
        // Per-record fallback scan so one flagged decision does not hide the rest.
        const kept = [];
        let hidden = 0;
        for (const item of report.decisions.items) {
          const itemRes = scanWithGitleaks(formatDecisionResumeLine(item));
          if (itemRes === "clean") {
            kept.push(item);
          } else {
            hidden += 1;
          }
        }
        if (report.decisions.overflow_areas.length > 0) {
          const areaText = report.decisions.overflow_areas.map((a) => a.area).join(" ");
          if (scanWithGitleaks(areaText) !== "clean") {
            report.decisions.overflow_areas = [];
          }
        }
        if (hidden === 0 && kept.length === report.decisions.items.length) {
          hidden = report.decisions.items.length;
          report.decisions.items = [];
        } else {
          report.decisions.items = kept;
        }
        report.decisions.hidden_count = hidden;
        report.decisions.hidden_reason = "potential secret detected";
      },
    });
  }

  const nonEmpty = fields.filter((f) => {
    const val = f.get();
    return val !== null && val.length > 0;
  });

  if (nonEmpty.length === 0) {
    return { status: "clean", reason: null };
  }

  const combined = nonEmpty.map((f) => f.get()!).join("\n\n---\n\n");
  const combinedResult = scanWithGitleaks(combined);

  if (combinedResult === "clean") {
    return { status: "clean", reason: null };
  }

  if (combinedResult === "missing") {
    const msg = "[REDACTED: gitleaks unavailable]";
    for (const f of nonEmpty) f.redact(msg);
    return {
      status: "unavailable",
      reason: "gitleaks binary not found on PATH; free-text fields redacted fail-closed",
    };
  }

  if (combinedResult === "error") {
    const msg = "[REDACTED: gitleaks scan error]";
    for (const f of nonEmpty) f.redact(msg);
    return {
      status: "error",
      reason: "gitleaks scan failed; free-text fields redacted fail-closed",
    };
  }

  const redactedNames: string[] = [];
  for (const f of nonEmpty) {
    const res = scanWithGitleaks(f.get()!);
    if (res !== "clean") {
      f.redact(`[REDACTED: ${res === "leak" ? "potential secret detected" : `gitleaks ${res}`}]`);
      redactedNames.push(f.name);
    }
  }

  if (redactedNames.length === 0) {
    const msg = "[REDACTED: potential secret detected in combined scan]";
    for (const f of nonEmpty) {
      f.redact(msg);
      redactedNames.push(f.name);
    }
  }

  return {
    status: "redacted",
    reason: `gitleaks flagged potential secret(s) in: ${redactedNames.join(", ")}`,
  };
}

/** Lines of the `## Must` section ("- " bullets), or null when the section is absent. */
export function parseMust(text: string): string[] | null {
  let inMust = false;
  let found = false;
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^##\s+Must\s*$/i.test(line)) {
      inMust = true;
      found = true;
    } else if (/^#{1,6}\s/.test(line)) {
      inMust = false;
    } else if (inMust && line.startsWith("- ")) {
      lines.push(line.slice(2).trim());
    }
  }
  return found ? lines : null;
}

const MUST_FILE_CAP = 3;
const MUST_LINE_MAX = 160;
const GATE_MESSAGE =
  "handoff has no `issue:` line or `## AC` section (required before multi-file changes; see git-workflow)";

function gatherMust(resolved: ResolveResult | null): ResumeReport["must"] {
  if (!resolved) return [];
  const missing = new Set(resolved.missing_rule_files);
  return resolved.rule_files
    .filter((f) => !missing.has(f))
    .map((f) => {
      const must = parseMust(readOptionalText(f) ?? "");
      const lines = (must ?? [])
        .slice(0, MUST_FILE_CAP)
        .map((l) => l.replaceAll("<project-id>", resolved.id))
        .map((l) => (l.length > MUST_LINE_MAX ? `${l.slice(0, MUST_LINE_MAX - 1)}…` : l));
      return {
        file: basename(f, ".md"),
        lines,
        has_must: must !== null,
        truncated: (must?.length ?? 0) > MUST_FILE_CAP,
      };
    });
}

/** Gather (without modifying the repo or yard.yaml) project, branch handoff, Git worktree, and llmtop session state. */
export function cmdResume(yardDir: string, opts: ResumeOptions): ResumeReport {
  const cwd = canonicalPath(opts.path ?? process.cwd());
  let resolved: ResolveResult | null = null;
  let resolveError: string | null = null;

  try {
    resolved = cmdResolve(yardDir, { path: cwd });
  } catch (err) {
    resolveError = err instanceof Error ? err.message : String(err);
  }

  const gitInfo = inspectGitRepo(cwd);
  const writable = resolved ? isDirWritable(resolved.state_dir) : false;

  const ownerPath = resolved?.owner_file ?? (existsSync(join(yardDir, "OWNER.md")) ? join(yardDir, "OWNER.md") : null);
  const owner = readOptionalText(ownerPath);
  const context = resolved ? readOptionalText(join(resolved.state_dir, "CONTEXT.md")) : null;

  const handoffPath = resolved?.handoff ?? null;
  const handoffContent = readOptionalText(handoffPath);
  const handoffExists = handoffPath !== null && existsSync(handoffPath);
  const handoffHead = parseHandoffHead(handoffContent);
  const counts =
    gitInfo && handoffHead && gitInfo.headSha
      ? revListLeftRight(gitInfo.toplevel, handoffHead)
      : null;
  const stale = Boolean(
    handoffHead &&
      gitInfo?.headSha &&
      (counts === null || counts.ahead > 0 || counts.behind > 0),
  );
  const ageSeconds = handoffExists
    ? Math.max(0, Math.floor((Date.now() - statSync(handoffPath!).mtimeMs) / 1000))
    : null;

  const handoff: HandoffInfo = {
    path: handoffPath,
    exists: handoffExists,
    content: handoffContent,
    handoff_head: handoffHead,
    commits_since: counts ? counts.ahead : null,
    commits_behind: counts ? counts.behind : null,
    stale,
    age_seconds: ageSeconds,
  };

  let git: GitWorktreeState | null = null;
  const siblingWorktrees: SiblingWorktreeSummary[] = [];
  if (gitInfo) {
    const rawState = inspectGitWorktreeState(cwd, gitInfo.gitDir, Boolean(opts.diff));
    git = {
      toplevel: gitInfo.toplevel,
      git_dir: gitInfo.gitDir,
      common_dir: gitInfo.commonDir,
      is_linked_worktree: gitInfo.isLinkedWorktree,
      branch: gitInfo.branch,
      head_sha: gitInfo.headSha,
      status_lines: rawState.statusLines,
      diff_stat_staged: rawState.diffStatStaged,
      diff_stat_unstaged: rawState.diffStatUnstaged,
      diff_hunks: rawState.diffHunks,
      recent_log: rawState.recentLog,
      stash_count: rawState.stashCount,
      in_progress_ops: rawState.inProgressOps,
      index_lock: rawState.indexLock,
      worktrees: rawState.worktrees,
    };

    for (const wt of rawState.worktrees) {
      if (wt.path === gitInfo.toplevel) continue;
      const wtHandoffPath =
        resolved && resolved.handoff !== null
          ? join(resolved.state_dir, "branches", `${branchKeyFor(wt.branch, wt.path)}.md`)
          : null;
      const wtExists = wtHandoffPath !== null && existsSync(wtHandoffPath);
      siblingWorktrees.push({
        path: wt.path,
        branch: wt.branch,
        head: wt.head,
        handoff: wtExists ? wtHandoffPath : null,
        handoff_age_seconds: wtExists
          ? Math.max(0, Math.floor((Date.now() - statSync(wtHandoffPath!).mtimeMs) / 1000))
          : null,
      });
    }
  }

  const llmtop = queryLlmtopTail(gitInfo?.toplevel ?? cwd);

  let decisions: ResumeReport["decisions"] = null;
  if (resolved) {
    const loadedDecisions = loadProjectDecisions(resolved.state_dir);
    const changedFiles = gitInfo
      ? listChangedFilesForBranch(gitInfo.toplevel, gitInfo.branch, git?.status_lines ?? [])
      : [];
    const branchState = gitInfo
      ? listLocalBranchMergeState(gitInfo.toplevel)
      : { all: new Set<string>(), mergedIntoHead: new Set<string>() };
    const unrecordedHandoffCount = countUnrecordedHandoffDecisions(
      handoffContent,
      loadedDecisions.records,
    );
    decisions = selectDecisionsForResume({
      active: loadedDecisions.active,
      changedFiles,
      currentBranch: gitInfo?.branch ?? null,
      localBranches: branchState.all,
      mergedBranches: branchState.mergedIntoHead,
      brief: Boolean(opts.brief),
      unrecordedHandoffCount,
    });
  }

  const gate =
    resolved && gitInfo?.isLinkedWorktree && !/^issue:|^##\s+AC\b/im.test(handoffContent ?? "")
      ? GATE_MESSAGE
      : null;

  let worktreeEntrypointWarning: string | null = null;
  if (resolved && gitInfo?.isLinkedWorktree) {
    try {
      const enabledFiles = getEnabledEntrypoints(loadYard(yardDir).config);
      const wtEps = dedupeEntrypointPaths(gitInfo.toplevel, enabledFiles).filter((ep) =>
        isPathInside(ep.targetKey, gitInfo.toplevel),
      );
      const wtRels = wtEps.map((ep) => relative(gitInfo.toplevel, ep.targetKey));
      const wtIgnored = listIgnored(gitInfo.toplevel, wtRels);
      if (wtIgnored !== null) {
        const missing = wtEps.some((ep, i) => {
          const relPath = wtRels[i]!;
          return (
            wtIgnored.has(relPath) &&
            readCommittedFile(gitInfo.toplevel, relPath) === null &&
            inspectManagedBlock(ep.path) !== "ok"
          );
        });
        if (missing) {
          worktreeEntrypointWarning = `ignored entrypoint block missing in this worktree (run: llmyard sync ${shq(resolved.id)})`;
        }
      }
    } catch {
      // resume must stay fail-soft and read-only
    }
  }

  const report: ResumeReport = {
    cwd,
    resolved,
    resolve_error: resolveError,
    writable,
    owner,
    context,
    must: gatherMust(resolved),
    decisions,
    gate,
    ...(worktreeEntrypointWarning ? { worktree_entrypoint_warning: worktreeEntrypointWarning } : {}),
    handoff,
    git,
    sibling_worktrees: siblingWorktrees,
    llmtop,
    redaction: { status: "clean", reason: null },
  };

  report.redaction = applyFailClosedRedaction(report);
  return report;
}

function capLines(text: string, maxLines: number): string[] {
  const lines = text.trimEnd().split(/\r?\n/);
  if (lines.length > maxLines) {
    return [...lines.slice(0, maxLines), `... (${lines.length - maxLines} more lines)`];
  }
  return lines;
}

function capHeadAndTail(text: string, maxLines: number, tailLines = 4): string[] {
  const lines = text.trimEnd().split(/\r?\n/);
  if (lines.length <= maxLines) {
    return lines;
  }
  const headCount = Math.max(0, maxLines - tailLines - 1);
  const tail = tailLines > 0 ? lines.slice(-tailLines) : [];
  const omitted = lines.length - headCount - tail.length;
  return [...lines.slice(0, headCount), `... (${omitted} lines omitted)`, ...tail];
}

function pushTruncatedBlock(
  out: string[],
  title: string,
  text: string | null,
  maxBodyLines: number,
): void {
  if (!text) return;
  out.push(`## ${title}`);
  out.push(...capLines(text, maxBodyLines));
}

function formatStaleNote(handoff: HandoffInfo): string {
  if (!handoff.stale) return "";
  const ahead = handoff.commits_since;
  const behind = handoff.commits_behind;
  const delta =
    ahead !== null || behind !== null ? `+${ahead ?? "?"}/-${behind ?? "?"}` : "unresolvable";
  return ` [STALE: ${delta} since ${handoff.handoff_head}]`;
}

/** Format a ResumeReport into compact Markdown capped to ~150 lines (~55 + decisions for --brief). */
export function formatResumeMarkdown(report: ResumeReport, brief: boolean): string {
  const out: string[] = [];

  const title = report.resolved ? `${report.resolved.id}` : "unregistered";
  const branchLabel = report.git?.branch ?? (report.git ? "detached" : "no-git");
  const headLabel = report.git?.head_sha ?? "unborn";
  out.push(`# llmyard resume (${title} · ${branchLabel} @ ${headLabel})`);
  out.push(`- cwd: ${report.cwd}`);

  if (report.resolved) {
    out.push(`- state_dir: ${report.resolved.state_dir} (writable: ${report.writable})`);
    out.push(`- rule_files: ${report.resolved.rule_files.join(", ")}`);
    if (report.resolved.missing_rule_files.length > 0) {
      out.push(`- warning: missing rule files: ${report.resolved.missing_rule_files.join(", ")}`);
    }
    if (report.resolved.handoff) {
      out.push(`- handoff: ${report.resolved.handoff}${formatStaleNote(report.handoff)}`);
    } else if (report.git !== null) {
      out.push("- handoff: none (nested repo; not tracked)");
    }
    if (report.resolved.wiki) out.push(`- wiki: ${report.resolved.wiki}`);
  } else if (report.resolve_error) {
    out.push(`- resolve_error: ${report.resolve_error}`);
  }

  if (report.gate) out.push(`- gate: ${report.gate}`);
  if (report.worktree_entrypoint_warning) {
    out.push(`- warn: ${report.worktree_entrypoint_warning}`);
  }

  if (report.redaction.status !== "clean") {
    out.push(`- redaction: ${report.redaction.status} (${report.redaction.reason ?? "redacted"})`);
  }

  if (report.git) {
    const warnings: string[] = [];
    if (report.git.index_lock) warnings.push("index.lock present");
    if (report.git.in_progress_ops.length > 0) {
      warnings.push(`in-progress: ${report.git.in_progress_ops.join(", ")}`);
    }
    if (report.git.stash_count > 0) warnings.push(`stashes: ${report.git.stash_count}`);
    if (warnings.length > 0) {
      out.push(`- git_alerts: ${warnings.join(" | ")}`);
    }
  }

  // Must digest: no total cap (bounded by 3 lines x rule_files chosen in yard.yaml).
  const mustBullets: string[] = [];
  for (const m of report.must) {
    if (!m.has_must) mustBullets.push(`- ${m.file}: no ## Must section; read the file in full`);
    else for (const line of m.lines) mustBullets.push(`- ${m.file}: ${line}`);
  }
  if (mustBullets.length > 0) {
    out.push("## Must", ...mustBullets);
    if (report.must.some((m) => m.truncated)) {
      out.push("- (more Must lines omitted; read rule_files)");
    }
  }

  let decisionLineCount = 0;
  if (report.decisions) {
    const d = report.decisions;
    const beforeDecisions = out.length;
    const blockBudget = brief ? 8 : 20;
    const fixedLines =
      1 +
      (d.hidden_count > 0 ? 1 : 0) +
      (d.overflow_areas.length > 0 ? 1 : 0) +
      (d.unrecorded_handoff_count > 0 ? 1 : 0);
    const itemSlots = Math.max(0, blockBudget - fixedLines);
    const visibleItems = d.items.slice(0, itemSlots);
    const omittedCount = d.items.length - visibleItems.length;
    const overflowMap = new Map(d.overflow_areas.map((a) => [a.area, a.count]));
    if (omittedCount > 0) {
      for (const omitted of d.items.slice(itemSlots)) {
        const area = omitted.area ?? "general";
        overflowMap.set(area, (overflowMap.get(area) ?? 0) + 1);
      }
    }
    const mergedOverflow = [...overflowMap.entries()]
      .map(([area, count]) => ({ area, count }))
      .sort((a, b) => b.count - a.count || a.area.localeCompare(b.area));

    out.push(
      `## Decisions (${d.total_active} active · record: llmyard decide "<title>" --why ...)`,
    );
    for (const item of visibleItems) {
      out.push(formatDecisionResumeLine(item));
    }
    if (d.hidden_count > 0) {
      out.push(
        `- ${d.hidden_count} decision${d.hidden_count === 1 ? "" : "s"} hidden (${d.hidden_reason ?? "gitleaks"})`,
      );
    }
    if (mergedOverflow.length > 0) {
      const summary = mergedOverflow.map((a) => `${a.area} (${a.count})`).join(" · ");
      out.push(`- More: ${summary} -> llmyard decisions --area <x>`);
    }
    if (d.unrecorded_handoff_count > 0) {
      out.push(
        `- handoff has ${d.unrecorded_handoff_count} unrecorded D: line${d.unrecorded_handoff_count === 1 ? "" : "s"}`,
      );
    }
    decisionLineCount = out.length - beforeDecisions;
  }
  const protectedEnd = out.join("\n").split("\n").length;
  const maxLines = brief
    ? 55 + (report.decisions && report.decisions.total_active > 0 ? Math.min(10, decisionLineCount) : 0)
    : 150;

  if (report.handoff.content) {
    out.push("## Branch Handoff");
    out.push(...capHeadAndTail(report.handoff.content, brief ? 12 : 35, brief ? 3 : 5));
  }
  if (brief && report.context) {
    out.push(`- context: CONTEXT.md (${countLines(report.context)} lines -> read)`);
  } else {
    pushTruncatedBlock(out, "Context", report.context, 30);
  }
  pushTruncatedBlock(out, "Owner", report.owner, brief ? 6 : 20);

  if (report.git) {
    if (report.git.status_lines.length > 0) {
      out.push("## Git Status");
      const statusCap = brief ? 8 : 12;
      out.push(...report.git.status_lines.slice(0, statusCap));
      if (report.git.status_lines.length > statusCap) {
        out.push(`... (${report.git.status_lines.length - statusCap} more status lines)`);
      }
    }

    if (!brief && report.git.recent_log.length > 0) {
      out.push("## Recent Commits");
      out.push(...report.git.recent_log.slice(0, 5));
    }

    if (!brief && (report.git.diff_stat_staged || report.git.diff_stat_unstaged)) {
      out.push("## Diff Stat");
      if (report.git.diff_stat_staged) {
        out.push("Staged:", ...capLines(report.git.diff_stat_staged, 8));
      }
      if (report.git.diff_stat_unstaged) {
        out.push("Unstaged:", ...capLines(report.git.diff_stat_unstaged, 8));
      }
    }
  }

  if (report.sibling_worktrees.length > 0) {
    out.push("## Sibling Worktrees");
    const wtCap = brief ? 3 : 6;
    for (const wt of report.sibling_worktrees.slice(0, wtCap)) {
      const age = wt.handoff_age_seconds !== null ? ` (handoff ${wt.handoff_age_seconds}s ago)` : "";
      out.push(`- ${wt.branch ?? "detached"} @ ${wt.path}${age}`);
    }
    if (report.sibling_worktrees.length > wtCap) {
      out.push(`... (${report.sibling_worktrees.length - wtCap} more worktrees)`);
    }
  }

  if (report.llmtop.available && report.llmtop.session) {
    const s = report.llmtop.session;
    const tailCap = brief ? 4 : 8;
    out.push(`## Last Session (${s.provider} · ${s.id})`);
    if (s.tail?.last_user) {
      const userLines = capLines(s.tail.last_user.slice(0, brief ? 160 : 400), tailCap);
      out.push(`- user: ${userLines[0]}`, ...userLines.slice(1));
    }
    if (s.tail?.last_assistant) {
      const assistantLines = capLines(s.tail.last_assistant.slice(0, brief ? 200 : 500), tailCap);
      out.push(`- assistant: ${assistantLines[0]}`, ...assistantLines.slice(1));
    }
  } else if (report.llmtop.reason) {
    const firstLine =
      report.llmtop.reason
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0) ?? "";
    const compact = firstLine.length > 160 ? `${firstLine.slice(0, 157)}...` : firstLine;
    out.push(`- llmtop: unavailable (${compact})`);
  }

  if (report.git?.diff_hunks) {
    pushTruncatedBlock(out, "Diff Hunks", report.git.diff_hunks, brief ? 10 : 30);
  }

  const lines = out.join("\n").split("\n");
  if (lines.length > maxLines) {
    // The header, Must, and Decisions blocks (first protectedEnd lines) are never cut.
    const keep = Math.max(maxLines - 1, protectedEnd);
    if (keep >= lines.length) return lines.join("\n");
    return `${lines.slice(0, keep).join("\n")}\n... (truncated to ${keep + 1} lines)`;
  }
  return lines.join("\n");
}

function parseOlderThanDays(raw?: string): number | null {
  if (raw === undefined) return null;
  const match = raw.match(/^(\d+)d$/);
  if (!match) {
    throw new Error(`Invalid --older-than value "${raw}": expected <N>d (e.g. 7d)`);
  }
  return Number.parseInt(match[1]!, 10);
}

/** List or delete orphaned branch handoff files in state/<id>/branches/. */
export function cmdPrune(yardDir: string, opts: PruneOptions): PruneReport {
  const resolvedYard = canonicalPath(yardDir);
  const { config, findings } = loadYard(resolvedYard);
  const olderThanDays = parseOlderThanDays(opts.olderThan);
  const apply = Boolean(opts.apply);
  if (apply) {
    // Unknown top-level keys/providers are read-time warnings; deleting files still refuses on them.
    assertCleanYardForWrite(
      findings.filter((f) => WRITE_BLOCKING_CODES.has(f.code)),
      resolvedYard,
    );
  }

  let targetProjects = config.projects ?? [];
  if (opts.id || opts.path) {
    const resolved = cmdResolve(resolvedYard, { id: opts.id, path: opts.path });
    targetProjects = targetProjects.filter((p) => p.id === resolved.id);
  }

  const candidates: PruneCandidate[] = [];
  for (const project of targetProjects) {
    if (!SAFE_SLUG_RE.test(project.id)) continue;
    const projectAbs = resolveYardRelative(resolvedYard, project.path);
    const stateDir = join(resolvedYard, "state", project.id);
    const found = findBranchHandoffs(project.id, projectAbs, stateDir, olderThanDays);
    for (const c of found) {
      if (c.orphaned && apply) {
        unlinkSync(c.file);
        c.deleted = true;
      }
      candidates.push(c);
    }
  }

  return {
    yard: resolvedYard,
    applied: apply,
    older_than_days: olderThanDays,
    scanned: candidates.length,
    orphaned: candidates.filter((c) => c.orphaned).length,
    deleted: candidates.filter((c) => c.deleted).length,
    candidates,
  };
}

export interface DecideOptions {
  path?: string;
  positional?: string;
  why?: string;
  rejected?: string;
  area?: string;
  paths?: string[];
  supersedes?: string[];
  status?: string;
  drop?: string;
}

/** Create a new project decision record or update an existing decision's status. */
export function cmdDecide(yardDir: string, opts: DecideOptions): DecideResult {
  const cwd = canonicalPath(opts.path ?? process.cwd());
  const resolved = cmdResolve(yardDir, { path: cwd });
  const loaded = loadProjectDecisions(resolved.state_dir);
  const { iso } = formatDecisionDates();

  if (opts.drop) {
    if (opts.positional) {
      throw new Error("Cannot combine --drop <id> with a positional argument");
    }
    if (
      opts.why !== undefined ||
      opts.rejected !== undefined ||
      opts.area !== undefined ||
      (opts.paths && opts.paths.length > 0) ||
      (opts.supersedes && opts.supersedes.length > 0) ||
      opts.status !== undefined
    ) {
      throw new Error("Cannot combine --drop with creation or --status flags");
    }
    const target = resolveDecisionId(loaded.records, opts.drop);
    const updated = updateDecisionStatus(target.file_path, "rejected", iso);
    return {
      action: "updated",
      project_id: resolved.id,
      id: updated.id,
      file_path: updated.file_path,
      title: updated.title,
      status: updated.status,
      area: updated.area,
      warnings: [],
    };
  }

  // Update mode when --status is given without --why and with a positional ID.
  if (opts.status && !opts.why && opts.positional) {
    if (
      opts.rejected !== undefined ||
      opts.area !== undefined ||
      (opts.paths && opts.paths.length > 0) ||
      (opts.supersedes && opts.supersedes.length > 0)
    ) {
      throw new Error("Cannot combine status update (--status <status> <id>) with creation flags");
    }
    const status = opts.status.trim() as DecisionStatus;
    if (status !== "proposed" && status !== "accepted" && status !== "rejected") {
      throw new Error(`Invalid --status "${opts.status}" (expected proposed, accepted, or rejected)`);
    }
    const target = resolveDecisionId(loaded.records, opts.positional);
    const updated = updateDecisionStatus(target.file_path, status, iso);
    return {
      action: "updated",
      project_id: resolved.id,
      id: updated.id,
      file_path: updated.file_path,
      title: updated.title,
      status: updated.status,
      area: updated.area,
      warnings: [],
    };
  }

  const title = (opts.positional ?? "").replace(/\s+/g, " ").trim();
  if (!title) {
    throw new Error('decide requires "<title>" --why "..." (or --status <status> <id> / --drop <id>)');
  }
  const why = opts.why?.trim() ?? "";
  if (!why) {
    throw new Error('decide requires --why "..." when creating a decision');
  }

  const statusRaw = (opts.status ?? "accepted").trim() as DecisionStatus;
  if (statusRaw !== "proposed" && statusRaw !== "accepted") {
    throw new Error(`Invalid initial --status "${opts.status}" (expected proposed or accepted)`);
  }

  const area = opts.area?.trim() || null;
  const paths = (opts.paths ?? [])
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
  const supersedeQueries = (opts.supersedes ?? [])
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
  const supersedes = supersedeQueries.map((q) => resolveDecisionId(loaded.records, q).id);

  const warnings: string[] = [];
  if (area) {
    const existingAreas = [
      ...new Set(
        loaded.records
          .map((r) => r.area)
          .filter((a): a is string => a !== null && a.length > 0),
      ),
    ].sort();
    if (existingAreas.length > 0 && !existingAreas.includes(area)) {
      warnings.push(`new area "${area}"; existing: ${existingAreas.join(", ")}`);
    }
  }

  const gitInfo = inspectGitRepo(cwd);
  const decisionsDir = join(resolved.state_dir, "decisions");
  const rejected = opts.rejected?.trim() || null;

  const now = new Date();
  const createdIso = now.toISOString();
  // Scan rendered content with gitleaks before writing.
  let pendingContent = "";
  const buildContent = (id: string): string => {
    pendingContent = renderDecisionMarkdown({
      id,
      title,
      status: statusRaw,
      created: createdIso,
      statusChanged: iso,
      area,
      paths,
      originBranch: gitInfo?.branch ?? null,
      originHead: gitInfo?.headSha ?? null,
      supersedes,
      why,
      rejected,
    });
    return pendingContent;
  };

  const preview = buildContent("00000000-aaaaaa");
  const leakStatus = scanWithGitleaks(preview);
  if (leakStatus === "leak") {
    throw new Error("gitleaks flagged potential secret in decision content; rephrase and retry");
  }
  if (leakStatus === "error") {
    throw new Error("gitleaks scan failed; refusing to write unscanned decision");
  }
  if (leakStatus === "missing") {
    warnings.push("gitleaks missing; written without write-side secret scan");
  }

  const { id, filePath } = createDecisionFile(decisionsDir, title, buildContent, now);
  return {
    action: "created",
    project_id: resolved.id,
    id,
    file_path: filePath,
    title,
    status: statusRaw,
    area,
    warnings,
  };
}

export interface DecisionsOptions {
  path?: string;
  area?: string;
  all?: boolean;
}

/** List project decisions (active by default, optionally filtered by --area or --all). */
export function cmdDecisions(yardDir: string, opts: DecisionsOptions): DecisionsListResult {
  const cwd = canonicalPath(opts.path ?? process.cwd());
  const resolved = cmdResolve(yardDir, { path: cwd });
  const loaded = loadProjectDecisions(resolved.state_dir);
  const areaFilter = opts.area?.trim() || null;
  const includeAll = Boolean(opts.all);

  let list: DecisionRecord[] = includeAll ? loaded.records : loaded.active;
  if (areaFilter) {
    list = list.filter((r) => r.area === areaFilter);
  }

  return {
    project_id: resolved.id,
    area_filter: areaFilter,
    include_all: includeAll,
    decisions: list,
  };
}
