import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Document, parseDocument } from "yaml";
import { atomicWriteFile, canonicalPath, expandHome, resolveSymlinkTarget } from "./fs-utils.js";
import { branchKeyFor, inspectGitRepo, type GitRepoInfo } from "./git.js";
import {
  CLUSTER_KEYS,
  DEFAULT_PROVIDERS,
  PROJECT_KEYS,
  PROVIDER_ENTRYPOINTS,
  SAFE_SLUG_RE,
  YARD_KEYS,
  type ClusterConfig,
  type DoctorFinding,
  type ParsedProject,
  type ProjectConfig,
  type ResolveResult,
  type YardConfig,
} from "./types.js";

/** Warning-level findings that still block writes to yard.yaml. */
export const WRITE_BLOCKING_CODES = new Set(["unknown_key", "unknown_provider"]);

export interface LoadedYard {
  doc: Document;
  config: YardConfig;
  findings: DoctorFinding[];
}

export interface EntrypointTarget {
  filename: string;
  path: string;
  targetKey: string;
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  context: string,
  findings: DoctorFinding[],
  severity: DoctorFinding["severity"] = "error",
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      findings.push({
        code: "unknown_key",
        severity,
        message: `Unknown key "${key}" in ${context}`,
        target: context,
      });
    }
  }
}

function readOptionalString(
  val: unknown,
  field: string,
  context: string,
  findings: DoctorFinding[],
): string | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== "string") {
    findings.push({
      code: "invalid_type",
      severity: "error",
      message: `${context}.${field} must be a string`,
      target: `${context}.${field}`,
    });
    return undefined;
  }
  return val;
}

function readOptionalStringArray(
  val: unknown,
  field: string,
  context: string,
  findings: DoctorFinding[],
  validateSlug = false,
): string[] | undefined {
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || val.some((v) => typeof v !== "string")) {
    findings.push({
      code: "invalid_type",
      severity: "error",
      message: `${context}.${field} must be a list of strings`,
      target: `${context}.${field}`,
    });
    return undefined;
  }
  const arr = val as string[];
  if (validateSlug) {
    for (const item of arr) {
      if (!SAFE_SLUG_RE.test(item)) {
        findings.push({
          code: "invalid_slug",
          severity: "error",
          message: `Invalid slug "${item}" in ${context}.${field}`,
          target: `${context}.${field}`,
        });
      }
    }
  }
  return arr;
}

/** Validate a slug identifier (project id, cluster name, rule name). */
export function assertValidSlug(value: string, label: string): void {
  if (!SAFE_SLUG_RE.test(value)) {
    throw new Error(`Invalid ${label} "${value}": must match ${SAFE_SLUG_RE.source}`);
  }
}

