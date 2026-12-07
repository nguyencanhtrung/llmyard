import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMap, isSeq, YAMLSeq } from "yaml";
import { atomicWriteFile, canonicalPath, isCommandOnPath } from "./fs-utils.js";
import { getLocalGitEmail, inspectGitRepo, setLocalGitEmail } from "./git.js";
import { inspectManagedBlock, removeManagedBlock, upsertManagedBlock } from "./managed-block.js";
import {
  DEFAULT_PROVIDERS,
  PROVIDER_ENTRYPOINTS,
  type DoctorFinding,
  type DoctorReport,
  type ListReport,
  type ProjectConfig,
  type ResolveResult,
} from "./types.js";
import {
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

function isPathInside(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && rel !== "..");
}

function toProjectPathForYard(yardDir: string, absRepoPath: string): string {
  const rel = relative(yardDir, absRepoPath);
  if (rel === "") return ".";
  if (!rel.startsWith("..") || rel.split(sep).filter((s) => s === "..").length <= 2) {
    return rel.startsWith(".") ? rel : `./${rel}`;
  }
  return absRepoPath;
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
  const { doc, config } = loadYard(yardDir);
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
  const projectId = opts.id ?? basename(repoRoot);
  if (opts.cluster && !config.clusters?.[opts.cluster]) {
    throw new Error(`Cluster "${opts.cluster}" is not defined in yard.yaml`);
  }

  const storedPath = toProjectPathForYard(yardDir, repoRoot);
  const existingProjects = config.projects ?? [];
  const existingIdx = existingProjects.findIndex(
    (p) => p.id === projectId || resolveYardRelative(yardDir, p.path) === repoRoot,
  );

  const rawProjectsNode = doc.get("projects", true);
  let projectsNode: YAMLSeq;
  if (isSeq(rawProjectsNode)) {
    projectsNode = rawProjectsNode;
  } else {
    projectsNode = new YAMLSeq();
    doc.set("projects", projectsNode);
  }

  const existing = existingIdx >= 0 ? existingProjects[existingIdx] : undefined;
  const mergedRules = opts.rules && opts.rules.length > 0 ? opts.rules : existing?.rules;
  const mergedCluster = opts.cluster ?? existing?.cluster;
  const mergedWiki = opts.wiki ?? existing?.wiki;
  const mergedEmail = opts.email ?? existing?.email;

  const entryObj: Record<string, unknown> = {
    id: projectId,
    path: storedPath,
  };
  if (mergedCluster) entryObj["cluster"] = mergedCluster;
  if (mergedRules && mergedRules.length > 0) entryObj["rules"] = mergedRules;
  if (mergedWiki) entryObj["wiki"] = mergedWiki;
  if (mergedEmail) entryObj["email"] = mergedEmail;

  if (existingIdx >= 0 && existingIdx < projectsNode.items.length) {
    const existingNode = projectsNode.items[existingIdx];
    if (isMap(existingNode)) {
      existingNode.set("id", projectId);
      existingNode.set("path", storedPath);
      if (mergedCluster) existingNode.set("cluster", mergedCluster);
      if (mergedRules && mergedRules.length > 0) existingNode.set("rules", mergedRules);
      if (mergedWiki) existingNode.set("wiki", mergedWiki);
      if (mergedEmail) existingNode.set("email", mergedEmail);
    } else {
      projectsNode.items[existingIdx] = doc.createNode(entryObj);
    }
  } else {
    projectsNode.add(doc.createNode(entryObj));
  }

  saveYard(yardDir, doc);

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
  for (const filename of getEnabledEntrypoints(config)) {
    const status = upsertManagedBlock(join(repoRoot, filename));
    entrypoints[filename] = status;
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
  const { doc, config } = loadYard(yardDir);
  const projects = config.projects ?? [];

  const maybeAbs = existsSync(targetOrId) ? canonicalPath(targetOrId) : null;
  const idx = projects.findIndex((p) => {
    if (p.id === targetOrId) return true;
    if (!maybeAbs) return false;
    const pAbs = resolveYardRelative(yardDir, p.path);
    return pAbs === maybeAbs || isPathInside(maybeAbs, pAbs);
  });

  if (idx === -1) {
    throw new Error(`Project "${targetOrId}" is not registered in ${join(yardDir, "yard.yaml")}`);
  }

  const project = projects[idx]!;
  const projectAbs = resolveYardRelative(yardDir, project.path);
  const removedBlocks: string[] = [];

  const candidateFiles = new Set<string>([
    ...getEnabledEntrypoints(config),
    ...Object.values(PROVIDER_ENTRYPOINTS),
  ]);
  for (const filename of candidateFiles) {
    const filePath = join(projectAbs, filename);
    if (removeManagedBlock(filePath)) {
      removedBlocks.push(filename);
    }
  }

  const projectsNode = doc.get("projects", true);
  if (isSeq(projectsNode) && idx < projectsNode.items.length) {
    projectsNode.delete(idx);
    saveYard(yardDir, doc);
  }

  return {
    id: project.id,
    path: projectAbs,
    removed_blocks: removedBlocks,
    state_preserved: join(yardDir, "state", project.id),
  };
}

/** Resolve project configuration by id or directory/worktree path. */
export function cmdResolve(yardDir: string, opts: ResolveOptions): ResolveResult {
  const { config } = loadYard(yardDir);
  const projects = config.projects ?? [];

  if (opts.id) {
    const found = projects.find((p) => p.id === opts.id);
    if (!found) {
      throw new Error(`Unknown project id: ${opts.id}`);
    }
    const projectAbs = resolveYardRelative(yardDir, found.path);
    return resolveProjectConfig(yardDir, config, found, projectAbs);
  }

  const targetCwd = canonicalPath(opts.path ?? process.cwd());
  const gitInfo = inspectGitRepo(targetCwd);

  if (gitInfo) {
    for (const project of projects) {
      const projectAbs = resolveYardRelative(yardDir, project.path);
      const projectGit = inspectGitRepo(projectAbs);
      if (projectGit && projectGit.commonDir === gitInfo.commonDir) {
        return resolveProjectConfig(yardDir, config, project, targetCwd);
      }
    }
  }

  // Fallback for non-Git directories: longest matching path prefix.
  let bestMatch: ProjectConfig | null = null;
  let bestLen = -1;
  for (const project of projects) {
    const projectAbs = resolveYardRelative(yardDir, project.path);
    if (isPathInside(targetCwd, projectAbs) && projectAbs.length > bestLen) {
      bestMatch = project;
      bestLen = projectAbs.length;
    }
  }

  if (!bestMatch) {
    throw new Error(`No registered project matches ${targetCwd}`);
  }

  return resolveProjectConfig(yardDir, config, bestMatch, targetCwd);
}

/** Run read-only mechanical health checks on the Yard and attached projects. */
export function cmdDoctor(yardDir: string): DoctorReport {
  const resolvedYard = canonicalPath(yardDir);
  const { config, findings } = loadYard(resolvedYard);

  if (config.providers) {
    for (const p of config.providers) {
      if (!PROVIDER_ENTRYPOINTS[p]) {
        findings.push({
          code: "unknown_provider",
          severity: "error",
          message: `Unknown provider "${p}" (supported: ${DEFAULT_PROVIDERS.join(", ")})`,
          target: "yard.yaml",
        });
      }
    }
  }

  const baseRule = join(resolvedYard, "rules", "base.md");
  if (!existsSync(baseRule)) {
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
        if (!existsSync(rulePath)) {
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

    if (project.cluster && !config.clusters?.[project.cluster]) {
      findings.push({
        code: "unknown_cluster",
        severity: "error",
        message: `Project "${project.id}" references undefined cluster "${project.cluster}"`,
        target: project.id,
      });
    }

    const resolved = resolveProjectConfig(resolvedYard, config, project, project.path);
    if (!existsSync(resolved.path)) {
      findings.push({
        code: "missing_project_path",
        severity: "error",
        message: `Project "${project.id}" path does not exist: ${resolved.path}`,
        target: resolved.path,
      });
      continue;
    }

    for (const ruleFile of resolved.rule_files) {
      if (!existsSync(ruleFile)) {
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

    for (const filename of entrypoints) {
      const blockPath = join(resolved.path, filename);
      const state = inspectManagedBlock(blockPath);
      if (state !== "ok") {
        findings.push({
          code: `managed_block_${state}`,
          severity: "error",
          message: `Project "${project.id}" entrypoint ${blockPath} managed block is ${state}`,
          target: blockPath,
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
