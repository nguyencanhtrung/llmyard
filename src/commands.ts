import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMap, isSeq, YAMLSeq } from "yaml";
import { atomicWriteFile, canonicalPath, isCommandOnPath, isPathInside } from "./fs-utils.js";
import { getLocalGitEmail, inspectGitRepo, setLocalGitEmail } from "./git.js";
import { inspectManagedBlock, removeManagedBlock, upsertManagedBlock } from "./managed-block.js";
import {
  DEFAULT_PROVIDERS,
  PROVIDER_ENTRYPOINTS,
  type DoctorFinding,
  type DoctorReport,
  type ListReport,
  type ParsedProject,
  type ProjectConfig,
  type ResolveResult,
} from "./types.js";
import {
  assertValidSlug,
  dedupeEntrypointPaths,
  getEnabledEntrypoints,
  loadYard,
  resolveProjectConfig,
  resolveYardRelative,
  saveYard,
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

function assertCleanYardForWrite(findings: DoctorFinding[], yardDir: string): void {
  const errors = findings.filter((f) => f.severity === "error");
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
  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);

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
  for (const r of opts.rules ?? []) {
    assertValidSlug(r, "rule name");
  }

  const existing = byPath;
  const storedPath = existing ? existing.path : toProjectPathForYard(yardDir, repoRoot);
  const mergedRules = opts.rules && opts.rules.length > 0 ? opts.rules : existing?.rules;
  const mergedCluster = opts.cluster ?? existing?.cluster;
  const mergedWiki = opts.wiki
    ? toProjectPathForYard(yardDir, canonicalPath(opts.wiki))
    : existing?.wiki;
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
      if (existing.id !== projectId) {
        existingNode.set("id", projectId);
        yamlChanged = true;
      }
      if (existing.path !== storedPath) {
        existingNode.set("path", storedPath);
        yamlChanged = true;
      }
      if (mergedCluster !== existing.cluster && mergedCluster) {
        existingNode.set("cluster", mergedCluster);
        yamlChanged = true;
      }
      if (!arraysEqual(mergedRules, existing.rules) && mergedRules && mergedRules.length > 0) {
        existingNode.set("rules", mergedRules);
        yamlChanged = true;
      }
      if (mergedWiki !== existing.wiki && mergedWiki) {
        existingNode.set("wiki", mergedWiki);
        yamlChanged = true;
      }
      if (mergedEmail !== existing.email && mergedEmail) {
        existingNode.set("email", mergedEmail);
        yamlChanged = true;
      }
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

/** Detach a repository by id or path while preserving state/<id>/. */
export function cmdDetach(
  yardDir: string,
  targetOrId: string,
): { id: string; path: string; removed_blocks: string[]; state_preserved: string } {
  const { doc, config, findings } = loadYard(yardDir);
  assertCleanYardForWrite(findings, yardDir);

  const projects = config.projects ?? [];
  const maybeAbs = existsSync(targetOrId) ? canonicalPath(targetOrId) : null;

  // 1) Exact id match, 2) exact canonical path match, 3) longest path-prefix match.
  let match = projects.find((p) => p.id === targetOrId);
  if (!match && maybeAbs) {
    match = projects.find((p) => resolveYardRelative(yardDir, p.path) === maybeAbs);
  }
  if (!match && maybeAbs) {
    let bestLen = -1;
    for (const p of projects) {
      const pAbs = resolveYardRelative(yardDir, p.path);
      if (isPathInside(maybeAbs, pAbs) && pAbs.length > bestLen) {
        match = p;
        bestLen = pAbs.length;
      }
    }
  }

  if (!match) {
    throw new Error(`Project "${targetOrId}" is not registered in ${join(yardDir, "yard.yaml")}`);
  }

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

  const removedBlocks: string[] = [];
  for (const ep of insideTargets) {
    if (removeManagedBlock(ep.path)) {
      removedBlocks.push(ep.filename);
    }
  }

  const projectsNode = doc.get("projects", true);
  if (isSeq(projectsNode) && match.sourceIndex < projectsNode.items.length) {
    projectsNode.delete(match.sourceIndex);
    saveYard(yardDir, doc);
  }

  return {
    id: match.id,
    path: projectAbs,
    removed_blocks: removedBlocks,
    state_preserved: join(yardDir, "state", match.id),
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

/** Run read-only mechanical health checks on the Yard and attached projects. */
export function cmdDoctor(yardDir: string): DoctorReport {
  const resolvedYard = canonicalPath(yardDir);
  const { config, findings } = loadYard(resolvedYard);

  const baseRule = join(resolvedYard, "rules", "base.md");
  const missingRulesReported = new Set<string>();
  if (!existsSync(baseRule)) {
    missingRulesReported.add(baseRule);
    findings.push({
      code: "missing_base_rule",
      severity: "error",
      message: `Required base rule missing: ${baseRule}`,
      target: baseRule,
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
      });
    }

    let resolved: ResolveResult;
    try {
      resolved = resolveProjectConfig(resolvedYard, config, project, resolvedYard);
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
      if (!existsSync(ruleFile) && !missingRulesReported.has(ruleFile)) {
        missingRulesReported.add(ruleFile);
        findings.push({
          code: "missing_rule_file",
          severity: "error",
          message: `Project "${project.id}" references missing rule file: ${ruleFile}`,
          target: ruleFile,
        });
      }
    }

    if (!existsSync(resolved.state_dir)) {
      findings.push({
        code: "missing_state_dir",
        severity: "error",
        message: `Project "${project.id}" state_dir does not exist: ${resolved.state_dir}`,
        target: resolved.state_dir,
      });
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
        });
      }
    }
  }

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
    ["gitleaks", "Install gitleaks for mandatory secret-scan gates in starter rules/base.md"],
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
  }));

  return {
    yard: resolvedYard,
    clusters,
    rules,
    projects,
  };
}