/** Load and validate yard.yaml while preserving comments via Document API. */
export function loadYard(yardDir: string): LoadedYard {
  const yardFile = join(yardDir, "yard.yaml");
  if (!existsSync(yardFile)) {
    throw new Error(`yard.yaml not found in ${yardDir}. Run "llmyard init" first.`);
  }

  const rawText = readFileSync(yardFile, "utf8");
  const doc = parseDocument(rawText);
  const findings: DoctorFinding[] = [];

  for (const err of doc.errors) {
    findings.push({
      code: "yaml_syntax",
      severity: "error",
      message: err.message,
      target: yardFile,
    });
  }

  const raw = doc.toJS() as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid yard.yaml in ${yardDir}: root must be a YAML mapping.`);
  }

  const root = raw as Record<string, unknown>;
  // Top-level unknown keys/providers are warnings: reads proceed, writes refuse (see WRITE_BLOCKING_CODES).
  checkUnknownKeys(root, YARD_KEYS, "yard.yaml", findings, "warning");

  if (root["version"] !== 1) {
    findings.push({
      code: "invalid_version",
      severity: "error",
      message: `yard.yaml version must be 1 (got ${String(root["version"])})`,
      target: yardFile,
    });
  }

  const providers = readOptionalStringArray(root["providers"], "providers", "yard.yaml", findings);
  if (providers) {
    for (const p of providers) {
      if (!Object.hasOwn(PROVIDER_ENTRYPOINTS, p)) {
        findings.push({
          code: "unknown_provider",
          severity: "warning",
          message: `Unknown provider "${p}" (supported: ${DEFAULT_PROVIDERS.join(", ")})`,
          target: "yard.yaml",
        });
      }
    }
  }
  const yardEmail = readOptionalString(root["email"], "email", "yard.yaml", findings);

  const clusters: Record<string, ClusterConfig> | undefined =
    root["clusters"] !== undefined ? Object.create(null) : undefined;
  if (root["clusters"] !== undefined) {
    if (!root["clusters"] || typeof root["clusters"] !== "object" || Array.isArray(root["clusters"])) {
      findings.push({
        code: "invalid_type",
        severity: "error",
        message: "yard.yaml.clusters must be a mapping",
        target: "yard.yaml.clusters",
      });
    } else {
      const clustersObj = root["clusters"] as Record<string, unknown>;
      for (const [name, value] of Object.entries(clustersObj)) {
        if (!SAFE_SLUG_RE.test(name)) {
          findings.push({
            code: "invalid_slug",
            severity: "error",
            message: `Invalid cluster name "${name}"`,
            target: `clusters.${name}`,
          });
        }
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          findings.push({
            code: "invalid_type",
            severity: "error",
            message: `Cluster "${name}" must be a mapping`,
            target: `clusters.${name}`,
          });
          continue;
        }
        const c = value as Record<string, unknown>;
        checkUnknownKeys(c, CLUSTER_KEYS, `clusters.${name}`, findings);
        clusters![name] = {
          rules: readOptionalStringArray(c["rules"], "rules", `clusters.${name}`, findings, true),
          wiki: readOptionalString(c["wiki"], "wiki", `clusters.${name}`, findings),
          email: readOptionalString(c["email"], "email", `clusters.${name}`, findings),
        };
      }
    }
  }

  const projects: ParsedProject[] = [];
  if (root["projects"] !== undefined && !Array.isArray(root["projects"])) {
    findings.push({
      code: "invalid_type",
      severity: "error",
      message: "yard.yaml.projects must be a list",
      target: "yard.yaml.projects",
    });
  } else if (Array.isArray(root["projects"])) {
    const projectsRaw = root["projects"] as unknown[];
    for (let i = 0; i < projectsRaw.length; i++) {
      const item = projectsRaw[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        findings.push({
          code: "invalid_type",
          severity: "error",
          message: `Project entry at index ${i} must be a mapping`,
          target: `projects[${i}]`,
        });
        continue;
      }
      const p = item as Record<string, unknown>;
      const label = typeof p["id"] === "string" ? `projects[${p["id"]}]` : `projects[${i}]`;
      checkUnknownKeys(p, PROJECT_KEYS, label, findings);

      if (typeof p["id"] !== "string" || typeof p["path"] !== "string") {
        findings.push({
          code: "missing_project_fields",
          severity: "error",
          message: `Project entry ${label} requires string "id" and "path"`,
          target: label,
        });
        continue;
      }

      if (!SAFE_SLUG_RE.test(p["id"])) {
        findings.push({
          code: "invalid_slug",
          severity: "error",
          message: `Invalid project id "${p["id"]}"`,
          target: label,
        });
      }

      projects.push({
        sourceIndex: i,
        id: p["id"],
        path: p["path"],
        cluster: readOptionalString(p["cluster"], "cluster", label, findings),
        rules: readOptionalStringArray(p["rules"], "rules", label, findings, true),
        wiki: readOptionalString(p["wiki"], "wiki", label, findings),
        email: readOptionalString(p["email"], "email", label, findings),
      });
    }
  }

  const config: YardConfig = {
    version: typeof root["version"] === "number" ? root["version"] : 1,
    providers,
    email: yardEmail,
    clusters,
    projects,
  };

  return { doc, config, findings };
}

/** Save yard.yaml atomically while preserving YAML comments. */
export function saveYard(yardDir: string, doc: Document): void {
  atomicWriteFile(join(yardDir, "yard.yaml"), doc.toString());
}

/** Resolve a Yard-relative or ~-prefixed path into a canonical absolute path. */
export function resolveYardRelative(yardDir: string, targetPath: string): string {
  const expanded = expandHome(targetPath);
  const abs = resolve(yardDir, expanded);
  return canonicalPath(abs);
}

/** Get unique entrypoint filenames for enabled providers. */
export function getEnabledEntrypoints(config: YardConfig): string[] {
  const enabled = config.providers ?? [...DEFAULT_PROVIDERS];
  const seen = new Set<string>();
  const entrypoints: string[] = [];
  for (const provider of enabled) {
    const file = Object.hasOwn(PROVIDER_ENTRYPOINTS, provider)
      ? PROVIDER_ENTRYPOINTS[provider]
      : undefined;
    if (file && !seen.has(file)) {
      seen.add(file);
      entrypoints.push(file);
    }
  }
  return entrypoints;
}

/** Deduplicate entrypoint files by resolved symlink target (live or dangling). */
export function dedupeEntrypointPaths(repoRoot: string, filenames: string[]): EntrypointTarget[] {
  const seenTargets = new Set<string>();
  const result: EntrypointTarget[] = [];
  for (const filename of filenames) {
    const filePath = join(repoRoot, filename);
    const targetKey = resolveSymlinkTarget(filePath);
    if (!seenTargets.has(targetKey)) {
      seenTargets.add(targetKey);
      result.push({ filename, path: filePath, targetKey });
    }
  }
  return result;
}

/** Resolve effective rules, state_dir, wiki, email, branch, handoff, and owner_file for a project. */
export function resolveProjectConfig(
  yardDir: string,
  config: YardConfig,
  project: ProjectConfig,
  cwd: string,
  gitInfo?: GitRepoInfo | null,
): ResolveResult {
  assertValidSlug(project.id, "project id");
  if (project.cluster) {
    assertValidSlug(project.cluster, "cluster name");
  }
  const cluster =
    project.cluster && config.clusters && Object.hasOwn(config.clusters, project.cluster)
      ? config.clusters[project.cluster]
      : undefined;
  const clusterRules = Array.isArray(cluster?.rules) ? cluster.rules : [];
  const projectRules = Array.isArray(project.rules) ? project.rules : [];
  const ruleNames = ["base", ...clusterRules, ...projectRules];
  const seen = new Set<string>();
  const ruleFiles: string[] = [];
  for (const name of ruleNames) {
    assertValidSlug(name, "rule name");
    if (!seen.has(name)) {
      seen.add(name);
      ruleFiles.push(join(yardDir, "rules", `${name}.md`));
    }
  }

  const rawWiki = project.wiki ?? cluster?.wiki ?? null;
  const wiki = rawWiki ? resolveYardRelative(yardDir, rawWiki) : null;
  const email = project.email ?? cluster?.email ?? config.email ?? null;
  const resolvedCwd = canonicalPath(cwd);
  const projectAbs = resolveYardRelative(yardDir, project.path);
  const stateDir = join(yardDir, "state", project.id);
  const effectiveGit = gitInfo !== undefined ? gitInfo : inspectGitRepo(resolvedCwd);
  const projectGit = effectiveGit ? inspectGitRepo(projectAbs) : null;
  const sameRepo =
    effectiveGit !== null && projectGit !== null && effectiveGit.commonDir === projectGit.commonDir;
  const branch = sameRepo ? effectiveGit.branch : null;
  const handoff = sameRepo
    ? join(stateDir, "branches", `${branchKeyFor(effectiveGit.branch, effectiveGit.toplevel)}.md`)
    : null;
  const missingRuleFiles = ruleFiles.filter((f) => !existsSync(f));
  const ownerCandidate = join(yardDir, "OWNER.md");
  const ownerFile = existsSync(ownerCandidate) ? ownerCandidate : null;

  return {
    id: project.id,
    path: projectAbs,
    cwd: resolvedCwd,
    cluster: project.cluster ?? null,
    rule_files: ruleFiles,
    missing_rule_files: missingRuleFiles,
    state_dir: stateDir,
    wiki,
    email,
    branch,
    handoff,
    owner_file: ownerFile,
  };
}
